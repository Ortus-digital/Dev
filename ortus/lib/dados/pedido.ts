/**
 * O pedido que as telas mandam à porta de dados, tanto no site (para esta API)
 * quanto no aplicativo sem internet (para o SQLite). As telas não escrevem SQL:
 * dizem a tabela, os campos e os filtros. Quem escreve é api/src/dados/montar.ts.
 */

export type Operador = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'like' | 'ilike' | 'is' | 'notnull' | 'in' | 'contem' | 'cruza';

export type Filtro =
  | { col: string; op: Operador; valor?: unknown }
  /** Um grupo: vale qualquer um (`or`) ou todos (`and`). */
  | { op: 'or' | 'and'; valor: Filtro[]; col?: string };

export type Ordem = { col: string; asc?: boolean; nulosPrimeiro?: boolean };

export type Acao = 'select' | 'count' | 'insert' | 'update' | 'upsert' | 'delete';

export type Pedido = {
  tabela: string;
  op: Acao;
  /** `id, nome, pacientes(nome, telefone)`: o que está entre parênteses vem da tabela ligada. Vazio: todas as colunas. */
  campos?: string;
  filtros?: Filtro[];
  ordem?: Ordem[];
  limite?: number;
  offset?: number;
  /** Na leitura: também quantas linhas há ao todo, sem o limite. */
  contar?: boolean;
  /** Na gravação: uma linha ou várias. */
  dados?: Record<string, unknown> | Record<string, unknown>[];
  /** Em `upsert`: as colunas que dizem se a linha já existe. */
  chaves?: string[];
  /** Em `upsert`: a que já existe fica como está. */
  ignorarRepetidos?: boolean;
  /** Na gravação: devolve as linhas gravadas. Quem só pode gravar (auditoria) não pede de volta. */
  volta?: boolean;
};

export type Resposta = { dados: Record<string, unknown>[] | null; total?: number };
