// Assinatura de ponta a ponta: página pública → provedor → webhook → conta → uso → atraso → modo de consulta → pagamento.
// Roda contra a API e o Postgres do ambiente local, com a Resend e o Mercado Pago falsos.
import crypto from 'node:crypto';
import { APP, SEGREDO_CRON, TESTE, api, emails, entrar, env, fim, limparEmails, novoCliente, ok, resendFalha, secao, sql } from './util.mjs';

const PROVEDOR = `${env.URL_DO_TESTE}/provedor`;
const marca = crypto.randomBytes(3).toString('hex');
const provedor = async (caminho, corpo) => {
  const r = await fetch(`${PROVEDOR}/_teste/${caminho}`, {
    method: corpo === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  return r.json();
};
const pedidoDoBanco = async (id) => (await sql(`SELECT * FROM assinatura_pedidos WHERE id = $1`, [id]))[0];
const situacao = async (id) => (await api(null, `/api/public/assinatura/pedido?id=${id}`)).dados;
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const referencia = (pedido) => `pedido_${String(pedido).replace(/-/g, '')}`;
const rotina = (cab = { authorization: `Bearer ${SEGREDO_CRON}` }) => api(null, '/api/assinaturas/processar', { cabecalhos: cab });
/** A situação da assinatura, como a faixa e a tela Assinatura leem. */
const assinatura = async (quem, clinica, detalhe = false) => (await api(quem, `/api/assinatura/clinicas/${clinica}${detalhe ? '?detalhe=1' : ''}`)).dados;

await fetch(`${PROVEDOR}/_teste/estado`, { method: 'DELETE' });
// O aviso de pagamento vai para onde esta bateria está falando: o site ou a API sozinha.
await provedor('config', { avisarEm: APP });
await limparEmails();
await resendFalha(false);
// Os testes vêm todos do mesmo endereço: zera os limites por hora das rotas públicas.
await sql(`DELETE FROM limites_publicos`);

// ---------------------------------------------------------------------------
secao('Limite das rotas públicas');
const [lim] = await sql(`SELECT public.limite_publico_consumir('teste:e2e', 2, 60) AS a, public.limite_publico_consumir('teste:e2e', 2, 60) AS b, public.limite_publico_consumir('teste:e2e', 2, 60) AS c`);
ok('limite conta e barra na tentativa seguinte (2 passam, a 3ª não)', lim.a === true && lim.b === true && lim.c === false, JSON.stringify(lim));
await sql(`DELETE FROM limites_publicos WHERE chave = 'teste:e2e'`);
const deOutroSite = await fetch(`${APP}/api/public/assinatura/checkout`, {
  method: 'POST',
  headers: { 'content-type': 'text/plain' },
  body: JSON.stringify({ plano: 'basico' }),
});
ok('compra com corpo que não é JSON (formulário de outro site): recusada', deOutroSite.status === 415, String(deOutroSite.status));
const outraOrigem = await fetch(`${APP}/api/public/assinatura/checkout`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: 'https://golpe.example' },
  body: JSON.stringify({ plano: 'basico' }),
});
ok('compra pedida por outra origem: recusada', outraOrigem.status === 403, String(outraOrigem.status));

// ---------------------------------------------------------------------------
secao('Vitrine');
const vitrine = await api(null, '/api/public/assinatura/planos');
const codigos = (vitrine.dados?.planos || []).map((p) => `${p.codigo}:${p.valor_centavos}`).join(',');
ok('página pública recebe os planos do servidor e a assinatura está disponível',
  vitrine.dados?.disponivel === true && codigos === 'basico:9700,profissional:19700,clinica:29700', JSON.stringify(vitrine.dados));

// ---------------------------------------------------------------------------
secao('Compra');
const emailNovo = `dona.${marca}@clinica-nova.test`;
const dados = { plano: 'profissional', clinica: `Clínica Sorriso Novo ${marca}`, responsavel: 'Helena Duarte', email: emailNovo, telefone: '(11) 98888-7777', aceite: true };
const semAceite = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, aceite: false } });
ok('sem aceitar os termos: recusado, apontando o campo', semAceite.status === 400 && semAceite.dados?.campo === 'aceite', JSON.stringify(semAceite.dados));
const planoFalso = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, plano: 'enterprise' } });
ok('plano fora da vitrine: recusado', planoFalso.status === 400 && planoFalso.dados?.campo === 'plano', JSON.stringify(planoFalso.dados));
const contaQueExiste = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, email: 'ana.admin@maissorriso.test' } });
ok('e-mail que já tem conta: recusado, sem criar cobrança', contaQueExiste.status === 409, JSON.stringify(contaQueExiste.dados));

const compra = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, valor: 1, valor_centavos: 1 } });
const pedidoId = compra.dados?.pedido;
ok('compra aberta: a resposta leva à página do provedor', compra.status === 200 && pedidoId && /\/provedor\/pagar\?pref=/.test(compra.dados?.url || ''), JSON.stringify(compra.dados));
let ped = await pedidoDoBanco(pedidoId);
ok('valor vem do catálogo, não do navegador (mandou 1 centavo)', ped?.valor_centavos === 19700 && ped?.plano === 'profissional', JSON.stringify(ped?.valor_centavos));
const prefs = (await provedor('estado')).preferencias;
ok('cobrança criada no provedor com o valor certo e referência do pedido',
  prefs.length === 1 && prefs[0].items[0].unit_price === 197 && prefs[0].external_reference === `pedido_${pedidoId.replace(/-/g, '')}`, JSON.stringify(prefs[0]?.items));
ok('cobrança aceita só Pix e cartão (boleto fora)', JSON.stringify(prefs[0]?.payment_methods || {}).includes('ticket'));
// Alguém que só sabe o e-mail tenta tomar a compra: outro nome, outro telefone, outro plano.
const intrusa = await api(null, '/api/public/assinatura/checkout', {
  metodo: 'POST',
  corpo: { ...dados, plano: 'basico', clinica: 'Ligue (11) 90000-0000 para ativar', telefone: '(11) 90000-0000' },
});
const pedidoIntruso = intrusa.dados?.pedido;
const original = await pedidoDoBanco(pedidoId);
ok('mesmo e-mail de novo: nasce outra compra, sem devolver o identificador da primeira',
  intrusa.status === 200 && pedidoIntruso && pedidoIntruso !== pedidoId, JSON.stringify(intrusa.dados));
ok('a primeira compra não muda nem é cancelada (nome, telefone, plano, situação)',
  original?.status === 'aguardando_pagamento' && original?.clinica_nome === dados.clinica && original?.telefone === '11988887777' && original?.plano === 'profissional',
  JSON.stringify({ status: original?.status, clinica: original?.clinica_nome, telefone: original?.telefone, plano: original?.plano }));
ok('ninguém de fora lê a compra sem o identificador', (await api(null, `/api/public/assinatura/pedido?id=${crypto.randomUUID()}`)).status === 404);
let sit = await situacao(pedidoId);
ok('página de retorno: aguardando pagamento, e-mail mascarado', sit?.status === 'aguardando_pagamento' && sit?.email === `d***@clinica-nova.test`, JSON.stringify(sit));

// ---------------------------------------------------------------------------
secao('Pagamento recusado e aviso forjado');
const recusa = await provedor('pagar', { referencia: `pedido_${pedidoId.replace(/-/g, '')}`, status: 'rejected', status_detail: 'cc_rejected_insufficient_amount', tipo: 'cartao' });
ok('o provedor avisou o Ortus e o aviso foi aceito', recusa.aviso?.status === 200, JSON.stringify(recusa.aviso));
sit = await situacao(pedidoId);
ok('recusa aparece na página de retorno, sem conta criada', sit?.status === 'aguardando_pagamento' && sit?.pagamento_status === 'recusado' && sit?.conta_criada === false, JSON.stringify(sit));
const semAssinatura = await api(null, '/api/pagamentos/webhook?data.id=1&type=payment', { metodo: 'POST', corpo: { type: 'payment', data: { id: '1' } } });
ok('aviso sem assinatura: 401', semAssinatura.status === 401);
const aprovadoFalso = await provedor('pagar', { referencia: `pedido_${pedidoId.replace(/-/g, '')}`, status: 'approved', assinatura: 'errada', tipo: 'pix' });
ok('aviso com assinatura errada: 401 e nada muda', aprovadoFalso.aviso?.status === 401 && (await pedidoDoBanco(pedidoId)).status === 'aguardando_pagamento', JSON.stringify(aprovadoFalso.aviso));
// O pagamento "aprovado" acima existe no provedor; só o aviso era falso. Para o teste seguir limpo, ele vira recusado.
await provedor('mudar', { id: aprovadoFalso.pagamento.id, status: 'rejected', avisar: false });
const naAnalise = await provedor('pagar', { referencia: `pedido_${pedidoId.replace(/-/g, '')}`, status: 'in_process', tipo: 'cartao' });
sit = await situacao(pedidoId);
ok('cartão em análise: a página de retorno diz isso e não oferece pagar de novo', sit?.em_analise === true && sit?.link_pagamento === null && sit?.status === 'aguardando_pagamento', JSON.stringify(sit));
await provedor('mudar', { id: naAnalise.pagamento.id, status: 'rejected', status_detail: 'cc_rejected_high_risk' });
sit = await situacao(pedidoId);
ok('a análise terminou em recusa: volta a dar para pagar', sit?.em_analise === false && Boolean(sit?.link_pagamento), JSON.stringify(sit));

