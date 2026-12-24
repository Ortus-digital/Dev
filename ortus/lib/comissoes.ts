/**
 * Comissões lançadas pelo banco: lista por período, pagamento e o que saiu de um recebimento. Quem calcula
 * e lança é o banco (gatilhos); a tela só lê e marca como paga, e isso é só do administrador.
 */
import { dados as tabelas } from '@/lib/local/consulta';
import { emBlocos, lerTudo } from '@/lib/paginar';
import { centavos, nomeEmbutido, numero, recusa } from '@/lib/dinheiro';
import type { CommissionTrigger } from '@/lib/types/permissions';

export type Comissao = {
  id: string;
  clinicaId: number;
  profissionalId: number;
  profissional: string;
  paciente: string;
  descricao: string;
  gatilho: CommissionTrigger | null;
  valorBase: number;
  percentual: number | null;
  valor: number;
  status: 'pendente' | 'pago' | 'cancelado';
  /** Dia do recebimento, da conclusão do tratamento ou da aprovação do orçamento. */
  competencia: string;
  pagoEm: string | null;
  pagoPor: string | null;
};

export const ROTULO_GATILHO: Record<CommissionTrigger, string> = {
  debito_recebido: 'Recebimento',
  tratamento_finalizado: 'Tratamento concluído',
  orcamento_aprovado: 'Orçamento aprovado',
};

const COLUNAS = 'id, clinica_id, profissional_id, descricao, gatilho, valor_base, percentual_comissao, valor_comissao, status, competencia, data_pagamento, pago_por, profissionais(nome), pacientes(nome)';

function paraComissao(l: Record<string, unknown>): Comissao {
  return {
    id: String(l.id),
    clinicaId: Number(l.clinica_id),
    profissionalId: Number(l.profissional_id),
    profissional: nomeEmbutido(l.profissionais as never) || 'Profissional',
    paciente: nomeEmbutido(l.pacientes as never),
    descricao: String(l.descricao || ''),
    gatilho: (l.gatilho as CommissionTrigger | null) ?? null,
    valorBase: numero(l.valor_base),
    percentual: l.percentual_comissao == null ? null : numero(l.percentual_comissao),
    valor: centavos(numero(l.valor_comissao)),
    status: l.status === 'pago' ? 'pago' : l.status === 'cancelado' ? 'cancelado' : 'pendente',
    competencia: String(l.competencia || '').slice(0, 10),
    pagoEm: l.data_pagamento ? String(l.data_pagamento).slice(0, 10) : null,
    pagoPor: (l.pago_por as string | null) ?? null,
  };
}

/** A pagar: pela data em que a comissão nasceu. Pagas: pela data do pagamento. Sem `inicio`, tudo até `fim`. */
export async function listarComissoes(opts: {
  clinicaIds: number[]; status: 'pendente' | 'pago'; inicio?: string; fim: string; profissionalId?: number | null;
}): Promise<Comissao[]> {
  if (opts.clinicaIds.length === 0) return [];
  const dia = opts.status === 'pago' ? 'data_pagamento' : 'competencia';
  const linhas = await lerTudo<Record<string, unknown>>((a, b) => {
    let q = tabelas.from('comissoes_lancamentos').select(COLUNAS).in('clinica_id', opts.clinicaIds).eq('status', opts.status).lte(dia, opts.fim);
    if (opts.inicio) q = q.gte(dia, opts.inicio);
    if (opts.profissionalId) q = q.eq('profissional_id', opts.profissionalId);
    return q.order(dia, { ascending: false }).order('id').range(a, b);
  });
  return linhas.map(paraComissao);
}

export type ComissoesDoProfissional = { profissionalId: number; profissional: string; total: number; comissoes: Comissao[] };

export function porProfissional(comissoes: Comissao[]): ComissoesDoProfissional[] {
  const mapa = new Map<number, ComissoesDoProfissional>();
  for (const c of comissoes) {
    const p = mapa.get(c.profissionalId) ?? { profissionalId: c.profissionalId, profissional: c.profissional, total: 0, comissoes: [] };
    p.total = centavos(p.total + c.valor);
    p.comissoes.push(c);
    mapa.set(c.profissionalId, p);
  }
  return [...mapa.values()].sort((a, b) => b.total - a.total);
}

