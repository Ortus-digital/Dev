// A cobrança da assinatura: o que dá para provar sem banco e sem rede. Com o Postgres de verdade é a e2e-assinatura.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const { conferirAviso, corpoDaCobranca, traduzirPagamento } = await import('@/api/src/assinaturas/mercadopago');
const { decidirAviso, MAX_TENTATIVAS_AVISO, SEM_DESTINO } = await import('@/api/src/assinaturas/avisos');
const { cifrar } = await import('@/api/src/comum/cifra');
// Os serviços têm decorator: vêm compilados.
const { AcessoService } = await import('@/api/dist/api/src/assinaturas/acesso.service');
const { PagamentoService } = await import('@/api/dist/api/src/assinaturas/pagamento.service');
const { RecebimentoService } = await import('@/api/dist/api/src/assinaturas/recebimento.service');

const registro = { falha: async () => {} };
const respostaJson = (status, corpo) => () => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
const SEM_REDE = () => { throw new TypeError('fetch failed'); };

/** Roda `fazer` com estas variáveis de ambiente (`undefined` = sem ela) e com `responder` no lugar da rede. */
async function com(variaveis, responder, fazer) {
  const rede = globalThis.fetch;
  const antes = Object.fromEntries(Object.keys(variaveis).map((n) => [n, process.env[n]]));
  const trocar = (valores) => { for (const [n, v] of Object.entries(valores)) if (v === undefined) delete process.env[n]; else process.env[n] = v; };
  trocar(variaveis);
  globalThis.fetch = async (alvo, opcoes) => responder(String(alvo?.url || alvo), opcoes);
  try { return await fazer(); } finally { globalThis.fetch = rede; trocar(antes); }
}

// ------------------------------------------------------------ a conta de quem pagou

/**
 * O pedaço do banco que a criação da conta usa, com transação: o que ela
 * grava só vale se for confirmado. `fins` diz como termina cada tentativa.
 */
function bancoDaCompra(fins) {
  const guardado = { logins: 0, status: 'pago', motivo: null };
  const queda = () => Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' });
  let caido = false;
  const banco = {
    valor: async (sql) => (/reservar/.test(sql) && guardado.status === 'pago' ? { id: 'p1', email: 'dono@x.test', responsavel_nome: 'Dono' } : null),
    linha: async () => ({ id: 'p1', user_id: 'u1', status: guardado.status, clinica_nome: 'C', responsavel_nome: 'Dono', email: 'dono@x.test', plano_nome: 'Básico', valor_centavos: 9700, email_acesso_em: null }),
    executar: async (sql, valores) => {
      if (caido) throw queda();
      if (!/provisionamento_erro = \$2/.test(sql)) return 1;
      if (guardado.status === 'provisionado') return 0;
      guardado.motivo = valores[1];
      return 1;
    },
    transacao: async (fn) => {
      const rascunho = structuredClone(guardado);
      const fim = fins.shift();
      await fn({
        rascunho,
        linha: async () => null,
        valor: async () => {
          if (fim === 'o banco recusa') throw Object.assign(new Error('duplicate key value'), { code: '23505', severity: 'ERROR' });
          rascunho.status = 'provisionado';
        },
      });
      if (fim === 'cai antes de gravar') throw queda();
      Object.assign(guardado, rascunho);
      if (fim === 'grava e a resposta se perde') throw queda();
    },
  };
  return { banco, guardado, cair: (sim) => { caido = sim; } };
}

/** Cria a conta da compra p1. `emails` são os que a Resend recebeu; `alertas`, os que foram para os donos. */
async function criarConta(banco) {
  const emails = [];
  const alertas = [];
  const contas = {
    criar: async (_nova, db) => { db.rascunho.logins += 1; return { id: 'u1' }; },
    criarLinkDeSenha: async () => 'segredo-do-link',
    apagar: async () => { throw new Error('o login de quem pagou não se apaga'); },
  };
  const acesso = new AcessoService(banco, contas, { alertarDonos: async (chave) => { alertas.push(chave); return true; } }, registro);
  const r = await com(
    { RESEND_API_KEY: 're_teste', RESEND_FROM_EMAIL: 'Ortus <x@y.test>', NEXT_PUBLIC_APP_URL: 'https://ortus.test' },
    (_url, op) => { emails.push(JSON.parse(op.body)); return respostaJson(200, { id: 'i' })(); },
    () => acesso.criarConta('p1'),
  );
  return { ...r, emails, alertas };
}

