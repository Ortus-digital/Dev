// Regras do servidor que não dependem de banco nem de rede.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Quem conhece "server-only" é o Next. Aqui ele não faz nada.
registerHooks({ resolve: (pedido, contexto, seguir) => (pedido === 'server-only' ? { url: 'data:text/javascript,export%20{}', shortCircuit: true } : seguir(pedido, contexto)) });

const ambiente = { ...process.env };
const comAmbiente = (valores) => {
  for (const nome of ['NEXT_PUBLIC_APP_URL', 'VERCEL_ENV', 'VERCEL_URL', 'VERCEL_BRANCH_URL', 'VERCEL_PROJECT_PRODUCTION_URL', 'NODE_ENV']) delete process.env[nome];
  Object.assign(process.env, valores);
};
test.after(() => { for (const nome of Object.keys(process.env)) delete process.env[nome]; Object.assign(process.env, ambiente); });

const { TEMPLATES_COMUNICACAO_PADRAO } = await import('@/lib/configDefaults');
const { RESERVA_DE_LEMBRETE, comLembrete, ehModeloDoLembrete, marcaDeLembreteVale, modeloDoLembrete } = await import('@/lib/lembretesModelo');
const { horarioOcupado, idDoEvento } = await import('@/lib/googleRegras');
const { conferirConfiguracao } = await import('@/lib/configServidor');
const { enderecoPublico, origemDoApp } = await import('@/lib/origemApp');
const { MODELOS_DOCUMENTO_PADRAO, modelosDaClinica } = await import('@/lib/modelosDocumento');
const { emailValido, enviarEmails } = await import('@/lib/email');
const { recebeSms } = await import('@/lib/sms');
const { avisoDaAssinatura, avisoSemSentido } = await import('@/lib/assinaturas');
const { cifrar } = await import('@/lib/cifra');
const { credenciaisMercadoPagoEmUso } = await import('@/lib/pagamentos/credenciais');
const { credencialRecusada, mercadoPago } = await import('@/lib/pagamentos/mercadopago');

test('lembrete: sem o modelo certo, ou com ele inativo, não sai outro texto no lugar', () => {
  assert.match(modeloDoLembrete(TEMPLATES_COMUNICACAO_PADRAO, 'email').corpo, /amanhã/);
  assert.equal(modeloDoLembrete(TEMPLATES_COMUNICACAO_PADRAO.filter((m) => m.id !== 'email_lembrete'), 'email'), null);
  assert.equal(modeloDoLembrete(comLembrete(TEMPLATES_COMUNICACAO_PADRAO, 'email', false), 'email'), null);
  assert.equal(modeloDoLembrete(comLembrete(TEMPLATES_COMUNICACAO_PADRAO, 'email', false), 'sms').id, 'sms_lembrete');
  assert.equal(modeloDoLembrete([{ id: 'email_lembrete', canal: 'email', nome: 'x', corpo: '   ', ativo: true }], 'email'), null);
});

test('lembrete: ligar de novo guarda o texto da clínica e recria o padrão se ele foi excluído', () => {
  const meu = TEMPLATES_COMUNICACAO_PADRAO.map((m) => (m.id === 'email_lembrete' ? { ...m, corpo: 'Até amanhã!', ativo: false } : m));
  assert.equal(modeloDoLembrete(comLembrete(meu, 'email', true), 'email').corpo, 'Até amanhã!');
  const semModelo = meu.filter((m) => m.id !== 'email_lembrete');
  assert.equal(comLembrete(semModelo, 'email', false), semModelo);
  assert.match(modeloDoLembrete(comLembrete(semModelo, 'email', true), 'email').corpo, /amanhã/);
  assert.equal(ehModeloDoLembrete('sms_lembrete'), true);
  assert.equal(ehModeloDoLembrete('email_padrao'), false);
});

