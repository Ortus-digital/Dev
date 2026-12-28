import type { Catalogo, Ligacao } from './catalogo';
import type { Filtro, Ordem, Pedido } from '@/lib/dados/pedido';

/**
 * Do pedido ao SQL.
 *
 * Duas regras, sem exceção:
 *  - nome de tabela e de coluna só entra no texto depois de achado no catálogo
 *    do banco, e sempre entre aspas;
 *  - valor nunca entra no texto: vai à parte, como $1, $2…, com o tipo da
 *    coluna.
 *
 * O que cada pessoa vê ou grava não se decide aqui: o SQL roda com a
 * identidade dela, e as regras de acesso do Postgres (RLS) recortam.
 */

/** Uma leitura devolve no máximo isto. Quem precisa de tudo lê em páginas (lib/paginar.ts). */
export const MAXIMO_DE_LINHAS = 1000;
const MAXIMO_DE_FILTROS = 100;
const MAXIMO_DE_PERGUNTAS = 60;
const MAXIMO_NA_LISTA = 10_000;
const MAXIMO_DE_GRAVACOES = 5_000;
/** Tabelas ligadas num pedido só. As telas usam até quatro. */
const MAXIMO_DE_LIGADAS = 8;
/** O maior texto que uma leitura devolve: a ficha de um paciente antigo passa de 1 MB, e a API monta a resposta na memória. */
const MAXIMO_DE_BYTES = 20_000_000;

/**
 * As linhas de uma consulta, na ordem dela, num texto JSON só. Nulo quando passam do teto.
 *
 * Cada linha vira texto e entra na conta uma por vez, e a que passa do teto
 * não se junta às outras: montar tudo para só então recusar tomaria gigabytes
 * da memória do Postgres com uma lista de fichas pesadas. O `OFFSET 0` impede
 * que ele converta cada linha duas vezes.
 */
const emJson = (consulta: string): string => `SELECT CASE WHEN coalesce(max(p.ate), 0) <= ${MAXIMO_DE_BYTES} `
  + `THEN '[' || coalesce(string_agg(p.linha, ',') FILTER (WHERE p.ate <= ${MAXIMO_DE_BYTES}), '') || ']' END AS linhas FROM (`
  + 'SELECT j.linha, sum(octet_length(j.linha) + 1) OVER (ROWS UNBOUNDED PRECEDING) AS ate FROM ('
  + `SELECT row_to_json(r)::text AS linha FROM (${consulta}) r OFFSET 0) j) p`;
const PROFUNDIDADE = 4;

/** Pedido que a porta não aceita. `codigo` é o do Postgres quando há um: as telas já o conhecem. */
export class PedidoInvalido extends Error {
  constructor(readonly codigo: string, mensagem: string) {
    super(mensagem);
  }
}

export type Comando = { sql: string; valores: unknown[] };
export type Pergunta = Pick<Pedido, 'tabela' | 'filtros'>;
type Campo = { coluna: string } | { ligada: string; campos: Campo[] };

const aspas = (nome: string) => `"${nome.replace(/"/g, '""')}"`;

const texto = (valor: unknown): string | null => {
  if (valor === null || valor === undefined) return null;
  return typeof valor === 'object' ? JSON.stringify(valor) : String(valor);
};

/** Uma parte do pedido que é lista de objetos, ou não veio. */
function listaDe<T extends object>(valor: T[] | null | undefined, parte: string): T[] {
  if (valor === undefined || valor === null) return [];
  if (!Array.isArray(valor) || valor.some((item) => !item || typeof item !== 'object')) {
    throw new PedidoInvalido('pedido_invalido', `Não entendi esta parte do pedido: ${parte}.`);
  }
  return valor;
}

/** Lista no formato de array do Postgres: `{"a","b"}`. */
const comoArray = (itens: unknown[]): string =>
  `{${itens.map((v) => (v === null || v === undefined ? 'NULL' : `"${texto(v)!.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)).join(',')}}`;

