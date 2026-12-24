/**
 * O caixa lido do banco (nuvem ou aplicativo): o que entrou e o que saiu entre dois dias, nas clínicas
 * pedidas. É a única leitura do caixa: Financeiro, Relatórios e Meta passam por aqui, e a conta está em
 * lib/dinheiro.ts. Erro de leitura sobe para a tela: ninguém mostra zero quando a consulta falhou.
 */
import { dados as tabelas } from '@/lib/local/consulta';
import { emBlocos, lerTudo } from '@/lib/paginar';
import {
  CAIXA_VAZIO, STATUS_DO_LANCAMENTO, inicioDoDia, montarCaixa, numero, somarDias,
  type Caixa, type ConsultaDinheiro, type DebitoDinheiro, type LancamentoDinheiro,
} from '@/lib/dinheiro';

export const COLUNAS_CONSULTA = 'id, clinica_id, paciente_id, profissional_id, data_hora, data_pagamento, procedimento, status, valor, valor_final, valor_bruto, valor_liquido, taxa_nome, formas, tipo_registro, observacoes, pacientes(nome), profissionais(nome)';
export const COLUNAS_DEBITO = 'id, clinica_id, paciente_id, profissional_id, descricao, valor, valor_original, valor_liquido, status, created_at, data_pagamento, vencimento, forma_pagamento, taxa_nome, formas, orcamento_id, tratamento_id, agendamento_id, origem_debito_id, parcela, parcelas, pacientes(nome), profissionais(nome)';
export const COLUNAS_LANCAMENTO = 'id, clinica_id, paciente_id, descricao, valor, valor_liquido, data, data_pagamento, categoria, tipo, status, status_anterior, motivo_cancelamento, cancelado_em, forma_pagamento, taxa_id, taxa_nome, taxa_percentual';

export async function carregarCaixa({ clinicaIds, inicio, fim }: { clinicaIds: number[]; inicio: string; fim: string }): Promise<Caixa> {
  if (clinicaIds.length === 0 || !inicio || !fim || fim < inicio) return CAIXA_VAZIO;
  const de = inicioDoDia(inicio);
  const ate = inicioDoDia(fim, 1);
  const [pagas, semData, debitos, lancamentos, lancamentosSemData] = await Promise.all([
    lerTudo<ConsultaDinheiro>((a, b) => tabelas.from('agendamentos').select(COLUNAS_CONSULTA)
      .in('clinica_id', clinicaIds).eq('status', 'concluido').gte('data_pagamento', de).lt('data_pagamento', ate)
      .order('data_pagamento').order('id').range(a, b)),
    // Consulta concluída sem data de pagamento (gravada antes de existir a pergunta): vale o dia dela.
    lerTudo<ConsultaDinheiro>((a, b) => tabelas.from('agendamentos').select(COLUNAS_CONSULTA)
      .in('clinica_id', clinicaIds).eq('status', 'concluido').is('data_pagamento', null).gte('data_hora', de).lt('data_hora', ate)
      .order('data_hora').order('id').range(a, b)),
    lerTudo<DebitoDinheiro>((a, b) => tabelas.from('paciente_debitos').select(COLUNAS_DEBITO)
      .in('clinica_id', clinicaIds).eq('status', 'pago').gte('data_pagamento', de).lt('data_pagamento', ate)
      .order('data_pagamento').order('id').range(a, b)),
    lerTudo<LancamentoDinheiro>((a, b) => tabelas.from('despesas').select(COLUNAS_LANCAMENTO)
      .in('clinica_id', clinicaIds).gte('data_pagamento', inicio).lte('data_pagamento', fim)
      .order('data_pagamento').order('id').range(a, b)),
    // Lançamento sem data de pagamento (o status decide se é pago): vale a data dele.
    lerTudo<LancamentoDinheiro>((a, b) => tabelas.from('despesas').select(COLUNAS_LANCAMENTO)
      .in('clinica_id', clinicaIds).is('data_pagamento', null).gte('data', inicio).lte('data', fim)
      .order('data').order('id').range(a, b)),
  ]);
  return montarCaixa({
    consultas: [...pagas, ...semData], debitos, lancamentos: await comNomes([...lancamentos, ...lancamentosSemData]),
  }, inicio, fim);
}

