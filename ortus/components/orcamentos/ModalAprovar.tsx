'use client';

/** Aprovar o orçamento e dizer como o paciente vai pagar: de uma vez (com vencimento) ou parcelado. */
import { useEffect, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import CampoData from '@/components/ui/CampoData';
import Modal from '@/components/ui/Modal';
import SegmentedControl from '@/components/ui/SegmentedControl';
import ErroDoPopup from '@/components/financeiro/ErroDoPopup';
import { CamposParcelas } from '@/components/financeiro/ModalParcelar';
import { aprovarOrcamento, faltaCobrar } from '@/lib/db/orcamentos';
import { parcelarDebito } from '@/lib/debitosPaciente';
import { centavos, dividirEmParcelas, erroDasParcelas } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { formatarDinheiro, type Orcamento } from '@/lib/orcamentos';

type Props = {
  orcamento: Orcamento;
  onClose: () => void;
  onAprovado: (mensagem: string) => void;
  /** Depois de uma recusa: o orçamento pode ter mudado em outra tela. */
  onFalhou: () => void;
};

export default function ModalAprovar({ orcamento, onClose, onAprovado, onFalhou }: Props) {
  const hoje = hojeNoFuso();
  const [como, setComo] = useState<'uma_vez' | 'parcelado'>('uma_vez');
  const [vencimento, setVencimento] = useState(hoje);
  const [vezes, setVezes] = useState(2);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  // Orçamento aprovado antes, pago em parte e desfeito: o que já entrou (ou foi cobrado à parte) não é cobrado de novo.
  const [falta, setFalta] = useState<number | null>(orcamento.valor_total > 0 ? null : 0);
  /** Por que não deu para conferir; vazio enquanto confere. */
  const [semConferir, setSemConferir] = useState('');
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    if (orcamento.valor_total <= 0) return;
    let vivo = true;
    faltaCobrar(orcamento).then((v) => { if (vivo) setFalta(v); })
      .catch((e) => { if (vivo) setSemConferir(fraseDeErro(e, 'Não foi possível conferir o que já foi recebido deste orçamento. Confira a internet e tente de novo.')); });
    return () => { vivo = false; };
  }, [orcamento, tentativa]);

  const cobra = (falta ?? 0) > 0;
  const jaCobrado = falta === null ? 0 : centavos(orcamento.valor_total - falta);
  const impede = cobra && como === 'parcelado' && vencimento ? erroDasParcelas(dividirEmParcelas(falta ?? 0, vezes, vencimento), falta ?? 0) : null;
  const pronto = falta !== null && !impede && (!cobra || Boolean(vencimento));

  async function aprovar() {
    if (salvando || !pronto) return;
    setSalvando(true);
    setErro(null);
    try {
      const { debitoId, aCobrar } = await aprovarOrcamento(orcamento, vencimento || null);
      let mensagem = aCobrar > 0 ? 'Orçamento aprovado. Os tratamentos e o valor a receber já estão na ficha.' : 'Orçamento aprovado. Os tratamentos já estão na ficha.';
      if (aCobrar > 0 && como === 'parcelado') {
        try {
          if (debitoId == null) throw new Error('mais de um débito em aberto');
          await parcelarDebito(debitoId, dividirEmParcelas(aCobrar, vezes, vencimento));
          mensagem = `Orçamento aprovado e dividido em ${vezes} parcelas.`;
        } catch {
          mensagem = 'Orçamento aprovado, mas as parcelas não foram gravadas. Parcele em Débitos, na ficha do paciente.';
        }
      }
      onAprovado(mensagem);
    } catch (e) {
      setErro(fraseDeErro(e, 'Não foi possível aprovar. Confira a internet e tente de novo: o que já foi criado não se repete.'));
      setSalvando(false);
      onFalhou();
    }
  }

  return (
    <Modal open onClose={onClose} closeOnBackdrop={!salvando} closeOnEscape={!salvando} maxWidth="md" zIndex={110} hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
      <div className="shrink-0 border-b border-black/5 px-5 py-4 sm:px-6">
        <h3 className="text-base font-semibold text-neutral-900">Aprovar orçamento</h3>
        <p className="mt-0.5 break-words text-sm text-neutral-500">{orcamento.pacientes?.nome || 'Paciente'} · {formatarDinheiro(orcamento.valor_total)}</p>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
        {falta === null ? (
          semConferir ? (
            <>
              <p className="text-sm text-neutral-700">{semConferir}</p>
              <button type="button" onClick={() => { setSemConferir(''); setTentativa((n) => n + 1); }} className="inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 sm:h-9">Tentar de novo</button>
            </>
          ) : (
            <div className="h-24 animate-pulse rounded-md bg-neutral-100" />
          )
        ) : (
          <>
            <p className="text-sm text-neutral-700">Cada procedimento vira um tratamento planejado na ficha{cobra ? ' e o valor entra em A receber' : ''}.</p>
            {jaCobrado > 0 && (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {formatarDinheiro(jaCobrado)} deste orçamento já foram recebidos ou estão em Débitos. {cobra ? `Entram em A receber só ${formatarDinheiro(falta)}.` : 'Aprovar não cobra nada.'}
              </p>
            )}
            {cobra && (
              <>
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-neutral-500">Como o paciente vai pagar? <span className="text-red-500">*</span></span>
                  <SegmentedControl value={como} onChange={setComo} className="!h-[46px] sm:!h-10" options={[{ value: 'uma_vez', label: 'De uma vez' }, { value: 'parcelado', label: 'Parcelado' }]} />
                </div>
                {como === 'uma_vez' ? (
                  <div className="sm:max-w-[12rem]">
                    <span className="mb-1.5 block text-xs font-medium text-neutral-500">Vence em <span className="text-red-500">*</span></span>
                    <CampoData value={vencimento} onChange={setVencimento} />
                  </div>
                ) : (
                  <CamposParcelas valor={falta} vezes={vezes} primeiro={vencimento} onVezes={setVezes} onPrimeiro={setVencimento} />
                )}
              </>
            )}
            {impede && <p className="text-sm font-medium text-amber-700">{impede}</p>}
          </>
        )}
        {erro && <ErroDoPopup>{erro}</ErroDoPopup>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-black/5 px-5 py-3 sm:px-6 sm:py-4">
        <button type="button" onClick={onClose} disabled={salvando} className="inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40 sm:h-9 sm:flex-none">Cancelar</button>
        <button type="button" onClick={aprovar} disabled={salvando || !pronto} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-40 sm:h-9 sm:flex-none">
          {salvando ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Aprovar
        </button>
      </div>
    </Modal>
  );
}