test('compra paga: resposta do banco que se perde não apaga o login de quem pagou', async () => {
  const { banco, guardado } = bancoDaCompra(['grava e a resposta se perde']);
  const r = await criarConta(banco);
  // A conta nasceu, e é a compra que diz isso: ninguém é avisado à toa, e o link segue para quem pagou.
  assert.deepEqual([r.feito, guardado.logins, guardado.motivo, r.alertas.length], [true, 1, null, 0]);
  assert.match(r.emails[0].text, /https:\/\/ortus\.test\/acesso\?token=segredo-do-link&pedido=p1/);
});

test('compra paga: a conta nasce inteira ou não nasce, e a tentativa seguinte parte do zero', async () => {
  const { banco, guardado } = bancoDaCompra(['cai antes de gravar', 'o banco recusa', 'grava']);
  const caiu = await criarConta(banco);
  assert.deepEqual([caiu.feito, caiu.motivo, guardado.logins, guardado.status, guardado.motivo], [false, 'falha_ao_criar_clinica', 0, 'pago', 'falha_ao_criar_clinica']);
  assert.deepEqual([caiu.alertas, caiu.emails.length], [['compra:p1'], 0]);
  // Login sem clínica ficaria segurando o e-mail.
  const recusou = await criarConta(banco);
  assert.deepEqual([recusou.feito, recusou.motivo, guardado.logins], [false, 'email_em_uso', 0]);
  const nasceu = await criarConta(banco);
  assert.deepEqual([nasceu.feito, guardado.logins, guardado.status, nasceu.emails.length], [true, 1, 'provisionado', 1]);
});

test('compra paga: com o banco ainda fora não se sabe como ficou, e nada é desfeito', async () => {
  const { banco, guardado, cair } = bancoDaCompra(['grava e a resposta se perde']);
  cair(true);
  const r = await criarConta(banco);
  assert.deepEqual([r.feito, guardado.logins, guardado.status], [false, 1, 'provisionado']);
});

// ------------------------------------------------------------ o aviso do provedor

const SEGREDO = 'segredo-do-webhook';
function aviso({ id = '123', tipo = 'payment', ts = '1766800000', pedido = 'req-1', segredo = SEGREDO, assinatura, corpo } = {}) {
  const v1 = createHmac('sha256', segredo).update(`id:${id};request-id:${pedido};ts:${ts};`).digest('hex');
  const cabecalhos = { 'x-request-id': pedido, 'x-signature': assinatura ?? `ts=${ts},v1=${v1}` };
  return { busca: new URLSearchParams({ 'data.id': id, type: tipo }), cabecalho: (nome) => cabecalhos[nome] ?? '', corpo };
}

test('webhook: só vale o aviso assinado com o segredo, e ele só diz qual pagamento reler', () => {
  assert.deepEqual(conferirAviso(aviso(), SEGREDO), { ok: true, pagamentoId: '123' });
  assert.deepEqual(conferirAviso(aviso({ corpo: { data: { id: '999' }, type: 'payment' } }), SEGREDO), { ok: true, pagamentoId: '123' });
  assert.deepEqual(conferirAviso(aviso({ tipo: 'merchant_order' }), SEGREDO), { ok: true, pagamentoId: null });
  for (const falso of [
    aviso({ segredo: 'outro' }), aviso({ assinatura: '' }), aviso({ assinatura: 'ts=1766800000' }), aviso({ assinatura: 'v1=abc' }), aviso({ assinatura: 'ts=1766800000,v1=00' }),
    // Aviso de verdade com o número trocado por outro.
    { ...aviso(), busca: new URLSearchParams({ 'data.id': '124', type: 'payment' }) },
  ]) assert.equal(conferirAviso(falso, SEGREDO).ok, false);
  // Sem segredo no servidor nada confere, nem o aviso assinado com o texto vazio.
  assert.equal(conferirAviso(aviso({ segredo: '' }), '').ok, false);
});

