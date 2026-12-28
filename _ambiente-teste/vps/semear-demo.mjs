// Põe as contas e os dados de exemplo no banco da demonstração, recém-criado e vazio. Chamado por demonstracao.sh.
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { semear, SENHA_PADRAO } from '../seed.mjs';

const ORTUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ortus');
const pg = createRequire(path.join(ORTUS, 'package.json'))('pg');
const { hashSync } = createRequire(path.join(ORTUS, 'api', 'package.json'))('bcrypt');

if (!process.env.SENHA_DEMO) throw new Error('Falta SENHA_DEMO: a senha local está no repositório, que é público.');
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  if (!/_demo$/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('Isto só roda no banco da demonstração.');
  await db.query('BEGIN');
  const senha = hashSync(SENHA_PADRAO, 10);
  await semear((texto, params = []) => db.query(texto, params), () => senha);
  await db.query('COMMIT');
  console.log(`contas de exemplo: ${(await db.query('SELECT count(*) AS n FROM auth.users')).rows[0].n}`);
} finally {
  await db.end();
}