// ---------------------------------------------------------------------------
secao('Pagamento aprovado → conta nasce sozinha');
await limparEmails();
const pago = await provedor('pagar', { referencia: `pedido_${pedidoId.replace(/-/g, '')}`, status: 'approved', tipo: 'pix' });
ok('aviso de aprovação aceito', pago.aviso?.status === 200, JSON.stringify(pago.aviso));
ped = await pedidoDoBanco(pedidoId);
ok('compra provisionada', ped?.status === 'provisionado' && ped?.rede_id && ped?.clinica_id && ped?.user_id, JSON.stringify({ status: ped?.status, erro: ped?.provisionamento_erro }));
const [nasceu] = await sql(
  `SELECT r.cobranca_automatica, r.assinatura_status, r.valor_mensal_centavos, r.plano, c.nome AS clinica, c.is_matriz, p.nivel_acesso, p.precisa_trocar_senha, pc.convidado,
          (SELECT count(*)::int FROM faturas f WHERE f.rede_id = r.id) AS faturas,
          (SELECT f.status FROM faturas f WHERE f.rede_id = r.id LIMIT 1) AS fatura_status,
          (SELECT f.origem FROM faturas f WHERE f.rede_id = r.id LIMIT 1) AS fatura_origem
     FROM redes r JOIN clinicas c ON c.rede_id = r.id
     JOIN profissionais_clinicas pc ON pc.clinica_id = c.id JOIN profissionais p ON p.id = pc.profissional_id
    WHERE r.id = $1 AND p.user_id = $2`, [ped?.rede_id, ped?.user_id]);
ok('rede com cobrança automática, clínica matriz, administrador, vínculo próprio e 1ª fatura paga',
  nasceu?.cobranca_automatica === true && nasceu?.assinatura_status === 'ativa' && nasceu?.valor_mensal_centavos === 19700 && nasceu?.plano === 'profissional'
    && nasceu?.is_matriz === true && nasceu?.nivel_acesso === 'admin' && nasceu?.precisa_trocar_senha === true && nasceu?.convidado === false
    && nasceu?.faturas === 1 && nasceu?.fatura_status === 'paga' && nasceu?.fatura_origem === 'checkout', JSON.stringify(nasceu));
let caixa = await emails();
const boasVindas = caixa.find((e) => e.to?.[0] === emailNovo && /Pagamento confirmado/.test(e.subject || ''));
const linkAcesso = (boasVindas?.text || '').match(/\/acesso\?token=([^&\s]+)&pedido=([0-9a-f-]{36})/);
ok('e-mail "pagamento confirmado" saiu pela Resend com o link de criação de senha', boasVindas?.text.includes(`${env.NEXT_PUBLIC_APP_URL}/acesso?token=`) && linkAcesso?.[2] === pedidoId, JSON.stringify(caixa.map((e) => [e.to, e.subject])));
ok('o e-mail não leva senha nenhuma', boasVindas && !/senha tempor|^\s*senha\s*:/im.test(boasVindas.text || ''), boasVindas?.text);
sit = await situacao(pedidoId);
ok('página de retorno: conta criada e e-mail enviado', sit?.status === 'provisionado' && sit?.conta_criada === true && sit?.email_acesso === 'enviado', JSON.stringify(sit));

// mesmo aviso de novo e outro aviso do mesmo pagamento: nada duplica
await provedor('avisar', { id: pago.pagamento.id });
await provedor('avisar', { id: pago.pagamento.id });
const [contagem] = await sql(
  `SELECT (SELECT count(*)::int FROM clinicas WHERE rede_id = $1) AS clinicas, (SELECT count(*)::int FROM faturas WHERE rede_id = $1) AS faturas,
          (SELECT count(*)::int FROM auth.users WHERE lower(email) = $2) AS contas, (SELECT count(*)::int FROM redes WHERE contato_email = $2) AS redes,
          (SELECT max(vezes)::int FROM pagamento_eventos WHERE pagamento_ref = $3) AS vezes`, [ped.rede_id, emailNovo, String(pago.pagamento.id)]);
ok('aviso repetido do provedor não cria segunda conta, clínica, rede nem fatura',
  contagem.clinicas === 1 && contagem.faturas === 1 && contagem.contas === 1 && contagem.redes === 1 && contagem.vezes === 3, JSON.stringify(contagem));
ok('e-mail de boas-vindas saiu uma vez só', (await emails()).filter((e) => e.to?.[0] === emailNovo).length === 1);
ok('pagou uma compra: as outras do mesmo e-mail se encerram', (await pedidoDoBanco(pedidoIntruso))?.status === 'cancelado', (await pedidoDoBanco(pedidoIntruso))?.status);
const pagouOutra = await provedor('pagar', { referencia: `pedido_${pedidoIntruso.replace(/-/g, '')}`, status: 'approved', tipo: 'pix' });
const [eventoOutra] = await sql(`SELECT resultado, motivo FROM pagamento_eventos WHERE pagamento_ref = $1`, [String(pagouOutra.pagamento.id)]);
const [contasDepois] = await sql(`SELECT count(*)::int AS n FROM auth.users WHERE lower(email) = $1`, [emailNovo]);
ok('a outra compra paga depois vai para conferência, sem segunda conta', eventoOutra?.resultado === 'revisar' && eventoOutra?.motivo === 'duplicado' && contasDepois.n === 1,
  JSON.stringify([eventoOutra, contasDepois]));
const sitIntrusa = await situacao(pedidoIntruso);
ok('a página dessa compra diz que o e-mail já tem assinatura e que o pagamento chegou (não diz que nada foi cobrado)',
  sitIntrusa?.status === 'cancelado' && sitIntrusa?.outra_compra_paga === true && sitIntrusa?.em_conferencia === true && sitIntrusa?.link_pagamento === null, JSON.stringify(sitIntrusa));

// Pagou outro valor (link antigo, por exemplo): não nasce conta, não se oferece pagar de novo e o dono fica sabendo.
await limparEmails();
const emailTorto = `torta.${marca}@clinica.test`;
const torta = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, email: emailTorto } });
await provedor('pagar', { referencia: `pedido_${torta.dados?.pedido?.replace(/-/g, '')}`, status: 'approved', valor: 10, tipo: 'pix' });
const sitTorta = await situacao(torta.dados?.pedido);
ok('pagamento de valor diferente: a página diz que está em conferência e não oferece pagar', sitTorta?.em_conferencia === true && sitTorta?.link_pagamento === null && sitTorta?.conta_criada === false, JSON.stringify(sitTorta));
const avisoTorta = (await emails()).filter((e) => /precisa de conferência/.test(e.text || ''));
ok('o dono recebe o aviso na hora, sem dado de quem comprou', avisoTorta.length === 1 && !JSON.stringify(avisoTorta).includes(marca) && /aba=assinaturas/.test(avisoTorta[0].text), JSON.stringify(avisoTorta.map((e) => [e.to, e.subject])));

// ---------------------------------------------------------------------------
secao('A conta de quem pagou: uma só, e inteira');
const donoDoPainel = await entrar('gabriel@ortus.test');
/** Compra nova pela página. Zera os limites por hora: a bateria inteira vem do mesmo endereço. */
const comprar = async (quem) => {
  await sql(`DELETE FROM limites_publicos`);
  const email = `${quem}.${marca}@clinica.test`;
  const resposta = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, email, clinica: `Clínica ${quem} ${marca}` } });
  return { email, id: resposta.dados?.pedido, resposta };
};
/** O que existe no nome de quem comprou: logins, redes, clínicas e faturas. */
const nasceram = async ({ email }) => Object.values((await sql(
  `SELECT (SELECT count(*)::int FROM auth.users WHERE lower(email) = $1) AS logins, (SELECT count(*)::int FROM redes WHERE contato_email = $1) AS redes,
          (SELECT count(*)::int FROM clinicas WHERE email = $1) AS clinicas,
          (SELECT count(*)::int FROM faturas f JOIN redes r ON r.id = f.rede_id WHERE r.contato_email = $1) AS faturas`, [email]))[0]).join();

const juntos = await comprar('juntos');
const pagoJuntos = await provedor('pagar', { referencia: referencia(juntos.id), status: 'approved', tipo: 'pix', avisar: false });
await limparEmails();
await Promise.all([
  provedor('avisar', { id: pagoJuntos.pagamento.id }), provedor('avisar', { id: pagoJuntos.pagamento.id }),
  situacao(juntos.id), situacao(juntos.id), rotina(),
]);
ok('dois avisos, a página de retorno e a rotina ao mesmo tempo: uma conta só, e um e-mail só',
  await nasceram(juntos) === '1,1,1,1' && (await pedidoDoBanco(juntos.id))?.status === 'provisionado' && (await emails()).filter((e) => e.to?.[0] === juntos.email).length === 1,
  JSON.stringify([await nasceram(juntos), (await emails()).map((e) => [e.to, e.subject])]));

// A primeira fatura é o último passo: quando ela falha, o login, a rede e a clínica já estavam gravados na transação.
const metade = await comprar('metade');
await sql(`CREATE FUNCTION public.teste_quebrar() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha de propósito do teste'; END $$`);
await sql(`CREATE TRIGGER teste_quebrar BEFORE INSERT ON faturas FOR EACH ROW WHEN (NEW.origem = 'checkout') EXECUTE FUNCTION public.teste_quebrar()`);
await provedor('pagar', { referencia: referencia(metade.id), status: 'approved', tipo: 'pix' });
await sql(`DROP TRIGGER teste_quebrar ON faturas`);
await sql(`DROP FUNCTION public.teste_quebrar()`);
const parou = await pedidoDoBanco(metade.id);
ok('falhou no último passo: não sobra login, rede nem clínica, e a compra continua paga',
  await nasceram(metade) === '0,0,0,0' && parou?.status === 'pago' && parou?.provisionamento_erro === 'falha_ao_criar_clinica', JSON.stringify([await nasceram(metade), parou?.status, parou?.provisionamento_erro]));
ok('o dono é avisado, e a página não oferece pagar de novo',
  (await emails()).some((e) => /a conta não foi criada/.test(e.text || '')) && (await situacao(metade.id))?.link_pagamento === null && (await situacao(metade.id))?.equipe_avisada === true);
const refazer = (pedido) => api(donoDoPainel, '/api/super-admin/assinaturas', { metodo: 'POST', corpo: { acao: 'reprocessar_pedido', pedido } });
const refeita = await refazer(metade.id);
ok('consertado o defeito, "Criar a conta de novo" cria a conta inteira', refeita.status === 200 && await nasceram(metade) === '1,1,1,1', JSON.stringify(refeita.dados));
ok('e pedir outra vez não cria outra', (await refazer(metade.id)).status === 409 && await nasceram(metade) === '1,1,1,1');

