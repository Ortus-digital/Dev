// A tela de envios: quem entra, e o que ela pede à esteira.
//
// Fica de pé sem o Ortus: se uma publicação derrubar o site, é daqui que se volta. Não tem poder nenhum na máquina: serve a
// pasta tela/, confere o login e passa o pedido adiante pelo soquete. Quem decide se o pedido vale é a esteira.
//
// Entram o login da equipe (login-da-equipe.sh), que não depende de banco nenhum, e os donos da plataforma, conferidos no banco de
// produção por uma função só, auth.dono_da_plataforma.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import pg from 'pg';

const PORTA = Number(process.env.PORTA || 840);
const SOQUETE = process.env.ESTEIRA_SOQUETE || '/run/ortus-esteira/esteira.sock';
const SESSOES = path.join(process.env.STATE_DIRECTORY || '/var/lib/ortus-envios', 'sessoes.json');
const DIA_MS = 86_400_000;
const VALE_MS = 30 * DIA_MS;
const COOKIE = '__Host-envios';
/** Conferida quando o e-mail não é de dono: a resposta demora o mesmo. */
const DE_NINGUEM = bcrypt.hashSync(crypto.randomBytes(12).toString('hex'), 10);

const banco = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5_000, statement_timeout: 5_000, application_name: 'ortus-envios' });
banco.on('error', (erro) => console.log(`conexão com o banco caiu: ${erro.message}`));
/** O login da equipe: aqui só chega o resumo da senha. */
const EQUIPE = process.env.EQUIPE_EMAIL && process.env.EQUIPE_RESUMO ? { nome: 'Equipe', resumo: process.env.EQUIPE_RESUMO } : null;
const donoDe = async (email) => (EQUIPE && email === process.env.EQUIPE_EMAIL ? EQUIPE : (await banco.query('SELECT id, nome, resumo FROM auth.dono_da_plataforma($1)', [email])).rows[0] ?? null);

// ------------------------------------------------------------------ sessões
const resumir = (texto) => crypto.createHash('sha256').update(texto).digest('hex');
/** resumo do segredo → { email, nome, marca, de, vence, conferidaEm }. O segredo só existe no navegador da pessoa. */
const sessoes = new Map((() => { try { return JSON.parse(fs.readFileSync(SESSOES, 'utf8')); } catch { return []; } })());
function guardarSessoes() {
  for (const [chave, s] of sessoes) if (s.vence < Date.now()) sessoes.delete(chave);
  fs.writeFileSync(`${SESSOES}.novo`, JSON.stringify([...sessoes]), { mode: 0o600 });
  fs.renameSync(`${SESSOES}.novo`, SESSOES);
}

/** Quem é, se ainda é dono e não trocou a senha. Sem banco para perguntar, vale por um dia o que já se sabia: é a hora de voltar versão. */
async function quemE(req) {
  const segredo = new RegExp(`(?:^|; )${COOKIE}=([A-Za-z0-9_-]{43})`).exec(req.headers.cookie ?? '')?.[1];
  const chave = segredo && resumir(segredo);
  const sessao = chave && sessoes.get(chave);
  if (!sessao || sessao.vence < Date.now()) return null;
  if (Date.now() - sessao.conferidaEm > 60_000) {
    const dono = await donoDe(sessao.email).catch(() => undefined);
    if (dono === null || (dono && resumir(dono.resumo) !== sessao.marca)) { sessoes.delete(chave); guardarSessoes(); return null; }
    if (dono) sessao.conferidaEm = Date.now();
    else if (Date.now() - sessao.conferidaEm > DIA_MS) return null;
  }
  return { ...sessao, chave };
}

/** Dez tentativas por 15 minutos em cada endereço. A conta tem teto bem maior, e nenhum para o endereço de onde ela já entrou: senão, quem soubesse o e-mail trancaria o dono para fora. */
const tentativas = new Map();
function podeTentar(limites) {
  const agora = Date.now();
  for (const [chave, t] of tentativas) if (t.ate < agora) tentativas.delete(chave);
  return Object.entries(limites).every(([chave, teto]) => {
    const t = tentativas.get(chave) ?? { quantas: 0, ate: agora + 15 * 60_000 };
    t.quantas += 1;
    tentativas.set(chave, t);
    return t.quantas <= teto;
  });
}

// ----------------------------------------------------------------- esteira
function perguntar(caminho, corpo) {
  return new Promise((bem, mal) => {
    const ida = http.request({ socketPath: SOQUETE, path: caminho, method: corpo ? 'POST' : 'GET', timeout: 100_000 }, (volta) => {
      let texto = '';
      volta.setEncoding('utf8').on('data', (p) => { texto += p; }).on('end', () => bem({ status: volta.statusCode, texto })).on('error', mal);
    });
    ida.on('timeout', () => ida.destroy(new Error('a esteira não respondeu a tempo'))).on('error', mal);
    ida.end(corpo && JSON.stringify(corpo));
  });
}