/** Contas a pagar em aberto que vencem até um dia (as atrasadas vêm junto), ou todas. */
export async function listarAPagar({ clinicaIds, ate }: { clinicaIds: number[]; ate?: string }): Promise<LancamentoDinheiro[]> {
  if (clinicaIds.length === 0) return [];
  return comNomes(await lerTudo<LancamentoDinheiro>((a, b) => {
    let q = tabelas.from('despesas').select(COLUNAS_LANCAMENTO).in('clinica_id', clinicaIds).eq('tipo', 'saida').in('status', STATUS_DO_LANCAMENTO.aberto);
    if (ate) q = q.lte('data', ate);
    return q.order('data').order('id').range(a, b);
  }));
}

export type DebitoCancelado = DebitoDinheiro & { cancelado_em: string | null; cancelado_motivo: string | null; cancelado_por_nome: string | null };

/**
 * O que foi cancelado e diz respeito ao período. O lançamento some do Extrato (pelo dia do pagamento) ou de A pagar
 * (pelo vencimento, que pode ser de meses atrás) e tem de aparecer aqui no mesmo lugar em que a pessoa estava; a
 * cobrança vale pelo dia em que foi cancelada.
 */
export async function listarCancelados({ clinicaIds, inicio, fim }: { clinicaIds: number[]; inicio: string; fim: string }): Promise<{ lancamentos: LancamentoDinheiro[]; debitos: DebitoCancelado[] }> {
  if (clinicaIds.length === 0 || !inicio || !fim || fim < inicio) return { lancamentos: [], debitos: [] };
  const de = inicioDoDia(inicio);
  const ate = inicioDoDia(fim, 1);
  const lancamentosPor = (coluna: 'data' | 'data_pagamento' | 'cancelado_em', primeiro: string, antesDe: string) =>
    lerTudo<LancamentoDinheiro>((a, b) => tabelas.from('despesas').select(COLUNAS_LANCAMENTO)
      .in('clinica_id', clinicaIds).eq('status', 'cancelado').gte(coluna, primeiro).lt(coluna, antesDe)
      .order(coluna).order('id').range(a, b));
  const [vencendo, pagos, cancelados, debitos] = await Promise.all([
    lancamentosPor('data', inicio, somarDias(fim, 1)),
    lancamentosPor('data_pagamento', inicio, somarDias(fim, 1)),
    lancamentosPor('cancelado_em', de, ate),
    lerTudo<DebitoCancelado>((a, b) => tabelas.from('paciente_debitos').select(`${COLUNAS_DEBITO}, cancelado_em, cancelado_motivo, cancelado_por_nome`)
      .in('clinica_id', clinicaIds).eq('status', 'cancelado').gte('cancelado_em', de).lt('cancelado_em', ate)
      .order('cancelado_em').order('id').range(a, b)),
  ]);
  const unicos = [...new Map([...vencendo, ...pagos, ...cancelados].map((l) => [String(l.id), l])).values()];
  // Débito que zerou porque dois computadores receberam as partes dele: o banco fecha sozinho, não é cobrança cancelada.
  return { lancamentos: await comNomes(unicos), debitos: debitos.filter((d) => numero(d.valor) > 0) };
}

/** `despesas` não tem a chave que permitiria trazer o nome do paciente junto: busca os nomes à parte. */
export async function comNomes(lancamentos: LancamentoDinheiro[]): Promise<LancamentoDinheiro[]> {
  const ids = [...new Set(lancamentos.map((l) => l.paciente_id).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return lancamentos;
  const nomes = new Map<string, string>();
  for (const bloco of emBlocos(ids)) {
    const linhas = await lerTudo<{ id: string; nome: string | null }>((a, b) =>
      tabelas.from('pacientes').select('id, nome').in('id', bloco).order('id').range(a, b));
    for (const p of linhas) nomes.set(String(p.id), p.nome || '');
  }
  return lancamentos.map((l) => (l.paciente_id ? { ...l, pacientes: { nome: nomes.get(l.paciente_id) || '' } } : l));
}