// O banco derruba a conexão na hora de confirmar. O COMMIT fica parado num gatilho para dar tempo de derrubar.
const queda = await comprar('queda');
await sql(`CREATE FUNCTION public.teste_demorar() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(10); RETURN NULL; END $$`);
await sql(`CREATE CONSTRAINT TRIGGER teste_demorar AFTER INSERT ON faturas DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.origem = 'checkout') EXECUTE FUNCTION public.teste_demorar()`);
const pagando = provedor('pagar', { referencia: referencia(queda.id), status: 'approved', tipo: 'pix' });
let derrubadas = [];
for (let i = 0; i < 80 && !derrubadas.length; i += 1) {
  await espera(50);
  derrubadas = await sql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'ortus-api' AND state = 'active' AND query = 'COMMIT'`);
}
await pagando;
await sql(`DROP TRIGGER teste_demorar ON faturas`);
await sql(`DROP FUNCTION public.teste_demorar()`);
ok('o banco caiu na hora de confirmar: nada fica pela metade, e a compra continua paga',
  derrubadas.length === 1 && await nasceram(queda) === '0,0,0,0' && (await pedidoDoBanco(queda.id))?.status === 'pago', JSON.stringify([derrubadas.length, await nasceram(queda)]));
await sql(`UPDATE assinatura_pedidos SET provisionando_em = now() - interval '4 minutes' WHERE id = $1`, [queda.id]);
await rotina();
ok('a passada seguinte da rotina cria a conta', await nasceram(queda) === '1,1,1,1' && (await pedidoDoBanco(queda.id))?.status === 'provisionado', await nasceram(queda));

// Provedor fora e banco que não grava: o aviso volta com erro, o provedor repete, e o pagamento não se perde.
const soluco = await comprar('soluco');
await provedor('config', { fora: true });
const semLeitura = await provedor('pagar', { referencia: referencia(soluco.id), status: 'approved', tipo: 'pix' });
await provedor('config', { fora: false });
/** Faz `fn` com o banco recusando gravar pagamento. */
const semGravar = async (fn) => {
  await sql(`ALTER FUNCTION public.pagamento_aplicar RENAME TO pagamento_aplicar_fora`);
  try { return await fn(); } finally { await sql(`ALTER FUNCTION public.pagamento_aplicar_fora RENAME TO pagamento_aplicar`); }
};
const [semGravacao, paginaSemGravar, passadaSemGravar] = await semGravar(async () => [
  await provedor('avisar', { id: semLeitura.pagamento.id }),
  await api(null, `/api/public/assinatura/pedido?id=${soluco.id}`),
  await rotina(),
]);
ok('não deu para ler o pagamento, ou o banco não gravou: o aviso responde com erro, e nada muda',
  semLeitura.aviso?.status === 503 && semGravacao.status === 500 && (await pedidoDoBanco(soluco.id))?.status === 'aguardando_pagamento', JSON.stringify([semLeitura.aviso, semGravacao]));
ok('a página de retorno não oferece pagar de novo, e a passada da rotina não conta como boa',
  paginaSemGravar.status === 500 && !paginaSemGravar.dados?.link_pagamento && passadaSemGravar.dados?.ok === false && passadaSemGravar.dados?.leituras_falhas > 0, JSON.stringify([paginaSemGravar.dados, passadaSemGravar.dados]));
ok('a pergunta seguinte não espera o intervalo: a conta nasce', (await situacao(soluco.id))?.conta_criada === true && await nasceram(soluco) === '1,1,1,1', await nasceram(soluco));
const repetido = await provedor('avisar', { id: semLeitura.pagamento.id });
ok('e o aviso que o provedor repete depois não muda nada', repetido.status === 200 && await nasceram(soluco) === '1,1,1,1', JSON.stringify([repetido, await nasceram(soluco)]));

// ---------------------------------------------------------------------------
secao('Segunda compra com o mesmo e-mail');
const quantasCompras = async ({ email }) => (await sql(`SELECT count(*)::int AS n FROM assinatura_pedidos WHERE email = $1`, [email]))[0].n;
const analise = await comprar('analise');
const refeitaAberta = await comprar('analise');
ok('a primeira está só aberta, sem pagamento: pode refazer', refeitaAberta.resposta.status === 200 && await quantasCompras(analise) === 2, JSON.stringify(refeitaAberta.resposta.dados));
const cartaoEmAnalise = await provedor('pagar', { referencia: referencia(analise.id), status: 'in_process', tipo: 'cartao' });
const comAnaliseAberta = await comprar('analise');
ok('com o cartão da primeira em análise: recusa, sem abrir cobrança, e diz para esperar a resposta por e-mail',
  comAnaliseAberta.resposta.status === 409 && comAnaliseAberta.resposta.dados?.campo === 'email' && /analisando/.test(comAnaliseAberta.resposta.dados?.error || '') && /por e-mail/.test(comAnaliseAberta.resposta.dados?.error || '')
    && await quantasCompras(analise) === 2, JSON.stringify(comAnaliseAberta.resposta.dados));
await provedor('config', { fora: true });
const semRespostaDoProvedor = await comprar('analise');
await provedor('config', { fora: false });
ok('com o provedor fora vale o que o banco sabe: continua recusando', semRespostaDoProvedor.resposta.status === 409 && await quantasCompras(analise) === 2, JSON.stringify(semRespostaDoProvedor.resposta.dados));
await provedor('mudar', { id: cartaoEmAnalise.pagamento.id, status: 'rejected', avisar: false });
const depoisDaRecusa = await comprar('analise');
ok('o cartão foi recusado e o aviso se perdeu: a compra pergunta ao provedor e segue', depoisDaRecusa.resposta.status === 200 && await quantasCompras(analise) === 3, JSON.stringify(depoisDaRecusa.resposta.dados));

const aprovada = await comprar('aprovada');
const cartaoAprovado = await provedor('pagar', { referencia: referencia(aprovada.id), status: 'in_process', tipo: 'cartao' });
await provedor('mudar', { id: cartaoAprovado.pagamento.id, status: 'approved', avisar: false });
const depoisDaAprovacao = await comprar('aprovada');
ok('foi aprovado e o aviso se perdeu: a conta nasce, e não se cobra de novo',
  depoisDaAprovacao.resposta.status === 409 && await nasceram(aprovada) === '1,1,1,1' && await quantasCompras(aprovada) === 1, JSON.stringify([depoisDaAprovacao.resposta.dados, await nasceram(aprovada)]));

const comConferencia = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, email: emailTorto } });
await sql(`UPDATE pagamento_eventos SET resolvido_em = now(), resolucao = 'devolvido' WHERE referencia = $1`, [referencia(torta.dados?.pedido)]);
const depoisDaDevolucao = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, email: emailTorto } });
ok('pagamento esperando o dono conferir também segura outra compra; conferido, ela volta a abrir',
  comConferencia.status === 409 && /conferência/.test(comConferencia.dados?.error || '') && depoisDaDevolucao.status === 200, JSON.stringify([comConferencia.dados, depoisDaDevolucao.dados]));

// ---------------------------------------------------------------------------
secao('Primeiro acesso, paciente e agenda — sem passo manual');
const novaDona = novoCliente();
const segredoDoLink = decodeURIComponent(linkAcesso?.[1] || '');
const verificado = await novaDona.entrarPeloLink(segredoDoLink);
ok('o link do e-mail entra na conta', !verificado.error && verificado.data?.user?.email === emailNovo, verificado.error?.message);
// Tocou no link e parou antes de criar a senha: a conta não pode ficar presa.
await sql(`UPDATE assinatura_pedidos SET email_acesso_tentado_em = now() - interval '3 minutes' WHERE id = $1`, [pedidoId]);
const antesDaSenha = await api(null, '/api/public/assinatura/reenviar-acesso', { metodo: 'POST', corpo: { pedido: pedidoId } });
ok('usou o link mas não criou a senha: ainda pode pedir outro link', antesDaSenha.status === 200 && antesDaSenha.dados?.enviado === true, JSON.stringify(antesDaSenha.dados));
const novaSenha = `Clinica#${marca}9`;
const trocou = await novaDona.trocarSenha(novaSenha);
ok('a pessoa escolhe a própria senha', !trocou.error, trocou.error?.message);
await novaDona.from('profissionais').update({ precisa_trocar_senha: false }).eq('user_id', ped.user_id);
const reuso = await novoCliente().entrarPeloLink(segredoDoLink);
ok('o mesmo link não entra uma segunda vez', Boolean(reuso.error));
const dona = await entrar(emailNovo, novaSenha);
ok('entra com e-mail e a senha nova', Boolean(dona.token));
const [clinicaNova] = await sql(`SELECT id FROM clinicas WHERE rede_id = $1`, [ped.rede_id]);
const paciente = await dona.c.from('pacientes').insert({ nome: 'Primeiro Paciente', telefone: '11977776666', clinica_id: clinicaNova.id }).select('id').single();
ok('cadastra o primeiro paciente', !paciente.error && paciente.data?.id, paciente.error?.message);
const amanha = new Date(Date.now() + 86_400_000).toISOString();
const agenda = await dona.c.from('agendamentos').insert({ paciente_id: paciente.data?.id, clinica_id: clinicaNova.id, data_hora: amanha, procedimento: 'Avaliação', status: 'agendado' }).select('id').single();
ok('agenda a primeira consulta', !agenda.error && agenda.data?.id, agenda.error?.message);
const deFora = await api(null, '/api/public/assinatura/reenviar-acesso', { metodo: 'POST', corpo: { pedido: pedidoId } });
ok('depois do primeiro acesso não se pede link novo (o caminho é a senha)', deFora.status === 409 && deFora.dados?.ja_acessou === true, JSON.stringify(deFora.dados));
const sitDona = await assinatura(dona, clinicaNova.id, true);
ok('Assinatura mostra plano, valor, próxima cobrança e a fatura paga',
  sitDona?.estado === 'ativa' && sitDona?.admin === true && sitDona?.valor_centavos === 19700 && sitDona?.proxima_cobranca && sitDona?.faturas?.length === 1,
  JSON.stringify(sitDona));

// ---------------------------------------------------------------------------
secao('Limite do plano (Profissional: até 3 profissionais, 1 unidade)');
const cadastrar = (n) => api(dona, '/api/admin/criar-usuario', {
  metodo: 'POST',
  corpo: { nome: `Equipe ${n} ${marca}`, email: `equipe${n}.${marca}@clinica-nova.test`, cargo: 'Dentista', clinicas: [clinicaNova.id] },
});
const c1 = await cadastrar(1);
const c2 = await cadastrar(2);
ok('a dona cadastra mais duas pessoas (3 de 3)', c1.status === 200 && c2.status === 200, JSON.stringify([c1.status, c1.dados, c2.status, c2.dados]));
const c3 = await cadastrar(3);
const [loginDaQuarta] = await sql(`SELECT count(*)::int AS n FROM auth.users WHERE email = $1`, [`equipe3.${marca}@clinica-nova.test`]);
ok('a quarta é recusada com a frase do plano, sem criar login', c3.status === 409 && /plano Profissional permite até 3 profissionais/.test(c3.dados?.error || '') && loginDaQuarta.n === 0,
  JSON.stringify([c3.status, c3.dados, loginDaQuarta]));
const usoDona = await api(dona, `/api/assinatura/clinicas/${clinicaNova.id}/uso`);
ok('a tela Assinatura recebe o uso do plano (3 de 3, 1 de 1 unidade)',
  usoDona.dados?.profissionais === 3 && usoDona.dados?.limite_profissionais === 3 && usoDona.dados?.unidades === 1 && usoDona.dados?.limite_unidades === 1, JSON.stringify(usoDona.dados));
const segundaUnidade = await dona.c.from('clinicas').insert({ nome: `Filial ${marca}`, rede_id: ped.rede_id }).select('id');
ok('segunda unidade no plano Profissional: recusada com a frase do plano', /plano Profissional permite 1 unidade/.test(segundaUnidade.error?.message || ''), JSON.stringify(segundaUnidade.error || segundaUnidade.data));

// ---------------------------------------------------------------------------
secao('Mensalidade: fatura do mês, atraso, modo de consulta e pagamento');
const semSegredo = await rotina({});
ok('rotina das assinaturas sem o segredo: 401', semSegredo.status === 401);
// "Avança o calendário": gera a competência seguinte como se faltassem 5 dias para o vencimento.
const [geracao] = await sql(`SELECT public.assinatura_gerar_competencias((current_date + interval '1 month')::date - 5, $1) AS r`, [ped.rede_id]);
const faturaId = geracao.r?.criadas?.[0]?.fatura_id;
ok('a fatura do mês seguinte nasce 5 dias antes do vencimento', Number.isInteger(faturaId), JSON.stringify(geracao.r));
const [repete] = await sql(`SELECT public.assinatura_gerar_competencias((current_date + interval '1 month')::date - 2, $1) AS r`, [ped.rede_id]);
ok('rodar de novo não cobra a mesma competência duas vezes', (repete.r?.criadas || []).length === 0);
await limparEmails();
// A fatura passa 9 dias do vencimento (e a régua, que começou na compra, "já valia" havia um mês).
await sql(`UPDATE faturas SET vencimento = current_date - 9 WHERE id = $1`, [faturaId]);
await sql(`UPDATE redes SET regua_desde = current_date - 30 WHERE id = $1`, [ped.rede_id]);
const rodou = await rotina();
ok('rotina com o segredo roda e só devolve contagens', rodou.status === 200 && rodou.dados?.ok === true && !JSON.stringify(rodou.dados).includes(emailNovo), JSON.stringify(rodou.dados));
const bloq = await assinatura(dona, clinicaNova.id);
ok('9 dias de atraso: modo de consulta', bloq?.estado === 'bloqueada' && bloq?.pode_gravar === false, JSON.stringify(bloq));
caixa = await emails();
ok('avisos de cobrança saíram por e-mail para a dona', caixa.some((e) => e.to?.includes(emailNovo) && /modo de consulta/i.test(e.subject || '')), JSON.stringify(caixa.map((e) => [e.to, e.subject])));
const bloqueado = await dona.c.from('pacientes').insert({ nome: 'Paciente bloqueado', telefone: '11900000000', clinica_id: clinicaNova.id });
ok('em modo de consulta não grava, com mensagem clara', /Assinatura suspensa/.test(bloqueado.error?.message || ''), JSON.stringify(bloqueado.error));
const lembreteBloqueado = await api(null, `/api/lembretes/processar?clinica_id=${clinicaNova.id}`, { cabecalhos: { authorization: `Bearer ${SEGREDO_CRON}` } });
ok('clínica em modo de consulta não entra na fila de lembretes',
  lembreteBloqueado.dados?.clinicas_em_modo_consulta === 1 && lembreteBloqueado.dados?.agendamentos_amanha === 0, JSON.stringify(lembreteBloqueado.dados));
const leitura = await dona.c.from('pacientes').select('id').eq('clinica_id', clinicaNova.id);
const agendaLida = await dona.c.from('agendamentos').select('id').eq('clinica_id', clinicaNova.id);
ok('prontuário e agenda continuam legíveis e nada foi apagado', leitura.data?.length === 1 && agendaLida.data?.length === 1, JSON.stringify([leitura.data?.length, agendaLida.data?.length]));
const ana = await entrar('ana.admin@maissorriso.test');
const alheia = await api(ana, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: faturaId } });
ok('administrador de outra rede não abre pagamento da fatura alheia', alheia.status === 404, JSON.stringify(alheia.dados));
const abrir = await api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: faturaId } });
ok('a dona abre o pagamento da mensalidade', abrir.status === 200 && /\/provedor\/pagar\?pref=/.test(abrir.dados?.url || ''), JSON.stringify(abrir.dados));
const abrirDeNovo = await api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: faturaId } });
ok('pedir de novo devolve a mesma cobrança', abrirDeNovo.dados?.url === abrir.dados?.url);
await provedor('config', { fora: true });
const semProvedor = await api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: faturaId } });
await provedor('config', { fora: false });
ok('com o provedor fora do ar, não entrega o link antigo sem conferir se já foi pago', semProvedor.status === 502 && !semProvedor.dados?.url, JSON.stringify(semProvedor.dados));
const prefFatura = (await provedor('estado')).preferencias.find((p) => p.external_reference === `fatura_${faturaId}`);
ok('cobrança da mensalidade com o valor da fatura', prefFatura?.items?.[0]?.unit_price === 197, JSON.stringify(prefFatura?.items));
const emAnalise = await provedor('pagar', { pref: prefFatura?.id, status: 'in_process', tipo: 'cartao' });
const comAnalise = await api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: faturaId } });
ok('cartão em análise: pede para esperar em vez de cobrar de novo', comAnalise.status === 409 && /analisando/.test(comAnalise.dados?.error || ''), JSON.stringify(comAnalise.dados));
const naEspera = await assinatura(dona, clinicaNova.id);
ok('e, enquanto não dá para pagar de outro jeito, a clínica volta a gravar', naEspera?.pode_gravar === true, JSON.stringify(naEspera));
// Prazo no fim e e-mail de atraso na fila: a passada renova um e segura o outro.
await sql(`UPDATE redes SET bloqueio_suspenso_ate = current_date WHERE id = $1`, [ped.rede_id]);
await sql(`UPDATE assinatura_avisos SET enviado_em = NULL, tentativas = 0, erro = NULL WHERE rede_id = $1 AND fatura_id = $2 AND tipo IN ('fatura_gerada', 'fatura_atrasada')`, [ped.rede_id, faturaId]);
await sql(`INSERT INTO assinatura_avisos (rede_id, fatura_id, tipo) VALUES ($1, $2, 'fatura_atrasada') ON CONFLICT DO NOTHING`, [ped.rede_id, faturaId]);
await limparEmails();
await rotina();
const [prazoRenovado] = await sql(`SELECT bloqueio_suspenso_ate > current_date + 3 AS ok FROM redes WHERE id = $1`, [ped.rede_id]);
ok('a rotina renova o prazo enquanto a análise dura', prazoRenovado?.ok === true);
ok('e não manda e-mail de fatura em atraso de quem já pagou', !(await emails()).some((e) => e.to?.includes(emailNovo)), JSON.stringify((await emails()).map((e) => [e.to, e.subject])));
await provedor('mudar', { id: emAnalise.pagamento?.id, status: 'rejected', status_detail: 'cc_rejected_high_risk' });
// Cartão recusado e o prazo acabou: a clínica está em modo de consulta quando paga.
await sql(`UPDATE redes SET bloqueio_suspenso_ate = NULL WHERE id = $1`, [ped.rede_id]);
await sql(`SELECT public.assinatura_recalcular($1)`, [ped.rede_id]);
await limparEmails();
const mensalidade = await provedor('pagar', { pref: prefFatura?.id, status: 'approved', tipo: 'cartao' });
ok('pagamento da mensalidade avisado e aceito', mensalidade.aviso?.status === 200, JSON.stringify(mensalidade.aviso));
const reaberta = await assinatura(dona, clinicaNova.id, true);
ok('pagou: a clínica sai do modo de consulta', reaberta?.estado === 'ativa' && reaberta?.pode_gravar === true, JSON.stringify(reaberta?.estado));
const voltou = await dona.c.from('pacientes').insert({ nome: 'Paciente depois do pagamento', telefone: '11911112222', clinica_id: clinicaNova.id });
ok('volta a gravar', !voltou.error, voltou.error?.message);
const lembreteLiberado = await api(null, `/api/lembretes/processar?clinica_id=${clinicaNova.id}`, { cabecalhos: { authorization: `Bearer ${SEGREDO_CRON}` } });
ok('pagou: a consulta de amanhã volta para a fila de lembretes',
  lembreteLiberado.dados?.clinicas_em_modo_consulta === 0 && lembreteLiberado.dados?.agendamentos_amanha === 1, JSON.stringify(lembreteLiberado.dados));
