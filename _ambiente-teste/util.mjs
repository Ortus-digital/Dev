// Utilitários dos testes de ponta a ponta contra o app em http://localhost:3000
// e o ambiente local (servidor.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));

export const env = Object.fromEntries(
  fs.readFileSync(path.join(AQUI, process.env.ENV_GERADO || 'env.gerado'), 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
/** O site. Só para rotas da API, sem Next: APP=http://127.0.0.1:54321 */
export const APP = process.env.APP || 'http://localhost:3000';
/** A API, pelo mesmo caminho que o site usa. */
export const API = env.ORTUS_API_URL;
export const TESTE = `${env.URL_DO_TESTE}/_teste`;
export const SEGREDO_CRON = env.CRON_SECRET;
export const SENHA = 'Teste@1234';

async function pedirApi(caminho, corpo, token) {
  const r = await fetch(`${API}/api${caminho}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(corpo ?? {}),
  });
  const texto = await r.text();
  const dados = texto ? JSON.parse(texto) : null;
  if (r.ok) return { data: dados, error: null };
  return { data: null, error: { message: dados?.message || '', code: dados?.code, hint: dados?.hint ?? null, status: r.status } };
}

/** A mesma cadeia das telas (ortus/lib/local/consulta.ts): `c.from('pacientes').select('id').eq('nome', 'x')`. */
class Cadeia {
  constructor(tabela, pegarToken) {
    this.pedido = { tabela, op: 'select', filtros: [], ordem: [] };
    this.pegarToken = pegarToken;
    this.quantas = 'varias';
  }

  select(campos = '*', { count, head } = {}) {
    Object.assign(this.pedido, { campos, volta: true, ...(count ? { contar: true } : {}) });
    if (head) this.pedido.op = 'count';
    return this;
  }

  gravar(op, dados, { onConflict, ignoreDuplicates } = {}) {
    Object.assign(this.pedido, { op, dados }, onConflict ? { chaves: onConflict.split(',').map((c) => c.trim()) } : {}, ignoreDuplicates ? { ignorarRepetidos: true } : {});
    return this;
  }

  insert(dados) { return this.gravar('insert', dados); }

  update(dados) { return this.gravar('update', dados); }

  upsert(dados, opcoes) { return this.gravar('upsert', dados, opcoes); }

  delete() { return this.gravar('delete'); }

  filtro(col, op, valor) { this.pedido.filtros.push({ col, op, valor }); return this; }

  not(col, op, valor) {
    if (op === 'is' && valor === null) return this.filtro(col, 'notnull');
    if (op === 'eq') return this.filtro(col, 'neq', valor);
    throw new Error(`not.${op} não existe na porta de dados`);
  }

  or(texto) {
    const valor = texto.split(/,(?![^(]*\))/).map((parte) => {
      const [, col, op, resto] = /^([a-z_]+)\.([a-z]+)\.(.*)$/s.exec(parte.trim());
      if (op === 'in') return { col, op, valor: resto.slice(1, -1).split(',') };
      return { col, op, valor: op === 'is' && resto === 'null' ? null : resto };
    });
    this.pedido.filtros.push({ op: 'or', valor });
    return this;
  }

  overlaps(col, valor) { return this.filtro(col, 'cruza', valor); }

  contains(col, valor) { return this.filtro(col, 'contem', valor); }

  order(col, { ascending = true, nullsFirst } = {}) { this.pedido.ordem.push({ col, asc: ascending, nulosPrimeiro: nullsFirst }); return this; }

  limit(n) { this.pedido.limite = n; return this; }

  range(de, ate) { return Object.assign(this, { pedido: { ...this.pedido, offset: de, limite: ate - de + 1 } }); }

  single() { this.quantas = 'uma'; return this; }

  maybeSingle() { this.quantas = 'talvez'; return this; }

  async executar() {
    const { data, error } = await pedirApi('/dados', this.pedido, this.pegarToken());
    if (error) return { data: null, error, count: null };
    const linhas = data.dados;
    const comum = { error: null, count: data.total ?? null };
    if (this.quantas === 'varias' || !linhas) return { data: linhas, ...comum };
    if (linhas.length === 1) return { data: linhas[0], ...comum };
    return this.quantas === 'talvez' && !linhas.length
      ? { data: null, ...comum }
      : { data: null, error: { code: 'sem_linha_unica', message: 'A consulta não devolveu uma única linha.' }, count: null };
  }

  then(bem, mal) { return this.executar().then(bem, mal); }
}
for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'in', 'is']) Cadeia.prototype[op] = function filtrar(col, valor) { return this.filtro(col, op, valor); };

/** Uma pessoa falando com a API: os dados das telas, o login e as rotas. */
export function novoCliente() {
  let sessao = null;
  const abrir = async (promessa) => {
    const { data, error } = await promessa;
    if (data) sessao = data;
    return { data, error };
  };
  return {
    from: (tabela) => new Cadeia(tabela, () => sessao?.access_token),
    entrar: (email, senha) => abrir(pedirApi('/login/entrar', { email, senha })),
    entrarPeloLink: (token) => abrir(pedirApi('/login/link', { token })),
    renovar: () => abrir(pedirApi('/login/renovar', { refresh_token: sessao?.refresh_token })),
    trocarSenha: (senha) => pedirApi('/login/senha', { senha }, sessao?.access_token),
    sair: () => pedirApi('/login/sair', {}, sessao?.access_token),
    /** Rota da API como esta pessoa, no formato das telas: `{ data, error }`. */
    post: (caminho, corpo) => pedirApi(caminho, corpo, sessao?.access_token),
    get sessao() { return sessao; },
  };
}

export async function entrar(email, senha = SENHA) {
  const c = novoCliente();
  const { data, error } = await c.entrar(email, senha);
  if (error) throw new Error(`login ${email}: ${error.message}`);
  return { c, user: data.user, token: data.access_token, email };
}

/** Chama uma rota do app. `quem` é o retorno de entrar() ou null (sem sessão). */
export async function api(quem, caminho, { metodo = 'GET', corpo, cabecalhos = {} } = {}) {
  const r = await fetch(`${APP}${caminho}`, {
    method: metodo,
    headers: {
      ...(corpo !== undefined && !(corpo instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}),
      ...(quem ? { authorization: `Bearer ${quem.token}`, cookie: 'ortus_auth=1' } : {}),
      ...cabecalhos,
    },
    body: corpo === undefined ? undefined : corpo instanceof Uint8Array ? corpo : JSON.stringify(corpo),
    redirect: 'manual',
  });
  const tipo = r.headers.get('content-type') || '';
  let dados;
  if (tipo.includes('json')) dados = await r.json().catch(() => null);
  else dados = new Uint8Array(await r.arrayBuffer());
  return { status: r.status, dados, tipo, cabecalhos: r.headers };
}

export async function sql(texto, params = []) {
  const r = await fetch(`${TESTE}/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ texto, params }) });
  const d = await r.json();
  if (!r.ok) throw new Error(`sql: ${d.erro}`);
  return d.linhas;
}

export const emails = async () => (await fetch(`${TESTE}/emails`)).json();
export const limparEmails = () => fetch(`${TESTE}/emails`, { method: 'DELETE' });
export const resendFalha = (ligar) => fetch(`${TESTE}/resend-falha?ligar=${ligar ? 1 : 0}`);

let total = 0;
let falhas = 0;
export function ok(nome, cond, extra = '') {
  total += 1;
  if (!cond) falhas += 1;
  console.log(`${cond ? 'OK   ' : 'FALHA'} ${nome}${extra && !cond ? ` — ${extra}` : ''}`);
  return Boolean(cond);
}
export function secao(titulo) { console.log(`\n== ${titulo}`); }
export function fim() {
  console.log(`\n${total - falhas}/${total} verificações OK`);
  process.exit(falhas ? 1 : 0);
}