test('marca de lembrete: vale para a data em que foi feita, e reserva não conta como enviado', () => {
  const consulta = '2026-12-24T10:00:00-03:00';
  assert.equal(marcaDeLembreteVale('2026-12-23T13:00:00Z', consulta), true);
  // O WhatsApp automático pode avisar três dias antes.
  assert.equal(marcaDeLembreteVale('2026-12-21T13:00:00Z', consulta), true);
  // Feita para outra data: a consulta foi remarcada no aplicativo, sem o gatilho do banco.
  assert.equal(marcaDeLembreteVale('2026-12-10T13:00:00Z', consulta), false);
  assert.equal(marcaDeLembreteVale(RESERVA_DE_LEMBRETE, consulta), false);
  assert.equal(marcaDeLembreteVale(null, consulta), false);
  assert.equal(marcaDeLembreteVale('2026-12-23T13:00:00Z', ''), false);
});

test('Google: o id do evento é fixo, aceito pelo Google e diferente por pessoa e por banco', () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://a.test';
  const id = idDoEvento(7, 3);
  assert.match(id, /^[a-v0-9]{5,1024}$/);
  assert.equal(idDoEvento(7, 3), id);
  assert.notEqual(idDoEvento(7, 4), id);
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://b.test';
  assert.notEqual(idDoEvento(7, 3), id);
});

test('Google: o que ocupa e o que não ocupa o horário', () => {
  const fuso = 'America/Sao_Paulo';
  const hora = { id: 'a', start: { dateTime: '2027-01-05T10:00:00-03:00' }, end: { dateTime: '2027-01-05T11:00:00-03:00' } };
  assert.deepEqual(horarioOcupado(hora, fuso), { inicio: '2027-01-05T13:00:00.000Z', fim: '2027-01-05T14:00:00.000Z' });
  assert.deepEqual(horarioOcupado({ id: 'b', start: { date: '2027-01-05' }, end: { date: '2027-01-06' } }, fuso), { inicio: '2027-01-05T03:00:00.000Z', fim: '2027-01-06T03:00:00.000Z' });
  assert.equal(horarioOcupado({ ...hora, transparency: 'transparent' }, fuso), null);
  assert.equal(horarioOcupado({ ...hora, status: 'cancelled' }, fuso), null);
  assert.equal(horarioOcupado({ ...hora, extendedProperties: { private: { ortus_agendamento: '9' } } }, fuso), null);
});

test('configuração: o que é obrigatório e o que é só aviso', () => {
  const tudo = {
    env: {
      NEXT_PUBLIC_SUPABASE_URL: 'x', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'x', SUPABASE_SERVICE_ROLE_KEY: 'x', CRON_SECRET: 'x', RESEND_API_KEY: 'x', RESEND_FROM_EMAIL: 'x',
      ORTUS_CHAVE_CIFRA: 'x', R2_ACCOUNT_ID: 'x', R2_ACCESS_KEY_ID: 'x', R2_SECRET_ACCESS_KEY: 'x', ALERTA_EMAILS: 'x', NEXT_PUBLIC_SUPORTE_WHATSAPP_1: 'x',
    },
    endereco: 'configurado', segredos: 'nenhum', pagamento: null, redesComCobranca: 0, planosAVenda: 3, googleIncompleto: false,
  };
  const chaves = (mudanca) => conferirConfiguracao({ ...tudo, ...mudanca, env: { ...tudo.env, ...mudanca.env } }).map((i) => `${i.nivel}:${i.chave}`);
  assert.deepEqual(chaves({}), []);
  assert.deepEqual(chaves({ endereco: 'nenhum' }), ['obrigatorio:endereco']);
  assert.deepEqual(chaves({ endereco: 'vercel' }), ['aviso:endereco']);
  assert.deepEqual(chaves({ pagamento: 'Falta o token.' }), ['aviso:pagamento']);
  assert.deepEqual(chaves({ pagamento: 'Falta o token.', redesComCobranca: 2 }), ['obrigatorio:pagamento']);
  assert.deepEqual(chaves({ env: { R2_ACCOUNT_ID: '' } }), ['obrigatorio:arquivos']);
  assert.deepEqual(chaves({ env: { R2_ACCOUNT_ID: '', R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '' } }), ['aviso:arquivos']);
  assert.deepEqual(chaves({ env: { ORTUS_CHAVE_CIFRA: '' } }), ['aviso:cifra']);
  assert.deepEqual(chaves({ env: { ORTUS_CHAVE_CIFRA: '' }, segredos: 'ilegivel' }), ['obrigatorio:cifra']);
  assert.deepEqual(chaves({ env: { RESEND_API_KEY: '', TWILIO_FROM: 'x' } }), ['obrigatorio:email', 'aviso:sms']);
});

