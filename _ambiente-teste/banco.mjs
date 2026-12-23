// Postgres local (PGlite) com a base reconstruída + as migrations do projeto.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { listarMigrations, ordenar, PASTA as PASTA_MIGRATIONS } from '../ortus/scripts/_migrations.mjs';

export { listarMigrations, ordenar };

const AQUI = path.dirname(fileURLToPath(import.meta.url));
export const RAIZ_ORTUS = path.join(AQUI, '..', 'ortus');
/**
 * Abre o banco. `dir` vazio = em memória (some ao fechar).
 * Devolve { db, erros } — erros lista as migrations que falharam.
 */
export async function abrirBanco({ dir = '', silencioso = false, ate = null } = {}) {
  const novo = !dir || !fs.existsSync(path.join(dir, 'PG_VERSION'));
  const db = new PGlite(dir || undefined);
  await db.waitReady;
  const erros = [];
  if (!novo) return { db, erros, novo };

  await db.exec(fs.readFileSync(path.join(AQUI, 'base.sql'), 'utf8'));

  const aplicar = async (arquivo) => {
    const sql = fs.readFileSync(path.join(PASTA_MIGRATIONS, arquivo), 'utf8');
    try {
      await db.exec(sql);
      return null;
    } catch (e) {
      // Uma migration que falha no meio deixa a transação aberta.
      await db.exec('ROLLBACK').catch(() => undefined);
      return { arquivo, erro: e.message, detalhe: e.detail || e.where || '' };
    }
  };

  // A ordem (e o porquê das exceções) está em ortus/scripts/_migrations.mjs.
  const fila = ordenar(listarMigrations().filter((a) => !ate || a <= ate));
  for (const arquivo of fila) {
    const falha = await aplicar(arquivo);
    if (falha) {
      erros.push(falha);
      if (!silencioso) console.log('  FALHA', falha.arquivo, '→', falha.erro, falha.detalhe ? `(${falha.detalhe})` : '');
    } else if (!silencioso) console.log('  ok   ', arquivo);
  }
  return { db, erros, novo };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { db, erros } = await abrirBanco({ ate: process.argv[2] || null });
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`);
  console.log(`\ntabelas em public: ${rows[0].n} | migrations com erro: ${erros.length}`);
  await db.close();
  process.exit(erros.length ? 1 : 0);
}