ok('e-mail de liberação saiu', (await emails()).some((e) => e.to?.includes(emailNovo) && /liberado/i.test(e.subject || '')));
const dobro = await provedor('pagar', { pref: prefFatura?.id, status: 'approved', tipo: 'pix' });
const [fat] = await sql(`SELECT status, pagamento_ref FROM faturas WHERE id = $1`, [faturaId]);
const [revisar] = await sql(`SELECT resultado, motivo FROM pagamento_eventos WHERE pagamento_ref = $1`, [String(dobro.pagamento.id)]);
ok('segundo pagamento da mesma fatura não quita de novo e fica para conferência',
  fat?.pagamento_ref === String(mensalidade.pagamento.id) && revisar?.resultado === 'revisar' && revisar?.motivo === 'duplicado', JSON.stringify([fat, revisar]));
const avisoDobro = (await emails()).filter((e) => new RegExp(`Pagamento nº ${dobro.pagamento.id}`).test(e.text || ''));
ok('e o dono recebe o aviso para devolver o valor', avisoDobro.length === 1 && !JSON.stringify(avisoDobro).includes(emailNovo), JSON.stringify(avisoDobro.map((e) => [e.to, e.subject])));
const conferir = await api(dona, '/api/assinatura/conferir', { metodo: 'POST', corpo: { fatura_id: faturaId } });
ok('conferir na volta do provedor responde sem erro', conferir.status === 200, JSON.stringify(conferir.dados));

