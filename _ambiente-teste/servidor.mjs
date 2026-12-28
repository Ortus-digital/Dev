// Ambiente local de teste do Ortus. Sobe tudo o que o site precisa, em 127.0.0.1:
//
//   node servidor.mjs
//
//   - o Postgres (postgres.mjs), com o banco refeito e as contas de exemplo;
//   - a API de verdade (../ortus/api, já compilada com `npm run build`), ligada a ele;
//   - e imita só o que é de fora: a Resend, o R2 (S3), o provedor de pagamento e o Google.
//
// Variáveis: PORTA (54321), PORTA_API (3510), BANCO (ortus), SEM_API=1 (só os de mentira).
// Nada daqui toca serviço externo nem o banco de produção.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { pg, refazer, subir, urlDaApi, urlDeTeste } from './postgres.mjs';
import { semear, USUARIOS } from './seed.mjs';
import { criarProvedorFalso } from './provedor.mjs';
import { criarGoogleFalso } from './google.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const PASTA_API = path.join(AQUI, '..', 'ortus', 'api');
const PORTA = Number(process.env.PORTA || 54321);
const PORTA_API = Number(process.env.PORTA_API || 3510);
const BANCO = process.env.BANCO || 'ortus';
const SEM_API = process.env.SEM_API === '1';
// Endereço que sai nos links (e-mail, tela de pagamento). Nos ambientes publicados
// (develop, staging) é o https do proxy; o servidor continua escutando só em 127.0.0.1.
const BASE = (process.env.BASE_PUBLICA || `http://127.0.0.1:${PORTA}`).replace(/\/$/, '');
// Ambiente publicado (DEMO_PUBLICA=1): sem SQL aberto nem controles de teste,
// caixa de e-mails só para leitura, memória com teto. O banco e a API dele são outros serviços da VM.
const DEMO = process.env.DEMO_PUBLICA === '1';
if (DEMO) {
  const faltam = ['S3_CHAVE_DEMO', 'S3_SEGREDO_DEMO'].filter((v) => !String(process.env[v] || '').trim());
  if (faltam.length) {
    console.error(`DEMO_PUBLICA=1 exige ${faltam.join(', ')} no ambiente: os valores locais são públicos.`);
    process.exit(1);
  }
}
const APP_URL = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
const LIMITE_OBJETOS = Number(process.env.LIMITE_OBJETOS_MB || 200) * 1024 * 1024;

/** SQL direto como superusuário (semente e utilitários de teste). Na demonstração não existe. */
let banco = null;
async function sql(texto, params = []) {
  const r = await banco.query(texto, params);
  return { rows: r.rows ?? [], affectedRows: r.rowCount ?? 0 };
}

// ---------------------------------------------------------------------------
// Estado em memória dos serviços falsos
// ---------------------------------------------------------------------------
const estado = {
  emails: [],            // caixa de saída da Resend
  objetos: new Map(),    // `${bucket}/${chave}` -> { bytes, contentType }
  falharResend: null,    // { modo, cabem } quando ligada (ver resendBarrado)
  requisicoes: [],
};
const provedor = criarProvedorFalso({ base: BASE });
const google = criarGoogleFalso({ base: BASE });

/** Caixa de saída. Na demonstração guarda só as últimas 500 mensagens. */
function guardarEmail(mensagem) {
  estado.emails.push(mensagem);
  if (DEMO && estado.emails.length > 500) estado.emails.splice(0, estado.emails.length - 500);
}

function ler(req) {
  return new Promise((resolve, reject) => {
    const partes = [];
    req.on('data', (c) => partes.push(c));
    req.on('end', () => resolve(Buffer.concat(partes)));
    req.on('error', reject);
  });
}

function json(res, status, corpo, extra = {}) {
  const texto = corpo === null || corpo === undefined ? '' : JSON.stringify(corpo);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...CORS, ...extra });
  res.end(texto);
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS',
  'access-control-expose-headers': 'content-range, etag',
};

