'use client';

/** Dividir uma conta em parcelas iguais, uma por mês. Os mesmos campos servem à aprovação do orçamento. */
import { useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import CampoData from '@/components/ui/CampoData';
import CustomSelect from '@/components/ui/CustomSelect';
import Modal from '@/components/ui/Modal';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import { parcelarConta } from '@/lib/debitosPaciente';
import { dividirEmParcelas, erroDasParcelas, type ContaAReceber } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { formatarDia, formatarDinheiro } from '@/lib/orcamentos';

const VEZES = Array.from({ length: 23 }, (_, i) => ({ value: String(i + 2), label: `${i + 2}x` }));

export function CamposParcelas({ valor, vezes, primeiro, onVezes, onPrimeiro }: { valor: number; vezes: number; primeiro: string; onVezes: (n: number) => void; onPrimeiro: (dia: string) => void }) {
  const parcelas = useMemo(() => (primeiro ? dividirEmParcelas(valor, vezes, primeiro) : []), [valor, vezes, primeiro]);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <span className="mb-1.5 block text-xs font-medium text-neutral-500">Parcelas <span className="text-red-500">*</span></span>
          <CustomSelect value={String(vezes)} onChange={(v) => onVezes(Number(v))} options={VEZES} size="md" />
        </div>
        <div>
          <span className="mb-1.5 block text-xs font-medium text-neutral-500">Primeiro vencimento <span className="text-red-500">*</span></span>
          <CampoData value={primeiro} onChange={onPrimeiro} />
        </div>
      </div>
      {parcelas.length > 0 && (
        <ul className="max-h-48 divide-y divide-neutral-100 overflow-y-auto rounded-md border border-neutral-200 text-sm">
          {parcelas.map((p, i) => (
            <li key={p.vencimento} className="flex items-center justify-between gap-3 px-3 py-1.5">
              <span className="text-neutral-600">{i + 1}ª · vence {formatarDia(p.vencimento)}</span>
              <span className="tabular-nums text-neutral-900">{formatarDinheiro(p.valor)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Props = { conta: ContaAReceber; onClose: () => void; onParcelado: (mensagem: string) => void; onFalhou?: () => void };

export default function ModalParcelar({ conta, onClose, onParcelado, onFalhou }: Props) {
  const [vezes, setVezes] = useState(2);
  const [primeiro, setPrimeiro] = useState(hojeNoFuso());
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const impede = primeiro ? erroDasParcelas(dividirEmParcelas(conta.valor, vezes, primeiro), conta.valor) : null;

  async function salvar() {
    if (salvando || !primeiro || impede) return;
    setSalvando(true);
    setErro(null);
    try {
      await parcelarConta(conta, dividirEmParcelas(conta.valor, vezes, primeiro));
      onParcelado(`Dividido em ${vezes} parcelas.`);
      onClose();
    } catch (e) {
      setErro(fraseDeErro(e, 'Não foi possível parcelar. Tente de novo.'));
      setSalvando(false);
      onFalhou?.();
    }
  }

  return (
    <Modal open onClose={onClose} closeOnBackdrop={!salvando} closeOnEscape={!salvando} maxWidth="md" zIndex={90} hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
      <div className="shrink-0 border-b border-black/5 px-5 py-4 sm:px-6">
        <h3 className="text-base font-semibold text-neutral-900">Parcelar {formatarDinheiro(conta.valor)}</h3>
        <p className="mt-0.5 break-words text-sm text-neutral-500">{[conta.paciente, conta.descricao].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
        <CamposParcelas valor={conta.valor} vezes={vezes} primeiro={primeiro} onVezes={setVezes} onPrimeiro={setPrimeiro} />
        <p className="mt-2 text-xs text-neutral-500">Teve entrada? Receba a entrada primeiro e parcele o que sobrar. A data de cada parcela pode ser mudada depois.</p>
        {impede && <p className="mt-3 text-sm font-medium text-amber-700">{impede}</p>}
        {erro && <ErroDoPopup className="mt-3">{erro}</ErroDoPopup>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9 sm:flex-none">Cancelar</button>
        <button type="button" onClick={salvar} disabled={salvando || !primeiro || Boolean(impede)} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:flex-none">
          {salvando && <Loader2 size={14} className="animate-spin" />} Parcelar
        </button>
      </div>
    </Modal>
  );
}
