/**
 * Lista e ordem das migrations. Fonte única para o ambiente de teste e para
 * `npm run db:pendentes`.
 *
 * A ordem é a do nome do arquivo, exceto nos dias em que os arquivos dependem
 * uns dos outros fora da ordem alfabética: a de 14/11 é a do checklist de
 * docs/SEGURANCA.md; a de 14/05 segue as dependências (coluna antes da função
 * que a lê, função antes das policies que a chamam).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PASTA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'migrations');

const GRUPOS = [
  ['20260514_super_admin.sql', '20260514_equipe_onboarding.sql', '20260514_rls_multi_tenant.sql', '20260514_rls_fix_recursion.sql'],
  ['20260601_permissoes_modulos.sql', '20260601_clinicas_completo.sql', '20260601_comissoes.sql', '20260601_fix_pacientes_rls.sql', '20260601_tarefas.sql'],
  ['20261114_seguranca_total.sql', '20261114_agenda_partes.sql', '20261114_equipe_convites.sql', '20261114_saas_painel.sql',
    '20261114_saas_auditoria.sql', '20261114_saas_clinicas.sql', '20261114_agenda_preservar.sql'],
];

/** Reordena só dentro dos grupos conhecidos; o resto fica na ordem do nome. */
export function ordenar(arquivos) {
  const saida = [...arquivos];
  for (const grupo of GRUPOS) {
    const posicoes = saida.map((a, i) => (grupo.includes(a) ? i : -1)).filter((i) => i >= 0);
    const presentes = grupo.filter((a) => saida.includes(a));
    posicoes.forEach((pos, k) => { saida[pos] = presentes[k]; });
  }
  return saida;
}

export function listarMigrations() {
  return fs.readdirSync(PASTA).filter((f) => f.endsWith('.sql')).sort();
}

/** A migration grava o próprio nome em `ortus_schema_migrations`? (as mais antigas não gravam) */
export function registraSozinha(arquivo) {
  const id = arquivo.replace(/\.sql$/, '');
  const sql = fs.readFileSync(path.join(PASTA, arquivo), 'utf8');
  return sql.includes('ortus_schema_migrations') && sql.includes(`'${id}'`);
}
