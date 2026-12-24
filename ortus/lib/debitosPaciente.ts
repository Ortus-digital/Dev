/**
 * O que se faz com uma conta a receber: receber (toda ou em parte), parcelar, editar, cancelar com motivo
 * e desfazer um recebimento. Vale no site e no aplicativo; cada gravação confere se a conta ainda está
 * como a tela mostrou.
 */
import { dados as tabelas } from '@/lib/local/consulta';
import { incluirSemDobrar } from '@/lib/db/inclusao';
import { gravarLote, modoDados, type OperacaoLote } from '@/lib/local/cliente';
import { supabase } from '@/lib/supabase';
import { centavos, diaDe, ehDebitoAntigo, erroDasParcelas, numero, recusa, valorDaConsulta, type ContaAReceber, type Recebimento } from '@/lib/dinheiro';
import { cancelarLancamento, pagarLancamento } from '@/lib/lancamentos';
import {
  consultaVirarDebito, lerConsultaParaConcluir, pagamentoDesfeito, receberConsulta, receberDebitoPorId,
  type ConsultaParaConcluir, type ResultadoRecebimento,
} from '@/lib/recebimentoAgendamento';

const JA_MUDOU = 'Esta conta já foi recebida ou não está mais em aberto. Atualize a tela.';

function conferir(resposta: { data: unknown; error: unknown }, mensagem = JA_MUDOU) {
  if (resposta.error) throw resposta.error;
  if (!Array.isArray(resposta.data) || resposta.data.length === 0) throw recusa(mensagem);
}

export async function receberConta(conta: ContaAReceber, r: Recebimento, quando: string): Promise<ResultadoRecebimento | null> {
  if (conta.origem === 'consulta') return receberConsulta(await fiadoComoNaTela(conta), r, quando);
  if (conta.origem === 'manual') {
    await pagarLancamento(conta.refId, diaDe(quando), {
      forma_pagamento: r.taxaNome, taxa_id: r.taxaId, taxa_nome: r.taxaNome, taxa_percentual: r.taxaPercentual, valor_liquido: r.liquido,
    }, conta.valor);
    return null;
  }
  return receberDebitoPorId(conta.refId, r, quando, conta.valor);
}

/** A consulta fiada relida: a lista da tela pode ter horas, e o valor dela pode ter mudado na agenda. */
async function fiadoComoNaTela(conta: ContaAReceber): Promise<ConsultaParaConcluir> {
  const consulta = await lerConsultaParaConcluir(conta.refId);
  if (!consulta || consulta.status !== 'fiado' || consulta.valor !== conta.valor) throw recusa(JA_MUDOU);
  return consulta;
}

/**
 * Faz algo com o débito que guarda a conta. A consulta fiada passa antes para um débito; se o segundo passo falhar,
 * a dívida já está em Débitos e a frase diz isso.
 */
async function comODebito(conta: ContaAReceber, falta: string, acao: (debitoId: number) => Promise<void>): Promise<void> {
  if (conta.origem !== 'consulta') return acao(conta.refId);
  await fiadoComoNaTela(conta);
  const debitoId = await consultaVirarDebito(conta.refId);
  try {
    await acao(debitoId);
  } catch (erro) {
    throw recusa(`O valor da consulta passou para Débitos, mas ${falta}. Feche e tente de novo na lista.`, erro);
  }
}

export async function parcelarConta(conta: ContaAReceber, parcelas: { valor: number; vencimento: string }[]): Promise<void> {
  const erro = erroDasParcelas(parcelas, conta.valor);
  if (erro) throw recusa(erro);
  await comODebito(conta, 'não foi parcelado', (id) => parcelarDebito(id, parcelas));
}

