'use client';

/** Marcar uma conta a pagar como paga: só pergunta o dia em que o dinheiro saiu. */
import { useState } from 'react';
import { CheckCircle, Loader2 } from 'lucide-react';
import CampoData from '@/components/ui/CampoData';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import Modal from '@/components/ui/Modal';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { pagarLancamento } from '@/lib/lancamentos';
import { formatarDinheiro } from '@/lib/orcamentos';

type Props = { conta: { id: number; descricao: string; valor: number }; onClose: () => void; onPago: (mensagem: string) => void; onFalhou?: () => void };

export default function ModalPagar({ conta, onClose, onPago, onFalhou }: Props) {
  const hoje = hojeNoFuso();
  const [dia, setDia] = useState(hoje);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function pagar() {
    if (salvando || !dia) return;
    if (dia > hoje) { setErro('A data do pagamento não pode ser futura.'); return; }
    setSalvando(true);
    setErro(null);
    try {
      await pagarLancamento(conta.id, dia, {}, conta.valor);
      onPago('Conta marcada como paga.');
      onClose();
    } catch (e) {
      setErro(fraseDeErro(e, 'Não foi possível marcar como paga. Tente de novo.'));
      setSalvando(false);
      onFalhou?.();
    }
  }

  return (
    <Modal open onClose={onClose} closeOnBackdrop={!salvando} closeOnEscape={!salvando} maxWidth="md" zIndex={90} hideCloseButton panelClassName="overflow-hidden rounded-xl border border-neutral-200 bg-white">
      <div className="border-b border-black/5 px-5 py-4 sm:px-6">
        <h3 className="text-base font-semibold text-neutral-900">Marcar como paga</h3>
        <p className="mt-0.5 break-words text-sm text-neutral-500">{conta.descricao}</p>
      </div>
      <div className="space-y-3 px-5 py-4 sm:px-6">
        <p className="text-xl font-semibold tabular-nums text-neutral-900">{formatarDinheiro(conta.valor)}</p>
        <div className="sm:max-w-[12rem]">
          <span className="mb-1.5 block text-xs font-medium text-neutral-500">Data do pagamento <span className="text-red-500">*</span></span>
          <CampoData value={dia} onChange={setDia} />
        </div>
        {erro && <ErroDoPopup>{erro}</ErroDoPopup>}
      </div>
      <div className="flex justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9 sm:flex-none">Cancelar</button>
        <button type="button" onClick={pagar} disabled={salvando || !dia} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:flex-none">
          {salvando ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />} Marcar como paga
        </button>
      </div>
    </Modal>
  );
}
