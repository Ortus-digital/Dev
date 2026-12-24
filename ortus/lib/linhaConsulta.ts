/**
 * A linha de `agendamentos` que o popup de consulta grava, e o que dela mudou desde que ele abriu. Puro, sem banco:
 * quem grava é components/agenda/useMarcarConsulta.
 */
import { mesmoValor, soOQueMudou } from '@/lib/mudancas';

export type ConsultaParaGravar = {
  id?: number | string | null;
  clinica_id: string | number;
  paciente_id: string;
  profissional_id: string | number | null;
  /** Nome do profissional, para a frase do aviso. */
  profissional?: string | null;
  /** AAAA-MM-DD */
  data: string;
  /** HH:MM */
  hora: string;
  duracao: number;
  procedimento: string;
  tratamento_base_id?: number | null;
  valor: number;
  desconto: number;
  observacoes?: string | null;
  cor?: string | null;
  status?: string;
  /** Consulta coberta por orçamento aprovado: vale 0 no caixa e aponta para o que cobre. */
  tratamento_id?: string | null;
  orcamento_id?: string | null;
  /** Outras colunas da linha (ex.: desfazer o recebimento ao reabrir). */
  extra?: Record<string, unknown>;
};

/** A linha como veio do banco, na edição. */
export type ConsultaOriginal = {
  data_hora: string;
  duracao_minutos?: number | null;
  profissional_id?: number | string | null;
  status?: string | null;
  encaixe?: boolean | null;
  tratamento_id?: string | null;
  orcamento_id?: string | null;
};

const centavos = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export function linhaDaConsulta(c: ConsultaParaGravar, encaixe: boolean, original: ConsultaOriginal | null): Record<string, unknown> {
  const valor = centavos(c.valor);
  const desconto = centavos(c.desconto);
  const linha: Record<string, unknown> = {
    clinica_id: Number(c.clinica_id),
    paciente_id: c.paciente_id,
    profissional_id: c.profissional_id ? Number(c.profissional_id) : null,
    data_hora: new Date(`${c.data}T${c.hora}:00`).toISOString(),
    duracao_minutos: c.duracao,
    procedimento: c.procedimento.trim(),
    tratamento_base_id: c.tratamento_base_id ?? null,
    cor: c.cor || 'blue',
    valor,
    desconto,
    valor_final: centavos(valor - desconto),
    observacoes: c.observacoes ?? '',
    status: c.status || 'agendado',
    ...c.extra,
  };
  // Colunas novas vão só quando dizem algo: num banco que ainda não as recebeu, a consulta comum continua gravando.
  if (encaixe || original?.encaixe) linha.encaixe = encaixe;
  if (c.tratamento_id || original?.tratamento_id) linha.tratamento_id = c.tratamento_id ?? null;
  if (c.orcamento_id || original?.orcamento_id) linha.orcamento_id = c.orcamento_id ?? null;
  return linha;
}

const DINHEIRO = new Set(['valor', 'desconto']);
/** Colunas que só fazem sentido juntas: mudou uma, vão todas. O valor final é conta das outras duas e não puxa ninguém. */
const JUNTAS = [['valor', 'desconto', 'valor_final'], ['procedimento', 'tratamento_base_id'], ['tratamento_id', 'orcamento_id']];

function mesmaColuna(coluna: string, a: unknown, b: unknown): boolean {
  if (coluna === 'valor_final') return true;
  if (DINHEIRO.has(coluna)) return centavos(Number(a)) === centavos(Number(b));
  // O banco devolve a hora com outro formato: +00:00 no lugar do Z.
  if (coluna === 'data_hora') return new Date(String(a)).getTime() === new Date(String(b)).getTime();
  return mesmoValor(a, b);
}

/**
 * Só as colunas que a pessoa mudou desde que o popup abriu. Com duas pessoas na mesma consulta, uma remarca e a outra
 * troca o procedimento, e as duas mudanças ficam; mandando a linha inteira, a segunda voltava o horário da primeira.
 */
export function colunasQueMudaram(linha: Record<string, unknown>, antes: Record<string, unknown>): Record<string, unknown> {
  const mudou = new Set(Object.keys(soOQueMudou(linha, antes, mesmaColuna)));
  JUNTAS.filter((grupo) => grupo.some((coluna) => mudou.has(coluna)))
    .forEach((grupo) => grupo.forEach((coluna) => { if (coluna in linha) mudou.add(coluna); }));
  return Object.fromEntries([...mudou].map((coluna) => [coluna, linha[coluna]]));
}