// ---------------------------------------------------------------------------
// S3 (R2)
// ---------------------------------------------------------------------------
function xml(res, status, texto) {
  res.writeHead(status, { 'content-type': 'application/xml', ...CORS });
  res.end(texto);
}

// Na demonstração, de fora da máquina só entra PUT com link assinado de
// verdade (SigV4, como o R2 confere). Ler, listar e apagar ficam para o site,
// que chama o S3 a partir da própria máquina.
const S3_CHAVE = process.env.S3_CHAVE_DEMO || '';
const S3_SEGREDO = process.env.S3_SEGREDO_DEMO || '';
const IPS_INTERNOS = (process.env.IPS_INTERNOS || '127.,10.,::1').split(',').map((s) => s.trim()).filter(Boolean);

/** Veio da própria máquina? Sem X-Real-IP o pedido não passou pelo Nginx (só quem está na máquina alcança 127.0.0.1). */
function interno(req) {
  const ip = String(req.headers['x-real-ip'] || '').trim();
  if (!ip) return true;
  return IPS_INTERNOS.some((p) => ip === p || ip.startsWith(p));
}

const rfc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (chave, texto) => crypto.createHmac('sha256', chave).update(texto).digest();

function assinaturaS3Valida(req) {
  const bruto = String(req.url || '');
  const i = bruto.indexOf('?');
  const caminho = i < 0 ? bruto : bruto.slice(0, i);
  const q = new URLSearchParams(i < 0 ? '' : bruto.slice(i + 1));
  const credencial = (q.get('X-Amz-Credential') || '').split('/');
  const data = q.get('X-Amz-Date') || '';
  const expira = Number(q.get('X-Amz-Expires') || 0);
  const cabecalhos = (q.get('X-Amz-SignedHeaders') || '').split(';').filter(Boolean);
  const assinatura = q.get('X-Amz-Signature') || '';
  const [chave, dia, regiao, servico, fim] = credencial;
  if (q.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256' || !assinatura || !cabecalhos.includes('host')) return false;
  if (!S3_SEGREDO || chave !== S3_CHAVE || fim !== 'aws4_request' || !/^\d{8}$/.test(dia || '')) return false;
  const m = data.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m || !data.startsWith(dia)) return false;
  const emitido = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (!(expira > 0 && expira <= 3600) || Date.now() > emitido + expira * 1000 || emitido > Date.now() + 5 * 60_000) return false;
  const pares = [];
  for (const [k, v] of q) if (k !== 'X-Amz-Signature') pares.push([rfc3986(k), rfc3986(v)]);
  pares.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  const linhas = cabecalhos.map((h) => `${h}:${String(req.headers[h] ?? '').trim().replace(/\s+/g, ' ')}\n`).join('');
  const canonico = [req.method, caminho, pares.map(([k, v]) => `${k}=${v}`).join('&'), linhas, cabecalhos.join(';'),
    q.get('X-Amz-Content-Sha256') || 'UNSIGNED-PAYLOAD'].join('\n');
  const texto = ['AWS4-HMAC-SHA256', data, `${dia}/${regiao}/${servico}/aws4_request`, crypto.createHash('sha256').update(canonico).digest('hex')].join('\n');
  const k = hmac(hmac(hmac(hmac(`AWS4${S3_SEGREDO}`, dia), regiao), servico), 'aws4_request');
  const esperado = Buffer.from(crypto.createHmac('sha256', k).update(texto).digest('hex'));
  const recebido = Buffer.from(assinatura);
  return esperado.length === recebido.length && crypto.timingSafeEqual(esperado, recebido);
}