test('endereço do site: próprio, depois o da Vercel, nunca o da requisição', () => {
  const pedido = new Request('https://outro-site.test/api/x', { headers: { origin: 'https://outro-site.test' } });
  comAmbiente({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://ortus.exemplo/', VERCEL_PROJECT_PRODUCTION_URL: 'x.vercel.app' });
  assert.deepEqual(enderecoPublico(), { url: 'https://ortus.exemplo', fonte: 'configurado' });
  // Escrito sem protocolo, com caminho ou errado: link de e-mail nunca sai quebrado.
  comAmbiente({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: ' ortus.exemplo/login ' });
  assert.equal(enderecoPublico().url, 'https://ortus.exemplo');
  comAmbiente({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'http://' });
  assert.deepEqual(enderecoPublico(), { url: '', fonte: 'nenhum' });
  comAmbiente({ NODE_ENV: 'production', VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'x.vercel.app', VERCEL_URL: 'x-abc.vercel.app' });
  assert.equal(origemDoApp(pedido), 'https://x.vercel.app');
  comAmbiente({ NODE_ENV: 'production', VERCEL_ENV: 'preview', VERCEL_PROJECT_PRODUCTION_URL: 'x.vercel.app', VERCEL_URL: 'x-abc.vercel.app' });
  assert.equal(origemDoApp(pedido), 'https://x-abc.vercel.app');
  comAmbiente({ NODE_ENV: 'production' });
  assert.equal(origemDoApp(pedido), '');
  comAmbiente({ NODE_ENV: 'development' });
  assert.equal(origemDoApp(new Request('http://localhost:3105/api/x')), 'http://localhost:3105');
});

/** Troca a rede por `responder` e devolve o que foi pedido. */
async function comResend(responder, fazer) {
  comAmbiente({});
  process.env.RESEND_API_KEY = 're_teste';
  process.env.RESEND_FROM_EMAIL = 'Ortus <x@y.test>';
  const rede = globalThis.fetch;
  const pedidos = [];
  globalThis.fetch = async (url, op) => {
    const corpo = JSON.parse(op.body);
    const lista = [].concat(corpo);
    pedidos.push({ chave: op.headers['Idempotency-Key'], para: lista.map((e) => e.to[0]) });
    return responder(lista, pedidos.length)
      ?? new Response(JSON.stringify(Array.isArray(corpo) ? { data: lista.map((_, i) => ({ id: `i${i}` })) } : { id: 'i' }), { status: 200 });
  };
  try {
    return { r: await fazer(), pedidos };
  } finally {
    globalThis.fetch = rede;
  }
}
const mensagens = (...nomes) => nomes.map((n) => ({ para: `${n}@x.test`, assunto: n, texto: 't' }));
const recusar = (status, corpo) => new Response(JSON.stringify(corpo), { status });

test('e-mail em lote: um endereço recusado e o fim da cota não seguram os outros', async () => {
  const ruim = await comResend((lista) => (lista.some((e) => e.to[0] === 'ruim@x.test') ? recusar(422, { name: 'validation_error', message: 'Invalid to' }) : null),
    () => enviarEmails(mensagens('a', 'b', 'ruim', 'c')));
  assert.deepEqual(ruim.r.map((x) => x.ok), [true, true, false, true]);
  assert.equal(ruim.r[2].recusado, true);
  let cabe = 2;
  const cota = await comResend((lista) => {
    if (lista.length > cabe) return recusar(429, { name: 'daily_quota_exceeded' });
    cabe -= lista.length;
    return null;
  }, () => enviarEmails(mensagens('a', 'b', 'c', 'd')));
  assert.equal(cota.r.filter((x) => x.ok).length, 2);
  assert.ok(cota.r.filter((x) => !x.ok).every((x) => x.adiado === true && x.cota === true));
});

test('e-mail em lote: remetente errado para em poucas chamadas, sem culpar todos os endereços', async () => {
  const { r, pedidos } = await comResend(() => recusar(422, { name: 'validation_error', message: 'Invalid from' }),
    () => enviarEmails(mensagens(...Array.from({ length: 32 }, (_, i) => `p${i}`))));
  assert.equal(r.filter((x) => x.recusado).length, 5);
  assert.equal(r.filter((x) => x.adiado).length, 27);
  assert.ok(pedidos.length < 15, `${pedidos.length} chamadas`);
});

test('e-mail: domínio não verificado, chave errada e servidor sem rede não são culpa do endereço', async () => {
  const semDominio = await comResend(() => recusar(403, { name: 'validation_error', message: 'The domain is not verified' }), () => enviarEmails(mensagens('a', 'b')));
  assert.ok(semDominio.r.every((x) => !x.ok && x.geral === true && !x.recusado && x.status === 403), JSON.stringify(semDominio.r));
  // O pedido nem saiu: não há risco de o e-mail ter ido.
  const semRede = await comResend(() => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); }, () => enviarEmails(mensagens('a'), { ate: Date.now() + 5000 }));
  assert.ok(semRede.r[0].geral === true && !semRede.r[0].incerto, JSON.stringify(semRede.r));
  // Este saiu e ninguém sabe o que houve: pode ter ido.
  const semResposta = await comResend(() => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); }, () => enviarEmails(mensagens('a'), { ate: Date.now() + 5000 }));
  assert.ok(semResposta.r[0].incerto === true && !semResposta.r[0].geral, JSON.stringify(semResposta.r));
  // Sem resposta e, na segunda tentativa, sem rede: a primeira continua podendo ter ido.
  const depoisCaiu = await comResend((_, vez) => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: vez === 1 ? 'ECONNRESET' : 'ENOTFOUND' } }); }, () => enviarEmails(mensagens('a'), { ate: Date.now() + 5000 }));
  assert.ok(depoisCaiu.r[0].incerto === true && !depoisCaiu.r[0].geral, JSON.stringify(depoisCaiu));
});