/** `id, nome, pacientes(nome, telefone)` */
export function lerCampos(escrito: string): Campo[] {
  if (typeof escrito !== 'string') throw new PedidoInvalido('pedido_invalido', 'Não entendi esta parte do pedido: campos.');
  let i = 0;
  const pular = () => { while (i < escrito.length && /\s/.test(escrito[i])) i += 1; };
  const lista = (nivel: number): Campo[] => {
    if (nivel > PROFUNDIDADE) throw new PedidoInvalido('pedido_invalido', 'Campos aninhados demais.');
    const campos: Campo[] = [];
    for (;;) {
      pular();
      const nome = /^(\*|[a-z_][a-z0-9_]*)/i.exec(escrito.slice(i))?.[1];
      if (!nome) throw new PedidoInvalido('pedido_invalido', `Campo que não entendi: ${escrito.slice(i, i + 40)}`);
      i += nome.length;
      pular();
      if (escrito[i] === '(') {
        i += 1;
        campos.push({ ligada: nome, campos: lista(nivel + 1) });
        if (escrito[i] !== ')') throw new PedidoInvalido('pedido_invalido', 'Faltou fechar um parêntese nos campos.');
        i += 1;
        pular();
      } else campos.push({ coluna: nome });
      if (escrito[i] !== ',') return campos;
      i += 1;
    }
  };
  const campos = lista(1);
  if (i < escrito.length) throw new PedidoInvalido('pedido_invalido', `Campo que não entendi: ${escrito.slice(i, i + 40)}`);
  return campos;
}

/** Monta os comandos de um pedido, contando os valores. */
class Montador {
  private filtrosLidos = 0;

  private ligadas = 0;

  constructor(private readonly catalogo: Catalogo, readonly valores: unknown[] = []) {}

  tabela(nome: string): Map<string, string> {
    const colunas = this.catalogo.tabelas.get(nome);
    if (!colunas) throw new PedidoInvalido('42P01', `A tabela "${nome}" não existe.`);
    return colunas;
  }

  private tipo(tabela: string, coluna: string): string {
    const tipo = this.tabela(tabela).get(coluna);
    if (!tipo) throw new PedidoInvalido('42703', `A coluna "${coluna}" não existe em "${tabela}".`);
    return tipo;
  }

  colunas(tabela: string, nomes: string[]): string[] {
    return nomes.map((nome) => { this.tipo(tabela, nome); return aspas(nome); });
  }

  valor(valor: unknown, tipo: string): string {
    this.valores.push(valor);
    return `$${this.valores.length}::${tipo}`;
  }

  // ------------------------------------------------------------ campos

  /**
   * Como as duas tabelas se ligam. Com mais de uma ligação (quem marcou e quem
   * atende são os dois profissionais) vale a que tem o nome da tabela.
   */
  private ligacao(tabela: string, ligada: string): { sentido: 'uma' | 'varias'; via: Ligacao } {
    const escolher = (lista: Ligacao[], destino: string) => {
      if (lista.length < 2) return lista[0];
      const peloNome = lista.filter((l) => destino.startsWith(l.coluna.replace(/_id$/, '').slice(0, -1)));
      if (peloNome.length === 1) return peloNome[0];
      throw new PedidoInvalido('sem_ligacao', `Há mais de uma ligação entre "${tabela}" e "${ligada}".`);
    };
    const uma = escolher(this.catalogo.ligacoes.filter((l) => l.de === tabela && l.para === ligada), ligada);
    if (uma) return { sentido: 'uma', via: uma };
    const varias = escolher(this.catalogo.ligacoes.filter((l) => l.de === ligada && l.para === tabela), tabela);
    if (varias) return { sentido: 'varias', via: varias };
    throw new PedidoInvalido('sem_ligacao', `Não há ligação entre "${tabela}" e "${ligada}".`);
  }