secao('Mensalidade paga com valor diferente');
const [torta2] = await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, date_trunc('month', current_date + interval '6 months')::date, current_date - 9, 19700) RETURNING id`, [ped.rede_id]);
const abrirTorta = await api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: Number(torta2.id) } });
const prefTorta = (await provedor('estado')).preferencias.find((p) => p.external_reference === `fatura_${torta2.id}`);
await provedor('pagar', { pref: prefTorta?.id, status: 'approved', valor: 97, tipo: 'pix' });
const pagarDeNovo = await api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: Number(torta2.id) } });
ok('pagou outro valor: a tela pede para não pagar de novo', abrirTorta.status === 200 && pagarDeNovo.status === 409 && /não pague de novo/i.test(pagarDeNovo.dados?.error || ''), JSON.stringify(pagarDeNovo.dados));
await rotina();
const comPrazo = await assinatura(dona, clinicaNova.id);
ok('quem pagou e espera a conferência não fica em modo de consulta', comPrazo?.pode_gravar === true, JSON.stringify(comPrazo));
// O dono conferiu, e a fatura continua em aberto: a rotina relê o mesmo pagamento todo dia, e ele não dá mais prazo.
await sql(`UPDATE pagamento_eventos SET resolvido_em = now(), resolucao = 'a clínica paga a diferença' WHERE fatura_id = $1`, [torta2.id]);
await sql(`UPDATE redes SET bloqueio_suspenso_ate = current_date WHERE id = $1`, [ped.rede_id]);
await sql(`UPDATE faturas SET conciliado_em = NULL WHERE id = $1`, [torta2.id]);
await rotina();
const [semMaisPrazo] = await sql(`SELECT bloqueio_suspenso_ate = current_date AS ok FROM redes WHERE id = $1`, [ped.rede_id]);
ok('conferido pelo dono, o mesmo pagamento não renova mais o prazo', semMaisPrazo?.ok === true);
await sql(`DELETE FROM faturas WHERE id = $1`, [torta2.id]);
await sql(`UPDATE redes SET bloqueio_suspenso_ate = NULL WHERE id = $1`, [ped.rede_id]);

secao('Fatura que muda enquanto a pessoa abre o pagamento');
const [movel] = await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, date_trunc('month', current_date + interval '9 months')::date, current_date + 5, 19700) RETURNING id`, [ped.rede_id]);
const pagarMovel = () => api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: Number(movel.id) } });
await provedor('config', { demora: 1500 });
const abrindo = pagarMovel();
await espera(600);
await sql(`UPDATE faturas SET valor_centavos = 9900 WHERE id = $1`, [movel.id]);
const noMeio = await abrindo;
await provedor('config', { demora: 0 });
const [semLink] = await sql(`SELECT link_pagamento FROM faturas WHERE id = $1`, [movel.id]);
ok('o dono corrigiu o valor no meio: ninguém recebe o link do valor antigo', noMeio.status === 409 && !noMeio.dados?.url && semLink?.link_pagamento === null, JSON.stringify([noMeio.status, noMeio.dados, semLink]));
const cliques = await Promise.all([pagarMovel(), pagarMovel()]);
const cobrancasDaMovel = (await provedor('estado')).preferencias.filter((p) => p.external_reference === `fatura_${movel.id}`);
ok('dois cliques ao mesmo tempo levam à mesma cobrança, já com o valor novo',
  cliques.every((c) => c.status === 200) && cliques[0].dados?.url === cliques[1].dados?.url && cobrancasDaMovel.length === 2 && cobrancasDaMovel[1].items[0].unit_price === 99, JSON.stringify([cliques.map((c) => c.dados), cobrancasDaMovel.map((p) => p.items[0].unit_price)]));
const pagarJunto = (tipo) => provedor('pagar', { pref: cobrancasDaMovel[1]?.id, status: 'approved', tipo });
await Promise.all([pagarJunto('pix'), pagarJunto('cartao')]);
const doisPagos = (await sql(`SELECT resultado, motivo FROM pagamento_eventos WHERE fatura_id = $1 ORDER BY resultado`, [movel.id])).map((e) => `${e.resultado}:${e.motivo}`).join();
ok('dois pagamentos da mesma fatura no mesmo instante: um quita, o outro vai para conferência', doisPagos === 'aplicado:null,revisar:duplicado', doisPagos);
await sql(`DELETE FROM pagamento_eventos WHERE fatura_id = $1`, [movel.id]);
await sql(`DELETE FROM faturas WHERE id = $1`, [movel.id]);

secao('Pagamento que o banco não gravou, e link que ele não guardou');
const [esquecida] = await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, date_trunc('month', current_date + interval '10 months')::date, current_date + 5, 19700) RETURNING id`, [ped.rede_id]);
const pagarEsquecida = () => api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: Number(esquecida.id) } });
await sql(`CREATE FUNCTION public.teste_sem_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'o banco está reiniciando' USING ERRCODE = '57P01'; END $$`);
for (const tabela of ['faturas', 'assinatura_pedidos']) await sql(`CREATE TRIGGER teste_sem_link BEFORE UPDATE OF link_pagamento ON ${tabela} FOR EACH ROW EXECUTE FUNCTION public.teste_sem_link()`);
const faturaSemLink = await pagarEsquecida();
await sql(`DELETE FROM limites_publicos`);
const compraSemLink = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, email: `semlink.${marca}@clinica.test` } });
for (const tabela of ['faturas', 'assinatura_pedidos']) await sql(`DROP TRIGGER teste_sem_link ON ${tabela}`);
await sql(`DROP FUNCTION public.teste_sem_link()`);
ok('link que o banco não guardou não é entregue a ninguém, nem na fatura nem na compra',
  faturaSemLink.status >= 500 && !faturaSemLink.dados?.url && compraSemLink.status === 500 && !compraSemLink.dados?.url, JSON.stringify([faturaSemLink, compraSemLink].map((r) => [r.status, r.dados])));
const linkDaEsquecida = await pagarEsquecida();
const prefEsquecida = (await provedor('estado')).preferencias.filter((p) => p.external_reference === `fatura_${esquecida.id}`);
ok('tentar de novo leva à mesma cobrança', linkDaEsquecida.status === 200 && prefEsquecida.length === 1, JSON.stringify([linkDaEsquecida.dados, prefEsquecida.length]));
// A clínica pagou, o aviso se perdeu, e o banco falha justamente quando ela clica em Pagar de novo.
await provedor('pagar', { pref: prefEsquecida[0]?.id, status: 'approved', tipo: 'pix', avisar: false });
const [cliqueSemGravar, painelSemGravar] = await semGravar(async () => [
  await pagarEsquecida(), await api(donoDoPainel, '/api/super-admin/assinaturas', { metodo: 'POST', corpo: { acao: 'conferir_fatura', fatura: Number(esquecida.id) } }),
]);
ok('o provedor tem o pagamento e o banco não gravou: não entrega o link, e o painel não diz que não há pagamento',
  cliqueSemGravar.status >= 500 && !cliqueSemGravar.dados?.url && painelSemGravar.status >= 500, JSON.stringify([cliqueSemGravar, painelSemGravar].map((r) => [r.status, r.dados])));
const depoisDoSoluco = await pagarEsquecida();
ok('passou o soluço: o pagamento é achado, e a fatura já está paga', depoisDoSoluco.status === 409 && /já está paga/.test(depoisDoSoluco.dados?.error || ''), JSON.stringify(depoisDoSoluco.dados));
await sql(`DELETE FROM pagamento_eventos WHERE fatura_id = $1`, [esquecida.id]);
await sql(`DELETE FROM faturas WHERE id = $1`, [esquecida.id]);

secao('Access Token do Mercado Pago trocado');
await sql(`DELETE FROM plataforma_integracoes WHERE chave = 'mercadopago'`);
const [doToken] = await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, date_trunc('month', current_date + interval '11 months')::date, current_date + 5, 19700) RETURNING id`, [ped.rede_id]);
const pagarDoToken = async () => (await api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: Number(doToken.id) } })).dados?.url;
const cobrancasDoToken = async () => (await provedor('estado')).preferencias.filter((p) => p.external_reference === `fatura_${doToken.id}`).length;
/** Troca a credencial em Integrações e, no Mercado Pago de mentira, a conta que atende. */
const usarToken = async (accessToken) => {
  await provedor('config', { token: accessToken || 'TEST-token-local-0001' });
  return api(donoDoPainel, '/api/super-admin/integracoes', { metodo: 'POST', corpo: { chave: 'mercadopago', ativo: Boolean(accessToken), accessToken, webhookSecret: 'segredo-do-webhook-local' } });
};
const compraAberta = await comprar('token');
const linkAntigo = await pagarDoToken();
ok('com o token de sempre o link é o mesmo, e a página de retorno o oferece', linkAntigo && await pagarDoToken() === linkAntigo && Boolean((await situacao(compraAberta.id))?.link_pagamento), String(linkAntigo));
const trocado = await usarToken('APP_USR-outra-conta-0003');
const paginaDepois = await situacao(compraAberta.id);
ok('trocado o token em Integrações, a página de retorno não oferece mais o link antigo', trocado.status === 200 && paginaDepois?.status === 'aguardando_pagamento' && paginaDepois?.link_pagamento === null, JSON.stringify([trocado.dados, paginaDepois]));
const linkNovo = await pagarDoToken();
ok('"Pagar" abre outra cobrança, e é ela que passa a valer', linkNovo && linkNovo !== linkAntigo && await pagarDoToken() === linkNovo && await cobrancasDoToken() === 2, JSON.stringify([linkAntigo, linkNovo, await cobrancasDoToken()]));
await usarToken('');
const doAmbiente = await pagarDoToken();
ok('de volta ao token do servidor, o link do painel também não serve', doAmbiente && doAmbiente !== linkNovo, JSON.stringify([linkNovo, doAmbiente]));
const [guardadoDoLink] = await sql(`SELECT link_token FROM faturas WHERE id = $1`, [doToken.id]);
ok('o banco guarda só um resumo do token', /^[0-9a-f]{16}$/.test(guardadoDoLink?.link_token || ''), JSON.stringify(guardadoDoLink));
await sql(`DELETE FROM plataforma_integracoes WHERE chave = 'mercadopago'`);