test('e-mail em lote: com semRepetir o mesmo lote leva a mesma chave; sem ele, cada envio tem a sua', async () => {
  const mandar = async (semRepetir) => (await comResend(() => null, () => enviarEmails(mensagens('a', 'b'), { semRepetir }))).pedidos[0].chave;
  assert.equal(await mandar(true), await mandar(true));
  assert.notEqual(await mandar(false), await mandar(false));
});

test('endereço que a Resend não aceita nem entra no lote, e fixo não recebe SMS', () => {
  assert.ok(emailValido('Ana.Maria+x@clinica.com.br'));
  for (const ruim of ['ana', 'ana@x', 'ana..b@x.com', 'joão@x.com', 'ana@x.com, bia@x.com', '.ana@x.com', '']) assert.equal(emailValido(ruim), false, ruim);
  assert.ok(recebeSms('(11) 98888-7777') && recebeSms('+55 11 98888-7777'));
  for (const ruim of ['(11) 3333-4444', '98888-7777', '', null]) assert.equal(recebeSms(ruim), false);
});

/** O pedaço do banco que a rotina de lembretes usa: uma clínica, as consultas de amanhã e as marcas. */
function bancoDeLembretes(consultas) {
  const marcas = [];
  const linhas = { clinicas: [{ id: 1, nome: 'Clínica', rede_id: null, fuso_horario: null }], agendamentos: consultas, lembretes_agenda: marcas, configuracoes_clinica: [] };
  const from = (tabela) => {
    const filtros = [];
    let acao = () => null;
    const filtrar = (vale) => (coluna, valor) => { filtros.push((l) => vale(l[coluna], valor)); return q; };
    const achadas = () => linhas[tabela].filter((l) => filtros.every((f) => f(l)));
    const q = {
      eq: filtrar((a, b) => a === b), in: filtrar((a, b) => b.includes(a)), lt: filtrar((a, b) => a < b), gte: filtrar((a, b) => a >= b),
      upsert: (novas) => {
        acao = () => {
          const entram = novas.filter((n) => !marcas.some((m) => m.agendamento_id === n.agendamento_id && m.canal === n.canal));
          marcas.push(...entram.map((n) => ({ lote: null, updated_at: new Date().toISOString(), ...n })));
          return entram;
        };
        return q;
      },
      update: (campos) => { acao = () => achadas().map((l) => Object.assign(l, campos)); return q; },
      delete: () => { acao = () => { const fora = achadas(); fora.forEach((l) => marcas.splice(marcas.indexOf(l), 1)); return fora; }; return q; },
      then: (certo, errado) => Promise.resolve({ data: structuredClone(acao() ?? achadas()), error: null }).then(certo, errado),
    };
    for (const passo of ['select', 'or', 'order', 'range']) q[passo] = () => q;
    return q;
  };
  return { admin: { from, rpc: async () => ({ data: true, error: null }) }, marcas };
}