/** O recebimento com tudo de mentira. `feito` conta o que ele chegou a fazer. */
function recebimento({ conferido = { ok: true, pagamentoId: '1' }, pagamento }) {
  const feito = { leituras: 0, sql: [], contas: 0, alertas: [] };
  const servico = new RecebimentoService(
    { valor: async (sql) => { feito.sql.push(sql); return true; }, executar: async (sql) => { feito.sql.push(sql); return 1; } },
    { ligado: () => true, conferirAviso: async () => conferido, lerPagamento: async () => { feito.leituras += 1; return { ok: true, pagamento }; } },
    { criarConta: async () => { feito.contas += 1; } },
    { despachar: async () => {} },
    { alertarDonos: async (chave) => { feito.alertas.push(chave); } },
    registro,
  );
  return { feito, receber: () => servico.receberAviso(aviso()) };
}

test('webhook: aviso com assinatura errada não lê nem grava nada', async () => {
  const { feito, receber } = recebimento({ conferido: { ok: false, motivo: 'assinatura não confere' } });
  assert.equal((await receber()).status, 401);
  assert.deepEqual([feito.leituras, feito.sql.length, feito.contas], [0, 0, 0]);
});

test('pagamento de teste em produção não libera nada: fica para o dono conferir', async () => {
  const pagamento = traduzirPagamento({ id: 1, status: 'approved', live_mode: false, external_reference: 'fatura_7', transaction_amount: 97, currency_id: 'BRL' });
  const { feito, receber } = recebimento({ pagamento });
  const r = await com({ NODE_ENV: 'production', MERCADOPAGO_ACEITAR_TESTE: undefined }, SEM_REDE, receber);
  assert.deepEqual([r.status, r.corpo.resultado, feito.contas, feito.alertas], [200, 'revisar', 0, ['pagamento:1']]);
  assert.equal(feito.sql.some((sql) => /pagamento_aplicar/.test(sql)), false);
});

test('pagamento: estado que o Ortus não conhece nunca vale como pago, e o valor não perde centavo', () => {
  const ler = (extra) => traduzirPagamento({ id: 9, status: 'approved', transaction_amount: 197.1, currency_id: 'brl', external_reference: 'fatura_1', ...extra });
  assert.deepEqual([ler().estado, ler().valorCentavos, ler().moeda, ler().teste], ['aprovado', 19710, 'BRL', false]);
  for (const status of ['pending', 'in_process', 'authorized', 'inventado']) assert.equal(ler({ status }).estado, 'pendente', status);
  assert.equal(ler({ status: 'in_mediation' }).estado, 'contestado');
  // Valor que não veio, ou ilegível, não bate com cobrança nenhuma.
  for (const transaction_amount of [null, undefined, 'x']) assert.equal(ler({ transaction_amount }).valorCentavos, -1);
  assert.equal(traduzirPagamento({ status: 'approved' }), null);
});

test('cobrança: Pix e cartão, sem boleto, com prazo; e o aviso só vai para endereço que o Mercado Pago aceita', () => {
  const dados = (site) => ({ referencia: 'fatura_7', titulo: 'x'.repeat(300), valorCentavos: 19710, pagador: { email: 'a@x.test', nome: null }, urlRetorno: `${site}/assinatura`, urlAviso: `${site}/api/pagamentos/webhook`, chaveIdempotencia: 'c' });
  const montar = (site, opcoes) => corpoDaCobranca(dados(site), new Date('2026-12-28T02:00:00Z'), new Date('2026-12-31T02:00:00Z'), opcoes);
  const corpo = montar('https://ortus.test');
  assert.equal(corpo.items[0].unit_price, 197.1);
  assert.equal(corpo.items[0].title.length, 250);
  assert.deepEqual(corpo.payment_methods.excluded_payment_types.map((t) => t.id), ['ticket', 'atm']);
  assert.deepEqual([corpo.expires, corpo.expiration_date_from, corpo.expiration_date_to], [true, '2026-12-27T23:00:00.000-03:00', '2026-12-30T23:00:00.000-03:00']);
  assert.deepEqual([corpo.notification_url, corpo.auto_return], ['https://ortus.test/api/pagamentos/webhook', 'approved']);
  assert.deepEqual([montar('http://localhost').notification_url, montar('http://localhost').auto_return], [undefined, undefined]);
  assert.equal(montar('http://localhost', { avisarSempre: true }).notification_url, 'http://localhost/api/pagamentos/webhook');
});