// Trocada a conta, ninguém mais confirma a análise que ficou na antiga: ela não pode segurar o bloqueio para sempre.
await sql(`UPDATE faturas SET vencimento = current_date - 9, pagamento_status = 'pendente', provedor_ref = NULL WHERE id = $1`, [doToken.id]);
await sql(`INSERT INTO pagamento_eventos (provedor, pagamento_ref, referencia, estado, estado_provedor, alvo, fatura_id, rede_id, resultado) VALUES ('mercadopago', $1, $2, 'pendente', 'in_process', 'fatura', $3, $4, 'aplicado')`,
  [`parado-${marca}`, `fatura_${doToken.id}`, doToken.id, ped.rede_id]);
const renovouCom = async (idade) => {
  await sql(`UPDATE pagamento_eventos SET atualizado_em = now() - $2::interval WHERE pagamento_ref = $1`, [`parado-${marca}`, idade]);
  await sql(`UPDATE redes SET bloqueio_suspenso_ate = current_date WHERE id = $1`, [ped.rede_id]);
  await rotina();
  return (await sql(`SELECT bloqueio_suspenso_ate > current_date AS sim FROM redes WHERE id = $1`, [ped.rede_id]))[0].sim;
};
const [comDoisDias, comQuatroDias] = [await renovouCom('2 days'), await renovouCom('4 days')];
ok('análise confirmada há pouco renova o prazo; a que ninguém confirma há mais de 3 dias, não', comDoisDias === true && comQuatroDias === false, JSON.stringify([comDoisDias, comQuatroDias]));
await sql(`DELETE FROM pagamento_eventos WHERE fatura_id = $1`, [doToken.id]);
await sql(`DELETE FROM faturas WHERE id = $1`, [doToken.id]);
await sql(`UPDATE redes SET bloqueio_suspenso_ate = NULL WHERE id = $1`, [ped.rede_id]);

secao('Estorno');
await provedor('mudar', { id: mensalidade.pagamento.id, status: 'refunded' });
const [estornada] = await sql(`SELECT status, estornado_em FROM faturas WHERE id = $1`, [faturaId]);
ok('estorno informado pelo provedor volta a fatura para dívida', estornada?.status === 'estornada' && estornada?.estornado_em, JSON.stringify(estornada));
const sitEstorno = await assinatura(dona, clinicaNova.id);
ok('a fatura estornada aparece como pendente na Assinatura', sitEstorno?.fatura_pendente?.status === 'estornada', JSON.stringify(sitEstorno?.fatura_pendente));

// ---------------------------------------------------------------------------
secao('Fatura paga depois de a assinatura ser encerrada');
const [ultima] = await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, date_trunc('month', current_date + interval '8 months')::date, current_date - 3, 19700) RETURNING id`, [ped.rede_id]);
await sql(`UPDATE redes SET cancelada_em = now() WHERE id = $1`, [ped.rede_id]);
await limparEmails();
const abrirEncerrada = await api(dona, '/api/assinatura/pagar', { metodo: 'POST', corpo: { fatura_id: Number(ultima.id) } });
const prefEncerrada = (await provedor('estado')).preferencias.find((p) => p.external_reference === `fatura_${ultima.id}`);
const depoisDoFim = await provedor('pagar', { pref: prefEncerrada?.id, status: 'approved', tipo: 'pix' });
const [eventoDoFim] = await sql(`SELECT resultado, motivo, resolvido_em FROM pagamento_eventos WHERE pagamento_ref = $1`, [String(depoisDoFim.pagamento.id)]);
const [faturaDoFim] = await sql(`SELECT status FROM faturas WHERE id = $1`, [ultima.id]);
ok('dá para pagar, a fatura é quitada e o pagamento fica para o dono conferir', abrirEncerrada.status === 200 && faturaDoFim?.status === 'paga' && eventoDoFim?.resultado === 'revisar' && eventoDoFim?.motivo === 'assinatura_encerrada' && !eventoDoFim?.resolvido_em,
  JSON.stringify([abrirEncerrada.status, faturaDoFim, eventoDoFim]));
ok('o dono é avisado na hora', (await emails()).some((e) => new RegExp(`Pagamento nº ${depoisDoFim.pagamento.id}`).test(e.text || '')), JSON.stringify((await emails()).map((e) => [e.to, e.subject])));
const aindaEncerrada = await assinatura(dona, clinicaNova.id);
ok('pagar não devolve o acesso sozinho', aindaEncerrada?.estado === 'cancelada' && aindaEncerrada?.pode_gravar === false, JSON.stringify(aindaEncerrada));
await provedor('avisar', { id: depoisDoFim.pagamento.id });
ok('aviso repetido do provedor não manda outro e-mail ao dono', (await emails()).filter((e) => new RegExp(`Pagamento nº ${depoisDoFim.pagamento.id}`).test(e.text || '')).length === 1);
await sql(`UPDATE pagamento_eventos SET resolvido_em = now(), resolucao = 'reativada' WHERE pagamento_ref = $1`, [String(depoisDoFim.pagamento.id)]);
await sql(`UPDATE redes SET cancelada_em = NULL WHERE id = $1`, [ped.rede_id]);
await sql(`DELETE FROM faturas WHERE id = $1`, [ultima.id]);

// ---------------------------------------------------------------------------
secao('Webhook perdido e e-mail que não saiu');
const email2 = `dono.${marca}@outra-clinica.test`;
const compra2 = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, email: email2, plano: 'basico', clinica: `Consultório ${marca}` } });
const pedido2 = compra2.dados?.pedido;
await resendFalha(true);
await provedor('pagar', { referencia: `pedido_${pedido2.replace(/-/g, '')}`, status: 'approved', tipo: 'pix', avisar: false });
const sit2 = await situacao(pedido2);
ok('sem webhook, a página de retorno confere com o provedor e a conta nasce', sit2?.status === 'provisionado' && sit2?.conta_criada === true, JSON.stringify(sit2));
ok('Resend recusou: a página diz que o e-mail não saiu (não finge)', sit2?.email_acesso === 'falhou', JSON.stringify(sit2?.email_acesso));
await resendFalha(false);
await sql(`UPDATE assinatura_pedidos SET email_acesso_tentado_em = now() - interval '3 minutes' WHERE id = $1`, [pedido2]);
const reenvio = await api(null, '/api/public/assinatura/reenviar-acesso', { metodo: 'POST', corpo: { pedido: pedido2 } });
ok('pedir o link de novo envia, com o e-mail mascarado', reenvio.status === 200 && reenvio.dados?.enviado === true && reenvio.dados?.email === 'd***@outra-clinica.test', JSON.stringify(reenvio.dados));
const logo = await api(null, '/api/public/assinatura/reenviar-acesso', { metodo: 'POST', corpo: { pedido: pedido2 } });
ok('segundo pedido em seguida espera dois minutos', logo.status === 429, JSON.stringify(logo.dados));

// Cota do dia no fim: nada disso é culpa do endereço, e as tentativas da pessoa continuam inteiras.
const emailCota = `cota.${marca}@outra-clinica.test`;
const compraCota = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, email: emailCota, plano: 'basico', clinica: `Consultório Cota ${marca}` } });
const pedidoCota = compraCota.dados?.pedido;
await fetch(`${TESTE}/resend-falha?ligar=1&modo=cota&cabem=0`);
await provedor('pagar', { referencia: `pedido_${pedidoCota.replace(/-/g, '')}`, status: 'approved', tipo: 'pix' });
await sql(`UPDATE assinatura_pedidos SET email_acesso_tentado_em = now() - interval '3 minutes' WHERE id = $1`, [pedidoCota]);
const pediuNaCota = await api(null, '/api/public/assinatura/reenviar-acesso', { metodo: 'POST', corpo: { pedido: pedidoCota } });
const depoisDaCota = await pedidoDoBanco(pedidoCota);
ok('sem cota de e-mail: a tentativa não conta, e a página diz que o Ortus tenta sozinho',
  depoisDaCota?.status === 'provisionado' && depoisDaCota?.email_acesso_envios === 0 && pediuNaCota.dados?.enviado === false && /tenta de novo sozinho/.test(pediuNaCota.dados?.error || ''), JSON.stringify([depoisDaCota?.email_acesso_envios, pediuNaCota.dados]));
await resendFalha(false);
await sql(`UPDATE assinatura_pedidos SET email_acesso_tentado_em = now() - interval '20 minutes' WHERE id = $1`, [pedidoCota]);
await limparEmails();
await rotina();
ok('a passada seguinte manda o link', (await emails()).filter((e) => e.to?.[0] === emailCota).length === 1, JSON.stringify((await emails()).map((e) => [e.to, e.subject])));

// ---------------------------------------------------------------------------
secao('E-mail de cobrança que não saiu');
const [parada] = await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos) VALUES ($1, date_trunc('month', current_date + interval '7 months')::date, current_date + 5, 19700) RETURNING id`, [ped.rede_id]);
const [avisoParado] = await sql(`INSERT INTO assinatura_avisos (rede_id, fatura_id, tipo) VALUES ($1, $2, 'fatura_gerada') RETURNING id`, [ped.rede_id, parada.id]);
const lerParado = async () => (await sql(`SELECT enviado_em, tentativas, erro, destinatarios FROM assinatura_avisos WHERE id = $1`, [avisoParado.id]))[0];
await sql(`DELETE FROM assinatura_avisos WHERE rede_id = $1 AND id <> $2 AND enviado_em IS NULL`, [ped.rede_id, avisoParado.id]);
await resendFalha(true);
for (let i = 0; i < 7; i += 1) await rotina();
await resendFalha(false);
await limparEmails();
await rotina();
ok('endereço recusado 6 vezes para de tentar, com o motivo guardado', (await lerParado())?.tentativas === 6 && /recusou/.test((await lerParado())?.erro || '') && !(await emails()).some((e) => e.to?.includes(emailNovo)), JSON.stringify(await lerParado()));
const tentar = await donoDoPainel.c.post(`/painel/avisos/${avisoParado.id}/tentar`);
const tentarDeFora = await dona.c.post(`/painel/avisos/${avisoParado.id}/tentar`);
const mandar = await api(donoDoPainel, '/api/super-admin/assinaturas', { metodo: 'POST', corpo: { acao: 'mandar_avisos', rede: ped.rede_id } });
ok('"Tentar de novo" manda na hora', !tentar.error && mandar.dados?.enviados === 1 && Boolean((await lerParado())?.enviado_em) && (await emails()).some((e) => e.to?.includes(emailNovo)), JSON.stringify([tentar.error, mandar.dados, await lerParado()]));
ok('e só o dono da plataforma pode', tentarDeFora.error?.code === '42501' && (await api(dona, '/api/super-admin/assinaturas', { metodo: 'POST', corpo: { acao: 'mandar_avisos', rede: ped.rede_id } })).status === 403, JSON.stringify(tentarDeFora.error));
await sql(`UPDATE assinatura_avisos SET enviado_em = NULL, tentativas = 0, erro = NULL WHERE id = $1`, [avisoParado.id]);
await limparEmails();
const mandarJa = () => api(donoDoPainel, '/api/super-admin/assinaturas', { metodo: 'POST', corpo: { acao: 'mandar_avisos', rede: ped.rede_id } });
await Promise.all([mandarJa(), mandarJa(), rotina()]);
ok('o mesmo aviso pedido três vezes ao mesmo tempo sai uma vez só', (await emails()).filter((e) => e.to?.includes(emailNovo)).length === 1 && Boolean((await lerParado())?.enviado_em), JSON.stringify((await emails()).map((e) => [e.to, e.subject])));
await sql(`UPDATE assinatura_avisos SET enviado_em = NULL, tentativas = 6, erro = 'A Resend recusou o envio (422)' WHERE id = $1`, [avisoParado.id]);
await sql(`UPDATE faturas SET status = 'paga', pago_em = current_date WHERE id = $1`, [parada.id]);
await limparEmails();
await rotina();
ok('fatura paga nesse meio-tempo: o aviso parado se encerra sem e-mail, dizendo por quê',
  /^dispensado: a fatura já foi paga/.test((await lerParado())?.erro || '') && Boolean((await lerParado())?.enviado_em) && !(await emails()).some((e) => e.to?.includes(emailNovo)), JSON.stringify(await lerParado()));