test('lembretes: o pedaço do lote que ficou sem resposta é refeito, e ninguém fica marcado sem ter recebido', async () => {
  const { processarLembretes24h } = await import('@/lib/lembretesServidor');
  const erros = console.error;
  console.error = () => {};
  try {
    // Sem resposta, a Resend pode ter entregado ou não. Nos dois casos cada um recebe uma vez.
    for (const entregou of [false, true]) {
      const amanha = (hora) => new Date(Date.parse('2027-03-10T11:00:00Z') + hora * 3_600_000).toISOString();
      const consultas = ['ana', 'recusado', 'bia', 'caio'].map((nome, i) => ({
        id: i + 1, clinica_id: 1, data_hora: amanha(i), status: 'agendado', tipo_registro: null, observacoes: null, pacientes: { nome, email: `${nome}@x.test`, telefone: null, clinica_id: 1 },
      }));
      const { admin, marcas } = bancoDeLembretes(consultas);
      const receberam = [];
      const vistas = new Set();
      let fora = true;
      const passada = () => comResend((lista) => {
        // A chamada com um endereço recusado não entrega nenhum: o lote é partido ao meio até sobrar só ele.
        if (lista.some((e) => e.to[0] === 'recusado@x.test')) return recusar(422, { name: 'validation_error', message: 'Invalid to' });
        const chave = JSON.stringify(lista);
        if ((!fora || entregou) && !vistas.has(chave)) { vistas.add(chave); receberam.push(...lista.map((e) => e.to[0])); }
        if (fora) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
        return null;
      }, () => processarLembretes24h(admin, { enviar: true, agora: new Date('2027-03-09T13:00:00Z') }));
      const { r: caiu } = await passada();
      assert.deepEqual([caiu.resumo.enviados_email, caiu.resumo.erros, caiu.resumo.pendentes], [0, 1, 3]);
      // Horas depois: a reserva venceu e a Resend voltou. A agenda não mudou.
      fora = false;
      marcas.forEach((m) => { m.updated_at = new Date(Date.now() - 3_600_000).toISOString(); });
      const { r: voltou } = await passada();
      assert.deepEqual(receberam.sort(), ['ana@x.test', 'bia@x.test', 'caio@x.test'], `entregou: ${entregou}`);
      assert.deepEqual([voltou.resumo.enviados_email, voltou.resumo.ja_enviados, voltou.resumo.recusados], [3, 0, 1]);
    }
  } finally {
    console.error = erros;
  }
});

test('lembretes: lote que pode já ter ido continua em dúvida se, na volta, a cota acabou ou a Resend está fora', async () => {
  const { processarLembretes24h } = await import('@/lib/lembretesServidor');
  const erros = console.error;
  console.error = () => {};
  try {
    const naVolta = [recusar.bind(null, 429, { name: 'daily_quota_exceeded', message: 'You have reached your daily email sending quota.' }), recusar.bind(null, 503, { name: 'service_unavailable', message: 'x' })];
    for (const responder of naVolta) {
      const consulta = (id) => ({ id, clinica_id: 1, data_hora: `2027-03-10T1${id}:00:00Z`, status: 'agendado', tipo_registro: null, observacoes: null, pacientes: { nome: `P${id}`, email: `p${id}@x.test`, telefone: null, clinica_id: 1 } });
      const consultas = [1, 2].map(consulta);
      const { admin, marcas } = bancoDeLembretes(consultas);
      const receberam = [];
      const vistas = new Set();
      const passada = (falha) => comResend((lista) => {
        const jaFalhou = falha === 'some' ? null : falha?.();
        if (jaFalhou) return jaFalhou;
        const chave = JSON.stringify(lista);
        if (!vistas.has(chave)) { vistas.add(chave); receberam.push(...lista.map((e) => e.to[0])); }
        if (falha === 'some') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
        return null;
      }, () => processarLembretes24h(admin, { enviar: true, agora: new Date('2027-03-09T13:00:00Z') }));
      const horasDepois = () => marcas.forEach((m) => { m.updated_at = new Date(Date.now() - 3_600_000).toISOString(); });
      // A Resend entregou e a resposta se perdeu.
      await passada('some');
      horasDepois();
      const { r } = await passada(responder);
      assert.equal(r.ok, false);
      horasDepois();
      // Entrou uma consulta nova: refeito junto com ela, o lote seria outro, e os dois receberiam de novo.
      consultas.push(consulta(3));
      await passada();
      assert.deepEqual(receberam.sort(), ['p1@x.test', 'p2@x.test', 'p3@x.test']);
    }
  } finally {
    console.error = erros;
  }
});