/** O débito vira a primeira parcela e as outras nascem ligadas a ele; a soma continua sendo o valor do débito. */
export async function parcelarDebito(id: number, parcelas: { valor: number; vencimento: string }[]): Promise<void> {
  if ((await modoDados()) !== 'local') {
    const { error } = await supabase.rpc('debito_parcelar', { p_debito: id, p_parcelas: parcelas });
    if (error) throw error;
    return;
  }
  const { data, error } = await tabelas.from('paciente_debitos').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  const d = data as Record<string, unknown> | null;
  if (!d || d.status !== 'pendente') throw recusa(JA_MUDOU);
  if (d.parcelas != null) throw recusa('Este débito já está parcelado.');
  const erro = erroDasParcelas(parcelas, numero(d.valor));
  if (erro) throw recusa(erro);
  const operacoes: OperacaoLote[] = parcelas.map((p, i) => (i === 0
    ? { tabela: 'paciente_debitos', op: 'update', id, esperado: { status: 'pendente', valor: d.valor }, dados: { valor: p.valor, valor_original: d.valor_original ?? d.valor, vencimento: p.vencimento, parcela: 1, parcelas: parcelas.length } }
    : {
      tabela: 'paciente_debitos', op: 'insert', dados: {
        paciente_id: d.paciente_id, clinica_id: d.clinica_id, descricao: d.descricao, valor: p.valor, status: 'pendente', vencimento: p.vencimento,
        parcela: i + 1, parcelas: parcelas.length, origem_debito_id: id, orcamento_id: d.orcamento_id, tratamento_id: d.tratamento_id,
        agendamento_id: d.agendamento_id, profissional_id: d.profissional_id,
      },
    }));
  await gravarLote(operacoes);
}

/** O valor só muda em débito lançado à mão, inteiro. Orçamento, parcela e parte de outro débito mudam só a data e a descrição. */
export function podeMudarValor(conta: ContaAReceber): boolean {
  return conta.origem === 'debito' && conta.parcelas == null && !conta.parte && conta.valorOriginal === conta.valor && conta.agendamentoId == null;
}

export async function editarConta(conta: ContaAReceber, mudanca: { descricao: string; valor: number; vencimento: string | null }): Promise<void> {
  if (conta.origem !== 'debito' && conta.origem !== 'orcamento') throw recusa('Só débito do paciente é editado aqui.');
  const dados: Record<string, unknown> = { descricao: mudanca.descricao.trim() || conta.descricao, vencimento: mudanca.vencimento || null };
  const valor = centavos(mudanca.valor);
  if (podeMudarValor(conta) && valor !== conta.valor) {
    if (!(valor > 0)) throw recusa('Informe um valor maior que zero.');
    dados.valor = valor;
  }
  // Recebido em parte ou parcelado depois que a tela abriu, o débito tem outro valor: não se escreve por cima.
  conferir(await tabelas.from('paciente_debitos').update(dados)
    .eq('id', conta.refId).eq('status', 'pendente').eq('valor', conta.valor).select('id'));
}

/** Tira a conta do que está a receber, com o motivo. O que já foi recebido dela continua no caixa. */
export async function cancelarConta(conta: ContaAReceber, motivo: string): Promise<void> {
  const texto = motivo.trim();
  if (!texto) throw recusa('Informe o motivo.');
  if (conta.origem === 'manual') return cancelarLancamento(conta.refId, 'andamento', texto);
  await comODebito(conta, 'a cobrança não foi cancelada', async (id) => conferir(await tabelas.from('paciente_debitos')
    .update({ status: 'cancelado', cancelado_em: new Date().toISOString(), cancelado_motivo: texto })
    .eq('id', id).eq('status', 'pendente').eq('valor', conta.valor).select('id')));
}

/** Desfaz um recebimento registrado por engano: o valor sai do caixa e volta a ficar em aberto. */
export async function estornarRecebimento(alvo: { tabela: 'agendamentos' | 'paciente_debitos'; id: number }, motivo: string): Promise<void> {
  const texto = motivo.trim();
  if (!texto) throw recusa('Informe o motivo.');
  const desfeito = pagamentoDesfeito(texto);
  const mudou = 'Este recebimento mudou em outra tela. Atualize e confira.';
  if (alvo.tabela === 'agendamentos') {
    conferir(await tabelas.from('agendamentos').update({ status: 'fiado', ...desfeito })
      .eq('id', alvo.id).eq('status', 'concluido').select('id'), mudou);
    return;
  }
  const { valor_bruto: _bruto, ...limpo } = desfeito;
  void _bruto;
  conferir(await tabelas.from('paciente_debitos').update({ status: 'pendente', ...limpo, forma_pagamento: null })
    .eq('id', alvo.id).eq('status', 'pago').select('id'), mudou);
}