await sql(`DELETE FROM faturas WHERE id = $1`, [parada.id]);

// ---------------------------------------------------------------------------
secao('Convive com a cobrança manual');
const [antes] = await sql(`SELECT r.assinatura_status, (SELECT count(*)::int FROM faturas f WHERE f.rede_id = r.id) AS faturas FROM redes r JOIN clinicas c ON c.rede_id = r.id WHERE c.nome = 'Mais Sorriso'`);
await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos, status) SELECT c.rede_id, date_trunc('month', current_date - 40)::date, current_date - 40, 15000, 'aberta' FROM clinicas c WHERE c.nome = 'Mais Sorriso' ON CONFLICT DO NOTHING`);
await rotina();
const [depois] = await sql(`SELECT r.assinatura_status, (SELECT count(*)::int FROM faturas f WHERE f.rede_id = r.id) AS faturas FROM redes r JOIN clinicas c ON c.rede_id = r.id WHERE c.nome = 'Mais Sorriso'`);
ok('rede de cobrança manual: fatura vencida não bloqueia e a rotina não cria fatura', depois.assinatura_status === 'sem_cobranca' && depois.faturas === antes.faturas + 1, JSON.stringify([antes, depois]));
const [clinA] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`);
const anaGrava = await ana.c.from('pacientes').insert({ nome: `Teste manual ${marca}`, telefone: '11933334444', clinica_id: clinA.id }).select('id').single();
ok('e a clínica continua gravando', !anaGrava.error, anaGrava.error?.message);
// O dono liga a cobrança automática nessa rede com a fatura de 40 dias em aberto: começa a contar hoje.
await sql(`UPDATE redes r SET cobranca_automatica = true FROM clinicas c WHERE c.rede_id = r.id AND c.nome = 'Mais Sorriso'`);
const ligada = await assinatura(ana, clinA.id);
const [regua] = await sql(`SELECT r.regua_desde::text AS regua, r.divida_desde::text AS divida, public.hoje_br()::text AS hoje FROM redes r JOIN clinicas c ON c.rede_id = r.id WHERE c.nome = 'Mais Sorriso'`);
ok('ligar a cobrança com fatura antiga em aberto não bloqueia na hora (a dívida conta de hoje)',
  ligada?.pode_gravar === true && ligada?.estado !== 'bloqueada' && regua.regua === regua.hoje && regua.divida === regua.hoje, JSON.stringify([ligada, regua]));
await sql(`UPDATE redes r SET cobranca_automatica = false, regua_desde = NULL FROM clinicas c WHERE c.rede_id = r.id AND c.nome = 'Mais Sorriso'`);
await sql(`DELETE FROM assinatura_avisos a USING clinicas c WHERE c.rede_id = a.rede_id AND c.nome = 'Mais Sorriso'`);