test('lembretes: horário que passa a outro paciente no meio da passada não vai para quem desistiu', async () => {
  const { processarLembretes24h } = await import('@/lib/lembretesServidor');
  const consultas = [1, 2].map((id) => ({
    id, clinica_id: 1, paciente_id: `p${id}`, data_hora: `2027-03-10T1${id}:00:00Z`, status: 'agendado', tipo_registro: null, observacoes: null,
    pacientes: { nome: `P${id}`, email: `p${id}@x.test`, telefone: null, clinica_id: 1 },
  }));
  const { admin, marcas } = bancoDeLembretes(consultas);
  // A recepção troca o paciente da primeira consulta entre a leitura da agenda e o envio.
  let trocou = false;
  const de = admin.from;
  admin.from = (tabela) => {
    if (tabela === 'lembretes_agenda' && !trocou) { trocou = true; Object.assign(consultas[0], { paciente_id: 'p9', pacientes: { nome: 'P9', email: 'p9@x.test', telefone: null, clinica_id: 1 } }); }
    return de(tabela);
  };
  const receberam = [];
  const passada = () => comResend((lista) => { receberam.push(...lista.map((e) => e.to[0])); return null; }, () => processarLembretes24h(admin, { enviar: true, agora: new Date('2027-03-09T13:00:00Z') }));
  await passada();
  assert.deepEqual(receberam, ['p2@x.test']);
  // Sem marca, a passada seguinte avisa quem ficou com o horário.
  assert.equal(marcas.some((m) => m.agendamento_id === 1), false);
  await passada();
  assert.deepEqual(receberam, ['p2@x.test', 'p9@x.test']);
});

test('compra paga: resposta do banco que se perde não apaga o login de quem pagou', async () => {
  const { criarContaDoPedido } = await import('@/lib/assinaturasServidor');
  const erros = console.error;
  console.error = () => {};
  /** Uma tentativa em que `assinatura_provisionar` responde isto. Devolve se a conta nasceu e quantos logins sobraram. */
  const tentar = async (resposta) => {
    const logins = new Set();
    const nada = { data: null, error: null, count: 0 };
    const tabela = () => { const q = new Proxy({}, { get: (_, nome) => (nome === 'then' ? (certo, errado) => Promise.resolve(nada).then(certo, errado) : () => q) }); return q; };
    const admin = {
      from: tabela,
      rpc: async (nome) => (nome === 'assinatura_pedido_reservar' ? { data: { email: 'dono@x.test', responsavel_nome: 'Dono' }, error: null } : nome === 'assinatura_provisionar' ? resposta : nada),
      auth: { admin: {
        createUser: async () => { logins.add('u1'); return { data: { user: { id: 'u1' } }, error: null }; },
        deleteUser: async (id) => { logins.delete(id); return { error: null }; },
      } },
    };
    return [(await criarContaDoPedido(admin, 'p1')).feito, logins.size];
  };
  try {
    // Não se sabe se a clínica nasceu: o login fica, e a tentativa seguinte (ou o link de acesso) parte dele.
    assert.deepEqual(await tentar({ data: null, error: { message: 'TypeError: fetch failed', code: '' }, status: 0 }), [false, 1]);
    assert.deepEqual(await tentar({ data: null, error: { message: 'FetchError: other side closed', code: 'UND_ERR_SOCKET' }, status: 0 }), [false, 1]);
    assert.deepEqual(await tentar({ data: null, error: { message: 'upstream request timeout' }, status: 504 }), [false, 1]);
    assert.deepEqual(await tentar({ data: null, error: { message: 'Could not connect with the database', code: 'PGRST001' }, status: 503 }), [false, 1]);
    // O banco recusou: nada nasceu, e um login sem clínica não fica segurando o e-mail.
    assert.deepEqual(await tentar({ data: null, error: { message: 'duplicate key value', code: '23505' }, status: 409 }), [false, 0]);
  } finally {
    console.error = erros;
  }
});

