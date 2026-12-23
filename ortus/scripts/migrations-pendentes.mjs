#!/usr/bin/env node
/**
 * O que falta aplicar no banco, e aplica na ordem certa.
 *
 *   npm run db:pendentes                 só mostra
 *   npm run db:pendentes -- --aplicar    aplica as que faltam, uma por uma
 *
 * Usa a DATABASE_URL do ambiente ou de .env.local. Fora do banco de teste,
 * pede o nome do projeto antes de mudar qualquer coisa. Para na primeira que
 * falhar: cada arquivo é uma transação, então a que falhou não deixa nada pela
 * metade e as anteriores ficam aplicadas.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import pg from 'pg';
import { conexaoPg, ehBancoLocal, projectRef } from './_env.mjs';
import { listarMigrations, ordenar, PASTA, registraSozinha } from './_migrations.mjs';

const aplicar = process.argv.includes('--aplicar');
const confirmado = process.argv.find((a) => a.startsWith('--projeto='))?.slice('--projeto='.length);

const db = new pg.Client(conexaoPg());
await db.connect();
try {
  const { rows: existe } = await db.query(`SELECT to_regclass('public.ortus_schema_migrations') IS NOT NULL AS sim`);
  const feitas = existe[0].sim
    ? new Set((await db.query('SELECT id FROM public.ortus_schema_migrations')).rows.map((l) => l.id))
    : new Set();

  const todas = ordenar(listarMigrations());
  const pendentes = todas.filter((a) => registraSozinha(a) && !feitas.has(a.replace(/\.sql$/, '')));
  const antigas = todas.filter((a) => !registraSozinha(a));

  console.log(`Projeto: ${projectRef()}`);
  console.log(`Aplicadas: ${todas.length - antigas.length - pendentes.length} | faltam: ${pendentes.length}`);
  for (const a of pendentes) console.log(`  falta  ${a}`);
  if (antigas.length) console.log(`(${antigas.length} das mais antigas, até ${antigas.at(-1)}, não deixam registro. Num banco que já funciona, estão lá.)`);

  if (!pendentes.length) {
    console.log('\nO banco está em dia.');
  } else if (!aplicar) {
    console.log('\nPara aplicar: npm run db:pendentes -- --aplicar');
  } else {
    if (!ehBancoLocal()) {
      let digitado = confirmado;
      if (!digitado && process.stdin.isTTY) {
        const pergunta = readline.createInterface({ input: process.stdin, output: process.stdout });
        digitado = (await pergunta.question(`\nIsto muda o banco de verdade. Digite o nome do projeto (${projectRef()}) para continuar: `)).trim();
        pergunta.close();
      }
      if (digitado !== projectRef()) {
        console.error('Nada foi mudado: o nome do projeto não confere.');
        process.exitCode = 1;
      }
    }
    if (!process.exitCode) {
      for (const arquivo of pendentes) {
        process.stdout.write(`  ${arquivo} … `);
        try {
          await db.query(fs.readFileSync(path.join(PASTA, arquivo), 'utf8'));
          console.log('ok');
        } catch (e) {
          await db.query('ROLLBACK').catch(() => undefined);
          console.log('FALHOU');
          console.error(`\n${e.message}${e.detail ? `\n${e.detail}` : ''}\nAs anteriores ficaram aplicadas. Corrija e rode de novo: ele continua daqui.`);
          process.exitCode = 1;
          break;
        }
      }
      if (!process.exitCode) console.log('\nPronto. Agora confira tudo com: npm test');
    }
  }
} finally {
  await db.end();
}
