#!/usr/bin/env node
/**
 * Contas, direto no banco: para o que as telas não resolvem.
 *
 *   npm run conta -- criar-dono --email=voce@exemplo.com --nome="Seu Nome"
 *       cria uma conta de dono da plataforma (a primeira, num banco novo) e mostra o link para ela criar a senha;
 *   npm run conta -- link --email=voce@exemplo.com
 *       mostra um link novo, para quem perdeu a senha e não recebe e-mail.
 *
 * O link vale uma hora, uma vez só. Quem o tiver entra como aquela pessoa: mande só para ela.
 * Usa a DATABASE_URL (o login `…_dono`) e a NEXT_PUBLIC_APP_URL. No servidor: sudo bash deploy/comando.sh ortus conta link --email=…
 */
import crypto from 'node:crypto';
import pg from 'pg';
import { conexaoPg, env, exigir, ondeMexe } from './_env.mjs';
import { confirmarBanco } from './_migrations.mjs';

const [acao] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const opcao = (nome) => process.argv.find((a) => a.startsWith(`--${nome}=`))?.slice(nome.length + 3).trim() || '';
const email = opcao('email').toLowerCase();

async function criarDono(db) {
  const nome = opcao('nome');
  if (!nome) throw new Error('Diga o nome: --nome="Seu Nome"');
  const ja = (await db.query('SELECT 1 FROM auth.users WHERE lower(email) = $1', [email])).rowCount;
  if (ja) throw new Error('Já existe uma conta com este e-mail. Para entrar de novo nela: npm run conta -- link --email=…');
  const { rows: [conta] } = await db.query(
    `INSERT INTO auth.users (email, raw_user_meta_data) VALUES ($1, jsonb_build_object('nome', $2::text)) RETURNING id`, [email, nome],
  );
  await db.query(
    `INSERT INTO public.profissionais (user_id, nome, cargo, nivel_acesso, is_super_admin, email, precisa_trocar_senha)
     VALUES ($1, $2, 'Dono da plataforma', 'admin', true, $3, true)`, [conta.id, nome, email],
  );
  return conta.id;
}

async function acharConta(db) {
  const { rows: [conta] } = await db.query('SELECT id FROM auth.users WHERE lower(email) = $1', [email]);
  if (!conta) throw new Error('Não há conta com este e-mail.');
  return conta.id;
}

/** O banco guarda só o resumo: o link inteiro existe apenas no que sai na tela. */
async function criarLink(db, usuario) {
  const segredo = crypto.randomBytes(32).toString('base64url');
  await db.query(`DELETE FROM auth.links WHERE user_id = $1 AND tipo = 'senha'`, [usuario]);
  await db.query(
    `INSERT INTO auth.links (resumo, user_id, tipo, vence_em) VALUES ($1, $2, 'senha', now() + interval '1 hour')`,
    [crypto.createHash('sha256').update(segredo).digest('hex'), usuario],
  );
  return `${env('NEXT_PUBLIC_APP_URL').replace(/\/$/, '')}/acesso?token=${segredo}&tipo=senha`;
}

const acoes = { 'criar-dono': criarDono, link: acharConta };
if (!Object.hasOwn(acoes, acao ?? '') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Use:\n  npm run conta -- criar-dono --email=voce@exemplo.com --nome="Seu Nome"\n  npm run conta -- link --email=voce@exemplo.com');
  process.exit(1);
}
exigir('DATABASE_URL', 'NEXT_PUBLIC_APP_URL');
console.log(`Banco: ${ondeMexe()}`);
if (!(await confirmarBanco())) {
  console.error('Nada foi mudado: o nome do banco não confere.');
  process.exit(1);
}
const db = new pg.Client(conexaoPg());
await db.connect();
try {
  await db.query('BEGIN');
  const link = await criarLink(db, await acoes[acao](db));
  await db.query('COMMIT');
  console.log(`\nAbra este link em até uma hora para criar a senha (só funciona uma vez):\n\n  ${link}\n`);
} catch (e) {
  await db.query('ROLLBACK').catch(() => undefined);
  console.error(`Nada foi mudado. ${e.message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