/** Banco e Mercado Pago de mentira: cada um responde o que o caso pedir. */
async function comCredenciais({ banco, conta, pagamentos }, fazer) {
  const rede = globalThis.fetch;
  const guardadas = Object.fromEntries(['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'ORTUS_CHAVE_CIFRA', 'MERCADOPAGO_ACCESS_TOKEN', 'MERCADOPAGO_WEBHOOK_SECRET', 'ORTUS_TESTE_URL_PAGAMENTO'].map((n) => [n, process.env[n]]));
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'x', ORTUS_CHAVE_CIFRA: 'chave-de-teste-das-integracoes', MERCADOPAGO_ACCESS_TOKEN: 'APP_USR-do-servidor', MERCADOPAGO_WEBHOOK_SECRET: 'segredo-do-servidor' });
  delete process.env.ORTUS_TESTE_URL_PAGAMENTO;
  globalThis.fetch = async (alvo) => {
    const url = String(alvo?.url || alvo);
    if (url.includes('/rest/v1/plataforma_integracoes')) return banco();
    if (url.endsWith('/users/me')) return conta();
    if (url.includes('/v1/payments/search')) return (pagamentos ?? conta)();
    throw new TypeError(`pedido fora do teste: ${url}`);
  };
  try { return await fazer(); } finally {
    globalThis.fetch = rede;
    for (const [n, v] of Object.entries(guardadas)) if (v === undefined) delete process.env[n]; else process.env[n] = v;
  }
}
const respostaJson = (status, corpo) => () => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });

test('credencial do Mercado Pago: banco sem resposta é diferente de não ter credencial', async () => {
  await assert.rejects(comCredenciais({ banco: respostaJson(503, { code: '57014', message: 'canceling statement due to statement timeout' }) }, credenciaisMercadoPagoEmUso));
  await assert.rejects(comCredenciais({ banco: respostaJson(503, { code: '57014', message: 'canceling statement due to statement timeout' }) }, () => mercadoPago.pendencia()));
  const semLinha = await comCredenciais({ banco: respostaJson(200, []) }, credenciaisMercadoPagoEmUso);
  assert.deepEqual(semLinha, { accessToken: 'APP_USR-do-servidor', webhookSecret: 'segredo-do-servidor', origem: 'ambiente' });
  const semTabela = await comCredenciais({ banco: respostaJson(404, { code: 'PGRST205', message: "Could not find the table 'public.plataforma_integracoes' in the schema cache" }) }, credenciaisMercadoPagoEmUso);
  assert.equal(semTabela.origem, 'ambiente');
  const doPainel = await comCredenciais({ banco: () => respostaJson(200, [{ ativo: true, segredo_cifrado: cifrar(JSON.stringify({ access_token: 'APP_USR-do-painel', webhook_secret: 's' })) }])() }, credenciaisMercadoPagoEmUso);
  assert.deepEqual([doPainel.accessToken, doPainel.origem], ['APP_USR-do-painel', 'painel']);
});