  campos(tabela: string, campos: Campo[], apelido: string, nivel = 0): string {
    return campos.map((campo, i) => {
      if ('coluna' in campo) {
        if (campo.coluna === '*') return `${apelido}.*`;
        this.tipo(tabela, campo.coluna);
        return `${apelido}.${aspas(campo.coluna)}`;
      }
      this.tabela(campo.ligada);
      const { sentido, via } = this.ligacao(tabela, campo.ligada);
      this.ligadas += 1;
      if (this.ligadas > MAXIMO_DE_LIGADAS || campos.findIndex((c) => 'ligada' in c && c.ligada === campo.ligada) !== i) {
        throw new PedidoInvalido('pedido_invalido', 'Tabelas ligadas demais, ou repetidas.');
      }
      // Dentro de outra ligada, a mesma lista se repetiria para cada linha de cima.
      if (sentido === 'varias' && nivel > 0) throw new PedidoInvalido('pedido_invalido', `Peça "${campo.ligada}" em separado.`);
      const outro = `l${nivel}_${i}`;
      const dentro = this.campos(campo.ligada, campo.campos, outro, nivel + 1);
      const de = `FROM public.${aspas(campo.ligada)} AS ${outro}`;
      return sentido === 'uma'
        ? `(SELECT row_to_json(x) FROM (SELECT ${dentro} ${de} WHERE ${outro}.${aspas(via.alvo)} = ${apelido}.${aspas(via.coluna)}) x) AS ${aspas(campo.ligada)}`
        : `(SELECT coalesce(json_agg(x), '[]') FROM (SELECT ${dentro} ${de} WHERE ${outro}.${aspas(via.coluna)} = ${apelido}.${aspas(via.alvo)} LIMIT ${MAXIMO_DE_LINHAS}) x) AS ${aspas(campo.ligada)}`;
    }).join(', ');
  }

  /** As colunas que a gravação precisa devolver para dar os campos pedidos. */
  private deVolta(tabela: string, campos: Campo[]): string {
    const nomes = new Set<string>();
    for (const campo of campos) {
      if ('coluna' in campo) nomes.add(campo.coluna);
      else {
        const { sentido, via } = this.ligacao(tabela, campo.ligada);
        nomes.add(sentido === 'uma' ? via.coluna : via.alvo);
      }
    }
    return nomes.has('*') ? 't.*' : this.colunas(tabela, [...nomes]).map((c) => `t.${c}`).join(', ');
  }

  // ------------------------------------------------------------ filtros

  private filtro(tabela: string, filtro: Filtro, nivel: number): string {
    this.filtrosLidos += 1;
    if (this.filtrosLidos > MAXIMO_DE_FILTROS || nivel > PROFUNDIDADE) throw new PedidoInvalido('pedido_invalido', 'Filtros demais num pedido só.');
    if (!filtro || typeof filtro !== 'object') throw new PedidoInvalido('pedido_invalido', 'Filtro que não entendi.');
    if (filtro.op === 'or' || filtro.op === 'and') {
      if (!Array.isArray(filtro.valor) || !filtro.valor.length) throw new PedidoInvalido('pedido_invalido', 'Grupo de filtros vazio.');
      return `(${(filtro.valor as Filtro[]).map((f) => this.filtro(tabela, f, nivel + 1)).join(filtro.op === 'or' ? ' OR ' : ' AND ')})`;
    }
    const { col, op, valor } = filtro as { col: string; op: string; valor?: unknown };
    const tipo = this.tipo(tabela, col);
    const campo = `t.${aspas(col)}`;
    const lista = (): unknown[] => {
      if (!Array.isArray(valor) || valor.length > MAXIMO_NA_LISTA) throw new PedidoInvalido('pedido_invalido', `Lista inválida no filtro de "${col}".`);
      return valor;
    };
    switch (op) {
      case 'eq': return `${campo} = ${this.valor(texto(valor), tipo)}`;
      case 'neq': return `${campo} <> ${this.valor(texto(valor), tipo)}`;
      case 'gt': return `${campo} > ${this.valor(texto(valor), tipo)}`;
      case 'gte': return `${campo} >= ${this.valor(texto(valor), tipo)}`;
      case 'lt': return `${campo} < ${this.valor(texto(valor), tipo)}`;
      case 'lte': return `${campo} <= ${this.valor(texto(valor), tipo)}`;
      case 'like': return `${campo}::text LIKE ${this.valor(texto(valor), 'text')}`;
      case 'ilike': return `${campo}::text ILIKE ${this.valor(texto(valor), 'text')}`;
      case 'notnull': return `${campo} IS NOT NULL`;
      case 'is':
        if (valor === null || valor === undefined) return `${campo} IS NULL`;
        if (valor === true) return `${campo} IS TRUE`;
        if (valor === false) return `${campo} IS FALSE`;
        break;
      case 'in': return `${campo} = ANY (${this.valor(comoArray(lista()), `${tipo}[]`)})`;
      case 'contem': return `${campo} @> ${this.valor(comoArray(lista()), tipo)}`;
      case 'cruza': return `${campo} && ${this.valor(comoArray(lista()), tipo)}`;
      default:
    }
    throw new PedidoInvalido('pedido_invalido', `Filtro que não conheço: ${op}`);
  }

