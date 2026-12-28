// O Postgres do ambiente de teste: um servidor de verdade (16, o mesmo da VM), só deste computador.
//
//   node postgres.mjs subir | descer | estado
//   node postgres.mjs banco [nome]     refaz o banco (padrão "ortus") com as contas de exemplo
//
// Os dados ficam em .pg/ e podem ser apagados. Escuta só em 127.0.0.1:54322.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { criarBanco, criarPapeis, montar, noBanco } from '../ortus/scripts/instalar-banco.mjs';
import { listarMigrations } from '../ortus/scripts/_migrations.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const exigir = createRequire(path.join(AQUI, '..', 'ortus', 'package.json'));
export const pg = exigir('pg');
const PLATAFORMA = `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
// PG_BIN: um Postgres já instalado na máquina, no lugar do que vem com as dependências.
const BIN = process.env.PG_BIN || path.join(AQUI, 'node_modules', '@embedded-postgres', PLATAFORMA, 'native', 'bin');
const DADOS = process.env.PG_DADOS || path.join(AQUI, '.pg');
export const PORTA_PG = Number(process.env.PORTA_PG || 54322);
export const SENHA_PG = 'postgres';
/** Superusuário do servidor de teste. Nada disto existe fora deste computador. */
export const ADMIN = `postgresql://postgres:${SENHA_PG}@127.0.0.1:${PORTA_PG}/postgres`;
export const MODELO = 'ortus_modelo';
export const urlDaApi = (banco) => `postgresql://ortus_api:api-local@127.0.0.1:${PORTA_PG}/${banco}`;
export const urlDoDono = (banco) => `postgresql://ortus_dono:dono-local@127.0.0.1:${PORTA_PG}/${banco}`;
export const urlDeTeste = (banco) => noBanco(ADMIN, banco);

const programa = (nome) => path.join(BIN, process.platform === 'win32' ? `${nome}.exe` : nome);
const rodar = (nome, args) => spawnSync(programa(nome), args, { encoding: 'utf8', stdio: nome === 'pg_ctl' ? 'ignore' : 'pipe', windowsHide: true });

export const noAr = () => rodar('pg_ctl', ['-D', DADOS, 'status']).status === 0;

export function subir() {
  if (noAr()) return;
  if (!fs.existsSync(path.join(DADOS, 'PG_VERSION'))) {
    const senha = path.join(AQUI, '.senha-pg.tmp');
    fs.writeFileSync(senha, SENHA_PG);
    const r = rodar('initdb', ['-D', DADOS, '-U', 'postgres', '--pwfile', senha, '-A', 'scram-sha-256', '-E', 'UTF8', '--locale=C']);
    fs.rmSync(senha, { force: true });
    if (r.status !== 0) throw new Error(`initdb: ${r.stderr || r.error?.message}`);
  }
  // Banco descartável: sem gravar em disco a cada comando, os testes andam muito mais rápido.
  const opcoes = `-p ${PORTA_PG} -h 127.0.0.1 -c max_connections=120 -c shared_buffers=128MB -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_wal_size=256MB${process.platform === 'win32' ? '' : " -c unix_socket_directories=''"}`;
  if (rodar('pg_ctl', ['-D', DADOS, '-w', '-l', path.join(AQUI, 'postgres.log'), '-o', opcoes, 'start']).status !== 0) {
    throw new Error(`o Postgres não subiu: veja ${path.join(AQUI, 'postgres.log')}`);
  }
}

export const descer = () => rodar('pg_ctl', ['-D', DADOS, '-m', 'fast', '-w', 'stop']).status === 0;

export async function com(url, fn) {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try { return await fn(db); } finally { await db.end(); }
}

/** O modelo vale enquanto a base e as migrations forem as mesmas. */
const assinatura = () => {
  const pasta = path.join(AQUI, '..', 'ortus', 'banco');
  return [path.join(pasta, 'base.sql'), ...listarMigrations().map((a) => path.join(pasta, 'migrations', a))]
    .map((a) => { const s = fs.statSync(a); return `${path.basename(a)}:${s.size}:${Math.round(s.mtimeMs)}`; }).join('|');
};

/** Banco com todas as migrations e sem dado nenhum, para os outros nascerem copiados dele (menos de um segundo). */
export async function prepararModelo() {
  const marca = path.join(DADOS, 'modelo.txt');
  const agora = assinatura();
  return com(ADMIN, async (admin) => {
    const existe = (await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [MODELO])).rowCount > 0;
    if (existe && fs.existsSync(marca) && fs.readFileSync(marca, 'utf8') === agora) return [];
    // Os papéis têm o nome fixo, qualquer que seja o banco: assim as cópias do modelo servem para todos.
    await criarPapeis(admin, { banco: 'ortus', senhaDono: 'dono-local', senhaApi: 'api-local' });
    await admin.query(`DROP DATABASE IF EXISTS ${MODELO} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${MODELO} OWNER ortus_dono ENCODING 'UTF8' TEMPLATE template0`);
    const falhas = await com(noBanco(ADMIN, MODELO), (db) => montar(db, 'ortus'));
    if (!falhas.length) fs.writeFileSync(marca, agora);
    return falhas;
  });
}

/** Refaz um banco a partir do modelo. */
export async function refazer(banco) {
  if (!/^ortus[a-z0-9_]*$/.test(banco) || banco === MODELO) throw new Error('Nome do banco de teste: ortus…');
  const falhas = await prepararModelo();
  if (falhas.length) throw new Error(`migrations com erro:\n${falhas.map((f) => `  ${f.arquivo}: ${f.codigo} ${f.erro} ${f.onde}`).join('\n')}`);
  await com(ADMIN, async (admin) => {
    await admin.query(`DROP DATABASE IF EXISTS ${banco} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${banco} TEMPLATE ${MODELO} OWNER ortus_dono`);
    await admin.query(`ALTER DATABASE ${banco} SET timezone TO 'UTC'`);
    await admin.query(`REVOKE ALL ON DATABASE ${banco} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT ON DATABASE ${banco} TO ortus_api`);
  });
}

void criarBanco;
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [acao = 'estado', nome = 'ortus'] = process.argv.slice(2);
  const inicio = Date.now();
  if (acao === 'subir') { subir(); console.log(`Postgres no ar em 127.0.0.1:${PORTA_PG}`); }
  else if (acao === 'descer') console.log(descer() ? 'Postgres parado' : 'já estava parado');
  else if (acao === 'banco') { subir(); await refazer(nome); console.log(`banco ${nome} refeito em ${((Date.now() - inicio) / 1000).toFixed(1)} s`); }
  else console.log(noAr() ? `no ar em 127.0.0.1:${PORTA_PG}` : 'parado');
}
