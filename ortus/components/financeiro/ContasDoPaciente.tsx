'use client';

/** O que o paciente deve, com receber, parcelar, editar, cancelar e lançar um débito novo. Aba "Débitos" da ficha e popup do Início. */
import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useClinica } from '@/app/context/ClinicaContext';
import LinhaDaConta, { useAcoesDaConta } from '@/components/financeiro/AcoesDaConta';
import ModalDebito from '@/components/financeiro/ModalDebito';
import { useLeitura } from '@/components/financeiro/useLeitura';
import { avisoDeOutraUnidade, listarAReceber, resumoAReceber, type ContaAReceber } from '@/lib/aReceber';
import { hojeNoFuso } from '@/lib/fuso';
import { formatarDinheiro } from '@/lib/orcamentos';

type Props = {
  pacienteId: string;
  pacienteNome: string;
  /** Unidade do paciente, para o débito novo; vazia = não dá para adicionar. */
  clinicaId: number | null;
  /** Muda quando outra parte da ficha mexe em dinheiro (orçamento aprovado, tratamento com pagamento pendente): a lista relê. */
  versao?: number;
  /** Depois de qualquer mudança. A tela mostra a mensagem e relê o histórico. */
  onMudou: (mensagem: string) => void;
  /** Quantas contas em aberto, para o número ao lado do nome da aba. Passe uma função estável (o próprio `set…` do estado). */
  onContagem?: (quantidade: number) => void;
};

export default function ContasDoPaciente({ pacienteId, pacienteNome, clinicaId, versao = 0, onMudou, onContagem }: Props) {
  const [novo, setNovo] = useState(false);
  const { activeClinicId, clinics } = useClinica();
  const hoje = hojeNoFuso();
  const { dados: contas, erro, recarregar } = useLeitura(
    pacienteId, () => listarAReceber({ clinicaIds: [], pacienteId }), 'Não foi possível carregar os débitos. Tente de novo.', versao,
  );
  useEffect(() => { if (contas) onContagem?.(contas.length); }, [contas, onContagem]);

  const mudou = (mensagem: string) => { recarregar(); onMudou(mensagem); };
  const doMenu = activeClinicId && activeClinicId !== 'all' ? Number(activeClinicId) : null;
  const avisoDe = (conta: ContaAReceber) => avisoDeOutraUnidade(conta, [clinicaId, doMenu], clinics);
  const acoes = useAcoesDaConta(mudou, recarregar, avisoDe);
  const resumo = resumoAReceber(contas ?? [], hoje);

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-neutral-900">Débitos</h3>
          <p className="mt-1 text-sm text-neutral-500">
            {contas === null ? (erro ? '—' : 'Carregando…') : contas.length === 0 ? 'Nada em aberto' : `${formatarDinheiro(resumo.total)} em aberto${resumo.vencido > 0 ? ` · ${formatarDinheiro(resumo.vencido)} vencido` : ''}`}
          </p>
        </div>
        <button type="button" onClick={() => setNovo(true)} disabled={!clinicaId} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-8 sm:px-2.5">
          <Plus size={14} /> Adicionar
        </button>
      </div>
      {erro && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-neutral-200 px-3 py-2 text-sm text-neutral-700" role="alert">
          <span className="min-w-0 flex-1">{erro}{contas ? ' A lista abaixo é da última leitura.' : ''}</span>
          <button type="button" onClick={recarregar} className="inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium hover:bg-neutral-50 sm:h-8">Tentar de novo</button>
        </div>
      )}
      {contas === null ? (!erro && <div className="h-16 animate-pulse rounded-xl bg-neutral-100" />) : contas.length === 0 ? (
        <p className="py-8 text-center text-sm text-neutral-400">Nenhum débito em aberto.</p>
      ) : (
        <div className="divide-y divide-neutral-100 overflow-hidden rounded-xl border border-neutral-200">
          {contas.map((c) => <LinhaDaConta key={c.id} conta={c} hoje={hoje} aviso={avisoDe(c)} onAcao={acoes.abrir} />)}
        </div>
      )}
      {acoes.modais}
      {novo && clinicaId && <ModalDebito paciente={{ id: pacienteId, nome: pacienteNome, clinicaId }} onClose={() => setNovo(false)} onSalvo={mudou} onFalhou={recarregar} />}
    </div>
  );
}