// ---------------------------------------------------------------------------
secao('Régua: mês lançado adiantado, volta de bloqueio e próxima cobrança');
const [rt1] = await sql(`INSERT INTO redes (nome, plano, valor_mensal_centavos, dia_vencimento, cobranca_automatica, assinatura_inicio) VALUES ($1, 'basico', 9700, 3, true, '2026-09-01') RETURNING id`, [`Rede régua A ${marca}`]);
await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos, status, pago_em) VALUES ($1, '2026-11-01', '2026-11-03', 9700, 'paga', '2026-11-02'), ($1, '2027-01-01', '2027-01-03', 9700, 'paga', '2026-11-20')`, [rt1.id]);
const [gerA] = await sql(`SELECT public.assinatura_gerar_competencias('2026-11-28', $1) AS r`, [rt1.id]);
ok('janeiro lançado à mão não faz pular dezembro', (gerA.r?.criadas || []).length === 1 && gerA.r.criadas[0].competencia === '2026-12-01' && gerA.r.criadas[0].vencimento === '2026-12-03', JSON.stringify(gerA.r));
await sql(`UPDATE faturas SET status = 'paga', pago_em = '2026-12-02' WHERE rede_id = $1 AND competencia = '2026-12-01'`, [rt1.id]);
const [proxA] = await sql(`SELECT public.assinatura_proxima_cobranca($1, '2026-12-10')::text AS d`, [rt1.id]);
ok('próxima cobrança pula o mês já pago adiantado (janeiro) e vai para fevereiro', proxA.d === '2027-02-03', JSON.stringify(proxA));
const [rt2] = await sql(`INSERT INTO redes (nome, plano, valor_mensal_centavos, dia_vencimento, cobranca_automatica, assinatura_inicio) VALUES ($1, 'basico', 9700, 3, true, '2026-09-01') RETURNING id`, [`Rede régua B ${marca}`]);
await sql(`INSERT INTO faturas (rede_id, competencia, vencimento, valor_centavos, status) VALUES ($1, '2026-10-01', '2026-10-03', 9700, 'aberta')`, [rt2.id]);
const [bloqB] = await sql(`SELECT public.assinatura_gerar_competencias('2026-11-28', $1) AS r`, [rt2.id]);
ok('rede em modo de consulta não recebe fatura nova', (bloqB.r?.criadas || []).length === 0, JSON.stringify(bloqB.r));
await sql(`UPDATE faturas SET status = 'paga', pago_em = '2026-11-28' WHERE rede_id = $1`, [rt2.id]);
const [volta1] = await sql(`SELECT public.assinatura_gerar_competencias('2026-11-28', $1) AS r`, [rt2.id]);
const [volta2] = await sql(`SELECT public.assinatura_gerar_competencias('2026-11-29', $1) AS r`, [rt2.id]);
ok('pagou o atraso no fim do mês: uma fatura só (dezembro), não duas com um dia de diferença',
  (volta1.r?.criadas || []).length === 1 && volta1.r.criadas[0].competencia === '2026-12-01' && (volta2.r?.criadas || []).length === 0, JSON.stringify([volta1.r, volta2.r]));
await sql(`DELETE FROM assinatura_avisos WHERE rede_id IN ($1, $2)`, [rt1.id, rt2.id]);
await sql(`DELETE FROM faturas WHERE rede_id IN ($1, $2)`, [rt1.id, rt2.id]);
await sql(`DELETE FROM redes WHERE id IN ($1, $2)`, [rt1.id, rt2.id]);

// ---------------------------------------------------------------------------
secao('Compra abandonada expira');
const email3 = `abandono.${marca}@clinica.test`;
const compra3 = await api(null, '/api/public/assinatura/checkout', { metodo: 'POST', corpo: { ...dados, email: email3 } });
await sql(`UPDATE assinatura_pedidos SET criado_em = now() - interval '5 days', conciliado_em = NULL WHERE id = $1`, [compra3.dados?.pedido]);
await rotina();
ok('compra sem pagamento há mais de 4 dias expira na rotina', (await pedidoDoBanco(compra3.dados?.pedido))?.status === 'expirado');

// ---------------------------------------------------------------------------
secao('Rotina: simulação e aviso no formato antigo');
const contarTudo = async () => JSON.stringify(await sql(`SELECT (SELECT count(*) FROM faturas) AS faturas, (SELECT count(*) FROM assinatura_avisos WHERE enviado_em IS NULL) AS avisos, (SELECT count(*) FROM rotinas_execucoes) AS passadas`));
const antesDaSimulacao = await contarTudo();
const simulada = await api(null, '/api/assinaturas/processar?simular=true', { cabecalhos: { authorization: `Bearer ${SEGREDO_CRON}` } });
ok('a simulação conta sem mudar nada, e não vale como a passada do dia', simulada.status === 200 && simulada.dados?.simulacao === true && simulada.dados?.redes_com_cobranca > 0 && await contarTudo() === antesDaSimulacao, JSON.stringify(simulada.dados));
const antigo = await api(null, '/api/pagamentos/webhook?topic=payment&id=1', { metodo: 'POST', corpo: {} });
ok('aviso no formato antigo do Mercado Pago: aceito e não processado', antigo.status === 200 && antigo.dados?.tratado === false, JSON.stringify(antigo.dados));

// ---------------------------------------------------------------------------
secao('Painel do dono: assinatura, faturas e pagamentos');
const daRede = `/painel/assinaturas/${ped.rede_id}`;
const lerPainel = async (caminho, quem = donoDoPainel) => (await api(quem, `/api${caminho}`)).dados;
const [eventoAberto] = await sql(`SELECT id FROM pagamento_eventos WHERE pagamento_ref = $1`, [String(pagouOutra.pagamento.id)]);
const novaFatura = { rede: ped.rede_id, competencia: '2030-01-01', vencimento: '2030-01-10', valor_centavos: 5000 };
const portas = [
  ['GET', '/painel/assinaturas/resumo'], ['GET', '/painel/assinaturas/pendencias'], ['GET', daRede], ['GET', `/painel/faturas?rede=${ped.rede_id}`],
  ['POST', `${daRede}/cobranca`, { automatica: false }], ['POST', `${daRede}/prazo`, { ate: null }], ['POST', `${daRede}/cancelar`, { motivo: 'x' }], ['POST', `${daRede}/reativar`],
  ['POST', '/painel/faturas', novaFatura], ['POST', `/painel/faturas/${faturaId}/situacao`, { status: 'paga' }],
  ['POST', `/painel/pagamentos/${eventoAberto.id}/conferido`, { resolucao: 'x' }], ['POST', `/painel/avisos/${avisoParado.id}/tentar`],
  ['POST', '/super-admin/assinaturas', { acao: 'mandar_avisos', rede: ped.rede_id }], ['GET', '/super-admin/integracoes'], ['POST', '/super-admin/integracoes', { ativo: false }],
];
const respostas = (quem) => Promise.all(portas.map(async ([metodo, caminho, corpo]) => (await api(quem, `/api${caminho}`, { metodo, ...(metodo === 'POST' ? { corpo: corpo ?? {} } : {}) })).status));
const comoDona = await respostas(dona);
ok('quem administra a clínica não entra em nenhuma porta do painel', comoDona.every((s) => s === 403), JSON.stringify(comoDona));
const semLogin = await respostas(null);
ok('quem não entrou, também não', semLogin.every((s) => s === 401), JSON.stringify(semLogin));

const resumoSaaS = await lerPainel('/painel/assinaturas/resumo');
const detalheSaaS = await lerPainel(daRede);
ok('o dono vê o resumo de todas e o detalhe de uma, com a compra e os pagamentos',
  resumoSaaS?.redes?.[ped.rede_id]?.cobranca_automatica === true && detalheSaaS?.pedido?.email === emailNovo && detalheSaaS?.pagamentos?.length > 0 && detalheSaaS?.planos?.length > 0, JSON.stringify([resumoSaaS?.redes?.[ped.rede_id], detalheSaaS?.pedido]));
ok('clínica que não existe: 404', (await api(donoDoPainel, `/api/painel/assinaturas/${crypto.randomUUID()}`)).status === 404);
const [{ em10, em90 }] = await sql(`SELECT (hoje_br() + 10)::text AS em10, (hoje_br() + 90)::text AS em90`);
const comPrazoNovo = await donoDoPainel.c.post(`${daRede}/prazo`, { ate: em10 });
const longe = await donoDoPainel.c.post(`${daRede}/prazo`, { ate: em90 });
const semData = await donoDoPainel.c.post(`${daRede}/prazo`, {});
const tirado = await donoDoPainel.c.post(`${daRede}/prazo`, { ate: null });
ok('prazo extra: vale até 60 dias, só sai se pedirem, e a resposta já traz como ficou',
  comPrazoNovo.data?.bloqueio_suspenso_ate === em10 && /60 dias/.test(longe.error?.message || '') && semData.error?.status === 400 && tirado.data?.bloqueio_suspenso_ate === null, JSON.stringify([comPrazoNovo.error, longe.error, semData.error, tirado.error]));
const semMotivo = await donoDoPainel.c.post(`${daRede}/cancelar`, { motivo: ' ' });
const cancelada = await donoDoPainel.c.post(`${daRede}/cancelar`, { motivo: 'Teste do painel' });
const noModoDeConsulta = await assinatura(dona, clinicaNova.id);
const reativada = await donoDoPainel.c.post(`${daRede}/reativar`);
ok('cancelar pede o motivo e põe a clínica em modo de consulta; reativar desfaz',
  /motivo/i.test(semMotivo.error?.message || '') && cancelada.data?.estado === 'cancelada' && noModoDeConsulta?.pode_gravar === false && reativada.data?.cancelada_em === null, JSON.stringify([semMotivo.error, cancelada.data?.estado, noModoDeConsulta, reativada.error]));
const desligada = await donoDoPainel.c.post(`${daRede}/cobranca`, { automatica: false });
const religada = await donoDoPainel.c.post(`${daRede}/cobranca`, { automatica: true });
ok('a cobrança automática desliga e liga', desligada.data?.cobranca_automatica === false && religada.data?.cobranca_automatica === true, JSON.stringify([desligada.error, religada.error]));

const lancada = await donoDoPainel.c.post('/painel/faturas', novaFatura);
const semValor = await donoDoPainel.c.post('/painel/faturas', { ...novaFatura, valor_centavos: undefined });
const doMes = async () => (await lerPainel(`/painel/faturas?rede=${ped.rede_id}`)).find((f) => f.id === lancada.data?.id);
ok('fatura lançada aparece na lista, e corrigir sem o valor não a zera', (await doMes())?.valor_centavos === 5000 && semValor.error?.status === 400, JSON.stringify([lancada.error, semValor.error, await doMes()]));
const baixada = await donoDoPainel.c.post(`/painel/faturas/${lancada.data?.id}/situacao`, { status: 'paga', pago_em: '2026-12-20', metodo: 'Pix' });
const paga = await doMes();
const reaberta2 = await donoDoPainel.c.post(`/painel/faturas/${lancada.data?.id}/situacao`, { status: 'aberta' });
ok('dá baixa à mão e reabre', !baixada.error && paga?.status === 'paga' && paga?.pago_em === '2026-12-20' && paga?.metodo === 'Pix' && !reaberta2.error && (await doMes())?.status === 'aberta', JSON.stringify([baixada.error, paga, reaberta2.error]));
await sql(`DELETE FROM faturas WHERE id = $1`, [lancada.data?.id]);

const conferido = (resolucao) => donoDoPainel.c.post(`/painel/pagamentos/${eventoAberto.id}/conferido`, { resolucao });
const semNota = await conferido(' ');
const comNota = await conferido('Estornado no Mercado Pago');
const outraVez = await conferido('De novo');
ok('dar por conferido pede o que foi feito, e vale uma vez', /Anote o que foi feito/.test(semNota.error?.message || '') && !comNota.error && outraVez.error?.code === 'P0002', JSON.stringify([semNota.error, comNota.error, outraVez.error]));
const [autoria] = await sql(`SELECT count(*)::int AS n FROM audit_log WHERE user_id = $1 AND entidade = 'pagamento_eventos' AND entidade_id = $2`, [donoDoPainel.user.id, String(eventoAberto.id)]);
ok('e a auditoria diz quem fez', autoria.n === 1, JSON.stringify(autoria));
const acao = async (corpo) => api(donoDoPainel, '/api/super-admin/assinaturas', { metodo: 'POST', corpo });
const conferida = await acao({ acao: 'conferir_pedido', pedido: pedidoId });
ok('conferir no Mercado Pago não aplica de novo o que já valeu; ação que não existe é recusada',
  conferida.status === 200 && conferida.dados?.aplicados === 0 && (await acao({ acao: 'apagar_tudo' })).status === 400 && (await acao({ acao: 'conferir_fatura', fatura: 999999999 })).status === 404, JSON.stringify(conferida.dados));
ok('não manda link de senha para conta que já tem senha', (await acao({ acao: 'reenviar_acesso', pedido: pedidoId })).status === 409);

// ---------------------------------------------------------------------------
// desfaz o que este teste criou fora das contas novas
await sql(`DELETE FROM pacientes WHERE nome = $1`, [`Teste manual ${marca}`]);
await sql(`DELETE FROM faturas f USING clinicas c WHERE c.rede_id = f.rede_id AND c.nome = 'Mais Sorriso' AND f.valor_centavos = 15000`);
await espera(10);
fim();