// ------------------------------------------------------------ a credencial

/** Banco e Mercado Pago de mentira: cada um responde o que o caso pedir. */
function comCredenciais({ banco, conta = SEM_REDE, pagamentos, token = 'APP_USR-do-servidor' }, fazer) {
  return com(
    { ORTUS_CHAVE_CIFRA: 'chave-de-teste-das-integracoes', MERCADOPAGO_ACCESS_TOKEN: token, MERCADOPAGO_WEBHOOK_SECRET: 'segredo-do-servidor', ORTUS_TESTE_URL_PAGAMENTO: undefined, PAGAMENTO_PROVEDOR: undefined },
    (url) => {
      if (url.endsWith('/users/me')) return conta();
      if (url.includes('/v1/payments/search')) return (pagamentos ?? conta)();
      throw new TypeError(`pedido fora do teste: ${url}`);
    },
    () => fazer(new PagamentoService({ linha: banco })),
  );
}
const semLinha = async () => null;

test('credencial do Mercado Pago: banco sem resposta é diferente de não ter credencial', async () => {
  const semResposta = async () => { throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }); };
  await assert.rejects(comCredenciais({ banco: semResposta }, (p) => p.credenciais()));
  await assert.rejects(comCredenciais({ banco: semResposta }, (p) => p.pendenciaDaCredencial()));
  assert.deepEqual(await comCredenciais({ banco: semLinha }, (p) => p.credenciais()), { accessToken: 'APP_USR-do-servidor', webhookSecret: 'segredo-do-servidor', origem: 'ambiente' });
  const guardada = (ativo) => async () => ({ ativo, segredo_cifrado: cifrar(JSON.stringify({ access_token: 'APP_USR-do-painel', webhook_secret: 's' })) });
  const doPainel = await comCredenciais({ banco: guardada(true) }, (p) => p.credenciais());
  assert.deepEqual([doPainel.accessToken, doPainel.origem], ['APP_USR-do-painel', 'painel']);
  assert.equal((await comCredenciais({ banco: guardada(false) }, (p) => p.credenciais())).origem, 'ambiente');
});

test('credencial do Mercado Pago: recusada conta como não configurada; provedor fora do ar, não', async () => {
  const pendencia = (casos) => comCredenciais({ banco: semLinha, ...casos }, (p) => p.pendenciaDaCredencial());
  assert.equal(await pendencia({ conta: respostaJson(200, { tags: ['normal'] }) }), null);
  assert.match(await pendencia({ conta: respostaJson(401, { message: 'invalid_token' }) }), /não aceita o Access Token/);
  // Sem permissão para ler a conta, mas os pagamentos respondem: dá para cobrar.
  assert.equal(await pendencia({ conta: respostaJson(403, {}), pagamentos: respostaJson(200, { results: [] }) }), null);
  assert.match(await pendencia({ conta: respostaJson(403, {}), pagamentos: respostaJson(403, {}) }), /não aceita o Access Token/);
  assert.equal(await pendencia({ conta: respostaJson(503, {}) }), null);
  assert.equal(await pendencia({ conta: SEM_REDE }), null);
  assert.equal((await comCredenciais({ banco: semLinha, conta: respostaJson(401, {}) }, (p) => p.conta('APP_USR-public-key'))).recusada, true);
  assert.equal((await comCredenciais({ banco: semLinha }, (p) => p.conta(''))).recusada, false);
  // Conta de teste em produção cobraria de mentira.
  assert.match(await com({ NODE_ENV: 'production', MERCADOPAGO_ACEITAR_TESTE: undefined }, SEM_REDE, () => pendencia({ conta: respostaJson(200, { tags: ['test_user'] }) })), /é de teste/);
});

