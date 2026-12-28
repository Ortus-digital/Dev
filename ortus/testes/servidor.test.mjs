// Regras do servidor que não dependem de banco nem de rede.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ambiente = { ...process.env };
const comAmbiente = (valores) => {
  for (const nome of ['NEXT_PUBLIC_APP_URL', 'NODE_ENV']) delete process.env[nome];
  Object.assign(process.env, valores);
};
test.after(() => { for (const nome of Object.keys(process.env)) delete process.env[nome]; Object.assign(process.env, ambiente); });

const { conferirConfiguracao } = await import('@/api/src/saude/configuracao');
const { enderecoPublico, origemDoApp } = await import('@/api/src/comum/origemApp');
const { MODELOS_DOCUMENTO_PADRAO, modelosDaClinica } = await import('@/lib/modelosDocumento');
const { emailValido, enviarEmails } = await import('@/api/src/email/email');
const { recebeSms } = await import('@/lib/telefoneSms');
const { avisoDaAssinatura, avisoSemSentido } = await import('@/lib/assinaturas');

test('configuração: o que é obrigatório e o que é só aviso', () => {
  const tudo = {
    env: {
      DATABASE_URL: 'x', ORTUS_JWT_SEGREDO: 'x', CRON_SECRET: 'x', RESEND_API_KEY: 'x', RESEND_FROM_EMAIL: 'x',
      ORTUS_CHAVE_CIFRA: 'x', R2_ACCOUNT_ID: 'x', R2_ACCESS_KEY_ID: 'x', R2_SECRET_ACCESS_KEY: 'x', ALERTA_EMAILS: 'x',
    },
    endereco: 'configurado', pastaAceitaArquivo: true, segredos: 'nenhum', pagamento: null, redesComCobranca: 0, planosAVenda: 3, googleIncompleto: false,
  };
  const chaves = (mudanca) => conferirConfiguracao({ ...tudo, ...mudanca, env: { ...tudo.env, ...mudanca.env } }).map((i) => `${i.nivel}:${i.chave}`);
  assert.deepEqual(chaves({}), []);
  assert.deepEqual(chaves({ endereco: 'nenhum' }), ['obrigatorio:endereco']);
  assert.deepEqual(chaves({ env: { DATABASE_URL: '' } }), ['obrigatorio:banco']);
  assert.deepEqual(chaves({ env: { ORTUS_JWT_SEGREDO: ' ' } }), ['obrigatorio:login']);
  assert.deepEqual(chaves({ pagamento: 'Falta o token.' }), ['aviso:pagamento']);
  assert.deepEqual(chaves({ pagamento: 'Falta o token.', redesComCobranca: 2 }), ['obrigatorio:pagamento']);
  assert.deepEqual(chaves({ env: { R2_ACCOUNT_ID: '' } }), ['obrigatorio:arquivos']);
  // Sem o R2, os arquivos precisam de uma pasta de verdade, em que a API grave.
  const semR2 = { R2_ACCOUNT_ID: '', R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '' };
  assert.deepEqual(chaves({ env: { ...semR2, ORTUS_ARQUIVOS_PASTA: '/var/lib/ortus/arquivos' } }), ['aviso:arquivos']);
  assert.deepEqual(chaves({ env: { ...semR2, ORTUS_ARQUIVOS_PASTA: '/var/lib/ortus/arquivos' }, pastaAceitaArquivo: false }), ['obrigatorio:arquivos']);
  for (const pasta of [undefined, '', 'arquivos', './arquivos']) assert.deepEqual(chaves({ env: { ...semR2, ORTUS_ARQUIVOS_PASTA: pasta } }), ['obrigatorio:arquivos'], String(pasta));
  assert.deepEqual(chaves({ env: { ORTUS_CHAVE_CIFRA: '' } }), ['aviso:cifra']);
  assert.deepEqual(chaves({ env: { ORTUS_CHAVE_CIFRA: '' }, segredos: 'ilegivel' }), ['obrigatorio:cifra']);
  assert.deepEqual(chaves({ env: { RESEND_API_KEY: '', TWILIO_FROM: 'x' } }), ['obrigatorio:email', 'aviso:sms']);
});

test('endereço do site: só o configurado, nunca o da requisição', () => {
  const pedido = { headers: { host: 'outro-site.test', 'x-forwarded-host': 'outro-site.test', origin: 'https://outro-site.test' } };
  comAmbiente({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://ortus.exemplo/' });
  assert.deepEqual(enderecoPublico(), { url: 'https://ortus.exemplo', fonte: 'configurado' });
  assert.equal(origemDoApp(pedido), 'https://ortus.exemplo');
  // Escrito sem protocolo, com caminho ou errado: link de e-mail nunca sai quebrado.
  comAmbiente({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: ' ortus.exemplo/login ' });
  assert.equal(enderecoPublico().url, 'https://ortus.exemplo');
  comAmbiente({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'http://' });
  assert.deepEqual(enderecoPublico(), { url: '', fonte: 'nenhum' });
  // Sem configurar, em produção não há link nenhum: melhor avisar do que mandar o endereço de quem pediu.
  comAmbiente({ NODE_ENV: 'production' });
  assert.equal(origemDoApp(pedido), '');
  comAmbiente({ NODE_ENV: 'development' });
  assert.equal(origemDoApp({ headers: { host: 'localhost:3105' } }), 'http://localhost:3105');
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
