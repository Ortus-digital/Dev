'use client';

/**
 * Popup de uma ação que pede um texto antes de gravar: cancelar cobrança ou lançamento, desfazer recebimento ou
 * aprovação, cancelar ou complementar um registro do prontuário.
 */
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import Modal from '@/components/ui/Modal';
import { fraseDeErro } from '@/lib/fraseDeErro';

type Props = {
  titulo: string;
  /** O que está sendo mudado (paciente, descrição, valor). */
  assunto: string;
  /** O que vai acontecer. */
  explicacao: string;
  exemplo: string;
  confirmar: string;
  falha: string;
  /** Nome do campo ("Motivo"). */
  rotulo?: string;
  /** Tamanho máximo do texto. */
  maximo?: number;
  onConfirmar: (motivo: string) => Promise<void>;
  /** Depois de uma recusa: o que está na tela de trás pode ter mudado. */
  onFalhou?: () => void;
  onClose: () => void;
  zIndex?: number;
};

export default function ModalMotivo({
  titulo, assunto, explicacao, exemplo, confirmar, falha, rotulo = 'Motivo', maximo = 500, onConfirmar, onFalhou, onClose, zIndex = 90,
}: Props) {
  const [motivo, setMotivo] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function salvar() {
    if (salvando || !motivo.trim()) return;
    setSalvando(true);
    setErro(null);
    try {
      await onConfirmar(motivo.trim());
      onClose();
    } catch (e) {
      setErro(fraseDeErro(e, falha));
      setSalvando(false);
      onFalhou?.();
    }
  }

  return (
    // Durante a gravação não fecha: o erro dela ficaria sem aparecer.
    <Modal open onClose={onClose} closeOnBackdrop={!salvando} closeOnEscape={!salvando} maxWidth="md" zIndex={zIndex} hideCloseButton panelClassName="overflow-hidden rounded-xl border border-neutral-200 bg-white">
      <div className="border-b border-black/5 px-5 py-4 sm:px-6">
        <h3 className="text-base font-semibold text-neutral-900">{titulo}</h3>
        <p className="mt-0.5 break-words text-sm text-neutral-500">{assunto}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
        <label>
          <span className="mb-1.5 block text-xs font-medium text-neutral-500">{rotulo} <span className="text-red-500">*</span></span>
          <textarea autoFocus maxLength={maximo} value={motivo} onChange={(e) => setMotivo(e.target.value)} className="h-24 w-full resize-none rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 outline-none focus:border-neutral-900" placeholder={exemplo} />
        </label>
        <p className="mt-1.5 whitespace-pre-line text-xs text-neutral-500">{explicacao}</p>
        {erro && <ErroDoPopup className="mt-3">{erro}</ErroDoPopup>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9 sm:flex-none">Voltar</button>
        <button type="button" onClick={salvar} disabled={!motivo.trim() || salvando} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:flex-none">
          {salvando && <Loader2 size={14} className="animate-spin" />} {confirmar}
        </button>
      </div>
    </Modal>
  );
}
