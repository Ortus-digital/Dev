/**
 * Receber e concluir consulta. "Concluir" sempre diz o que aconteceu com o valor: entrou agora (todo ou
 * em parte), ficou em aberto, já é cobrado pelo orçamento aprovado ou não tinha valor.
 */
import { dados as tabelas } from '@/lib/local/consulta';
import { gravarLote, modoDados } from '@/lib/local/cliente';
import { supabase } from '@/lib/supabase';
import { carregarConfigComErro } from '@/lib/configClinica';
import { CONFIG_KEYS } from '@/lib/configKeys';
import { normalizarTaxasMaquininha, TAXAS_MAQUININHA_PADRAO, type TaxaMaquininha } from '@/lib/configDefaults';
import { centavos, consultaEmAberto, numero, recusa, valorDaConsulta, type FormaPaga, type Recebimento } from '@/lib/dinheiro';

/** Pagamento em branco. */
export const SEM_PAGAMENTO = {
  data_pagamento: null, valor_bruto: null, valor_liquido: null, taxa_id: null, taxa_nome: null, taxa_percentual: null, formas: null,
} as const;

/**
 * O que gravar junto para tirar uma consulta de "concluída": o pagamento em branco e a marca de quem desfez.
 * Sem a marca o banco recusa (hint `consulta_ja_recebida`), porque uma tela aberta antes do recebimento
 * mandaria a consulta sem pagamento e apagaria o que entrou.
 */
export function pagamentoDesfeito(motivo: string) {
  return { ...SEM_PAGAMENTO, estornado_em: new Date().toISOString(), estorno_motivo: motivo };
}

/** Taxas ligadas da clínica. Lança quando a leitura falha: receber com a taxa errada muda o caixa. */
export async function carregarTaxasAtivas(clinicaId: string | number): Promise<TaxaMaquininha[]> {
  const raw = await carregarConfigComErro<unknown>(clinicaId, CONFIG_KEYS.taxas_maquininha, TAXAS_MAQUININHA_PADRAO);
  return normalizarTaxasMaquininha(raw).filter((t) => t.ativo !== false);
}

export type ConsultaParaConcluir = {
  id: number;
  clinicaId: number;
  /** O que está na coluna `valor_final` (vazio em consulta antiga): se mudar antes da gravação, nada é gravado. */
  valorGravado: number | null;
  pacienteId: string | null;
  paciente: string;
  profissionalId: number | null;
  dataHora: string;
  procedimento: string;
  status: string | null;
  valor: number;
  orcamentoId: string | null;
  tratamentoId: string | null;
  tratamentoBaseId: number | null;
};

/** A consulta como está agora no banco (a lista da tela pode ter minutos). */
export async function lerConsultaParaConcluir(id: number): Promise<ConsultaParaConcluir | null> {
  const { data, error } = await tabelas.from('agendamentos')
    .select('id, clinica_id, paciente_id, profissional_id, data_hora, procedimento, status, valor, valor_final, orcamento_id, tratamento_id, tratamento_base_id, pacientes(nome)')
    .eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const linha = data as Record<string, unknown> & { pacientes?: { nome?: string | null } | null };
  const valorGravado = linha.valor_final == null ? null : numero(linha.valor_final);
  return {
    id: Number(linha.id),
    clinicaId: Number(linha.clinica_id),
    valorGravado,
    pacienteId: (linha.paciente_id as string | null) ?? null,
    paciente: linha.pacientes?.nome || 'Paciente',
    profissionalId: linha.profissional_id == null ? null : Number(linha.profissional_id),
    dataHora: String(linha.data_hora || ''),
    procedimento: String(linha.procedimento || 'Consulta'),
    status: (linha.status as string | null) ?? null,
    valor: valorDaConsulta({ valor: numero(linha.valor), valor_final: valorGravado }),
    orcamentoId: (linha.orcamento_id as string | null) ?? null,
    tratamentoId: (linha.tratamento_id as string | null) ?? null,
    tratamentoBaseId: linha.tratamento_base_id == null ? null : Number(linha.tratamento_base_id),
  };
}

export type ComoConcluir =
  | { tipo: 'recebido'; recebimento: Recebimento; quando: string }
  | { tipo: 'em_aberto' }
  /** O orçamento aprovado (ou um débito do tratamento) já cobra: a consulta vale zero. */
  | { tipo: 'ja_cobrado'; orcamentoId: string | null; tratamentoId: string }
  | { tipo: 'sem_valor' };

/** Onde o dinheiro ficou gravado (para mostrar a comissão que o banco lançou) e quanto ainda falta. */
export type ResultadoRecebimento = { origem: 'agendamento' | 'debito'; origemId: string; restante: number };

const CONSULTA_MUDOU = 'Esta consulta mudou em outra tela. Atualize e confira antes de continuar.';

