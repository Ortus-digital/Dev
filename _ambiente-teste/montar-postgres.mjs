// Monta o banco do Ortus num Postgres de verdade (15 ou mais novo): base.sql, todas as migrations na ordem do
// projeto, os dados de exemplo e, por cima, as migrations novas outra vez (reaplicar não pode estragar nada).
//
//   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ortus node montar-postgres.mjs
//     --sem-dados       não põe os dados de exemplo
//     --vezes=1         aplica as novas uma vez só (o padrão são duas)
//     --ate=20261203    para nessa migration (o banco como era antes das novas)
//
// O banco da URL é APAGADO e refeito. Por isso só aceita 127.0.0.1 e localhost.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { BASE, criarPapeis } from '../ortus/scripts/instalar-banco.mjs';
import { listarMigrations, ordenar, PASTA } from '../ortus/scripts/_migrations.mjs';
import { semear } from './seed.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
export const TABELAS_BASE = fs.readFileSync(BASE, 'utf8');
const pg = createRequire(path.join(AQUI, '..', 'ortus', 'package.json'))('pg');

/** A partir daqui as migrations trocam função e policy que já existiam: são as que se provam duas vezes. */
export const PRIMEIRA_NOVA = '20261223';
const LOCAIS = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * A DATABASE_URL como configuração do `pg`, só se for deste computador. O endereço é lido da própria URL,
 * parte por parte: um `?host=` no fim dela trocaria o servidor depois da conferência.
 */
export function enderecoLocal(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('Defina DATABASE_URL, por exemplo postgresql://postgres:postgres@127.0.0.1:5432/ortus');
  let u;
  try { u = new URL(url); } catch { throw new Error('DATABASE_URL não é um endereço válido.'); }
  if (!/^postgres(ql)?:$/.test(u.protocol) || !LOCAIS.includes(u.hostname)) {
    throw new Error(`Este teste apaga e refaz o banco: só roda em 127.0.0.1 ou localhost, não em "${u.hostname}".`);
  }
  // Na VM o banco de verdade também está em 127.0.0.1, com outros logins. Só o servidor de teste deixa o superusuário entrar por senha.
  if (decodeURIComponent(u.username) !== 'postgres') throw new Error('Este teste apaga e refaz o banco: só roda com o usuário postgres de um servidor de teste.');
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!/^[a-z_][a-z0-9_]{0,50}$/.test(database)) throw new Error('Diga o nome do banco na DATABASE_URL (letras minúsculas, números e _).');
  return {
    host: u.hostname === '[::1]' ? '::1' : u.hostname, port: Number(u.port || 5432), database,
    user: 'postgres', password: decodeURIComponent(u.password || ''), ssl: false,
  };
}

export async function conectar(alvo) {
  const db = new pg.Client(alvo);
  await db.connect();
  return db;
}

/** Apaga o banco e, com `criar`, faz um vazio no lugar. */
export async function refazerBanco(alvo, { criar = true } = {}) {
  if (/^(postgres|template[01])$/.test(alvo.database)) throw new Error(`O banco "${alvo.database}" é do próprio servidor. Use outro nome na DATABASE_URL.`);
  const servidor = await conectar({ ...alvo, database: 'postgres' });
  try {
    await servidor.query(`DROP DATABASE IF EXISTS "${alvo.database}" WITH (FORCE)`);
    if (criar) {
      // Os mesmos papéis e o mesmo fuso do banco de verdade (ortus/scripts/instalar-banco.mjs).
      await criarPapeis(servidor, { banco: 'ortus', senhaDono: 'dono-local', senhaApi: 'api-local' });
      await servidor.query(`CREATE DATABASE "${alvo.database}" TEMPLATE template0 ENCODING 'UTF8'`);
      await servidor.query(`ALTER DATABASE "${alvo.database}" SET timezone TO 'UTC'`);
    }
  } finally {
    await servidor.end();
  }
}

/** Aplica um arquivo de migration. Devolve null ou a falha; cada arquivo é uma transação. */
export async function aplicarMigration(db, arquivo) {
  try {
    await db.query(fs.readFileSync(path.join(PASTA, arquivo), 'utf8'));
    return null;
  } catch (e) {
    await db.query('ROLLBACK').catch(() => undefined);
    return { arquivo, codigo: e.code, erro: e.message, onde: String(e.where || e.detail || '').slice(0, 300) };
  }
}

/** As migrations na ordem do projeto, entre `de` e `ate` (nomes ou começo de nome). */
export function filaDeMigrations({ de = '', ate = null } = {}) {
  return ordenar(listarMigrations()).filter((a) => a >= de && (!ate || a.slice(0, ate.length) <= ate));
}

/** Refaz o banco da URL. Devolve { db, falhas, quantas }; quem chama fecha o `db`. */
export async function montar({ alvo = enderecoLocal(), ate = null, comDados = true, vezes = 2 } = {}) {
  await refazerBanco(alvo);
  const db = await conectar(alvo);
  await db.query(TABELAS_BASE);
  const falhas = [];
  const fila = filaDeMigrations({ ate });
  const aplicar = async (arquivo) => { const f = await aplicarMigration(db, arquivo); if (f) falhas.push(f); };
  for (const arquivo of fila) await aplicar(arquivo);
  // A senha não importa aqui: ninguém entra pela tela neste banco.
  if (comDados) await semear((texto, params = []) => db.query(texto, params), () => 'sem-senha');
  for (let v = 1; v < vezes; v += 1) for (const arquivo of fila.filter((a) => a >= PRIMEIRA_NOVA)) await aplicar(arquivo);
  return { db, falhas, quantas: fila.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opcao = (nome) => process.argv.find((a) => a.startsWith(`--${nome}=`))?.split('=')[1];
  try {
    const vezes = Number(opcao('vezes') || 2);
    const { db, falhas, quantas } = await montar({ ate: opcao('ate') || null, comDados: !process.argv.includes('--sem-dados'), vezes });
    const { rows } = await db.query('SHOW server_version');
    for (const f of falhas) console.log(`FALHA ${f.arquivo} → ${f.codigo || ''} ${f.erro}${f.onde ? ` (${f.onde})` : ''}`);
    console.log(`Postgres ${rows[0].server_version}: ${quantas} migrations, ${falhas.length} falha(s); as novas aplicadas ${vezes} vez(es).`);
    await db.end();
    process.exitCode = falhas.length ? 1 : 0;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