async function s3(req, res, url, corpo) {
  if (DEMO && !interno(req)) {
    if (req.method !== 'PUT') return xml(res, 403, '<Error><Code>AccessDenied</Code><Message>Na demonstração, arquivo só se lê pelo site.</Message></Error>');
    if (!assinaturaS3Valida(req)) return xml(res, 403, '<Error><Code>SignatureDoesNotMatch</Code><Message>Link de envio inválido ou vencido.</Message></Error>');
  }
  const resto = decodeURIComponent(url.pathname.replace(/^\/s3\//, ''));
  const barra = resto.indexOf('/');
  const bucket = barra < 0 ? resto : resto.slice(0, barra);
  const chave = barra < 0 ? '' : resto.slice(barra + 1);
  const id = `${bucket}/${chave}`;
  if (!chave && req.method === 'GET') {
    const prefixo = url.searchParams.get('prefix') || '';
    const itens = [...estado.objetos.entries()].filter(([k]) => k.startsWith(`${bucket}/${prefixo}`));
    return xml(res, 200, `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><KeyCount>${itens.length}</KeyCount><IsTruncated>false</IsTruncated>${itens.map(([k, v]) => `<Contents><Key>${k.slice(bucket.length + 1)}</Key><Size>${v.bytes.length}</Size><LastModified>${v.em}</LastModified></Contents>`).join('')}</ListBucketResult>`);
  }
  if (req.method === 'PUT') {
    // O link assinado amarra tipo e tamanho; o mock recusa o que divergir.
    const declarado = Number(req.headers['content-length'] || corpo.length);
    if (declarado !== corpo.length) return xml(res, 400, '<Error><Code>IncompleteBody</Code></Error>');
    if (DEMO) {
      // Os arquivos moram na memória: a demonstração tem teto e volta a zero quando reinicia.
      let total = corpo.length;
      for (const [chave, obj] of estado.objetos) if (chave !== id) total += obj.bytes.length;
      if (total > LIMITE_OBJETOS) return xml(res, 507, '<Error><Code>QuotaExceeded</Code><Message>A demonstração atingiu o limite de arquivos.</Message></Error>');
    }
    estado.objetos.set(id, { bytes: corpo, contentType: String(req.headers['content-type'] || 'application/octet-stream'), em: new Date().toISOString() });
    res.writeHead(200, { etag: `"${crypto.createHash('md5').update(corpo).digest('hex')}"`, ...CORS });
    return res.end();
  }
  const obj = estado.objetos.get(id);
  if (req.method === 'DELETE') {
    estado.objetos.delete(id);
    res.writeHead(204, CORS);
    return res.end();
  }
  if (!obj) {
    if (req.method === 'HEAD') { res.writeHead(404, CORS); return res.end(); }
    return xml(res, 404, '<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>');
  }
  const cab = { 'content-type': obj.contentType, 'content-length': String(obj.bytes.length), 'last-modified': new Date(obj.em).toUTCString(), etag: '"x"', ...CORS };
  if (req.method === 'HEAD') { res.writeHead(200, cab); return res.end(); }
  const faixa = String(req.headers.range || '').match(/^bytes=(\d+)-(\d*)$/);
  if (faixa) {
    const ini = Number(faixa[1]);
    const fim = Math.min(obj.bytes.length - 1, faixa[2] === '' ? obj.bytes.length - 1 : Number(faixa[2]));
    const parte = obj.bytes.subarray(ini, fim + 1);
    res.writeHead(206, { ...cab, 'content-length': String(parte.length), 'content-range': `bytes ${ini}-${fim}/${obj.bytes.length}` });
    return res.end(parte);
  }
  res.writeHead(200, cab);
  return res.end(obj.bytes);
}

// ---------------------------------------------------------------------------
// Resend falso + utilitários de teste
// ---------------------------------------------------------------------------
/**
 * Falha ligada em /_teste/resend-falha. Sem `modo`, recusa tudo (422). `ritmo`: 429, tente em 1 s. `cota`: 429 do limite do dia.
 * `cabem` diz quantos e-mails ainda passam antes de a falha começar. Devolve true quando já respondeu.
 */
function resendBarrado(res, quantos) {
  const falha = estado.falharResend;
  if (!falha) return false;
  if (quantos <= falha.cabem) { falha.cabem -= quantos; return false; }
  if (falha.modo === 'ritmo') json(res, 429, { statusCode: 429, name: 'rate_limit_exceeded', message: 'Too many requests. You can only make 2 requests per second.' }, { 'retry-after': '1' });
  else if (falha.modo === 'cota') json(res, 429, { statusCode: 429, name: 'daily_quota_exceeded', message: 'You have reached your daily email sending quota.' });
  else json(res, 422, { statusCode: 422, name: 'validation_error', message: 'The recipient address was rejected by the test mailbox.' });
  return true;
}
const ENDERECO_RUIM = /recusado@|bounce@/;

/** Envio em lote: até 100, e um endereço recusado derruba a chamada inteira. */
async function resendLote(req, res, corpo) {
  if (!String(req.headers.authorization || '').startsWith('Bearer re_')) {
    return json(res, 401, { statusCode: 401, name: 'validation_error', message: 'API key is invalid' });
  }
  const pedidos = JSON.parse(corpo.toString('utf8') || '[]');
  if (!Array.isArray(pedidos) || !pedidos.length || pedidos.length > 100) {
    return json(res, 422, { statusCode: 422, name: 'validation_error', message: 'The batch must have between 1 and 100 emails.' });
  }
  if (pedidos.some((p) => [].concat(p.to || []).some((e) => ENDERECO_RUIM.test(e)))) {
    return json(res, 422, { statusCode: 422, name: 'validation_error', message: 'The recipient address was rejected by the test mailbox.' });
  }
  if (resendBarrado(res, pedidos.length)) return undefined;
  const data = pedidos.map((p) => {
    const id = crypto.randomUUID();
    guardarEmail({ origem: 'resend', id, ...p, to: [].concat(p.to || []), em: new Date().toISOString() });
    return { id };
  });
  return json(res, 200, { data });
}

async function resend(req, res, corpo) {
  const pedido = JSON.parse(corpo.toString('utf8') || '{}');
  if (!String(req.headers.authorization || '').startsWith('Bearer re_')) {
    return json(res, 401, { statusCode: 401, name: 'validation_error', message: 'API key is invalid' });
  }
  const para = [].concat(pedido.to || []);
  if (para.some((p) => ENDERECO_RUIM.test(p))) {
    return json(res, 422, { statusCode: 422, name: 'validation_error', message: 'The recipient address was rejected by the test mailbox.' });
  }
  if (resendBarrado(res, 1)) return undefined;
  const id = crypto.randomUUID();
  guardarEmail({ origem: 'resend', id, ...pedido, to: para, em: new Date().toISOString() });
  return json(res, 200, { id });
}

async function utilitarios(req, res, url, corpo) {
  const caminho = url.pathname.replace(/^\/_teste/, '');
  if (caminho === '/emails') {
    if (req.method === 'DELETE') { estado.emails.length = 0; return json(res, 200, { ok: true }); }
    return json(res, 200, estado.emails);
  }
  if (caminho === '/resend-falha') {
    estado.falharResend = url.searchParams.get('ligar') === '1'
      ? { modo: url.searchParams.get('modo') || 'recusa', cabem: Math.max(0, Number(url.searchParams.get('cabem')) || 0) }
      : null;
    return json(res, 200, { falhar: Boolean(estado.falharResend), ...estado.falharResend });
  }
  if (caminho === '/sql' && req.method === 'POST') {
    const { texto, params } = JSON.parse(corpo.toString('utf8'));
    try {
      const r = await sql(texto, params || []);
      return json(res, 200, { linhas: r.rows, afetadas: r.affectedRows });
    } catch (e) {
      return json(res, 400, { erro: e.message, code: e.code, hint: e.hint ?? null });
    }
  }
  if (caminho === '/objetos' && req.method === 'POST') {
    // semeia um objeto: { chave: '<bucket>/<chave>', conteudo, tipo }
    const d = JSON.parse(corpo.toString('utf8') || '{}');
    estado.objetos.set(String(d.chave), { bytes: Buffer.from(String(d.conteudo || 'x')), contentType: d.tipo || 'application/octet-stream', em: new Date().toISOString() });
    return json(res, 200, { ok: true });
  }
  if (caminho === '/objetos') {
    return json(res, 200, [...estado.objetos.entries()].map(([k, v]) => ({ chave: k, bytes: v.bytes.length, tipo: v.contentType })));
  }
  if (caminho === '/requisicoes') return json(res, 200, estado.requisicoes.slice(-200));
  // Imita internet lenta: toda leitura e gravação de dados espera `ms` (0 desliga).
  if (caminho === '/atraso') {
    estado.atrasoMs = Math.max(0, Math.min(15000, Number(url.searchParams.get('ms')) || 0));
    return json(res, 200, { atraso: estado.atrasoMs });
  }
  return json(res, 404, { erro: 'utilitário desconhecido' });
}

// ---------------------------------------------------------------------------
// Caixa de e-mails dos ambientes publicados (só leitura, por endereço)
// ---------------------------------------------------------------------------
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function linksDoEmail(e) {
  if (e.link) return [e.link];
  const achados = new Set();
  for (const m of String(e.html || '').matchAll(/href="(https?:\/\/[^"]+)"/g)) achados.add(m[1].replace(/&amp;/g, '&'));
  return [...achados].slice(0, 6);
}

function caixa(req, res, url) {
  const para = String(url.searchParams.get('para') || '').trim().toLowerCase().slice(0, 200);
  // "Nome <email>" ou só o e-mail: compara o endereço inteiro, nunca um pedaço.
  const endereco = (d) => { const s = String(d).trim().toLowerCase(); const m = s.match(/<([^>]+)>/); return (m ? m[1] : s).trim(); };
  // As contas de exemplo ficam com a caixa fechada: senão qualquer visitante
  // pediria "esqueci a senha" e tomaria a conta de quem está testando.
  const exemplo = Object.values(USUARIOS).some((u) => u.email === para) || /@(maissorriso\.test|bemestar\.test|ortus\.digital)$/.test(para);
  const mensagens = para && !exemplo ? estado.emails.filter((e) => [].concat(e.to || []).some((d) => endereco(d) === para)).reverse() : [];
  const quando = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
  const cartoes = mensagens.map((e) => {
    const links = linksDoEmail(e);
    const corpo = e.html
      ? `<iframe title="Conteúdo do e-mail" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" loading="lazy" srcdoc="${esc(`<base target="_blank">${e.html}`)}"></iframe>`
      : e.text ? `<pre>${esc(e.text)}</pre>` : '';
    return `<article>
<p class="meta">${esc(quando(e.em))} · enviado pelo Ortus</p>
<h2>${esc(e.subject || '(sem assunto)')}</h2>
${links.length ? `<p class="links">${links.map((l) => `<a class="botao" href="${esc(l)}" target="_blank" rel="noopener noreferrer">Abrir link${links.length > 1 ? ` · ${esc(new URL(l).pathname)}` : ''}</a>`).join(' ')}</p>` : ''}
${corpo}
</article>`;
  }).join('\n');
  const pagina = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Caixa de e-mails · Ortus de teste</title>
<style>
:root{color-scheme:light;--borda:#e5e5e5;--texto:#171717;--fraco:#737373}
*{box-sizing:border-box}body{margin:0;background:#fafafa;color:var(--texto);font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:24px;font-weight:600;letter-spacing:-.01em;margin:0 0 4px}h2{font-size:16px;font-weight:600;margin:2px 0 10px}
.aviso{color:var(--fraco);margin:0 0 20px}
form{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 10px}
label{display:block;width:100%;font-size:12px;font-weight:500;color:var(--fraco);margin-bottom:-2px}
input{flex:1 1 260px;height:40px;border:1px solid var(--borda);border-radius:6px;background:#fff;padding:0 12px;font:inherit}
button,.botao{display:inline-flex;align-items:center;height:40px;padding:0 14px;border:0;border-radius:6px;background:#171717;color:#fff;font:600 14px system-ui;text-decoration:none;cursor:pointer}
.exemplos{font-size:12px;color:var(--fraco);margin:0 0 24px;line-height:2}.exemplos a{color:var(--texto);margin-right:10px}
article{background:#fff;border:1px solid var(--borda);border-radius:8px;padding:16px;margin:0 0 14px}
.meta{font-size:12px;color:var(--fraco);margin:0}.links{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 12px}
iframe{width:100%;height:440px;border:1px solid var(--borda);border-radius:6px;background:#fff}
pre{white-space:pre-wrap;font:13px/1.5 ui-monospace,monospace;margin:0}
.vazio{color:var(--fraco);border:1px dashed var(--borda);border-radius:8px;padding:20px;text-align:center}
</style></head><body><main>
<h1>Caixa de e-mails</h1>
<p class="aviso">Ambiente de teste do Ortus: nenhum e-mail sai daqui para a internet. Os e-mails de acesso, convite e senha param nesta caixa. Quem souber o endereço vê as mensagens, então use só endereços de teste. A caixa esvazia a cada publicação.</p>
<form method="get" action="/caixa"><label for="para">E-mail do destinatário</label>
<input id="para" name="para" type="email" required placeholder="nome@exemplo.test" value="${esc(para)}"><button type="submit">Abrir caixa</button></form>
<p class="exemplos">Para ver um e-mail chegando: assine um plano por aqui com um endereço inventado (ex.: voce@exemplo.test), pague na tela de teste e abra a caixa desse endereço.</p>
${exemplo ? `<p class="vazio">${esc(para)} é uma conta de exemplo: a caixa dela fica fechada.</p>` : para ? (cartoes || `<p class="vazio">Nenhum e-mail para ${esc(para)} até agora.</p>`) : ''}
</main></body></html>`;
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-robots-tag': 'noindex, nofollow',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'self'; frame-ancestors 'none'",
  });
  return res.end(pagina);
}

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------
const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', BASE);
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  if (DEMO) {
    // Nada de SQL, semente de arquivo ou controle do provedor pela internet.
    if (url.pathname.startsWith('/_teste') || url.pathname.startsWith('/provedor/_teste') || url.pathname.startsWith('/google/_teste')) {
      return json(res, 404, { erro: 'indisponível na demonstração' });
    }
    // O que só o site usa (e-mail, API do pagamento) não atende quem vem de fora.
    // Do Google falso, só a tela de consentimento atende o navegador.
    const soDoSite = ['/resend/', '/provedor/v1/', '/provedor/checkout/', '/google/token', '/google/revoke', '/google/userinfo', '/google/calendar/'];
    if (!interno(req) && soDoSite.some((p) => url.pathname.startsWith(p))) {
      return json(res, 404, { erro: 'indisponível na demonstração' });
    }
    if (url.pathname === '/caixa' && req.method === 'GET') return caixa(req, res, url);
    if (url.pathname === '/' && req.method === 'GET') { res.writeHead(302, { location: '/caixa' }); return res.end(); }
  }
  try {
    const corpo = await ler(req);
    if (url.pathname.startsWith('/s3/')) return await s3(req, res, url, corpo);
    if (url.pathname === '/resend/emails/batch') return await resendLote(req, res, corpo);
    if (url.pathname === '/resend/emails') return await resend(req, res, corpo);
    if (url.pathname.startsWith('/provedor')) return await provedor.tratar(req, res, url, corpo, json);
    if (url.pathname.startsWith('/google')) return await google.tratar(req, res, url, corpo, json);
    if (url.pathname.startsWith('/_teste')) return await utilitarios(req, res, url, corpo);
    if (url.pathname.startsWith('/api/') && !DEMO) return await repassar(req, res, corpo);
    return json(res, 404, { erro: 'rota desconhecida no ambiente de teste' });
  } catch (e) {
    console.error('ERRO', req.method, url.pathname, e);
    return json(res, 500, { erro: e.message });
  }
});

// ---------------------------------------------------------------------------
// A API de verdade
// ---------------------------------------------------------------------------
/** O Next fala com a API passando por aqui: dá para ver o que foi pedido e imitar internet lenta. */
async function repassar(req, res, corpo) {
  const pedido = corpo.length && String(req.headers['content-type'] || '').includes('json') ? corpo.toString('utf8') : '';
  let resumo = '';
  if (req.url === '/api/dados') { try { const p = JSON.parse(pedido); resumo = ` ${p.op} ${p.tabela} ${JSON.stringify(p.filtros ?? [])}`; } catch { /* não é JSON */ } }
  estado.requisicoes.push(`${req.method} ${req.url}${resumo}`.slice(0, 300));
  if (estado.requisicoes.length > 1000) estado.requisicoes.splice(0, estado.requisicoes.length - 1000);
  if (estado.atrasoMs) await new Promise((seguir) => setTimeout(seguir, estado.atrasoMs));
  await new Promise((seguir) => {
    const ida = http.request({ host: '127.0.0.1', port: PORTA_API, path: req.url, method: req.method, headers: { ...req.headers, 'content-length': String(corpo.length) } }, (volta) => {
      res.writeHead(volta.statusCode, volta.headers);
      volta.pipe(res);
      volta.on('end', seguir);
      volta.on('error', () => { res.destroy(); seguir(); });
    });
    ida.on('error', (e) => { if (!res.headersSent) json(res, 503, { erro: `API fora do ar: ${e.message}` }); seguir(); });
    res.on('close', () => ida.destroy());
    ida.end(corpo);
  });
}

/** As variáveis que o site e a API usam neste ambiente. Os segredos são de mentira e só valem aqui. */
export const VARIAVEIS = {
  DATABASE_URL: urlDaApi(BANCO),
  API_PORT: String(PORTA_API),
  ORTUS_API_URL: `http://127.0.0.1:${PORTA}`,
  ORTUS_JWT_SEGREDO: 'segredo-local-do-login-que-so-vale-neste-ambiente',
  ORTUS_CHAVE_CIFRA: 'chave-local-de-teste-das-integracoes-0001',
  ORTUS_HOMOLOGACAO: '1',
  NEXT_PUBLIC_APP_URL: APP_URL,
  CRON_SECRET: 'segredo-do-agendador-local',
  // O vigia confere a cópia diária do banco aqui, e não na pasta de verdade de quem roda o teste no servidor.
  ORTUS_BACKUP_PASTA: path.join(AQUI, '.copias'),
  RESEND_API_KEY: 're_teste_local_0001',
  RESEND_FROM_EMAIL: 'Ortus <nao-responda@ortus.test>',
  ORTUS_TESTE_URL_RESEND: `${BASE}/resend`,
  R2_ACCOUNT_ID: 'local',
  R2_ACCESS_KEY_ID: 'local',
  R2_SECRET_ACCESS_KEY: 'local',
  R2_BUCKET_PUBLICO: 'ortus-publico',
  R2_BUCKET_PRIVADO: 'ortus-privado',
  ORTUS_TESTE_URL_R2: `${BASE}/s3`,
  PAGAMENTO_PROVEDOR: 'mercadopago',
  MERCADOPAGO_ACCESS_TOKEN: 'TEST-token-local-0001',
  MERCADOPAGO_WEBHOOK_SECRET: 'segredo-do-webhook-local',
  MERCADOPAGO_ACEITAR_TESTE: '1',
  ORTUS_TESTE_URL_PAGAMENTO: `${BASE}/provedor`,
  // Google falso (google.mjs): o servidor e o navegador chegam no mesmo endereço aqui.
  ORTUS_TESTE_URL_GOOGLE: `${BASE}/google`,
  ORTUS_TESTE_URL_GOOGLE_PUBLICA: `${BASE}/google`,
  // Música: o /iniciar só monta o endereço do consentimento, não chama o provedor.
  SPOTIFY_CLIENT_ID: 'teste-spotify',
  SPOTIFY_CLIENT_SECRET: 'segredo-spotify-local',
  YOUTUBE_CLIENT_ID: 'teste-youtube',
  YOUTUBE_CLIENT_SECRET: 'segredo-youtube-local',
  NEXT_PUBLIC_SUPORTE_WHATSAPP_1: '5511900000001',
  NEXT_PUBLIC_SUPORTE_WHATSAPP_2: '5511900000002',
  NEXT_PUBLIC_WHATSAPP_ATIVO: process.env.NEXT_PUBLIC_WHATSAPP_ATIVO || '1',
};

let filha = null;
/** Sobe a API já compilada e espera ela responder. */
async function subirApi() {
  const entrada = path.join(PASTA_API, process.env.API_DIST || 'dist', 'api', 'src', 'main.js');
  if (!fs.existsSync(entrada)) throw new Error('A API não está compilada: rode `npm run build` em ortus/api.');
  // Só o que está em VARIAVEIS: um .env.local de verdade na máquina não chega aqui.
  filha = spawn(process.execPath, [entrada], { cwd: PASTA_API, env: { ...process.env, ...VARIAVEIS, NODE_ENV: 'production' }, stdio: 'inherit' });
  filha.on('exit', (codigo) => { filha = null; if (codigo) { console.error(`a API parou (${codigo})`); process.exit(1); } });
  for (let i = 0; i < 120; i += 1) {
    if (await fetch(`http://127.0.0.1:${PORTA_API}/api/login/eu`).then((r) => r.status === 401, () => false)) return;
    await new Promise((seguir) => setTimeout(seguir, 250));
  }
  throw new Error('a API não respondeu em 30 segundos');
}
for (const sinal of ['SIGINT', 'SIGTERM', 'exit']) process.on(sinal, () => { filha?.kill(); if (sinal !== 'exit') process.exit(0); });

if (!DEMO) {
  subir();
  await refazer(BANCO);
  // Contagem é número e data é data, como os testes esperam.
  const LEITORES = { 20: Number, 1082: (v) => new Date(v) };
  banco = new pg.Pool({
    connectionString: urlDeTeste(BANCO), max: 4, options: '-c timezone=UTC',
    types: { getTypeParser: (oid, formato) => LEITORES[oid] ?? pg.types.getTypeParser(oid, formato) },
  });
  banco.on('error', () => undefined);
  const { hashSync } = createRequire(path.join(PASTA_API, 'package.json'))('bcrypt');
  // Custo baixo: aqui o que importa é o teste andar rápido.
  await semear(sql, (senha) => hashSync(senha, 4));
}

servidor.listen(PORTA, '127.0.0.1', async () => {
  if (DEMO) {
    console.log(`serviços de mentira no ar (demonstração): ${BASE} -> 127.0.0.1:${PORTA}`);
    return;
  }
  try {
    if (!SEM_API) await subirApi();
    // Só a instância principal grava o arquivo que o site lê; as outras usam outro nome.
    const texto = Object.entries({ ...VARIAVEIS, URL_DO_TESTE: BASE }).map(([nome, valor]) => `${nome}=${valor}`).join('\n');
    fs.writeFileSync(path.join(AQUI, PORTA === 54321 ? 'env.gerado' : `env-${PORTA}.gerado`), `${texto}\n`);
    console.log(`ambiente de teste no ar: ${BASE}  (API: 127.0.0.1:${PORTA_API}, banco: ${BANCO})`);
  } catch (e) {
    console.error('ERRO ao subir:', e.message);
    process.exit(1);
  }
});
