/**
 * Meta de vendas: quanto a clínica quer aprovar em orçamentos no mês (no
 * total e por profissional), quanto já foi aprovado, quanto falta e o ritmo.
 *
 * "Aprovado" é o valor final dos orçamentos aprovados no mês (aprovado_em).
 * "Entrou no caixa" não é calculado aqui: é a conta única de lib/caixa.ts.
 * Os meses seguem o horário de Brasília, como o Financeiro.
 */
import { dados as tabelas } from '@/lib/local/consulta';
import { lerTudo } from '@/lib/paginar';
import { recusa } from '@/lib/dinheiro';
import { FUSO_PADRAO, instanteLocal } from '@/lib/fuso';
import { centavos, numero } from '@/lib/orcamentos';

export type MetaVendas = {
  id: string;
  clinica_id: number;
  mes: string;
  profissional_id: number | null;
  valor: number;
};

export type ResumoMeta = {
  mes: string;
  metaTotal: number | null;
  metasPorProfissional: Map<number, number>;
  aprovado: number;
  /** Quanto do aprovado conta para a meta: em "Todas as clínicas", só o das que têm meta. */
  aprovadoNaMeta: number;
  /** Quantas das clínicas têm meta, quando não são todas. */
  soAlgumas: number | null;
  aprovadoPorProfissional: Map<number, number>;
  falta: number | null;
  /** Quanto já devia estar aprovado hoje, no ritmo da meta. */
  esperadoAteHoje: number | null;
  /** Para onde vai o mês se o ritmo continuar. */
  projecao: number | null;
  diaAtual: number;
  diasNoMes: number;
};

/** AAAA-MM do dia (AAAA-MM-DD). */
export function mesDoDia(dia: string): string {
  return dia.slice(0, 7);
}

export function diasNoMes(mes: string): number {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m, 0)).getUTCDate();
}

