#!/usr/bin/env node
/**
 * Monta o banco do Ortus do zero, num Postgres 15 ou mais novo.
 *
 *   PG_ADMIN=postgresql://postgres:senha@127.0.0.1:5432/postgres \
 *   SENHA_DONO=... SENHA_API=... npm run db:instalar -- --banco=ortus
 *
 * PG_ADMIN é um superusuário, usado só aqui.
 *
 * Cria:
 *   anon, authenticated, service_role   os papéis que as regras de acesso citam (não entram no banco);
 *   <banco>_dono                        dono das tabelas. Só as migrations entram com ele;
 *   <banco>_api                         o login da API: sozinho não lê nada, e troca de papel a cada pedido.
 *
 * Recusa um banco que já existe. Para atualizar um: npm run db:pendentes -- --aplicar
 *
 * No servidor quem cria o banco e os papéis é deploy/publicar.sh, e este aqui só põe as tabelas, com o login do dono (DATABASE_URL):
 *   node scripts/instalar-banco.mjs --so-montar --banco=ortus
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { listarMigrations, ordenar, PASTA, rodar } from './_migrations.mjs';

export const BASE = path.join(PASTA, '..', 'base.sql');
const NOME = /^[a-z][a-z0-9_]{0,40}$/;

/** Os três papéis das regras e os dois logins. Pode repetir: o que existe fica, com a senha trocada pela informada. */
export async function criarPapeis(admin, { banco, senhaDono, senhaApi }) {
  const existe = async (papel) => (await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [papel])).rowCount > 0;
  const criar = async (papel, atributos) => {
    await admin.query(`${await existe(papel) ? 'ALTER' : 'CREATE'} ROLE ${papel} ${atributos}`);
  };
  await criar('anon', 'NOLOGIN');
  await criar('authenticated', 'NOLOGIN');
  await criar('service_role', 'NOLOGIN BYPASSRLS');
  await criar(`${banco}_dono`, `LOGIN PASSWORD ${pg.escapeLiteral(senhaDono)}`);
  // Sem herança: antes de a API trocar de papel, a conexão não enxerga tabela nenhuma.
  await criar(`${banco}_api`, `LOGIN NOINHERIT PASSWORD ${pg.escapeLiteral(senhaApi)}`);
  // O dono também troca de papel: é assim que `npm test` confere as regras no banco de verdade, sem gravar nada.
  await admin.query(`GRANT anon, authenticated, service_role TO ${banco}_api, ${banco}_dono`);
}

export async function criarBanco(admin, banco) {
  // Cópia fiel de qualquer lugar: a ordem das letras não depende do idioma do servidor.
  await admin.query(`CREATE DATABASE ${banco} OWNER ${banco}_dono ENCODING 'UTF8' TEMPLATE template0`);
  // As regras de horário contam com o banco em UTC; cada clínica tem o próprio fuso.
  await admin.query(`ALTER DATABASE ${banco} SET timezone TO 'UTC'`);
  // Num servidor com outros sistemas, login de um não abre o banco do outro.
  await admin.query(`REVOKE ALL ON DATABASE ${banco} FROM PUBLIC`);
  await admin.query(`GRANT CONNECT ON DATABASE ${banco} TO ${banco}_api`);
}

/** Base e migrations, como o dono. `db` é uma conexão do dono, ou de superusuário, já no banco novo. Devolve as que falharam. */
export async function montar(db, banco, { ate = null, aoAplicar = () => {} } = {}) {
  await db.query(`SET ROLE ${banco}_dono`);
  await db.query(fs.readFileSync(BASE, 'utf8'));
  const falhas = [];
  for (const arquivo of ordenar(listarMigrations()).filter((a) => !ate || a.slice(0, ate.length) <= ate)) {
    try {
      await rodar(db, arquivo);
      aoAplicar(arquivo);
    } catch (e) {
      await db.query('ROLLBACK').catch(() => undefined);
      falhas.push({ arquivo, codigo: e.code, erro: e.message, onde: String(e.where || e.detail || '').slice(0, 300) });
    }
  }
  await db.query('RESET ROLE');
  return falhas;
}

/** A mesma conexão de administrador, em outro banco do servidor. */
export function noBanco(url, banco) {
  const u = new URL(url);
  u.pathname = `/${banco}`;
  return u.toString();
}

/** Põe as tabelas num banco vazio, por esta conexão. Para e diz o que falhou se não ficar completo. */
async function montarTudo(url, banco) {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    if ((await db.query(`SELECT to_regclass('public.clinicas') IS NOT NULL AS sim`)).rows[0].sim) throw new Error(`O banco "${banco}" já tem tabelas. Nada foi mudado.`);
    let quantas = 0;
    const falhas = await montar(db, banco, { aoAplicar: () => { quantas += 1; } });
    for (const f of falhas) console.error(`FALHA ${f.arquivo}: ${f.codigo || ''} ${f.erro}`);
    if (falhas.length) throw new Error(`O banco "${banco}" ficou incompleto. Apague-o e rode de novo depois de corrigir.`);
    console.log(`Banco "${banco}" pronto: ${quantas} migrations.`);
  } finally {
    await db.end();
  }
}

async function principal() {
  const banco = process.argv.find((a) => a.startsWith('--banco='))?.slice('--banco='.length) || 'ortus';
  if (process.argv.includes('--so-montar')) return montarTudo(process.env.DATABASE_URL, banco);
  const { PG_ADMIN, SENHA_DONO, SENHA_API } = process.env;
  const faltam = Object.entries({ PG_ADMIN, SENHA_DONO, SENHA_API }).filter(([, v]) => !v).map(([k]) => k);
  if (faltam.length) throw new Error(`Faltam variáveis: ${faltam.join(', ')}.`);
  if (!NOME.test(banco)) throw new Error('Nome do banco: letras minúsculas, números e _.');

  const admin = new pg.Client({ connectionString: PG_ADMIN });
  await admin.connect();
  try {
    if ((await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [banco])).rowCount) {
      throw new Error(`O banco "${banco}" já existe. Nada foi mudado. Para atualizar: npm run db:pendentes -- --aplicar`);
    }
    await criarPapeis(admin, { banco, senhaDono: SENHA_DONO, senhaApi: SENHA_API });
    await criarBanco(admin, banco);
  } finally {
    await admin.end();
  }
  return montarTudo(noBanco(PG_ADMIN, banco), banco);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  principal().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