  onde(tabela: string, vindos: Filtro[] | undefined): string {
    const filtros = listaDe(vindos, 'filtros');
    return filtros.length ? `WHERE ${filtros.map((f) => this.filtro(tabela, f, 1)).join(' AND ')}` : '';
  }

  ordem(tabela: string, vinda: Ordem[] | undefined): string {
    const ordem = listaDe(vinda, 'ordem');
    if (!ordem.length) return '';
    return `ORDER BY ${ordem.map(({ col, asc, nulosPrimeiro }) => {
      this.tipo(tabela, col);
      const nulos = nulosPrimeiro === undefined ? '' : nulosPrimeiro ? ' NULLS FIRST' : ' NULLS LAST';
      return `t.${aspas(col)} ${asc === false ? 'DESC' : 'ASC'}${nulos}`;
    }).join(', ')}`;
  }

  // ------------------------------------------------------------ gravações

  /** Fecha uma gravação: devolve as linhas, ou nada quando ninguém pediu. */
  gravacao(tabela: string, comando: string, pedido: Pedido): string {
    if (!pedido.volta) return comando;
    const campos = lerCampos(pedido.campos || '*');
    return `WITH t AS (${comando} RETURNING ${this.deVolta(tabela, campos)}) ${emJson(`SELECT ${this.campos(tabela, campos, 't')} FROM t`)}`;
  }

  /** As colunas que vêm nas linhas, conferidas. */
  colunasDas(tabela: string, linhas: Record<string, unknown>[]): string[] {
    return this.colunas(tabela, [...new Set(linhas.flatMap((linha) => Object.keys(linha)))]);
  }

  linhas(tabela: string, colunas: string[], dados: Record<string, unknown>[]): string {
    this.valores.push(JSON.stringify(dados));
    return `SELECT ${colunas.join(', ')} FROM jsonb_populate_recordset(NULL::public.${aspas(tabela)}, $${this.valores.length}::jsonb)`;
  }

  conflito(pedido: Pedido, colunas: string[]): string {
    const chaves = Array.isArray(pedido.chaves) && pedido.chaves.length ? pedido.chaves : this.catalogo.chaves.get(pedido.tabela) ?? [];
    if (!chaves.length) throw new PedidoInvalido('pedido_invalido', `"${pedido.tabela}" não tem chave para saber o que já existe.`);
    const alvo = this.colunas(pedido.tabela, chaves);
    const mudar = colunas.filter((c) => !alvo.includes(c)).map((c) => `${c} = EXCLUDED.${c}`);
    return `ON CONFLICT (${alvo.join(', ')}) ${pedido.ignorarRepetidos || !mudar.length ? 'DO NOTHING' : `DO UPDATE SET ${mudar.join(', ')}`}`;
  }
}

const inteiro = (valor: unknown, padrao: number): number => {
  if (valor === undefined || valor === null) return padrao;
  const n = Number(valor);
  if (!Number.isInteger(n) || n < 0) throw new PedidoInvalido('pedido_invalido', 'Limite inválido.');
  return n;
};

function linhasDe(pedido: Pedido): Record<string, unknown>[] {
  const linhas = Array.isArray(pedido.dados) ? pedido.dados : [pedido.dados ?? {}];
  if (linhas.length > MAXIMO_DE_GRAVACOES || linhas.some((l) => !l || typeof l !== 'object' || Array.isArray(l))) {
    throw new PedidoInvalido('pedido_invalido', 'Linhas que não entendi.');
  }
  return linhas;
}