test('credencial do Mercado Pago: recusada conta como não configurada; provedor fora do ar, não', async () => {
  const banco = respostaJson(200, []);
  let vez = 0;
  // Um token por caso: o que o provedor disse de cada um fica guardado por alguns minutos.
  const pendencia = (casos) => comCredenciais({ banco, ...casos }, () => { process.env.MERCADOPAGO_ACCESS_TOKEN = `APP_USR-caso-${vez += 1}`; return mercadoPago.pendencia(); });
  assert.equal(await pendencia({ conta: respostaJson(200, { tags: ['normal'] }) }), null);
  assert.match(await pendencia({ conta: respostaJson(401, { message: 'invalid_token' }) }), /não aceita o Access Token/);
  // Sem permissão para ler a conta, mas os pagamentos respondem: dá para cobrar.
  assert.equal(await pendencia({ conta: respostaJson(403, {}), pagamentos: respostaJson(200, { results: [] }) }), null);
  assert.match(await pendencia({ conta: respostaJson(403, {}), pagamentos: respostaJson(403, {}) }), /não aceita o Access Token/);
  assert.equal(await pendencia({ conta: respostaJson(503, {}) }), null);
  assert.equal(await pendencia({ conta: () => { throw new TypeError('fetch failed'); } }), null);
  assert.equal(await comCredenciais({ banco, conta: respostaJson(401, {}) }, () => credencialRecusada('APP_USR-public-key')), true);
  assert.equal(await credencialRecusada(''), false);
});

test('e-mail de cobrança que perdeu o sentido não sai', () => {
  assert.equal(avisoSemSentido('fatura_gerada', 'aberta', 'ativa'), null);
  assert.equal(avisoSemSentido('fatura_atrasada', 'estornada', 'em_atraso'), null);
  assert.match(avisoSemSentido('fatura_gerada', 'paga', 'ativa'), /já foi paga/);
  assert.match(avisoSemSentido('fatura_gerada', undefined, 'ativa'), /já foi paga ou cancelada/);
  assert.match(avisoSemSentido('fatura_gerada', 'aberta', 'cancelada'), /encerrada/);
  assert.match(avisoSemSentido('fatura_atrasada', 'aberta', 'sem_cobranca'), /desligada/);
  assert.match(avisoSemSentido('fatura_atrasada', 'aberta', 'bloqueada'), /modo de consulta/);
  assert.equal(avisoSemSentido('acesso_bloqueado', 'aberta', 'bloqueada'), null);
  assert.match(avisoSemSentido('acesso_bloqueado', 'aberta', 'em_atraso'), /já saiu/);
  assert.equal(avisoSemSentido('acesso_reaberto', undefined, 'ativa'), null);
  assert.match(avisoSemSentido('acesso_reaberto', undefined, 'bloqueada'), /voltou/);
  assert.match(avisoSemSentido('acesso_reaberto', undefined, undefined), /não existe/);
});

test('modo de consulta: quem não paga lê que é com quem administra a clínica principal', () => {
  const aviso = avisoDaAssinatura({ estado: 'bloqueada', admin: false, pode_gravar: false });
  assert.match(aviso.texto, /quem administra a clínica principal/);
  assert.equal(aviso.acao, false);
});

test('modelos de documento de fábrica: sem remédio, sem dose e sem CID', () => {
  for (const m of MODELOS_DOCUMENTO_PADRAO) assert.doesNotMatch(m.conteudo, /\d+ ?mg|comprimido|\bCID\b|amoxicilina|dipirona/i, m.id);
  assert.equal(modelosDaClinica(undefined), MODELOS_DOCUMENTO_PADRAO);
  assert.deepEqual(modelosDaClinica([]), []);
});

test('modelos de documento: o de fábrica antigo, guardado sem mudança, também perde o remédio', () => {
  const antigo = 'RECEITUÁRIO\n\nPaciente: {{paciente_nome}}\nCPF: {{paciente_cpf}}\nData: {{data}}\n\nUSO ORAL:\n\n1. Amoxicilina 500mg ----------------------- 1 caixa\n   Tomar 1 comprimido de 8 em 8 horas por 7 dias.\n\n2. Dipirona Sódica 500mg ------------------ 1 caixa\n   Tomar 1 comprimido em caso de dor ou febre (6/6h).\n\n___________________\nProfissional responsável';
  const [receita, minha] = modelosDaClinica([
    { id: 'doc_receita_1', tipo: 'receita', nome: 'Receituário Padrão', conteudo: antigo },
    { id: 'doc_receita_1', tipo: 'receita', nome: 'Minha', conteudo: 'Ibuprofeno 600mg, se tiver dor.' },
  ]);
  assert.doesNotMatch(receita.conteudo, /Amoxicilina|Dipirona/);
  // O texto que a clínica escreveu fica como está.
  assert.equal(minha.conteudo, 'Ibuprofeno 600mg, se tiver dor.');
});
