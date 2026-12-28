// Conversas da equipe e suporte — ponta a ponta, pelas mesmas rotas que as telas usam.
import { api, emails, entrar, fim, limparEmails, ok, resendFalha, secao, sql } from './util.mjs';

const ana = await entrar('ana.admin@maissorriso.test');
const bia = await entrar('bia.recepcao@maissorriso.test');
const caio = await entrar('caio.admin@bemestar.test');
const dani = await entrar('dani.dentista@bemestar.test');
const gabriel = await entrar('gabriel@ortus.test');
const [clinA] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`);
const [clinB] = await sql(`SELECT id FROM clinicas WHERE nome = 'Clínica Bem Estar'`);
const cA = Number(clinA.id);
const cB = Number(clinB.id);
await sql(`DELETE FROM suporte_presenca`);
const ler = async (quem, caminho) => (await api(quem, `/api${caminho}`)).dados;
const apagar = (quem, caminho) => api(quem, `/api${caminho}`, { metodo: 'DELETE' });

secao('Chat da equipe');
ok('sem login, nada', (await api(null, `/api/conversas/canais?clinica=${cA}`)).status === 401);
const canaisDaAna = await ler(ana, `/conversas/canais?clinica=${cA}`);
const geral = canaisDaAna.find((c) => c.geral);
ok('ana vê o canal Geral, o primeiro da lista', geral?.nome === 'Geral' && canaisDaAna[0].id === geral.id, JSON.stringify(canaisDaAna));
const mensagensDoGeral = (busca = '') => `/conversas/canais/${geral?.id}/mensagens${busca}`;
const enviada = await ana.c.post(mensagensDoGeral(), { texto: '  e2e: reunião às 18h  ' });
ok('ana manda recado no Geral, e o banco diz quem escreveu', !enviada.error && enviada.data.texto === 'e2e: reunião às 18h' && enviada.data.autor_id !== null, JSON.stringify(enviada));
const naoLidas = async () => (await ler(bia, `/conversas/nao-lidas?clinica=${cA}`)).find((r) => r.canal_id === geral?.id)?.nao_lidas;
ok('bia vê mensagem nova no Geral', await naoLidas() >= 1);
const lidasPelaBia = await ler(bia, mensagensDoGeral());
ok('e lê o recado', lidasPelaBia.at(-1)?.id === enviada.data?.id, JSON.stringify(lidasPelaBia.at(-1)));
ok('marca como lido', !(await bia.c.post(`/conversas/canais/${geral?.id}/lido`)).error);
ok('depois de ler, o Geral zera para a bia', await naoLidas() === 0, String(await naoLidas()));
const segunda = (await ana.c.post(mensagensDoGeral(), { texto: 'e2e: trazer a agenda' })).data;
const soNovas = await ler(bia, mensagensDoGeral(`?desde=${encodeURIComponent(enviada.data.created_at)}`));
ok('a tela pede só o que chegou depois', soNovas.length === 1 && soNovas[0].id === segunda.id, JSON.stringify(soNovas));
const soAntigas = await ler(bia, mensagensDoGeral(`?antes=${encodeURIComponent(segunda.created_at)}`));
ok('e o que veio antes, da mais antiga para a mais nova', soAntigas.at(-1)?.id === enviada.data.id && !soAntigas.some((m) => m.id === segunda.id), JSON.stringify(soAntigas));
ok('voltou a contar para a bia, e não para quem escreveu', await naoLidas() === 1 && (await ler(ana, `/conversas/nao-lidas?clinica=${cA}`)).find((r) => r.canal_id === geral.id).nao_lidas === 0);
ok('ninguém apaga o recado do outro', (await apagar(bia, `/conversas/mensagens/${segunda.id}`)).status === 404);
ok('quem escreveu apaga', (await apagar(ana, `/conversas/mensagens/${segunda.id}`)).status === 204 && (await ler(bia, mensagensDoGeral())).at(-1)?.id === enviada.data.id);
const deFora = await ler(dani, mensagensDoGeral());
const escreveDeFora = await dani.c.post(mensagensDoGeral(), { texto: 'e2e: de fora' });
ok('quem é de outra clínica não vê os canais, não lê e não escreve', deFora.length === 0 && (await ler(dani, `/conversas/canais?clinica=${cA}`)).length === 0 && escreveDeFora.error?.status === 404, JSON.stringify([deFora, escreveDeFora]));
const doDono = await ler(gabriel, mensagensDoGeral());
ok('o dono da plataforma não lê nem escreve no chat da equipe', doDono.length === 0 && Boolean((await gabriel.c.post(mensagensDoGeral(), { texto: 'e2e: dono' })).error));
const canalBia = await bia.c.post('/conversas/canais', { clinica_id: cA, nome: 'e2e recepção' });
ok('membro comum não cria canal', canalBia.error?.code === '42501', JSON.stringify(canalBia));
const canalAna = await ana.c.post('/conversas/canais', { clinica_id: cA, nome: 'e2e comercial' });
ok('administrador cria canal', canalAna.data?.nome === 'e2e comercial' && canalAna.data.geral === false, canalAna.error?.message);
const repetido = await ana.c.post('/conversas/canais', { clinica_id: cA, nome: 'E2E Comercial ' });
ok('nome repetido é recusado', repetido.error?.code === '23505', JSON.stringify(repetido.error));
const arquivarComoBia = await bia.c.post(`/conversas/canais/${canalAna.data?.id}/arquivar`);
ok('membro comum não arquiva, e fica sabendo por quê', arquivarComoBia.error?.status === 403 && /Só quem administra/.test(arquivarComoBia.error.message), JSON.stringify(arquivarComoBia));
ok('administrador arquiva: o canal sai da lista e não recebe mais recado', !(await ana.c.post(`/conversas/canais/${canalAna.data?.id}/arquivar`)).error
  && !(await ler(ana, `/conversas/canais?clinica=${cA}`)).some((c) => c.id === canalAna.data.id)
  && /arquivado/.test((await ana.c.post(`/conversas/canais/${canalAna.data.id}/mensagens`, { texto: 'e2e: tarde demais' })).error?.message || ''));

secao('Chat da equipe com a assinatura suspensa');
const [{ rede_id: redeA }] = await sql(`SELECT rede_id FROM clinicas WHERE id = $1`, [cA]);
await sql(`UPDATE redes SET ativa = false WHERE id = $1`, [redeA]);
try {
  const suspensa = await ana.c.post(mensagensDoGeral(), { texto: 'e2e: em modo de consulta' });
  ok('lê, mas não escreve', suspensa.error?.status === 402 && (await ler(ana, mensagensDoGeral())).length > 0, JSON.stringify(suspensa));
} finally {
  await sql(`UPDATE redes SET ativa = true WHERE id = $1`, [redeA]);
}

secao('Suporte e aviso por e-mail');
await limparEmails();
const conv = await bia.c.post('/suporte/abrir', { clinica_id: cA });
ok('bia abre a conversa de suporte', !conv.error && conv.data?.id, conv.error?.message);
const conversaId = conv.data.id;
ok('abrir de novo devolve a mesma', (await ana.c.post('/suporte/abrir', { clinica_id: cA })).data?.id === conversaId);
const deOutra = await dani.c.post('/suporte/abrir', { clinica_id: cA });
ok('quem não trabalha na clínica não abre a conversa dela', deOutra.error?.code === '42501', JSON.stringify(deOutra));
const mensagens = `/suporte/conversas/${conversaId}/mensagens`;
await sql(`UPDATE suporte_conversas SET avisado_em = NULL, ortus_leu_ate = now() WHERE id = $1`, [conversaId]);
const msg = await bia.c.post(mensagens, { texto: 'e2e: dado sensível do paciente' });
ok('mensagem da clínica fica do lado da clínica', msg.data?.lado === 'clinica', JSON.stringify(msg.error || msg.data));
const aviso = await api(bia, '/api/suporte/avisar', { metodo: 'POST', corpo: { conversaId } });
ok('ninguém da Ortus olhando: o servidor avisa', aviso.status === 200 && aviso.dados?.avisado === true, JSON.stringify(aviso.dados));
const caixa = await emails();
ok('um e-mail para os donos, sem o texto da mensagem', caixa.length === 1 && !JSON.stringify(caixa[0]).includes('dado sensível'), JSON.stringify(caixa.map((e) => e.subject || e.assunto)));
await bia.c.post(mensagens, { texto: 'e2e: mais uma' });
const segundo = await api(bia, '/api/suporte/avisar', { metodo: 'POST', corpo: { conversaId } });
ok('segunda mensagem logo em seguida não gera outro e-mail (15 min)', segundo.dados?.avisado === false && (await emails()).length === 1, JSON.stringify(segundo.dados));
const alheio = await api(dani, '/api/suporte/avisar', { metodo: 'POST', corpo: { conversaId } });
ok('quem é de outra clínica não dispara aviso da conversa alheia', alheio.status === 404, String(alheio.status));
ok('conversa escrita errado é recusada', (await api(bia, '/api/suporte/avisar', { metodo: 'POST', corpo: { conversaId: 'x' } })).status === 400);

// O e-mail não saiu: a reserva volta, e a próxima chamada tenta de novo.
await limparEmails();
await sql(`UPDATE suporte_conversas SET avisado_em = now() - interval '1 hour' WHERE id = $1`, [conversaId]);
await resendFalha(true);
const semEmail = await api(bia, '/api/suporte/avisar', { metodo: 'POST', corpo: { conversaId } });
await resendFalha(false);
const [voltou] = await sql(`SELECT avisado_em < now() - interval '50 minutes' AS antigo FROM suporte_conversas WHERE id = $1`, [conversaId]);
ok('e-mail recusado não conta como aviso', semEmail.status === 200 && semEmail.dados?.avisado === false && voltou.antigo === true && (await emails()).length === 0, JSON.stringify([semEmail.dados, voltou]));
const juntos = await Promise.all([1, 2, 3, 4].map(() => api(bia, '/api/suporte/avisar', { metodo: 'POST', corpo: { conversaId } })));
ok('quatro chamadas ao mesmo tempo mandam um e-mail só', juntos.filter((r) => r.dados?.avisado).length === 1 && (await emails()).length === 1, JSON.stringify(juntos.map((r) => r.dados)));

const lista = await ler(gabriel, '/suporte/conversas');
const naLista = lista.find((c) => c.id === conversaId);
ok('o dono vê a conversa na lista, com o nome da clínica e o que falta ler', naLista?.clinicas?.nome === 'Mais Sorriso' && naLista.ultima_da_clinica_em > naLista.ortus_leu_ate, JSON.stringify(naLista));
const lida = await ler(gabriel, mensagens);
ok('o dono lê a conversa de suporte', lida.length >= 2 && lida.at(-1).texto === 'e2e: mais uma', JSON.stringify(lida.at(-1)));
ok('marcar como lida vale para o lado de quem marcou', !(await gabriel.c.post(`/suporte/conversas/${conversaId}/lida`)).error
  && (await sql(`SELECT ortus_leu_ate >= ultima_da_clinica_em AS leu FROM suporte_conversas WHERE id = $1`, [conversaId]))[0].leu === true);
const resposta = await gabriel.c.post(mensagens, { texto: 'e2e: olá, aqui é a Ortus', lado: 'clinica', autor_nome: 'Outra pessoa' });
ok('resposta do dono sai como Ortus, diga o navegador o que disser', resposta.data?.lado === 'ortus' && resposta.data.autor_nome === 'Gabriel Dono', JSON.stringify(resposta.error || resposta.data));
const leitura = await ler(bia, `/suporte/leitura?clinica=${cA}`);
ok('a clínica fica sabendo que há resposta', leitura.ultima_da_ortus_em > leitura.clinica_leu_ate, JSON.stringify(leitura));
await bia.c.post(`/suporte/conversas/${conversaId}/lida`);
const depoisDeLer = await ler(bia, `/suporte/leitura?clinica=${cA}`);
ok('e deixa de avisar depois de lida', depoisDeLer.clinica_leu_ate >= depoisDeLer.ultima_da_ortus_em, JSON.stringify(depoisDeLer));
await sql(`DELETE FROM suporte_presenca`);
ok('a clínica não bate presença no lugar da Ortus', (await bia.c.post('/suporte/presenca')).error?.code === '42501');
const presenca = await gabriel.c.post('/suporte/presenca');
ok('o painel da Ortus registra presença', !presenca.error, presenca.error?.message);
await limparEmails();
const convB = (await caio.c.post('/suporte/abrir', { clinica_id: cB })).data.id;
await caio.c.post(`/suporte/conversas/${convB}/mensagens`, { texto: 'e2e: dúvida da Bem Estar' });
const comGente = await api(caio, '/api/suporte/avisar', { metodo: 'POST', corpo: { conversaId: convB } });
ok('com alguém da Ortus olhando, não sai e-mail', comGente.dados?.olhando === true && (await emails()).length === 0, JSON.stringify(comGente.dados));
ok('outra clínica não lê nem escreve na conversa de suporte alheia', (await ler(dani, mensagens)).length === 0 && !(await ler(dani, '/suporte/conversas')).some((c) => c.id === conversaId)
  && Boolean((await dani.c.post(mensagens, { texto: 'e2e: de fora' })).error));

// Limpeza (o seed volta igual ao reiniciar).
await sql(`DELETE FROM suporte_presenca`);
await sql(`DELETE FROM suporte_mensagens WHERE texto LIKE 'e2e:%'`);
await sql(`DELETE FROM conversa_mensagens WHERE texto LIKE 'e2e:%'`);
await sql(`DELETE FROM conversa_canais WHERE nome LIKE 'e2e%'`);
fim();