// -------------------------------------------------------------------- http
const TELA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tela');
const TIPOS = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const paginas = new Map(fs.readdirSync(TELA).map((nome) => [nome === 'index.html' ? '/' : `/${nome}`, { tipo: TIPOS[path.extname(nome)], corpo: fs.readFileSync(path.join(TELA, nome)) }]));
const CABECALHOS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store',
  'Strict-Transport-Security': 'max-age=63072000', 'Cross-Origin-Opener-Policy': 'same-origin',
};

async function lerCorpo(req) {
  let texto = '';
  for await (const pedaco of req) { texto += pedaco; if (texto.length > 4000) return null; }
  try { return JSON.parse(texto || '{}'); } catch { return null; }
}

const servidor = http.createServer(async (req, res) => {
  const responder = (status, corpo, extra = {}) => { res.writeHead(status, { ...CABECALHOS, 'Content-Type': 'application/json; charset=utf-8', ...extra }); res.end(typeof corpo === 'string' ? corpo : JSON.stringify(corpo)); };
  try {
    const url = new URL(req.url, 'http://tela');
    const pagina = req.method === 'GET' && paginas.get(url.pathname);
    if (pagina) { res.writeHead(200, { ...CABECALHOS, 'Content-Type': pagina.tipo }); return res.end(pagina.corpo); }
    if (!url.pathname.startsWith('/api/')) return responder(404, { error: 'Endereço não encontrado.' });
    // Só a própria tela muda alguma coisa: outro site não consegue mandar este cabeçalho com o login de ninguém.
    if (req.method !== 'GET' && req.headers['x-envios'] !== '1') return responder(403, { error: 'Pedido de fora da tela.' });

    if (req.method === 'POST' && url.pathname === '/api/entrar') {
      const corpo = await lerCorpo(req);
      const email = String(corpo?.email ?? '').trim().toLowerCase();
      const senha = String(corpo?.senha ?? '');
      if (!email || !senha || email.length > 254 || senha.length > 200) return responder(400, { error: 'Preencha o e-mail e a senha.' });
      const deOnde = `de ${req.headers['x-real-ip']}`;
      const conhecido = [...sessoes.values()].some((s) => s.email === email && s.de === deOnde);
      if (!podeTentar({ [deOnde]: 10, ...(conhecido ? {} : { [`conta ${email}`]: 60 }) })) return responder(429, { error: 'Muitas tentativas. Espere 15 minutos.' });
      const dono = await donoDe(email).catch((erro) => { console.log(`login: ${erro.message}`); return undefined; });
      if (dono === undefined) return responder(503, { error: 'O banco não respondeu agora. Tente de novo em instantes.' });
      if (!(await bcrypt.compare(senha, dono?.resumo ?? DE_NINGUEM)) || !dono) return responder(401, { error: 'E-mail ou senha incorretos, ou a conta não entra aqui.' });
      tentativas.delete(deOnde); tentativas.delete(`conta ${email}`);
      const segredo = crypto.randomBytes(32).toString('base64url');
      sessoes.set(resumir(segredo), { email, nome: dono.nome || email, marca: resumir(dono.resumo), de: deOnde, vence: Date.now() + VALE_MS, conferidaEm: Date.now() });
      guardarSessoes();
      console.log(`${dono.nome} entrou`);
      return responder(200, { nome: dono.nome }, { 'Set-Cookie': `${COOKIE}=${segredo}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${VALE_MS / 1000}` });
    }

    const pessoa = await quemE(req);
    if (!pessoa) return responder(401, { error: 'Entre para continuar.' });
    if (req.method === 'POST' && url.pathname === '/api/sair') {
      sessoes.delete(pessoa.chave); guardarSessoes();
      return responder(200, {}, { 'Set-Cookie': `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0` });
    }
    if (req.method === 'GET' && url.pathname === '/api/estado') {
      const { status, texto } = await perguntar('/estado');
      return responder(status, status === 200 ? `{"pessoa":${JSON.stringify(pessoa.nome)},${texto.slice(1)}` : texto);
    }
    if (req.method === 'GET' && (url.pathname === '/api/registro' || url.pathname === '/api/contas')) {
      const { status, texto } = await perguntar(`${url.pathname.slice(4)}${url.search}`);
      return responder(status, texto);
    }
    if (req.method === 'POST' && url.pathname === '/api/pedido') {
      const corpo = await lerCorpo(req);
      if (!corpo) return responder(400, { error: 'Pedido inválido.' });
      // Quem assina é a sessão, e não o que veio no pedido.
      const { status, texto } = await perguntar('/pedido', { ...corpo, quem: pessoa.nome });
      return responder(status, texto);
    }
    return responder(404, { error: 'Endereço não encontrado.' });
  } catch (erro) {
    console.log(`falhou: ${req.method} ${req.url?.split('?')[0]}: ${erro.message}`);
    if (!res.headersSent) responder(502, { error: 'A esteira não respondeu. Se continuar, veja na máquina: systemctl status ortus-esteira' });
    else res.destroy();
  }
});
servidor.listen(PORTA, '127.0.0.1', () => console.log(`tela de envios em http://127.0.0.1:${PORTA}`));
