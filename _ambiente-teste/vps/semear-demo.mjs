// Põe as contas e os dados de exemplo no banco de um ambiente (develop, staging), recém-criado e vazio: primeiro o seed.mjs,
// depois o movimento de dois anos (fartura/). Chamado por ortus/deploy/publicar.sh.
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { semear, SENHA_PADRAO } from '../seed.mjs';
import { encher } from './fartura/index.mjs';

const ORTUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ortus');
const pg = createRequire(path.join(ORTUS, 'package.json'))('pg');
const { hashSync } = createRequire(path.join(ORTUS, 'api', 'package.json'))('bcrypt');

if (!process.env.SENHA_DEMO) throw new Error('Falta SENHA_DEMO: a senha local está no repositório, que é público.');
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  if (!/_(develop|staging|ensaio)$/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('Isto só roda em banco de exemplo.');
  await db.query('BEGIN');
  const senha = hashSync(SENHA_PADRAO, 10);
  const sql = (texto, params = []) => db.query(texto, params);
  await semear(sql, () => senha);
  const feito = await encher(sql, { senhaHash: senha });
  await db.query('COMMIT');
  console.log(`contas de exemplo: ${(await db.query('SELECT count(*) AS n FROM auth.users')).rows[0].n}; pacientes: ${feito.pacientes}; consultas: ${feito.consultas}, ${feito.segundos} s`);
} finally {
  await db.end();
}
