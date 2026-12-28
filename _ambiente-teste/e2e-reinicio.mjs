// Publicar uma versão nova no meio do expediente: a API que sai termina o que começou.
// Sobe uma segunda API, só dela, e manda parar com um pedido no meio.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { entrar, env, fim, ok, secao, sql } from './util.mjs';

const API_PASTA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ortus', 'api');
const PORTA = Number(env.API_PORT) + 40;
const BASE = `http://127.0.0.1:${PORTA}/api`;
const espera = (ms) => new Promise((seguir) => { setTimeout(seguir, ms); });
const NOME = 'E2E No Meio do Reinício';

const ana = await entrar('ana.admin@maissorriso.test');
const [clinica] = await sql(`SELECT id FROM clinicas WHERE nome = 'Mais Sorriso'`);
const outra = spawn(process.execPath, [path.join(API_PASTA, process.env.API_DIST || 'dist', 'api', 'src', 'main.js')], {
  cwd: API_PASTA, env: { ...process.env, ...env, API_PORT: String(PORTA), NODE_ENV: 'production' }, stdio: 'ignore',
});
const saiu = new Promise((seguir) => { outra.on('exit', (codigo, sinal) => seguir({ codigo, sinal, hora: Date.now() })); });
const cadastrar = (nome) => fetch(`${BASE}/dados`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${ana.token}` },
  body: JSON.stringify({ tabela: 'pacientes', op: 'insert', dados: { nome, telefone: '(11) 95555-0099', clinica_id: Number(clinica.id) }, campos: 'id', volta: true, filtros: [], ordem: [] }),
});

try {
  secao('Reinício com um cadastro no meio');
  let subiu = false;
  for (let i = 0; i < 80 && !subiu; i += 1) { subiu = await fetch(`${BASE}/saude/viva`).then((r) => r.ok, () => false); if (!subiu) await espera(250); }
  ok('a segunda API respondeu', subiu);

  // Alguém segura a tabela por 3 segundos: o cadastro chega ao banco e fica esperando.
  const segurando = sql(`DO $$ BEGIN LOCK TABLE public.pacientes IN SHARE ROW EXCLUSIVE MODE; PERFORM pg_sleep(3); END $$`);
  await espera(400);
  const cadastro = cadastrar(NOME);
  await espera(400);
  const [{ n: esperando }] = await sql(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
  outra.kill('SIGTERM');
  const parou = Date.now();
  await espera(300);
  const depois = await cadastrar('E2E Chegou Tarde').then((r) => r.status, () => 'recusado');
  const resposta = await cadastro.then(async (r) => ({ status: r.status, corpo: await r.json() }), (e) => ({ status: 0, corpo: String(e.cause ?? e) }));
  const respondeu = Date.now();
  await segurando;
  ok('o cadastro estava mesmo no meio quando ela recebeu a ordem de parar', esperando === 1 && respondeu - parou > 1500, `${esperando} esperando; respondeu em ${respondeu - parou} ms`);
  ok('e termina: a pessoa recebe o "salvo", e não um erro', resposta.status === 200 || resposta.status === 201, JSON.stringify(resposta));
  ok('o que ela disse que salvou está no banco, uma vez', (await sql(`SELECT count(*)::int AS n FROM pacientes WHERE nome = $1`, [NOME]))[0].n === 1);
  ok('pedido novo não entra: vai para a versão que está subindo', depois === 'recusado', String(depois));
  const fimDela = await Promise.race([saiu, espera(10_000).then(() => null)]);
  ok('ela sai sozinha em seguida, sem precisar ser morta', fimDela !== null && fimDela.hora - respondeu < 5000 && (fimDela.codigo === 0 || fimDela.sinal === 'SIGTERM'), JSON.stringify(fimDela));
  ok('e não deixa conexão aberta no banco', (await sql(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'ortus-api' AND state = 'idle in transaction'`))[0].n === 0);
} finally {
  outra.kill('SIGKILL');
  await sql(`DELETE FROM pacientes WHERE nome LIKE 'E2E No Meio%' OR nome = 'E2E Chegou Tarde'`);
}
fim();