export function proximoMes(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`;
}

/** Início do mês em Brasília, em UTC (ISO). */
export function inicioDoMes(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  return instanteLocal(a, m, 1, 0, 0, FUSO_PADRAO).toISOString();
}

export function rotuloDoMes(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  const nome = new Date(Date.UTC(a, m - 1, 15)).toLocaleDateString('pt-BR', { month: 'long', timeZone: 'UTC' });
  return `${nome.charAt(0).toUpperCase()}${nome.slice(1)} de ${a}`;
}

/** Dia do mês que já passou (o mês corrente conta até hoje; mês passado, inteiro; mês futuro, zero). */
export function diaCorrido(mes: string, hoje: string): number {
  const total = diasNoMes(mes);
  const mesHoje = mesDoDia(hoje);
  if (mes < mesHoje) return total;
  if (mes > mesHoje) return 0;
  return Number(hoje.slice(8, 10));
}

export function calcularRitmo(meta: number | null, aprovado: number, mes: string, hoje: string) {
  const total = diasNoMes(mes);
  const dia = diaCorrido(mes, hoje);
  return {
    diaAtual: dia,
    diasNoMes: total,
    esperadoAteHoje: meta == null ? null : centavos((meta * dia) / total),
    projecao: dia > 0 ? centavos((aprovado / dia) * total) : null,
  };
}

type OrcAprovado = { clinica_id?: number | string | null; valor_total: number | string | null; profissional_id: number | null; aprovado_em: string | null; status: string };

/** Soma dos orçamentos aprovados entre dois instantes (ISO), no total e por profissional. */
export function calcularAprovado(orcamentos: OrcAprovado[], inicio: string, fim: string) {
  const ini = new Date(inicio).getTime();
  const ate = new Date(fim).getTime();
  let total = 0;
  const porProfissional = new Map<number, number>();
  for (const o of orcamentos) {
    if (o.status !== 'aprovado' || !o.aprovado_em) continue;
    const t = new Date(o.aprovado_em).getTime();
    if (!(t >= ini && t < ate)) continue;
    const v = numero(o.valor_total);
    total += v;
    if (o.profissional_id != null) {
      const id = Number(o.profissional_id);
      porProfissional.set(id, centavos((porProfissional.get(id) || 0) + v));
    }
  }
  return { total: centavos(total), porProfissional };
}

export async function carregarMetas(clinicaIds: number[], mes: string): Promise<MetaVendas[]> {
  if (clinicaIds.length === 0) return [];
  const linhas = await lerTudo<Record<string, unknown>>((de, ate) => tabelas.from('metas_vendas')
    .select('id, clinica_id, mes, profissional_id, valor')
    .in('clinica_id', clinicaIds)
    .eq('mes', `${mes}-01`)
    .order('id').range(de, ate));
  return linhas.map((m) => ({
    id: String(m.id),
    clinica_id: Number(m.clinica_id),
    mes: String(m.mes).slice(0, 10),
    profissional_id: m.profissional_id == null ? null : Number(m.profissional_id),
    valor: numero(m.valor),
  }));
}

/**
 * Grava as metas de um mês de uma clínica: o total e as de cada
 * profissional. Valor vazio (null) apaga a meta. Não usa upsert: os índices
 * únicos são parciais (total e por profissional) e o banco local não os tem.
 */
export async function salvarMetas(
  clinicaId: number,
  mes: string,
  total: number | null,
  porProfissional: Map<number, number | null>,
): Promise<void> {
  const atuais = await carregarMetas([clinicaId], mes);
  // Alterar e apagar o que não se pode volta sem erro e sem linha: sem conferir, a tela diria "salvo".
  const conferir = ({ data, error }: { data: unknown; error: { message?: string; code?: string } | null }) => {
    if (error) throw error;
    if (!Array.isArray(data) || data.length === 0) throw recusa('Nada foi salvo: só o administrador da clínica define a meta, ou ela mudou em outra tela. Feche e abra de novo.');
  };
  const gravar = async (profissionalId: number | null, digitado: number | null) => {
    const valor = digitado == null ? null : centavos(digitado);
    const atual = atuais.find((m) => m.profissional_id === profissionalId);
    if (valor == null || valor <= 0) {
      if (atual) conferir(await tabelas.from('metas_vendas').delete().eq('id', atual.id).select('id'));
      return;
    }
    if (atual) {
      if (atual.valor !== valor) conferir(await tabelas.from('metas_vendas').update({ valor }).eq('id', atual.id).select('id'));
      return;
    }
    const { error } = await tabelas.from('metas_vendas').insert({
      id: crypto.randomUUID(),
      clinica_id: clinicaId,
      mes: `${mes}-01`,
      profissional_id: profissionalId,
      valor,
    });
    if (error?.code === '23505') throw recusa('Esta meta acabou de ser definida em outra tela. Feche e abra de novo.');
    if (error) throw error;
  };
  await gravar(null, total);
  for (const [id, valor] of porProfissional) await gravar(id, valor);
}

/** Tudo que o cartão "Meta do mês" mostra, lido do banco (nuvem ou desktop). */
export async function carregarResumoMeta(opts: { clinicaIds: number[]; mes: string; hoje: string }): Promise<ResumoMeta> {
  const { clinicaIds, mes, hoje } = opts;
  const inicio = inicioDoMes(mes);
  const fim = inicioDoMes(proximoMes(mes));
  const vazio = (): ResumoMeta => ({
    mes, metaTotal: null, metasPorProfissional: new Map(), aprovado: 0, aprovadoNaMeta: 0, soAlgumas: null, aprovadoPorProfissional: new Map(),
    falta: null, esperadoAteHoje: null, projecao: null, diaAtual: diaCorrido(mes, hoje), diasNoMes: diasNoMes(mes),
  });
  if (clinicaIds.length === 0) return vazio();

  const [metas, orcamentos] = await Promise.all([
    carregarMetas(clinicaIds, mes),
    lerTudo<OrcAprovado>((de, ate) => tabelas.from('orcamentos')
      .select('clinica_id, valor_total, profissional_id, aprovado_em, status')
      .in('clinica_id', clinicaIds).eq('status', 'aprovado')
      .gte('aprovado_em', inicio).lt('aprovado_em', fim)
      .order('aprovado_em').order('id').range(de, ate)),
  ]);

  return resumirMeta({ clinicaIds, mes, hoje, metas, orcamentos });
}

/** A conta do cartão. A clínica sem meta entra no aprovado, mas não ajuda a bater a meta das outras. */
export function resumirMeta({ clinicaIds, mes, hoje, metas, orcamentos }: {
  clinicaIds: number[]; mes: string; hoje: string; metas: MetaVendas[]; orcamentos: OrcAprovado[];
}): ResumoMeta {
  const inicio = inicioDoMes(mes);
  const fim = inicioDoMes(proximoMes(mes));
  const daClinica = metas.filter((m) => m.profissional_id == null);
  const metaTotal = daClinica.length > 0 ? centavos(daClinica.reduce((s, m) => s + m.valor, 0)) : null;
  const comMeta = new Set(daClinica.map((m) => m.clinica_id));
  const soAlgumas = comMeta.size > 0 && comMeta.size < new Set(clinicaIds).size ? comMeta.size : null;
  const metasPorProfissional = new Map<number, number>();
  for (const m of metas) {
    if (m.profissional_id != null) metasPorProfissional.set(m.profissional_id, centavos((metasPorProfissional.get(m.profissional_id) || 0) + m.valor));
  }
  const aprovado = calcularAprovado(orcamentos, inicio, fim);
  const aprovadoNaMeta = soAlgumas === null ? aprovado.total : calcularAprovado(orcamentos.filter((o) => comMeta.has(Number(o.clinica_id))), inicio, fim).total;
  const ritmo = calcularRitmo(metaTotal, aprovadoNaMeta, mes, hoje);
  return {
    mes,
    metaTotal,
    metasPorProfissional,
    aprovado: aprovado.total,
    aprovadoNaMeta,
    soAlgumas,
    aprovadoPorProfissional: aprovado.porProfissional,
    falta: metaTotal == null ? null : Math.max(0, centavos(metaTotal - aprovadoNaMeta)),
    esperadoAteHoje: ritmo.esperadoAteHoje,
    projecao: ritmo.projecao,
    diaAtual: ritmo.diaAtual,
    diasNoMes: ritmo.diasNoMes,
  };
}
