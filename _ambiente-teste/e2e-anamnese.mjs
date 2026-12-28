// Anamnese por link — ponta a ponta: a clínica gera, o paciente responde sem login. O link vence em 72 horas e vale
// uma vez só, e a página não mostra mais do que o nome dele e as perguntas.
import { createHash, randomBytes } from 'node:crypto';
import { api, entrar, env, fim, ok, secao, sql } from './util.mjs';

const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');
const rui = await entrar('rui.restrito@maissorriso.test');
const dani = await entrar('dani.dentista@bemestar.test');
const [clinica] = await sql(`SELECT id, rede_id, fuso_horario FROM clinicas WHERE nome = 'Mais Sorriso'`);
const [paciente] = await sql(`INSERT INTO pacientes (nome, telefone, cpf, email, clinica_id) VALUES ('E2E Anamnese da Silva', '(11) 95555-0001', '111.222.333-44', 'e2e.anamnese@paciente.test', $1) RETURNING id`, [clinica.id]);
const [deLa] = await sql(`SELECT id FROM clinicas WHERE nome = 'Clínica Bem Estar'`);

const gerar = (quem, corpo = {}) => api(quem, '/api/anamnese/gerar-link', { metodo: 'POST', corpo: { paciente_id: paciente.id, modelo_id: 'geral', ...corpo } });
const tokenDe = (r) => r.dados?.url?.split('/anamnese/')[1] || '';
const novo = async (corpo) => tokenDe(await gerar(bia, corpo));
const abrir = (token) => api(null, `/api/public/anamnese/${token}`);
const responder = (token, respostas) => api(null, `/api/public/anamnese/${token}`, { metodo: 'POST', corpo: { respostas } });
const doPaciente = () => sql(`SELECT modelo_id, modelo_nome, data::text AS dia, preenchido_por, respostas, perguntas_snapshot FROM paciente_anamneses WHERE paciente_id = $1 ORDER BY criado_em`, [paciente.id]);