/**
 * A frase que o banco também usa (hint `consulta_com_debito`) quando a consulta tem o valor em Débitos. Diz as duas telas:
 * o recebimento se desfaz no Extrato, e a cobrança se cancela em Débitos.
 */
export const VALOR_EM_DEBITOS =
  'O valor desta consulta está em Débitos. Para mudar ou excluir, desfaça o recebimento no Financeiro, em Extrato, e cancele a cobrança em Débitos. Sem acesso ao Financeiro, peça a quem administra a clínica.';

/**
 * O que existe em Débitos por conta de uma consulta (recebida em parte ou parcelada). null = nada: o dinheiro,
 * se houve, está na própria consulta. Com cobrança, reabrir ou excluir a consulta cobraria o paciente de novo.
 */
export async function cobrancaDaConsulta(agendamentoId: number): Promise<{ emAberto: number; pago: number } | null> {
  const { data, error } = await tabelas.from('paciente_debitos').select('valor, status')
    .eq('agendamento_id', agendamentoId).neq('status', 'cancelado');
  if (error) throw error;
  const linhas = (data || []) as { valor: number | string | null; status: string | null }[];
  if (linhas.length === 0) return null;
  const soma = (pago: boolean) => centavos(linhas.filter((l) => (l.status === 'pago') === pago).reduce((s, l) => s + numero(l.valor), 0));
  return { emAberto: soma(false), pago: soma(true) };
}

export type NovoDebito = {
  pacienteId: string;
  clinicaId: number;
  descricao: string;
  valor: number;
  vencimento?: string | null;
  tratamentoId?: string | null;
  profissionalId?: number | null;
};

/** Já existe cobrança deste tratamento? O banco recusa a segunda (hint `tratamento_ja_cobrado`); o do computador não confere nada. */
async function tratamentoJaCobrado(id: string): Promise<boolean> {
  const [debitos, tratamento] = await Promise.all([
    tabelas.from('paciente_debitos').select('id').eq('tratamento_id', id).neq('status', 'cancelado').limit(1),
    tabelas.from('paciente_tratamentos').select('orcamento_id').eq('id', id).maybeSingle(),
  ]);
  if (debitos.error || tratamento.error) throw debitos.error || tratamento.error;
  if ((debitos.data as unknown[]).length > 0) return true;
  const orcamentoId = (tratamento.data as { orcamento_id?: string | null } | null)?.orcamento_id;
  if (!orcamentoId) return false;
  // A aprovação que parou no meio já deixou a cobrança dela, e o orçamento ainda não está aprovado.
  const [orcamento, doOrcamento] = await Promise.all([
    tabelas.from('orcamentos').select('status').eq('id', orcamentoId).maybeSingle(),
    tabelas.from('paciente_debitos').select('id').eq('orcamento_id', orcamentoId).eq('status', 'pendente').limit(1),
  ]);
  if (orcamento.error || doOrcamento.error) throw orcamento.error || doOrcamento.error;
  return (orcamento.data as { status?: string } | null)?.status === 'aprovado' || (doOrcamento.data as unknown[]).length > 0;
}

export async function criarDebito(novo: NovoDebito): Promise<number> {
  const valor = centavos(novo.valor);
  if (!novo.descricao.trim()) throw recusa('Informe a descrição.');
  if (!(valor > 0)) throw recusa('Informe um valor maior que zero.');
  if (novo.tratamentoId && (await modoDados()) === 'local' && (await tratamentoJaCobrado(novo.tratamentoId))) {
    throw recusa('Este tratamento já foi cobrado, em Débitos ou no orçamento aprovado. Confira antes de lançar de novo.');
  }
  const linha = await incluirSemDobrar('paciente_debitos', {
    paciente_id: novo.pacienteId, clinica_id: novo.clinicaId, descricao: novo.descricao.trim(), valor, status: 'pendente',
    vencimento: novo.vencimento || null, tratamento_id: novo.tratamentoId || null, profissional_id: novo.profissionalId ?? null,
  }, ['paciente_id', 'clinica_id', 'descricao', 'valor', 'status', 'vencimento', 'tratamento_id', 'origem_debito_id']);
  return Number(linha.id);
}

