/**
 * Lista e ordem das migrations, e o jeito de aplicar. Fonte única para o
 * ambiente de teste, `npm run db:pendentes` e `npm run db:migrate`.
 *
 * A ordem é a do nome do arquivo, exceto nos dias em que os arquivos dependem
 * uns dos outros fora da ordem alfabética: a de 14/11 é a do checklist de
 * docs/SEGURANCA.md; a de 14/05 segue as dependências (coluna antes da função
 * que a lê, função antes das policies que a chamam).
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { ehBancoDeTeste, nomeDoBanco, ondeMexe } from './_env.mjs';

export const PASTA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'banco', 'migrations');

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

/** O nome com que a migration fica registrada no banco. */
export const idDe = (arquivo) => arquivo.replace(/\.sql$/, '');

/** Até esta, nem toda migration deixou o nome no banco. */
const ULTIMA_SEM_REGISTRO = '20261002_paciente_foto.sql';

/** O nome dela fica em `ortus_schema_migrations`? Se não, é das mais antigas: num banco que já funciona, está lá. */
export function temRegistro(arquivo) {
  if (arquivo > ULTIMA_SEM_REGISTRO) return true;
  const sql = fs.readFileSync(path.join(PASTA, arquivo), 'utf8');
  return sql.includes('ortus_schema_migrations') && sql.includes(`'${idDe(arquivo)}'`);
}

/** Roda o arquivo e anota o nome dele no banco. A migration que esquece de se anotar não pode ficar para trás sem ninguém ver. */
export async function rodar(db, arquivo) {
  await db.query(fs.readFileSync(path.join(PASTA, arquivo), 'utf8'));
  if (temRegistro(arquivo)) await db.query('INSERT INTO public.ortus_schema_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [idDe(arquivo)]);
}

/** As que este banco já registrou. */
export async function feitasNoBanco(db) {
  const { rows } = await db.query(`SELECT to_regclass('public.ortus_schema_migrations') IS NOT NULL AS sim`);
  return new Set(rows[0].sim ? (await db.query('SELECT id FROM public.ortus_schema_migrations')).rows.map((l) => l.id) : []);
}

/** Fora do banco de teste, só segue quem disser o nome do banco: digitando, ou com --banco=<nome>. */
export async function confirmarBanco() {
  if (ehBancoDeTeste()) return true;
  let dito = process.argv.find((a) => a.startsWith('--banco='))?.slice('--banco='.length);
  if (!dito && !process.stdin.isTTY) {
    console.error(`\nIsto muda o banco de verdade, e aqui não há teclado para confirmar. Rode de novo com --banco=${nomeDoBanco()}`);
    return false;
  }
  if (!dito) {
    const pergunta = readline.createInterface({ input: process.stdin, output: process.stdout });
    dito = (await pergunta.question(`\nIsto muda o banco de verdade (${ondeMexe()}). Digite o nome dele para continuar: `)).trim();
    pergunta.close();
  }
  return dito === nomeDoBanco();
}

/** A internet (ou o servidor) caiu no meio da gravação. */
const conexaoCaiu = (e) => /^(57P0[123]|08\d{3}|ECONN\w+|EPIPE|ETIMEDOUT)$/.test(e.code ?? '') || /Connection terminated/.test(e.message);

/** Aplica uma por uma e para na primeira que falhar. Cada arquivo é uma transação: a que falha não deixa nada pela metade. */
export async function aplicarLista(db, arquivos) {
  // A queda da conexão chega também como evento. Sem ninguém ouvindo, o Node sairia com o erro cru na tela, sem dizer o que fazer.
  db.on('error', () => undefined);
  for (const arquivo of arquivos) {
    process.stdout.write(`  ${arquivo} … `);
    try {
      await rodar(db, arquivo);
      console.log('ok');
    } catch (e) {
      await db.query('ROLLBACK').catch(() => undefined);
      console.log('FALHOU');
      // 55P03: a migration desiste em 15 segundos quando a tabela está em uso, em vez de deixar o site esperando.
      console.error(e.code === '55P03'
        ? '\nUma tabela estava em uso. As anteriores ficaram aplicadas. Espere um minuto e rode de novo: ele continua daqui.'
        : conexaoCaiu(e) ? '\nA conexão com o banco caiu. Nada ficou pela metade, e as anteriores ficaram aplicadas. Espere um minuto e rode de novo: ele continua daqui.'
        : `\n${e.message}${e.detail ? `\n${e.detail}` : ''}\nAs anteriores ficaram aplicadas. Corrija e rode de novo: ele continua daqui.`);
      return false;
    }
  }
  return true;
}