/**
 * Marca como pagas as que ainda estão a pagar. O banco só aceita do administrador. Devolve quantas mudaram e
 * quanto somam no banco: é esse o valor da despesa, não o que a tela mostrava. `parou` = a internet caiu no meio
 * e o resto continua a pagar.
 */
export async function pagarComissoes(ids: string[], dia: string): Promise<{ quantidade: number; total: number; parou: boolean }> {
  if (!dia) throw recusa('Informe a data do pagamento.');
  const pagas: { valor_comissao: number | string | null }[] = [];
  let parou = false;
  for (const bloco of emBlocos(ids, 200)) {
    const { data, error } = await tabelas.from('comissoes_lancamentos')
      .update({ status: 'pago', data_pagamento: dia }).in('id', bloco).eq('status', 'pendente').select('id, valor_comissao');
    if (error && pagas.length === 0) throw error;
    if (error) { parou = true; break; }
    if (Array.isArray(data)) pagas.push(...data);
  }
  if (pagas.length === 0) throw recusa('Nada foi marcado: só o administrador da clínica paga comissão, ou outra pessoa já marcou. Atualize a tela.');
  return { quantidade: pagas.length, total: centavos(pagas.reduce((s, c) => s + numero(c.valor_comissao), 0)), parou };
}

const COM_ACERTO = 'Esta comissão já tem um acerto a pagar. Pague o acerto ou deixe as duas como estão.';

/**
 * O recebimento mudou depois de a comissão ser paga: a diferença já está a pagar, na mesma origem e na mesma regra. O
 * banco aceita uma linha a pagar por origem e recusa a segunda; o do aplicativo não confere, e a recusa viria só na sincronização.
 */
async function temAcertoAPagar(id: string): Promise<boolean> {
  const lida = await tabelas.from('comissoes_lancamentos')
    .select('origem, origem_id, gatilho, regra_id, percentual_comissao, profissional_id, clinica_id').eq('id', id).maybeSingle();
  if (lida.error) throw lida.error;
  const c = lida.data as Record<string, string | number | null> | null;
  if (!c?.origem || c.origem === 'ajuste') return false;
  let q = tabelas.from('comissoes_lancamentos').select('id').eq('status', 'pendente').neq('id', id)
    .eq('origem', c.origem).eq('origem_id', c.origem_id).eq('gatilho', c.gatilho).eq('profissional_id', c.profissional_id).eq('clinica_id', c.clinica_id);
  // Comissão antiga de regra excluída ficou sem o número dela: aí quem diz que é a mesma é o percentual.
  q = c.regra_id ? q.eq('regra_id', c.regra_id) : q.is('regra_id', null);
  if (!c.regra_id) q = c.percentual_comissao == null ? q.is('percentual_comissao', null) : q.eq('percentual_comissao', c.percentual_comissao);
  const { data, error } = await q.limit(1);
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

export async function voltarComissaoParaPagar(id: string): Promise<void> {
  if (await temAcertoAPagar(id)) throw recusa(COM_ACERTO);
  const { data, error } = await tabelas.from('comissoes_lancamentos')
    .update({ status: 'pendente', data_pagamento: null, pago_por: null }).eq('id', id).eq('status', 'pago').select('id');
  if ((error as { code?: string } | null)?.code === '23505') throw recusa(COM_ACERTO);
  if (error) throw error;
  if (!Array.isArray(data) || data.length === 0) throw recusa('Nada mudou: só o administrador da clínica altera comissão paga.');
}

/**
 * Comissão que o banco lançou para um recebimento. Vazio quando não há regra, quando quem olha não pode ver
 * comissões e no aplicativo antes de sincronizar. Falha aqui não desfaz o recebimento: devolve vazio.
 */
export async function comissaoDoRecebimento(origem: 'agendamento' | 'debito', origemId: string): Promise<{ total: number; nomes: string[] }> {
  try {
    const { data, error } = await tabelas.from('comissoes_lancamentos').select('valor_comissao, profissionais(nome)')
      .eq('origem', origem).eq('origem_id', origemId).eq('status', 'pendente');
    if (error || !Array.isArray(data)) return { total: 0, nomes: [] };
    const linhas = data as Record<string, unknown>[];
    return {
      total: centavos(linhas.reduce((s, l) => s + numero(l.valor_comissao), 0)),
      nomes: [...new Set(linhas.map((l) => nomeEmbutido(l.profissionais as never)).filter(Boolean))],
    };
  } catch {
    return { total: 0, nomes: [] };
  }
}
