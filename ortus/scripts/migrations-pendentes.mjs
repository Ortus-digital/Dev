#!/usr/bin/env node
/**
 * O que falta aplicar no banco, e aplica na ordem certa.
 *
 *   npm run db:pendentes                 só mostra
 *   npm run db:pendentes -- --aplicar    aplica as que faltam, uma por uma
 *
 * Usa a DATABASE_URL do ambiente ou de .env.local. Fora do banco de teste,
 * pede o nome do projeto antes de mudar qualquer coisa (sem teclado, como numa
 * rotina do servidor, passe --projeto=<nome>). Para na primeira que falhar:
 * cada arquivo é uma transação, então a que falhou não deixa nada pela metade
 * e as anteriores ficam aplicadas.
 *
 * Faltando as de 23 a 27/12, confere antes o que elas mudam para alguém
 * (scripts/conferir-antes.mjs) e não começa se algo impedir.
 */
import pg from 'pg';
import { conexaoPg, projectRef } from './_env.mjs';
import { aplicarLista, confirmarProjeto, feitasNoBanco, idDe, listarMigrations, ordenar, registraSozinha } from './_migrations.mjs';
import { conferir, mostrarConferencia, PRIMEIRA_CONFERIDA } from './conferir-antes.mjs';

const aplicar = process.argv.includes('--aplicar');

const db = new pg.Client(conexaoPg());
await db.connect();
try {
  const feitas = await feitasNoBanco(db);
  const todas = ordenar(listarMigrations());
  const pendentes = todas.filter((a) => registraSozinha(a) && !feitas.has(idDe(a)));
  const antigas = todas.filter((a) => !registraSozinha(a));

  console.log(`Projeto: ${projectRef()}`);
  console.log(`Aplicadas: ${todas.length - antigas.length - pendentes.length} | faltam: ${pendentes.length}`);
  for (const a of pendentes) console.log(`  falta  ${a}`);
  if (antigas.length) console.log(`(${antigas.length} das mais antigas, até ${antigas.at(-1)}, não deixam registro. Num banco que já funciona, estão lá.)`);

  if (!pendentes.length) {
    console.log('\nO banco está em dia.');
  } else if (!aplicar) {
    if (pendentes.includes(PRIMEIRA_CONFERIDA)) console.log('\nAntes, veja o que elas mudam para alguém: npm run db:conferir');
    console.log('\nPara aplicar: npm run db:pendentes -- --aplicar');
  } else {
    if (pendentes.includes(PRIMEIRA_CONFERIDA)) {
      console.log('\nConferindo o banco antes de mudar:');
      if (mostrarConferencia(await conferir(db))) {
        console.error('\nNada foi mudado: resolva o que está marcado com PARE e rode de novo.');
        process.exitCode = 1;
      }
    }
    if (!process.exitCode && !(await confirmarProjeto())) {
      console.error('Nada foi mudado: o nome do projeto não confere.');
      process.exitCode = 1;
    }
    if (!process.exitCode) {
      if (await aplicarLista(db, pendentes)) console.log('\nPronto. Agora confira tudo com: npm test');
      else process.exitCode = 1;
    }
  }
} finally {
  await db.end();
}
