#!/usr/bin/env node
/**
 * Aplica uma migration, ou repete a partir de uma. No dia a dia use `npm run db:pendentes -- --aplicar`, que aplica
 * tudo o que falta, na ordem.
 *
 *   npm run db:migrate -- <arquivo>.sql              aplica a próxima que falta
 *   npm run db:migrate -- --de-novo <arquivo>.sql    repete uma que já está no banco e todas as que vêm depois dela
 *
 * Cada migration parte do que as anteriores deixaram. Uma antiga repetida sozinha traz de volta regra de acesso que
 * outra já trocou. Por isso nenhuma entra fora da ordem, e só se repete de 23/12/2026 em diante, até a última.
 *
 * Fora do banco de teste pede o nome do projeto. Sem teclado (rotina do servidor), passe --projeto=<nome>.
 */
import path from 'node:path';
import pg from 'pg';
import { conexaoPg, projectRef } from './_env.mjs';
import { aplicarLista, confirmarProjeto, feitasNoBanco, idDe, listarMigrations, ordenar, registraSozinha } from './_migrations.mjs';
import { conferir, mostrarConferencia, PRIMEIRA_CONFERIDA } from './conferir-antes.mjs';

const deNovo = process.argv.includes('--de-novo');
const pedido = process.argv.slice(2).find((a) => !a.startsWith('--'));
const arquivo = pedido && path.basename(pedido).replace(/(\.sql)?$/, '.sql');
const todas = ordenar(listarMigrations());

/** O que aplicar, ou a frase que diz por que não. */
function planejar(feitas) {
  const onde = todas.indexOf(arquivo);
  const antiga = onde < todas.indexOf(PRIMEIRA_CONFERIDA);
  if (!registraSozinha(arquivo)) return { nao: 'Esta é das mais antigas, que não deixam registro. Num banco que já funciona ela está lá, e repetir traria de volta regra de acesso que outra já trocou.' };
  const feita = feitas.has(idDe(arquivo));
  if (deNovo) {
    if (antiga) return { nao: `Só se repete de ${PRIMEIRA_CONFERIDA} em diante: antes dela, repetir desfaz o que as seguintes mudaram.` };
    if (!feita) return { nao: 'Ela ainda não está neste banco. Para aplicar o que falta, na ordem: npm run db:pendentes -- --aplicar' };
    return { lista: todas.slice(onde).filter((a) => feitas.has(idDe(a))) };
  }
  if (feita) return { nao: `Ela já está neste banco.${antiga ? '' : `\nPara repetir, junto com as que vêm depois: npm run db:migrate -- --de-novo ${arquivo}`}` };
  const antes = todas.slice(0, onde).filter((a) => registraSozinha(a) && !feitas.has(idDe(a)));
  if (antes.length) return { nao: `Antes dela ${antes.length === 1 ? 'falta' : 'faltam'}: ${antes.join(', ')}.\nPara aplicar tudo na ordem: npm run db:pendentes -- --aplicar` };
  return { lista: [arquivo] };
}

if (!arquivo) {
  console.error('Diga qual: npm run db:migrate -- <arquivo>.sql\n\nPara ver o que falta neste banco:      npm run db:pendentes\nPara aplicar tudo o que falta, na ordem: npm run db:pendentes -- --aplicar');
  process.exit(1);
}
if (!todas.includes(arquivo)) {
  console.error(`Não existe em supabase/migrations: ${arquivo}`);
  process.exit(1);
}

const db = new pg.Client(conexaoPg());
await db.connect();
try {
  console.log(`Projeto: ${projectRef()}`);
  const { lista, nao } = planejar(await feitasNoBanco(db));
  let falta = nao;
  if (lista) {
    if (lista.length > 1) console.log(`Repete ${lista.length}, na ordem: ${lista.join(', ')}`);
    if (!deNovo && arquivo === PRIMEIRA_CONFERIDA) {
      console.log('\nConferindo o banco antes de mudar:');
      if (mostrarConferencia(await conferir(db))) falta = 'Resolva o que está marcado com PARE e rode de novo.';
    }
    if (!falta && !(await confirmarProjeto())) falta = 'O nome do projeto não confere.';
  }
  if (falta) console.error(`\nNada foi mudado. ${falta}`);
  if (falta || !(await aplicarLista(db, lista))) process.exitCode = 1;
  else console.log('\nPronto. Agora confira tudo com: npm test');
} finally {
  await db.end();
}