export type ItemNaoPago = { tipo: 'consulta' | 'tratamento'; id: string; descricao: string; valor: number; dia: string | null; profissionalId: number | null };

/**
 * O que pode ser marcado como não pago: consulta concluída que guardou o próprio dinheiro e tratamento
 * começado que ninguém cobrou (nem orçamento aprovado, nem débito, nem a consulta que o executa). O tratamento
 * que continuou na ficha depois de a aprovação ser desfeita está aqui: ficou sem cobrança nenhuma.
 */
export async function listarNaoPagos(pacienteId: string): Promise<ItemNaoPago[]> {
  const [consultas, tratamentos, debitos, ligadas, orcamentos] = await Promise.all([
    tabelas.from('agendamentos')
      .select('id, procedimento, data_hora, valor, valor_final, valor_liquido, observacoes, tipo_registro, profissional_id')
      .eq('paciente_id', pacienteId).eq('status', 'concluido').order('data_hora', { ascending: false }).limit(100),
    tabelas.from('paciente_tratamentos').select('id, procedimento, valor, data, orcamento_id, profissional_id')
      .eq('paciente_id', pacienteId).in('status', ['andamento', 'concluido']).order('data', { ascending: false }),
    tabelas.from('paciente_debitos').select('id, tratamento_id').eq('paciente_id', pacienteId).neq('status', 'cancelado'),
    tabelas.from('agendamentos').select('id, tratamento_id, valor, valor_final')
      .eq('paciente_id', pacienteId).in('status', ['agendado', 'concluido', 'fiado']).not('tratamento_id', 'is', null),
    tabelas.from('orcamentos').select('id').eq('paciente_id', pacienteId).eq('status', 'aprovado'),
  ]);
  for (const r of [consultas, tratamentos, debitos, ligadas, orcamentos]) if (r.error) throw r.error;
  type Linha = Record<string, unknown>;
  const cobra = (c: Linha) => valorDaConsulta({ valor: numero(c.valor), valor_final: c.valor_final == null ? null : numero(c.valor_final) });
  const cobrados = new Set([...((debitos.data || []) as Linha[]), ...((ligadas.data || []) as Linha[]).filter((c) => cobra(c) > 0)]
    .map((l) => l.tratamento_id).filter(Boolean).map(String));
  const aprovados = new Set(((orcamentos.data || []) as { id: string }[]).map((o) => String(o.id)));
  return [
    ...((consultas.data || []) as Linha[])
      // Líquido zero = o dinheiro mora em Débitos (recebida em parte ou parcelada).
      .filter((c) => !ehDebitoAntigo(c) && !(c.valor_liquido != null && numero(c.valor_liquido) === 0) && cobra(c) > 0)
      .map((c): ItemNaoPago => ({
        tipo: 'consulta', id: String(c.id), descricao: String(c.procedimento || 'Atendimento'), dia: String(c.data_hora), valor: cobra(c),
        profissionalId: c.profissional_id == null ? null : Number(c.profissional_id),
      })),
    ...((tratamentos.data || []) as Linha[])
      .filter((t) => !(t.orcamento_id && aprovados.has(String(t.orcamento_id))) && !cobrados.has(String(t.id)) && numero(t.valor) > 0)
      .map((t): ItemNaoPago => ({
        tipo: 'tratamento', id: String(t.id), descricao: String(t.procedimento || 'Tratamento'), valor: centavos(numero(t.valor)),
        dia: (t.data as string | null) ?? null, profissionalId: t.profissional_id == null ? null : Number(t.profissional_id),
      })),
  ];
}
