/**
 * Lançamentos feitos à mão no Financeiro (tabela `despesas`): despesas, contas a pagar e receitas que não
 * vêm de consulta nem de débito. `data` é o vencimento; `data_pagamento`, o dia em que o dinheiro saiu ou
 * entrou. Tudo vai numa gravação só, que confere se a linha ainda está como a tela mostrou.
 */
import { dados as tabelas, usuarioDaSessao } from '@/lib/local/consulta';
import { incluirSemDobrar } from '@/lib/db/inclusao';
import { COLUNAS_LANCAMENTO, comNomes } from '@/lib/caixa';
import { calcularValorLiquido } from '@/lib/configDefaults';
import { STATUS_DO_LANCAMENTO, centavos, numero, recusa, situacaoLancamento, type LancamentoDinheiro } from '@/lib/dinheiro';

export type LancamentoEditado = {
  tipo: 'entrada' | 'saida';
  descricao: string;
  valor: number;
  categoria: string;
  pacienteId: string | null;
  /** Nome da forma ("Pix", "Crédito"); vazio quando não foi informada. */
  forma: string | null;
  /** Taxa da maquininha, só em receita. */
  taxa: { id: string; nome: string; percentual: number } | null;
  /** Dia em que foi pago ou recebido; vazio = continua em aberto. */
  pagoEm: string | null;
  vencimento: string;
};

type Situacao = 'concluido' | 'andamento';

/** Os textos que o banco pode ter para a situação vista na tela. */
const vistos = (situacao: Situacao) => (situacao === 'andamento' ? STATUS_DO_LANCAMENTO.aberto : STATUS_DO_LANCAMENTO.pago);

const MUDOU = 'Nada foi gravado: este lançamento mudou ou não existe mais. Feche e confira na lista.';

function conferir(resposta: { data: unknown; error: unknown }) {
  if (resposta.error) throw resposta.error;
  if (!Array.isArray(resposta.data) || resposta.data.length === 0) throw recusa(MUDOU);
}

function linhaDe(l: LancamentoEditado) {
  const valor = centavos(l.valor);
  if (!l.descricao.trim()) throw recusa('Informe a descrição.');
  if (!(valor > 0)) throw recusa('Informe um valor maior que zero.');
  if (!l.vencimento) throw recusa('Informe a data.');
  const taxa = l.tipo === 'entrada' ? l.taxa : null;
  return {
    tipo: l.tipo, descricao: l.descricao.trim(), valor, categoria: l.categoria.trim() || 'Geral', paciente_id: l.pacienteId,
    data: l.vencimento, data_pagamento: l.pagoEm, status: (l.pagoEm ? 'concluido' : 'andamento') as Situacao,
    forma_pagamento: l.forma, taxa_id: taxa?.id ?? null, taxa_nome: taxa?.nome ?? null, taxa_percentual: taxa?.percentual ?? null,
    valor_liquido: taxa ? calcularValorLiquido(valor, taxa.percentual) : null,
  };
}

export async function lerLancamento(id: number): Promise<LancamentoDinheiro | null> {
  const { data, error } = await tabelas.from('despesas').select(COLUNAS_LANCAMENTO).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? (await comNomes([data as LancamentoDinheiro]))[0] : null;
}

export async function criarLancamento(clinicaId: number, l: LancamentoEditado): Promise<void> {
  const user = await usuarioDaSessao();
  await incluirSemDobrar('despesas', { ...linhaDe(l), clinica_id: clinicaId, user_id: user?.id ?? null }, ['clinica_id', 'user_id', 'tipo', 'categoria', 'descricao', 'valor', 'data', 'status']);
}

/**
 * `valorIntacto` é o valor como está na linha, quando a correção não mexe no dinheiro (nem no tipo, na forma ou na taxa). Aí o
 * líquido e a taxa ficam como foram recebidos: refazer a conta aqui descontaria a taxa que o cliente pagou, ou esqueceria a
 * de um recebimento em várias formas, e mudaria um mês já fechado.
 */
export async function atualizarLancamento(id: number, visto: Situacao, l: LancamentoEditado, valorIntacto?: number | string): Promise<void> {
  const linha = linhaDe(l);
  if (valorIntacto === undefined) {
    conferir(await tabelas.from('despesas').update(linha).eq('id', id).in('status', vistos(visto)).select('id'));
    return;
  }
  const { descricao, categoria, paciente_id, data, data_pagamento, status, forma_pagamento } = linha;
  conferir(await tabelas.from('despesas').update({ descricao, categoria, paciente_id, data, data_pagamento, status, forma_pagamento })
    .eq('id', id).in('status', vistos(visto)).eq('valor', valorIntacto).select('id'));
}

/** Conta em aberto que foi paga (ou recebida) num dia, pelo valor que a pessoa viu na tela. */
export async function pagarLancamento(id: number, dia: string, pagamento: Record<string, unknown>, valorVisto: number): Promise<void> {
  if (!dia) throw recusa('Informe a data do pagamento.');
  const { data, error } = await tabelas.from('despesas').select('valor').eq('id', id).maybeSingle();
  if (error) throw error;
  const gravado = (data as { valor: number | string | null } | null)?.valor;
  if (gravado == null || centavos(numero(gravado)) !== valorVisto) throw recusa(MUDOU);
  conferir(await tabelas.from('despesas').update({ status: 'concluido', data_pagamento: dia, ...pagamento })
    .eq('id', id).in('status', vistos('andamento')).eq('valor', gravado).select('id'));
}

/** Guarda como estava antes: restaurar devolve em aberto o que estava em aberto. */
export async function cancelarLancamento(id: number, visto: Situacao, motivo: string): Promise<void> {
  if (!motivo.trim()) throw recusa('Informe o motivo.');
  conferir(await tabelas.from('despesas')
    .update({ status: 'cancelado', status_anterior: visto, motivo_cancelamento: motivo.trim(), cancelado_em: new Date().toISOString() })
    .eq('id', id).in('status', vistos(visto)).select('id'));
}

/** Devolve o lançamento à situação de antes. Cancelado antigo, sem essa marca, volta em aberto: não vira pagamento sozinho. */
export async function restaurarLancamento(id: number): Promise<Situacao> {
  const atual = await lerLancamento(id);
  const situacao: Situacao = atual?.status_anterior && situacaoLancamento(atual.status_anterior) === 'pago' ? 'concluido' : 'andamento';
  conferir(await tabelas.from('despesas')
    .update({ status: situacao, status_anterior: null, motivo_cancelamento: null, cancelado_em: null })
    .eq('id', id).eq('status', 'cancelado').select('id'));
  return situacao;
}

export async function excluirLancamento(id: number): Promise<void> {
  conferir(await tabelas.from('despesas').delete().eq('id', id).eq('status', 'cancelado').select('id'));
}
