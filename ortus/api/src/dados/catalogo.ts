import type { Consulta } from '../banco/banco.service';

/** Uma chave estrangeira de uma coluna: `agendamentos.paciente_id → pacientes.id`. */
export type Ligacao = { de: string; coluna: string; para: string; alvo: string };

export type Catalogo = {
  /** Tabela → coluna → tipo, como o Postgres escreve. */
  tabelas: Map<string, Map<string, string>>;
  /** Tabela → colunas da chave primária. */
  chaves: Map<string, string[]>;
  ligacoes: Ligacao[];
};

/** O que existe no banco e a pessoa logada pode ao menos tentar usar. O resto, para esta porta, não existe. */
export async function lerCatalogo(db: Consulta): Promise<Catalogo> {
  const colunas = await db.linhas<{ tabela: string; coluna: string; tipo: string }>(
    // O tipo sem o tamanho: `'SP-outra'::varchar(2)` vira 'SP' calado, e o filtro acharia linha que ninguém pediu.
    `SELECT c.relname AS tabela, a.attname AS coluna, format_type(a.atttypid, -1) AS tipo
       FROM pg_class c
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace
        AND c.relkind IN ('r', 'p', 'v', 'm')
        AND (has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
             OR has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE'))
      ORDER BY c.relname, a.attnum`,
  );
  const chaves = await db.linhas<{ tabela: string; colunas: string[] }>(
    `SELECT c.relname AS tabela, array_agg(a.attname::text ORDER BY array_position(i.indkey::int2[], a.attnum)) AS colunas
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indrelid
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
      WHERE i.indisprimary AND c.relnamespace = 'public'::regnamespace
      GROUP BY c.relname`,
  );
  const ligacoes = await db.linhas<Ligacao>(
    `SELECT de.relname AS de, a.attname AS coluna, para.relname AS para, f.attname AS alvo
       FROM pg_constraint k
       JOIN pg_class de ON de.oid = k.conrelid
       JOIN pg_class para ON para.oid = k.confrelid
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
       JOIN pg_attribute f ON f.attrelid = k.confrelid AND f.attnum = k.confkey[1]
      WHERE k.contype = 'f' AND cardinality(k.conkey) = 1
        AND de.relnamespace = 'public'::regnamespace AND para.relnamespace = 'public'::regnamespace
      ORDER BY k.oid`,
  );
  const tabelas: Catalogo['tabelas'] = new Map();
  for (const { tabela, coluna, tipo } of colunas) {
    let t = tabelas.get(tabela);
    if (!t) tabelas.set(tabela, (t = new Map()));
    t.set(coluna, tipo);
  }
  return { tabelas, chaves: new Map(chaves.map((c) => [c.tabela, c.colunas])), ligacoes };
}