/** Muda a consulta só se ela ainda estiver como a tela mostrou: na mesma situação e com o mesmo valor. */
async function gravarConsulta(vista: Pick<ConsultaParaConcluir, 'id' | 'status' | 'valorGravado'>, mudanca: Record<string, unknown>): Promise<void> {
  let q = tabelas.from('agendamentos').update(mudanca).eq('id', vista.id);
  q = vista.status == null ? q.is('status', null) : q.eq('status', vista.status);
  q = vista.valorGravado == null ? q.is('valor_final', null) : q.eq('valor_final', vista.valorGravado);
  const { data, error } = await q.select('id');
  if (error) throw error;
  if (!Array.isArray(data) || data.length === 0) throw recusa(CONSULTA_MUDOU);
}

export function camposDoPagamento(r: Recebimento, quando: string) {
  return {
    data_pagamento: quando,
    valor_bruto: r.bruto,
    valor_liquido: r.liquido,
    taxa_id: r.taxaId,
    taxa_nome: r.taxaNome,
    taxa_percentual: r.taxaPercentual,
    formas: r.formas as FormaPaga[],
  };
}

export async function concluirAtendimento(consulta: ConsultaParaConcluir, como: ComoConcluir): Promise<ResultadoRecebimento> {
  const nada: ResultadoRecebimento = { origem: 'agendamento', origemId: String(consulta.id), restante: 0 };
  if (como.tipo === 'sem_valor') {
    await gravarConsulta(consulta, { status: 'concluido', ...SEM_PAGAMENTO });
    return nada;
  }
  if (como.tipo === 'em_aberto') {
    await gravarConsulta(consulta, { status: 'fiado', ...SEM_PAGAMENTO });
    return { ...nada, restante: consulta.valor };
  }
  if (como.tipo === 'ja_cobrado') {
    await gravarConsulta(consulta, {
      status: 'concluido', ...SEM_PAGAMENTO, valor: 0, desconto: 0, valor_final: 0,
      orcamento_id: como.orcamentoId, tratamento_id: como.tratamentoId,
    });
    return nada;
  }
  return receberConsulta(consulta, como.recebimento, como.quando);
}

/** Recebe a consulta (marcada agora como concluída, ou fiada). Em parte, o valor passa para um débito. */
export async function receberConsulta(
  consulta: Pick<ConsultaParaConcluir, 'id' | 'status' | 'valor' | 'valorGravado'>, r: Recebimento, quando: string,
): Promise<ResultadoRecebimento> {
  if (r.quitado >= consulta.valor - 0.005) {
    await gravarConsulta(consulta, { status: 'concluido', ...camposDoPagamento(r, quando) });
    return { origem: 'agendamento', origemId: String(consulta.id), restante: 0 };
  }
  // O débito nasce com o valor que está no banco: se já não é o que a tela mostrou, a pessoa confere antes.
  const atual = await lerConsultaParaConcluir(consulta.id);
  if (!atual || atual.status !== consulta.status || atual.valorGravado !== consulta.valorGravado) throw recusa(CONSULTA_MUDOU);
  const debitoId = await consultaVirarDebito(consulta.id);
  try {
    return await receberDebitoPorId(debitoId, r, quando);
  } catch (erro) {
    // A consulta já foi concluída e a dívida inteira está em Débitos: nada se perdeu, falta só receber.
    throw recusa('A consulta foi concluída e o valor ficou em aberto, mas o recebimento não foi registrado. Receba em Débitos.', erro);
  }
}

/** Passa o valor da consulta para um débito do paciente (receber em parte, parcelar, cancelar a cobrança). Devolve o id do débito. */
export async function consultaVirarDebito(agendamentoId: number): Promise<number> {
  if ((await modoDados()) !== 'local') {
    const { data, error } = await supabase.rpc('consulta_virar_debito', { p_agendamento: agendamentoId });
    if (error) throw error;
    return Number(data);
  }
  // No computador não há função do banco: as mesmas conferências, e as duas linhas gravadas juntas.
  const [consulta, cobranca] = await Promise.all([
    tabelas.from('agendamentos').select('*').eq('id', agendamentoId).maybeSingle(),
    tabelas.from('paciente_debitos').select('id').eq('agendamento_id', agendamentoId).neq('status', 'cancelado').limit(1),
  ]);
  if (consulta.error) throw consulta.error;
  if (cobranca.error) throw cobranca.error;
  const a = consulta.data as Record<string, unknown> | null;
  if (!a || !(a.status === 'fiado' || consultaEmAberto(a.status as string | null))) throw recusa(CONSULTA_MUDOU);
  if ((cobranca.data as unknown[]).length > 0) throw recusa('Esta consulta já tem um débito lançado.');
  const valor = valorDaConsulta({ valor: numero(a.valor), valor_final: a.valor_final == null ? null : numero(a.valor_final) });
  if (!a.paciente_id || valor <= 0) throw recusa('Esta consulta não tem valor a receber.');
  // A conta nasce no dia da consulta, nunca no futuro.
  const agora = new Date().toISOString();
  const nasceu = a.data_hora && new Date(String(a.data_hora)) < new Date(agora) ? a.data_hora : agora;
  const gravadas = await gravarLote([
    { tabela: 'agendamentos', op: 'update', id: agendamentoId, esperado: { status: a.status ?? null }, dados: { status: 'concluido', ...SEM_PAGAMENTO, valor_bruto: 0, valor_liquido: 0 } },
    {
      tabela: 'paciente_debitos', op: 'insert', dados: {
        paciente_id: a.paciente_id, clinica_id: a.clinica_id, descricao: String(a.procedimento || 'Atendimento'), valor, status: 'pendente',
        agendamento_id: agendamentoId, tratamento_id: a.tratamento_id ?? null, profissional_id: a.profissional_id ?? null, created_at: nasceu,
      },
    },
  ]);
  return Number(gravadas[1].id);
}

