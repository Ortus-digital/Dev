/**
 * Contas a receber: consulta concluída sem receber (fiado), débito do paciente (manual, de tratamento ou
 * de orçamento aprovado) e, quando pedido, entrada manual em aberto. Sem recorte de data: a dívida de
 * outubro continua aqui em dezembro. Usada no Financeiro, em Relatórios, no Início, na ficha e no cartão
 * do paciente.
 */
import { dados as tabelas } from '@/lib/local/consulta';
import { lerTudo } from '@/lib/paginar';
import { COLUNAS_CONSULTA, COLUNAS_DEBITO, COLUNAS_LANCAMENTO, comNomes } from '@/lib/caixa';
import { STATUS_DO_LANCAMENTO, montarContasAReceber, type ConsultaDinheiro, type ContaAReceber, type DebitoDinheiro, type LancamentoDinheiro } from '@/lib/dinheiro';

export { resumoAReceber, estaVencida, type ContaAReceber, type ResumoAReceber } from '@/lib/dinheiro';

const DESFEITO = 'estornado_em, estorno_motivo, estornado_por_nome';

/**
 * Com `pacienteId`, traz tudo o que ele deve nas clínicas que a pessoa enxerga (a ficha mostra assim).
 * `comManuais` inclui as entradas lançadas à mão em aberto (Financeiro e Relatórios).
 */
export async function listarAReceber({ clinicaIds, pacienteId, comManuais = false }: {
  clinicaIds: number[]; pacienteId?: string; comManuais?: boolean;
}): Promise<ContaAReceber[]> {
  if (!pacienteId && clinicaIds.length === 0) return [];
  const [consultas, debitos, lancamentos] = await Promise.all([
    lerTudo<ConsultaDinheiro>((a, b) => {
      const q = tabelas.from('agendamentos').select(`${COLUNAS_CONSULTA}, ${DESFEITO}`).eq('status', 'fiado');
      return (pacienteId ? q.eq('paciente_id', pacienteId) : q.in('clinica_id', clinicaIds)).order('data_hora').order('id').range(a, b);
    }),
    lerTudo<DebitoDinheiro>((a, b) => {
      const q = tabelas.from('paciente_debitos').select(`${COLUNAS_DEBITO}, ${DESFEITO}`).eq('status', 'pendente');
      return (pacienteId ? q.eq('paciente_id', pacienteId) : q.in('clinica_id', clinicaIds)).order('created_at').order('id').range(a, b);
    }),
    comManuais && !pacienteId
      ? lerTudo<LancamentoDinheiro>((a, b) => tabelas.from('despesas').select(COLUNAS_LANCAMENTO)
        .in('clinica_id', clinicaIds).eq('tipo', 'entrada').in('status', STATUS_DO_LANCAMENTO.aberto).order('data').order('id').range(a, b))
      : Promise.resolve([] as LancamentoDinheiro[]),
  ]);
  return montarContasAReceber({ consultas, debitos, lancamentos: await comNomes(lancamentos) });
}

/**
 * A conta é de outra unidade (o paciente mudou de unidade, ou foi atendido lá): quem recebe precisa saber que o dinheiro
 * entra no caixa de lá, senão a gaveta desta não fecha. `aqui` são a unidade da ficha e a do menu. Vazio = é daqui.
 */
export function avisoDeOutraUnidade(
  conta: Pick<ContaAReceber, 'clinicaId'>, aqui: (number | null | undefined)[], unidades: { id: string | number; nome: string }[],
): string {
  if (aqui.every((id) => !id || id === conta.clinicaId)) return '';
  const nome = unidades.find((u) => Number(u.id) === conta.clinicaId)?.nome;
  return `${nome ? `Conta da unidade ${nome}` : 'Conta de outra unidade'}: o valor entra no caixa de lá.`;
}
