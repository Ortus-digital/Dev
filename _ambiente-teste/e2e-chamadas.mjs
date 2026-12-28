// Chamada na TV — ponta a ponta: a recepção chama pela API, a TV lê pelo link, sem login.
import { createHash, randomBytes } from 'node:crypto';
import { api, APP, entrar, env, fim, ok, secao, sql } from './util.mjs';

const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');
const dani = await entrar('dani.dentista@bemestar.test');
const [clinA] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`);
const cA = Number(clinA.id);
const tv = async (token, depois) => {
  const r = await fetch(`${APP}/api/public/tv/${token}${depois ? `?depois=${encodeURIComponent(depois)}` : ''}`);
  return { status: r.status, dados: await r.json().catch(() => null) };
};

secao('Link da TV');
const criado = await ana.c.post('/chamadas/tvs', { clinica_id: cA, nome: '  e2e TV recepção ' });
const { link = '', registro = {} } = criado.data || {};
const token = link.split('/tv/')[1] || '';
ok('o administrador cria o link da TV, no endereço do site', !criado.error && link.startsWith(`${env.NEXT_PUBLIC_APP_URL}/tv/`) && token.length === 43, criado.error?.message || link);
const [noBanco] = await sql(`SELECT nome, token_hash, criado_por FROM chamadas_tv WHERE id = $1`, [registro.id]);
ok('o banco guarda só o resumo do token, o nome aparado e quem criou', noBanco?.token_hash === createHash('sha256').update(token).digest('hex') && noBanco.nome === 'e2e TV recepção' && Boolean(noBanco.criado_por), JSON.stringify(noBanco));
const daBia = await bia.c.post('/chamadas/tvs', { clinica_id: cA, nome: 'e2e bia' });
ok('membro comum não cria link de TV', daBia.error?.status === 403 && daBia.error.code === '42501', JSON.stringify(daBia.error || daBia.data));
ok('nem pela porta de dados', Boolean((await bia.c.from('chamadas_tv').insert({ clinica_id: cA, nome: 'e2e bia', token_hash: createHash('sha256').update('x').digest('hex') })).error));
const listar = async (quem) => (await api(quem, `/api/chamadas/tvs/${cA}`)).dados;
const lista = await listar(ana);
ok('o administrador vê a lista, sem o token nem o resumo dele', lista.some((t) => t.id === registro.id && t.ativo) && !/token|hash/.test(JSON.stringify(lista)), JSON.stringify(lista));
ok('membro comum não vê os links', (await listar(bia)).length === 0);
ok('sem login não lista', (await api(null, `/api/chamadas/tvs/${cA}`)).status === 401);
const vazia = await tv(token);
ok('a TV abre sem login pelo link', vazia.status === 200 && typeof vazia.dados?.clinica === 'string', JSON.stringify(vazia.dados));
ok('e recebe só o nome da clínica, a voz, as chamadas e a hora', Object.keys(vazia.dados || {}).sort().join() === 'agora,chamadas,clinica,voz', JSON.stringify(vazia.dados));
ok('token inventado dá 404', (await tv(randomBytes(32).toString('base64url'))).status === 404);
ok('token fora do formato dá 404', (await tv('abc')).status === 404);

secao('Chamar');
await sql(`DELETE FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'chamada_tv'`, [cA]);
const [ag] = await sql(`SELECT a.id, p.nome FROM agendamentos a JOIN pacientes p ON p.id = a.paciente_id WHERE a.clinica_id = $1 ORDER BY a.data_hora DESC LIMIT 1`, [cA]);
const chamada = await bia.c.post('/chamadas', { clinica_id: cA, agendamento_id: ag.id, local: ' Consultório 1 ', nome_exibicao: 'NOME COMPLETO FORJADO' });
const partes = ag.nome.trim().split(/\s+/);
const esperado = `${partes[0]} ${partes[partes.length - 1][0].toUpperCase()}.`;
ok('a recepção chama o paciente da agenda', !chamada.error, chamada.error?.message);
ok('o banco monta o nome curto (o navegador não escolhe)', chamada.data?.nome_exibicao === esperado, `${chamada.data?.nome_exibicao} ≠ ${esperado}`);
const forjada = await bia.c.from('chamadas').insert({ clinica_id: cA, agendamento_id: ag.id, local: 'Consultório 1', nome_exibicao: 'NOME COMPLETO FORJADO' }).select('nome_exibicao').single();
ok('nem gravando direto na tabela', forjada.data?.nome_exibicao === esperado, JSON.stringify(forjada.error || forjada.data));
const naTv = await tv(token);
const ultima = naTv.dados?.chamadas?.at(-1);
ok('a TV recebe a chamada com nome curto e local', ultima?.nome_exibicao === esperado && ultima?.local === 'Consultório 1', JSON.stringify(ultima));
ok('a TV nunca recebe o nome completo nem o paciente', !JSON.stringify(naTv.dados).includes(ag.nome) && Object.keys(ultima || {}).sort().join() === 'created_at,id,local,nome_exibicao,senha', JSON.stringify(ultima));
const depois = await tv(token, ultima?.created_at);
// O banco conta microssegundos e o pedido vai em milissegundos: a última chamada pode voltar, e a tela já a conhece.
ok('com "depois", não vem nenhuma que a TV não tenha visto', depois.status === 200 && depois.dados.chamadas.every((c) => c.id === ultima.id), JSON.stringify(depois.dados?.chamadas));

const senha = (quem, local = 'Guichê') => quem.c.post('/chamadas/senha', { clinica_id: cA, local });
const [s1, s2] = [await senha(bia), await senha(bia)];
ok('a senha do dia sobe de um em um', !s1.error && s2.data.senha === s1.data.senha + 1, JSON.stringify([s1, s2]));
ok('senha avulsa é chamada sem nome, e aparece na TV', s2.data.nome_exibicao === null && s2.data.local === 'Guichê' && (await tv(token)).dados.chamadas.at(-1).senha === s2.data.senha, JSON.stringify(s2.data));
const juntas = await Promise.all([1, 2, 3, 4, 5].map(() => senha(bia)));
ok('cinco ao mesmo tempo: cinco números diferentes', new Set(juntas.map((s) => s.data?.senha)).size === 5, JSON.stringify(juntas));
const ultimo = async () => (await sql(`SELECT ultimo FROM chamadas_senhas WHERE clinica_id = $1 ORDER BY dia DESC LIMIT 1`, [cA]))[0].ultimo;
const antes = await ultimo();
const longa = await senha(bia, 'x'.repeat(61));
ok('chamada que o banco recusa não gasta o número', Boolean(longa.error) && await ultimo() === antes, JSON.stringify([longa, antes, await ultimo()]));
const alheia = await senha(dani);
ok('outra clínica não gera senha aqui, e o motivo chega à tela', alheia.error?.status === 403 && alheia.error.message === 'Sem acesso a esta clínica.' && await ultimo() === antes, JSON.stringify(alheia));
const invade = await dani.c.from('chamadas').insert({ clinica_id: cA, senha: 1, local: 'x' });
ok('outra clínica não chama na TV daqui', Boolean(invade.error) && Boolean((await dani.c.post('/chamadas', { clinica_id: cA, agendamento_id: ag.id, local: 'x' })).error));
const [deLa] = await sql(`SELECT a.id FROM agendamentos a JOIN clinicas c ON c.id = a.clinica_id WHERE c.nome = 'Clínica Bem Estar' AND a.paciente_id IS NOT NULL LIMIT 1`);
const deForaDaqui = await bia.c.post('/chamadas', { clinica_id: cA, agendamento_id: deLa.id, local: 'x' });
ok('nem se chama aqui o paciente de lá', deForaDaqui.error?.code === 'P0001' && deForaDaqui.error.message === 'O agendamento não é desta clínica.', JSON.stringify(deForaDaqui));
ok('sem login ninguém chama', (await api(null, '/api/chamadas', { metodo: 'POST', corpo: { clinica_id: cA, agendamento_id: ag.id } })).status === 401);

await sql(`INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'chamada_tv', '{"mostrar":"senha","locais":["Consultório 1"],"voz":false}'::jsonb)
           ON CONFLICT (clinica_id, chave) DO UPDATE SET valor = EXCLUDED.valor`, [cA]);
const soSenha = await bia.c.post('/chamadas', { clinica_id: cA, agendamento_id: ag.id, local: 'Consultório 1' });
ok('com "só a senha", o paciente da agenda recebe senha e nenhum nome', !soSenha.error && soSenha.data.nome_exibicao === null && soSenha.data.senha > 0, JSON.stringify(soSenha.error || soSenha.data));
ok('a TV sabe que a voz está desligada', (await tv(token)).dados?.voz === false);
const deNovo = await bia.c.post('/chamadas', { clinica_id: cA, agendamento_id: ag.id, local: 'Consultório 2' });
ok('chamar de novo a mesma consulta no mesmo dia repete a senha', deNovo.data?.senha === soSenha.data?.senha, JSON.stringify([soSenha.data, deNovo.error || deNovo.data]));
const [outra] = await sql(`SELECT id FROM agendamentos WHERE clinica_id = $1 AND id <> $2 AND paciente_id IS NOT NULL ORDER BY id LIMIT 1`, [cA, ag.id]);
const deOutra = await bia.c.post('/chamadas', { clinica_id: cA, agendamento_id: outra.id, local: 'Consultório 1' });
ok('outra consulta recebe outra senha', deOutra.data?.senha > deNovo.data?.senha, JSON.stringify(deOutra.error || deOutra.data));

secao('Revogar');
const revogar = (quem, id = registro.id) => quem.c.post(`/chamadas/tvs/${id}/revogar`);
const semPoder = await revogar(bia);
ok('membro comum não revoga, e não ouve que revogou', semPoder.error?.status === 404 && (await tv(token)).status === 200, JSON.stringify(semPoder));
const rev = await revogar(ana);
ok('o administrador revoga o link', !rev.error && Boolean((await listar(ana)).find((t) => t.id === registro.id)?.revogado_em), JSON.stringify(rev.error));
const cortada = await tv(token);
ok('link revogado dá 404 na TV, com a frase dela', cortada.status === 404 && cortada.dados?.error === 'Link inválido ou revogado.', JSON.stringify(cortada));
const volta = await ana.c.from('chamadas_tv').update({ ativo: true }).eq('id', registro.id).select('ativo').single();
ok('revogado não volta a valer', volta.data?.ativo === false && (await tv(token)).status === 404, JSON.stringify(volta.data));

secao('Abuso');
const outroLink = (await ana.c.post('/chamadas/tvs', { clinica_id: cA, nome: 'e2e TV limite' })).data.link.split('/tv/')[1];
const respostas = [];
for (let i = 0; i < 92; i += 1) respostas.push((await tv(outroLink)).status);
ok('até 90 pedidos por minuto a TV é atendida; dali em diante, 429', respostas.slice(0, 90).every((s) => s === 200) && respostas.slice(90).every((s) => s === 429), respostas.join(' '));
ok('e a outra TV não paga por isso', (await tv(randomBytes(32).toString('base64url'))).status === 404);

// Limpeza.
await sql(`DELETE FROM chamadas WHERE clinica_id = $1`, [cA]);
await sql(`DELETE FROM chamadas_tv WHERE nome LIKE 'e2e%'`);
await sql(`DELETE FROM chamadas_senhas WHERE clinica_id = $1`, [cA]);
await sql(`DELETE FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'chamada_tv'`, [cA]);
fim();