const DEBITO_FECHADO = 'Este débito já foi recebido ou não está mais em aberto. Atualize a tela.';

/**
 * Recebe um débito, todo ou em parte. Em parte, a parte paga vira uma linha e o débito fica com o que falta.
 * `valorVisto` é o que a tela mostrava em aberto: se já é outro, alguém recebeu uma parte (ou foi esta mesma
 * pessoa, e a resposta se perdeu no caminho), e receber de novo registraria o mesmo dinheiro duas vezes.
 */
export async function receberDebitoPorId(id: number, r: Recebimento, quando: string, valorVisto?: number): Promise<ResultadoRecebimento> {
  if (valorVisto != null) {
    const { data, error } = await tabelas.from('paciente_debitos').select('valor, status').eq('id', id).maybeSingle();
    if (error) throw error;
    const atual = data as { valor: number | string; status: string } | null;
    if (!atual || atual.status !== 'pendente') throw recusa(DEBITO_FECHADO);
    if (centavos(numero(atual.valor)) !== valorVisto) throw recusa('O valor em aberto deste débito mudou. Atualize a tela e confira antes de receber.');
  }
  if ((await modoDados()) !== 'local') {
    const { data, error } = await supabase.rpc('debito_receber', {
      p_debito: id, p_valor: r.quitado, p_liquido: r.liquido, p_formas: r.formas,
      p_taxa_id: r.taxaId, p_taxa_nome: r.taxaNome, p_taxa_percentual: r.taxaPercentual, p_quando: quando,
    });
    if (error) throw error;
    const saida = data as { pago_id: number; restante: number | string };
    return { origem: 'debito', origemId: String(saida.pago_id), restante: numero(saida.restante) };
  }
  const { data, error } = await tabelas.from('paciente_debitos').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  const d = data as Record<string, unknown> | null;
  if (!d || d.status !== 'pendente') throw recusa(DEBITO_FECHADO);
  const aberto = centavos(numero(d.valor));
  if (r.quitado > aberto + 0.005) throw recusa('O valor recebido passa do que está em aberto. Atualize a tela.');
  const { valor_bruto: _bruto, ...pagamento } = camposDoPagamento(r, quando);
  void _bruto;
  const pago = { ...pagamento, status: 'pago', forma_pagamento: r.taxaNome };
  if (r.quitado >= aberto - 0.005) {
    // O valor também: a sincronização pode ter trazido uma parte recebida em outro lugar entre a leitura e a gravação.
    await gravarLote([{ tabela: 'paciente_debitos', op: 'update', id, esperado: { status: 'pendente', valor: d.valor }, dados: pago }]);
    return { origem: 'debito', origemId: String(id), restante: 0 };
  }
  const restante = centavos(aberto - r.quitado);
  const gravadas = await gravarLote([
    { tabela: 'paciente_debitos', op: 'update', id, esperado: { status: 'pendente', valor: d.valor }, dados: { valor: restante, valor_original: d.valor_original ?? aberto } },
    {
      tabela: 'paciente_debitos', op: 'insert', dados: {
        paciente_id: d.paciente_id, clinica_id: d.clinica_id, descricao: d.descricao, valor: r.quitado, ...pago, origem_debito_id: id,
        orcamento_id: d.orcamento_id, tratamento_id: d.tratamento_id, agendamento_id: d.agendamento_id, profissional_id: d.profissional_id,
        vencimento: d.vencimento, parcela: d.parcela, parcelas: d.parcelas,
      },
    },
  ]);
  return { origem: 'debito', origemId: String(gravadas[1].id), restante };
}