test('link de pagamento: leva um resumo do token que o abriu, e com outro token nasce outra cobrança', async () => {
  const chaves = [];
  const abrir = (token) => com(
    { MERCADOPAGO_ACCESS_TOKEN: token, MERCADOPAGO_WEBHOOK_SECRET: 's', ORTUS_TESTE_URL_PAGAMENTO: undefined, PAGAMENTO_PROVEDOR: undefined },
    (url, op) => {
      if (url.endsWith('/users/me')) return respostaJson(200, { tags: ['normal'] })();
      chaves.push(op.headers['x-idempotency-key']);
      return respostaJson(201, { id: 'pref', init_point: 'https://mp.test/pagar' })();
    },
    async () => {
      const pagamento = new PagamentoService({ linha: semLinha });
      const link = await pagamento.criarCobranca({ referencia: 'fatura_7', titulo: 't', valorCentavos: 9700, pagador: { email: 'a@x.test' }, urlRetorno: 'https://o.test/a', urlAviso: 'https://o.test/w', chaveIdempotencia: 'fatura-7' });
      return { link, emUso: await pagamento.resumoDoToken() };
    },
  );
  const [primeiro, deNovo, outraConta] = [await abrir('APP_USR-conta-a'), await abrir('APP_USR-conta-a'), await abrir('APP_USR-conta-b')];
  assert.deepEqual([primeiro.link.ok, primeiro.link.token === primeiro.emUso, deNovo.link.token === primeiro.link.token, outraConta.link.token === primeiro.link.token], [true, true, true, false]);
  assert.deepEqual([chaves[0] === chaves[1], chaves[0] === chaves[2]], [true, false]);
  assert.doesNotMatch(JSON.stringify([primeiro, outraConta, chaves]), /APP_USR/);
  assert.equal(await com({ MERCADOPAGO_ACCESS_TOKEN: undefined, MERCADOPAGO_WEBHOOK_SECRET: undefined }, SEM_REDE, () => new PagamentoService({ linha: semLinha }).resumoDoToken()), null);
});

// ------------------------------------------------------------ os e-mails de cobrança

test('e-mail de cobrança: o que sai, o que espera e o que se encerra', () => {
  const base = {
    id: 1, tipo: 'fatura_atrasada', tentativas: 0, erro: null, rede: 'Clínica', contato_nome: 'Ana', assinatura_status: 'em_atraso', para: ['ana@x.test'],
    fatura_status: 'aberta', competencia: '2026-12-01', vencimento: '2026-12-10', valor_centavos: 9700, dias_de_atraso: 3, bloqueio_em: '2026-12-18',
    em_conferencia: false, em_analise: false, tem_o_de_atraso: false,
  };
  const decidir = (mudanca, semComoPagar = false) => decidirAviso({ ...base, ...mudanca }, { origem: 'https://ortus.test', semComoPagar });
  const atraso = decidir({});
  assert.equal(atraso.fazer, 'mandar');
  assert.match(atraso.email.texto, /vencida há 3 dias[\s\S]*até 18\/12\/2026/);
  // Quem já pagou, ou pode ter pagado, não recebe cobrança.
  assert.equal(decidir({ fatura_status: 'paga' }).fazer, 'dispensar');
  assert.equal(decidir({ em_conferencia: true }).fazer, 'dispensar');
  assert.deepEqual(decidir({ em_analise: true }), { fazer: 'esperar', pendente: false });
  // Sem como pagar a fatura espera, mas o aviso de modo de consulta sai.
  assert.deepEqual(decidir({}, true), { fazer: 'esperar', pendente: true });
  assert.equal(decidir({ tipo: 'acesso_bloqueado', assinatura_status: 'bloqueada' }, true).fazer, 'mandar');
  // A fatura nova que venceu na fila vai num e-mail só, o de atraso.
  assert.match(decidir({ tipo: 'fatura_gerada', tem_o_de_atraso: true }).motivo, /vai só o de atraso/);
  assert.equal(decidir({ tipo: 'fatura_gerada', tem_o_de_atraso: true, assinatura_status: 'ativa' }).fazer, 'mandar');
  // Gastou as tentativas: não sai mais sozinho, a não ser o que não tinha para quem ir.
  assert.deepEqual(decidir({ tentativas: MAX_TENTATIVAS_AVISO, erro: 'A Resend recusou' }), { fazer: 'esperar', pendente: false });
  assert.equal(decidir({ tentativas: MAX_TENTATIVAS_AVISO, erro: SEM_DESTINO }).fazer, 'mandar');
  assert.equal(decidir({ para: [] }).fazer, 'sem_destino');
});
