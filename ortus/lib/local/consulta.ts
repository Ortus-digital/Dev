import { api } from '@/lib/api';
import type { Filtro, Operador, Ordem, Pedido } from '@/lib/dados/pedido';
import { chamarLocal, modoDados } from '@/lib/local/cliente';
import { login } from '@/lib/login';

/**
 * A porta de dados das telas:
 *
 *   const { data, error } = await dados.from('pacientes').select('id, nome').eq('clinica_id', 3);
 *
 * A cadeia vira um pedido (lib/dados/pedido.ts), e o pedido tem dois destinos.
 * No site vai para a API, que o transforma em SQL no Postgres. No aplicativo
 * vai para o SQLite do computador. As telas não escolhem: se o programa está
 * sem internet, a clínica continua no banco local.
 *
 * Serve para ler e gravar tabelas. O que precisa de conta, de mais de uma
 * gravação junta ou de regra própria é uma rota da API com o SQL dela.
 */

type Chamada = { metodo: string; args: unknown[] };
type Linha = Record<string, unknown>;

type Resultado = {
  data: any;
  error: { message: string; code?: string } | null;
  count?: number | null;
};

type Campo = { tipo: 'col'; nome: string } | { tipo: 'embed'; tabela: string; campos: Campo[] };

/** Coluna na linha atual que aponta para a tabela embutida (pacientes → paciente_id). */
function fkDaTabela(tabela: string): string {
  const mapa: Record<string, string> = {
    pacientes: 'paciente_id',
    profissionais: 'profissional_id',
    clinicas: 'clinica_id',
    planos: 'plano_id',
    agendamentos: 'agendamento_id',
    tarefas: 'tarefa_id',
  };
  return mapa[tabela] || `${tabela.replace(/s$/, '')}_id`;
}

function parseOr(texto: string): Filtro[] {
  const partes: string[] = [];
  let atual = '';
  let nivel = 0;
  for (const ch of texto) {
    if (ch === '(') nivel += 1;
    if (ch === ')') nivel = Math.max(0, nivel - 1);
    if (ch === ',' && nivel === 0) {
      if (atual.trim()) partes.push(atual.trim());
      atual = '';
      continue;
    }
    atual += ch;
  }
  if (atual.trim()) partes.push(atual.trim());

  const filtros: Filtro[] = [];
  for (const parte of partes) {
    const lista = parte.match(/^([a-z_][a-z0-9_]*)\.in\.\((.*)\)$/i);
    if (lista) {
      filtros.push({
        col: lista[1],
        op: 'in',
        valor: lista[2].split(',').map((item) => item.trim()).filter(Boolean),
      });
      continue;
    }
    const nulo = parte.match(/^([a-z_][a-z0-9_]*)\.is\.null$/i);
    if (nulo) {
      filtros.push({ col: nulo[1], op: 'is', valor: null });
      continue;
    }
    const simples = parte.match(/^([a-z_][a-z0-9_]*)\.(eq|neq|gt|gte|lt|lte|like|ilike)\.(.*)$/i);
    // Pular o que não se entende mudaria a pergunta sem ninguém saber.
    if (!simples) throw new Error(`Filtro que não conheço: ${parte}`);
    filtros.push({ col: simples[1], op: simples[2].toLowerCase() as Operador, valor: simples[3] });
  }
  return filtros;
}

function parseCampos(texto: string): Campo[] {
  const campos: Campo[] = [];
  const s = texto.trim();
  let i = 0;
  while (i < s.length) {
    while (i < s.length && (s[i] === ',' || s[i] === ' ')) i += 1;
    if (i >= s.length) break;
    let nome = '';
    while (i < s.length && /[a-z0-9_*]/i.test(s[i])) {
      nome += s[i];
      i += 1;
    }
    if (!nome) {
      i += 1;
      continue;
    }
    if (s[i] === '(') {
      i += 1;
      const inicio = i;
      let nivel = 1;
      while (i < s.length && nivel > 0) {
        if (s[i] === '(') nivel += 1;
        else if (s[i] === ')') nivel -= 1;
        if (nivel > 0) i += 1;
      }
      const interno = s.slice(inicio, i);
      if (s[i] === ')') i += 1;
      campos.push({ tipo: 'embed', tabela: nome, campos: parseCampos(interno) });
    } else {
      campos.push({ tipo: 'col', nome });
    }
  }
  return campos;
}

function projetar(linha: Record<string, unknown>, colunas: string[]): Record<string, unknown> {
  if (!colunas.length || colunas.includes('*')) return { ...linha };
  const saida: Record<string, unknown> = {};
  for (const coluna of colunas) saida[coluna] = coluna in linha ? linha[coluna] : null;
  return saida;
}