/** Um comando só, que responde em `tem`, na ordem das perguntas, se cada tabela tem alguma linha que passa nos filtros. */
export function montarNovidades(catalogo: Catalogo, vindas: Pergunta[]): Comando {
  const perguntas = listaDe(vindas, 'pedidos');
  if (!perguntas.length || perguntas.length > MAXIMO_DE_PERGUNTAS) {
    throw new PedidoInvalido('pedido_invalido', `Pergunte de 1 a ${MAXIMO_DE_PERGUNTAS} tabelas por vez.`);
  }
  const valores: unknown[] = [];
  const existe = perguntas.map(({ tabela, filtros }) => {
    const m = new Montador(catalogo, valores);
    m.tabela(tabela);
    return `EXISTS (SELECT 1 FROM public.${aspas(tabela)} AS t ${m.onde(tabela, filtros)})`;
  });
  return { sql: `SELECT ARRAY[${existe.join(', ')}] AS tem`, valores };
}

/** O comando do pedido. Leitura e gravação com `volta` devolvem uma linha só, com o JSON pronto em `linhas`; nulo = grande demais. */
export function montar(catalogo: Catalogo, pedido: Pedido): Comando {
  const m = new Montador(catalogo);
  const { tabela } = pedido;
  m.tabela(tabela);
  const alvo = `public.${aspas(tabela)}`;
  const pronto = (sql: string): Comando => ({ sql, valores: m.valores });

  switch (pedido.op) {
    case 'select': {
      const limite = Math.min(inteiro(pedido.limite, MAXIMO_DE_LINHAS), MAXIMO_DE_LINHAS);
      const inicio = inteiro(pedido.offset, 0);
      const campos = m.campos(tabela, lerCampos(pedido.campos || '*'), 't');
      return pronto(emJson(`SELECT ${campos} FROM ${alvo} AS t ${m.onde(tabela, pedido.filtros)} ${m.ordem(tabela, pedido.ordem)} LIMIT ${limite} OFFSET ${inicio}`));
    }
    case 'count':
      return pronto(`SELECT count(*) AS total FROM ${alvo} AS t ${m.onde(tabela, pedido.filtros)}`);
    case 'insert':
    case 'upsert': {
      const linhas = linhasDe(pedido);
      // Lista vazia não grava nada. Sem isto, sairia uma linha só com os valores padrão.
      if (!linhas.length) return pronto(`SELECT '[]' AS linhas`);
      const colunas = m.colunasDas(tabela, linhas);
      if (!colunas.length) return pronto(m.gravacao(tabela, `INSERT INTO ${alvo} AS t DEFAULT VALUES`, pedido));
      const conflito = pedido.op === 'upsert' ? ` ${m.conflito(pedido, colunas)}` : '';
      return pronto(m.gravacao(tabela, `INSERT INTO ${alvo} AS t (${colunas.join(', ')}) ${m.linhas(tabela, colunas, linhas)}${conflito}`, pedido));
    }
    case 'update': {
      const linha = linhasDe(pedido)[0] ?? {};
      const colunas = m.colunasDas(tabela, [linha]);
      if (!colunas.length) throw new PedidoInvalido('pedido_invalido', 'Nada para mudar.');
      // Sem filtro mudaria a tabela inteira: isso é sempre engano de quem chamou.
      if (!listaDe(pedido.filtros, 'filtros').length) throw new PedidoInvalido('pedido_invalido', 'Diga quais linhas mudar.');
      const novas = m.linhas(tabela, colunas, [linha]);
      return pronto(m.gravacao(tabela, `UPDATE ${alvo} AS t SET (${colunas.join(', ')}) = ROW (${colunas.map((c) => `n.${c}`).join(', ')}) `
        + `FROM (${novas}) n ${m.onde(tabela, pedido.filtros)}`, pedido));
    }
    case 'delete':
      if (!listaDe(pedido.filtros, 'filtros').length) throw new PedidoInvalido('pedido_invalido', 'Diga quais linhas excluir.');
      return pronto(m.gravacao(tabela, `DELETE FROM ${alvo} AS t ${m.onde(tabela, pedido.filtros)}`, pedido));
    default:
      throw new PedidoInvalido('pedido_invalido', `Operação que não conheço: ${String(pedido.op)}`);
  }
}