try {
  secao('Gerar o link');
  const gerado = await gerar(bia, { clinica_id: deLa.id });
  const token = tokenDe(gerado);
  ok('quem cuida da ficha gera o link, no endereço do site', gerado.status === 200 && gerado.dados.url === `${env.NEXT_PUBLIC_APP_URL}/anamnese/${token}` && token.length === 43, JSON.stringify(gerado.dados));
  const horas = (Date.parse(gerado.dados?.expires_at) - Date.now()) / 3_600_000;
  ok('vale 72 horas', horas > 71.9 && horas <= 72, String(horas));
  const [gravado] = await sql(`SELECT clinica_id, token_hash FROM anamnese_links WHERE paciente_id = $1`, [paciente.id]);
  ok('o banco guarda só o resumo, e a clínica é a do paciente, não a do pedido', Number(gravado.clinica_id) === Number(clinica.id) && gravado.token_hash === createHash('sha256').update(token).digest('hex'), JSON.stringify(gravado));
  const semModulo = await gerar(rui);
  ok('quem não tem o módulo da ficha não gera', semModulo.status === 403 && semModulo.dados.error === 'Seu acesso não inclui a ficha do paciente nesta clínica.', JSON.stringify(semModulo.dados));
  const alheio = await gerar(dani);
  const inexistente = await gerar(dani, { paciente_id: '00000000-0000-0000-0000-000000000000' });
  const torto = await gerar(dani, { paciente_id: "1' OR '1'='1" });
  ok('paciente de outra clínica, inexistente e id que não é id respondem igual', [alheio, inexistente, torto].every((r) => r.status === 404 && r.dados.error === 'Paciente não encontrado.'), JSON.stringify([alheio, inexistente, torto].map((r) => r.dados)));
  ok('sem paciente ou modelo, 400', (await gerar(bia, { modelo_id: '' })).status === 400);
  ok('sem login, 401', (await gerar(null)).status === 401);
  await sql(`UPDATE redes SET ativa = false WHERE id = $1`, [clinica.rede_id]);
  const consulta = await gerar(bia);
  await sql(`UPDATE redes SET ativa = true WHERE id = $1`, [clinica.rede_id]);
  ok('em modo de consulta não gera, e diz por quê', consulta.status === 402 && /^Assinatura suspensa/.test(consulta.dados.error), JSON.stringify(consulta.dados));

  secao('Abrir');
  const aberto = await abrir(token);
  ok('o paciente abre sem login', aberto.status === 200 && aberto.dados.paciente_nome === 'E2E Anamnese da Silva' && aberto.dados.modelo.perguntas.length === 10, JSON.stringify(aberto.dados));
  ok('e recebe só o nome, o modelo e o prazo', Object.keys(aberto.dados).sort().join() === 'expires_at,modelo,paciente_nome' && Object.keys(aberto.dados.modelo).sort().join() === 'id,nome,perguntas' && !/111\.222|95555|@paciente/.test(JSON.stringify(aberto.dados)), JSON.stringify(aberto.dados));
  for (const [caso, falso] of [['inventado', randomBytes(32).toString('base64url')], ['fora do formato', 'abc'], ['o resumo no lugar do token', gravado.token_hash]]) {
    const r = await abrir(falso);
    ok(`token ${caso} não abre nada`, r.status === 404 && r.dados.error === 'Este link não vale mais. Peça um novo à clínica.', JSON.stringify(r.dados));
  }

  await sql(`INSERT INTO configuracoes_clinica (clinica_id, chave, valor) VALUES ($1, 'anamnese_modelos', $2::jsonb)`, [clinica.id, JSON.stringify([{ id: 'e2e', nome: 'Da clínica', perguntas: [{ id: 'a', label: 'Dói?', tipo: 'sim_nao' }] }])]);
  const daClinica = await novo({ modelo_id: 'e2e' });
  ok('o modelo da clínica vale no lugar do que vem com o Ortus', (await abrir(daClinica)).dados?.modelo?.nome === 'Da clínica');
  await sql(`DELETE FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'anamnese_modelos'`, [clinica.id]);
  const semModelo = [await abrir(daClinica), await responder(daClinica, { a: 'Sim' })];
  ok('modelo que a clínica apagou: pede um link novo, sem gastar o dela', semModelo.every((r) => r.status === 404 && r.dados.error === 'A clínica mudou este formulário. Peça um link novo a ela.'), JSON.stringify(semModelo.map((r) => r.dados)));

  secao('Responder');
  for (const [caso, respostas, status, frase] of [
    ['sem respostas', undefined, 400, 'Respostas inválidas.'],
    ['uma lista', ['x'], 400, 'Respostas inválidas.'],
    ['em branco', { q1: '  ', q2: { sim_nao: '', texto: ' ' } }, 400, 'Responda às perguntas antes de enviar.'],
    ['longas demais', { q1: 'x'.repeat(64_001) }, 413, 'As respostas estão longas demais. Encurte os textos e envie de novo.'],
  ]) {
    const r = await responder(token, respostas);
    ok(`${caso}: recusa e diz o que fazer`, r.status === status && r.dados.error === frase, JSON.stringify(r.dados));
  }
  // O banco não guarda o caractere nulo: é um jeito de a gravação falhar depois de o link já ter sido gasto.
  const falhou = await responder(token, { q1: 'antes\u0000depois' });
  ok('gravação que falha: frase fixa, sem texto do banco', falhou.status === 500 && falhou.dados.error === 'Não foi possível concluir agora. Tente de novo em instantes.' && !/unicode|json|22P05/i.test(JSON.stringify(falhou.dados)), JSON.stringify(falhou.dados));
  // O registro é gravado depois da resposta, para a pessoa não esperar por ele.
  let registradas = [];
  for (let i = 0; i < 20 && !registradas.length; i += 1) {
    registradas = await sql(`SELECT origem, mensagem, extra FROM falhas_servidor WHERE origem LIKE '%anamnese%'`);
    if (!registradas.length) await new Promise((seguir) => { setTimeout(seguir, 100); });
  }
  const falhas = JSON.stringify(registradas);
  ok('fica no registro do servidor, sem o token', falhas.includes('anamnese') && !falhas.includes(token), falhas);
  ok('nada foi gravado e o link continua valendo', (await doPaciente()).length === 0 && (await abrir(token)).status === 200);

  await sql(`UPDATE clinicas SET fuso_horario = 'Pacific/Kiritimati' WHERE id = $1`, [clinica.id]);
  const respostas = { q1: 'Dor no 16', q2: { sim_nao: 'Sim', texto: 'Diabetes', extra: '<script>' }, q3: 7, q4: null, q5: { sim_nao: { a: 1 }, texto: 5 } };
  const juntos = await Promise.all([responder(token, respostas), responder(token, respostas), responder(token, respostas)]);
  const [um, ...outros] = juntos.sort((x, y) => x.status - y.status);
  ok('três envios ao mesmo tempo: um entra', um.status === 200 && um.dados.ok === true && outros.every((r) => r.status === 410 && r.dados.ja_preenchido === true && r.dados.error === 'Este formulário já foi preenchido.'), JSON.stringify(juntos.map((r) => [r.status, r.dados])));
  const lidas = await doPaciente();
  const [{ dia }] = await sql(`SELECT (now() AT TIME ZONE 'Pacific/Kiritimati')::date::text AS dia`);
  await sql(`UPDATE clinicas SET fuso_horario = $2 WHERE id = $1`, [clinica.id, clinica.fuso_horario]);
  ok('uma anamnese só, respondida pelo paciente, com as perguntas daquele dia', lidas.length === 1 && lidas[0].preenchido_por === 'paciente' && lidas[0].modelo_id === 'geral' && lidas[0].perguntas_snapshot.length === 10, JSON.stringify(lidas));
  ok('o dia é o da clínica', lidas[0]?.dia === dia, `${lidas[0]?.dia} ≠ ${dia}`);
  ok('só texto e sim/não entram no prontuário', JSON.stringify(lidas[0]?.respostas) === JSON.stringify({ q1: 'Dor no 16', q2: { texto: 'Diabetes', sim_nao: 'Sim' }, q5: { texto: '', sim_nao: '' } }), JSON.stringify(lidas[0]?.respostas));

  const usado = await abrir(token);
  ok('link usado não abre de novo', usado.status === 410 && usado.dados.error === 'Este formulário já foi preenchido.' && !JSON.stringify(usado.dados).includes('Silva'), JSON.stringify(usado.dados));
  const velho = await novo();
  await sql(`UPDATE anamnese_links SET expires_at = now() - interval '1 second' WHERE usado_em IS NULL AND paciente_id = $1`, [paciente.id]);
  const vencido = [await abrir(velho), await responder(velho, { q1: 'x' })];
  ok('link vencido não abre nem recebe', vencido.every((r) => r.status === 410 && r.dados.error === 'Este link venceu. Peça um novo à clínica.') && (await doPaciente()).length === 1, JSON.stringify(vencido.map((r) => r.dados)));
  const [ficha] = (await ana.c.from('paciente_anamneses').select('id, respostas').eq('paciente_id', paciente.id)).data || [];
  ok('a clínica vê as respostas na ficha', ficha?.respostas?.q1 === 'Dor no 16', JSON.stringify(ficha));
} finally {
  await sql(`UPDATE redes SET ativa = true WHERE id = $1`, [clinica.rede_id]);
  await sql(`UPDATE clinicas SET fuso_horario = $2 WHERE id = $1`, [clinica.id, clinica.fuso_horario]);
  await sql(`DELETE FROM configuracoes_clinica WHERE clinica_id = $1 AND chave = 'anamnese_modelos'`, [clinica.id]);
  await sql(`DELETE FROM falhas_servidor WHERE origem LIKE '%anamnese%'`);
  await sql(`DELETE FROM pacientes WHERE id = $1`, [paciente.id]);
}
fim();