function alertaData(dataLimite: unknown, status: unknown): string {
  if (!dataLimite || status === 'concluido') return 'normal';
  const hoje = new Date();
  const dia = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
  const limite = new Date(`${String(dataLimite).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(limite.getTime())) return 'normal';
  if (limite < dia) return 'atrasada';
  const emTres = new Date(dia);
  emTres.setDate(emTres.getDate() + 3);
  if (limite <= emTres) return 'proxima';
  return 'normal';
}

async function consultar(tabela: string, filtros: Filtro[], ordem: Ordem[] = [], limite?: number, offset?: number): Promise<Linha[]> {
  return (await chamarLocal<{ dados?: Linha[] }>({ tabela, op: 'select', filtros, ordem, limite, offset })).dados || [];
}

function projetarCampos(linha: Record<string, unknown>, campos: Campo[]): Record<string, unknown> {
  const colunas = campos.filter((campo): campo is { tipo: 'col'; nome: string } => campo.tipo === 'col').map((campo) => campo.nome);
  const base = projetar(linha, colunas);
  for (const campo of campos) {
    if (campo.tipo === 'embed') base[campo.tabela] = linha[campo.tabela] ?? null;
  }
  return base;
}

/** A tabela não é guardada neste computador (redes, centros de custo): o embutido vem vazio, como sempre veio. */
const foraDoComputador = (err: unknown) => (err as { code?: string } | null)?.code === 'fora_do_computador';

/**
 * Preenche as tabelas embutidas (`pacientes(nome)`). Leitura que falha aqui derruba a consulta: vazio no
 * lugar de erro faria a ficha dizer "nenhuma evolução" de quem tem evolução.
 */
async function hidratar(tabela: string, linhas: Linha[], campos: Campo[]) {
  if (tabela === 'v_tarefas_completo' || !linhas.length) return linhas;
  const embeds = campos.filter((campo): campo is { tipo: 'embed'; tabela: string; campos: Campo[] } => campo.tipo === 'embed');
  for (const embed of embeds) {
    const fkDireto = fkDaTabela(embed.tabela);
    const direto = linhas.some((linha) => Object.prototype.hasOwnProperty.call(linha, fkDireto));
    // Um registro aponta para o embutido, ou o embutido aponta para ele.
    const fk = direto ? 'id' : fkDaTabela(tabela);
    const ids = [...new Set(linhas.map((linha) => linha[direto ? fkDireto : 'id']).filter((valor) => valor != null))];
    let achadas: Linha[] = [];
    try {
      if (ids.length) achadas = await hidratar(embed.tabela, await consultar(embed.tabela, [{ col: fk, op: 'in', valor: ids }]), embed.campos);
    } catch (err) {
      if (!foraDoComputador(err)) throw err;
    }
    const porChave = new Map<string, Linha[]>();
    for (const linha of achadas) {
      const chave = String(linha[fk] ?? '');
      const grupo = porChave.get(chave);
      if (grupo) grupo.push(linha);
      else porChave.set(chave, [linha]);
    }
    for (const linha of linhas) {
      const grupo = porChave.get(String(linha[direto ? fkDireto : 'id'] ?? '')) || [];
      const prontas = grupo.map((item) => projetarCampos(item, embed.campos));
      linha[embed.tabela] = direto ? prontas[0] ?? null : prontas;
    }
  }
  return linhas;
}

async function tarefasCompletas(filtros: Filtro[], ordem: Ordem[], limite?: number, offset?: number) {
  const tarefas = await consultar('tarefas', filtros, ordem, limite, offset);
  const responsaveis = [...new Set(tarefas.map((t) => t.responsavel_id).filter((id) => id != null))];
  const pacientes = [...new Set(tarefas.map((t) => t.paciente_id).filter((id) => id != null))];
  const [profs, pacs] = await Promise.all([
    responsaveis.length ? consultar('profissionais', [{ col: 'id', op: 'in', valor: responsaveis }]) : Promise.resolve([]),
    pacientes.length ? consultar('pacientes', [{ col: 'id', op: 'in', valor: pacientes }]) : Promise.resolve([]),
  ]);
  const porProf = new Map(profs.map((linha) => [String(linha.id), linha]));
  const porPac = new Map(pacs.map((linha) => [String(linha.id), linha]));
  return tarefas.map((tarefa) => {
    const prof = porProf.get(String(tarefa.responsavel_id ?? ''));
    const pac = porPac.get(String(tarefa.paciente_id ?? ''));
    return {
      ...tarefa,
      responsavel_nome: prof?.nome ?? null,
      responsavel_user_id: prof?.user_id ?? null,
      paciente_nome: pac?.nome ?? null,
      paciente_telefone: pac?.telefone ?? null,
      alerta_data: alertaData(tarefa.data_limite, tarefa.status),
    };
  });
}

type Cardinalidade = 'many' | 'one' | 'maybe';

function finalizar(linhas: Linha[], cardinalidade: Cardinalidade): Resultado {
  if (cardinalidade === 'many') return { data: linhas, error: null };
  if (linhas.length === 1) return { data: linhas[0], error: null };
  if (cardinalidade === 'maybe' && linhas.length === 0) return { data: null, error: null };
  return { data: null, error: { message: 'A consulta não devolveu uma única linha.', code: SEM_LINHA_UNICA } };
}

/** `.single()` achou nenhuma linha, ou mais de uma. */
export const SEM_LINHA_UNICA = 'sem_linha_unica';

class Consulta implements PromiseLike<Resultado> {
  private readonly tabela: string;

  private chamadas: Chamada[] = [];

  constructor(tabela: string) {
    this.tabela = tabela;
  }

  private anotar(metodo: string, args: unknown[]) { this.chamadas.push({ metodo, args }); return this; }

  select(...args: unknown[]) { return this.anotar('select', args); }
  insert(...args: unknown[]) { return this.anotar('insert', args); }
  update(...args: unknown[]) { return this.anotar('update', args); }
  upsert(...args: unknown[]) { return this.anotar('upsert', args); }
  delete(...args: unknown[]) { return this.anotar('delete', args); }
  eq(...args: unknown[]) { return this.anotar('eq', args); }
  neq(...args: unknown[]) { return this.anotar('neq', args); }
  in(...args: unknown[]) { return this.anotar('in', args); }
  is(...args: unknown[]) { return this.anotar('is', args); }
  gte(...args: unknown[]) { return this.anotar('gte', args); }
  lte(...args: unknown[]) { return this.anotar('lte', args); }
  gt(...args: unknown[]) { return this.anotar('gt', args); }
  lt(...args: unknown[]) { return this.anotar('lt', args); }
  like(...args: unknown[]) { return this.anotar('like', args); }
  ilike(...args: unknown[]) { return this.anotar('ilike', args); }
  not(...args: unknown[]) { return this.anotar('not', args); }
  or(...args: unknown[]) { return this.anotar('or', args); }
  /** A lista da coluna tem algum destes. */
  overlaps(...args: unknown[]) { return this.anotar('overlaps', args); }
  /** A lista da coluna tem todos estes. */
  contains(...args: unknown[]) { return this.anotar('contains', args); }
  order(...args: unknown[]) { return this.anotar('order', args); }
  limit(...args: unknown[]) { return this.anotar('limit', args); }
  range(...args: unknown[]) { return this.anotar('range', args); }
  single() { return this.anotar('single', []); }
  maybeSingle() { return this.anotar('maybeSingle', []); }

  then<TResult1 = Resultado, TResult2 = never>(
    onfulfilled?: ((value: Resultado) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.executar().then(onfulfilled, onrejected);
  }

  private async executar(): Promise<Resultado> {
    try {
      const { pedido, cardinalidade } = this.interpretar();
      return (await modoDados()) === 'local' ? await this.noLocal(pedido, cardinalidade) : await this.naApi(pedido, cardinalidade);
    } catch (err) {
      return { data: null, error: { message: err instanceof Error ? err.message : 'Falha ao ler os dados.', code: (err as { code?: string }).code } };
    }
  }

  /** Da cadeia ao pedido. */
  private interpretar(): { pedido: Pedido; cardinalidade: Cardinalidade } {
    const pedido: Pedido = { tabela: this.tabela, op: 'select' };
    const filtros: Filtro[] = [];
    const ordem: Ordem[] = [];
    let cardinalidade: Cardinalidade = 'many';
    let soContagem = false;

    for (const { metodo, args } of this.chamadas) {
      const [a, b] = args;
      switch (metodo) {
        case 'select': {
          const opcoes = (b || {}) as { head?: boolean; count?: string };
          pedido.campos = typeof a === 'string' && a.trim() ? a : '*';
          pedido.volta = true;
          soContagem = Boolean(opcoes.head);
          if (opcoes.count) pedido.contar = true;
          break;
        }
        case 'insert':
        case 'update':
        case 'upsert': {
          const opcoes = (b || {}) as { onConflict?: string; ignoreDuplicates?: boolean };
          pedido.op = metodo;
          pedido.dados = (a && typeof a === 'object' ? a : {}) as Pedido['dados'];
          if (opcoes.onConflict) pedido.chaves = opcoes.onConflict.split(',').map((item) => item.trim()).filter(Boolean);
          if (opcoes.ignoreDuplicates) pedido.ignorarRepetidos = true;
          break;
        }
        case 'delete':
          pedido.op = 'delete';
          break;
        case 'eq':
        case 'neq':
        case 'in':
        case 'is':
        case 'gte':
        case 'lte':
        case 'gt':
        case 'lt':
        case 'like':
        case 'ilike':
          filtros.push({ col: String(a), op: metodo, valor: b });
          break;
        case 'not':
          if (b === 'is' && args[2] == null) filtros.push({ col: String(a), op: 'notnull' });
          else if (b === 'eq') filtros.push({ col: String(a), op: 'neq', valor: args[2] });
          else throw new Error(`Filtro que não conheço: not.${String(b)}`);
          break;
        case 'or':
          filtros.push({ col: 'or', op: 'or', valor: parseOr(String(a || '')) });
          break;
        case 'overlaps':
          filtros.push({ col: String(a), op: 'cruza', valor: Array.isArray(b) ? b : [] });
          break;
        case 'contains':
          filtros.push({ col: String(a), op: 'contem', valor: Array.isArray(b) ? b : [] });
          break;
        case 'order': {
          const opcoes = (b || {}) as { ascending?: boolean; nullsFirst?: boolean };
          ordem.push({ col: String(a), asc: opcoes.ascending !== false, nulosPrimeiro: opcoes.nullsFirst });
          break;
        }
        case 'limit':
          pedido.limite = Number(a);
          break;
        case 'range':
          pedido.offset = Number(a);
          pedido.limite = Number(b) - Number(a) + 1;
          break;
        case 'single':
          cardinalidade = 'one';
          break;
        case 'maybeSingle':
          cardinalidade = 'maybe';
          break;
        default:
          break;
      }
    }
    if (filtros.length) pedido.filtros = filtros;
    if (ordem.length) pedido.ordem = ordem;
    if (soContagem) pedido.op = 'count';
    return { pedido, cardinalidade };
  }

  private async naApi(pedido: Pedido, cardinalidade: Cardinalidade): Promise<Resultado> {
    const { data, error } = await api.dados(pedido);
    if (error) return { data: null, error };
    if (pedido.op === 'count') return { data: null, error: null, count: data.total ?? 0 };
    if (pedido.op !== 'select' && !pedido.volta) return { data: null, error: null };
    const resultado = finalizar(data.dados || [], cardinalidade);
    return pedido.contar ? { ...resultado, count: data.total ?? 0 } : resultado;
  }

  private async noLocal(pedido: Pedido, cardinalidade: Cardinalidade): Promise<Resultado> {
    const { tabela, op, ordem = [], limite, offset } = pedido;
    // O SQLite não guarda lista: o que cruza com ela se confere aqui, depois de ler.
    const emLista = (pedido.filtros || []).filter((f) => f.op === 'cruza' || f.op === 'contem') as { col: string; op: string; valor: unknown[] }[];
    const filtros = (pedido.filtros || []).filter((f) => f.op !== 'cruza' && f.op !== 'contem');
    const contar = async () => Number((await chamarLocal<{ total?: number }>({
      tabela: tabela === 'v_tarefas_completo' ? 'tarefas' : tabela, op: 'count', filtros,
    })).total || 0);
    if (op === 'count') return { data: null, error: null, count: await contar() };

    const campos = parseCampos(pedido.campos || '*');
    if (op === 'select') {
      const bruto = tabela === 'v_tarefas_completo'
        ? await tarefasCompletas(filtros, ordem, limite, offset)
        : await consultar(tabela, filtros, ordem, limite, offset);
      const linhas = (await hidratar(tabela, bruto, campos)).filter((linha) => emLista.every(({ col, op: como, valor }) => {
        const lista = Array.isArray(linha[col]) ? (linha[col] as unknown[]).map(String) : [];
        return como === 'contem' ? valor.every((item) => lista.includes(String(item))) : valor.some((item) => lista.includes(String(item)));
      })).map((linha) => projetarCampos(linha, campos));
      const resultado = finalizar(linhas, cardinalidade);
      return pedido.contar ? { ...resultado, count: await contar() } : resultado;
    }

    const resposta = await chamarLocal<{ dados?: Linha | Linha[] | null }>({
      tabela, op, dados: pedido.dados ?? {}, filtros, chaves: pedido.chaves, ignorarRepetidos: pedido.ignorarRepetidos,
    });
    let linhas = Array.isArray(resposta.dados) ? resposta.dados : resposta.dados ? [resposta.dados] : [];
    if (!pedido.volta && op === 'delete') return { data: null, error: null };
    if (pedido.volta) linhas = (await hidratar(tabela, linhas, campos)).map((linha) => projetarCampos(linha, campos));
    return finalizar(linhas, cardinalidade);
  }
}

export const dados = {
  from(tabela: string) {
    return new Consulta(tabela);
  },
};

/** Quem está logado neste navegador, ou `null`. */
export async function usuarioDaSessao() {
  return (await login.sessao()).sessao?.user ?? null;
}
