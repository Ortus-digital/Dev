'use client';

import { useState } from 'react';
import { Save, X } from 'lucide-react';
import CustomSelect from '@/components/ui/CustomSelect';
import Modal from '@/components/ui/Modal';
import { formatarDia } from '@/lib/orcamentos';
import type { HofMarcacao } from './useFichaClinica';

const campoLabel = 'mb-1.5 block text-xs font-medium text-neutral-500';
const campo = 'h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900';

type Props = {
  ponto: HofMarcacao;
  tipos: { key: string; label: string; unidadePadrao: string }[];
  onFechar: () => void;
  /** Só o que mudou: o resto do ponto fica como estiver na ficha, que pode ter sido lida de novo com o popup aberto. */
  onSalvar: (mudancas: Partial<HofMarcacao>) => void;
};

/** Muda um ponto já marcado (a dose que veio do protocolo e não foi a aplicada). O lugar, o dia e a sessão continuam. */
export default function ModalPontoHof({ ponto, tipos, onFechar, onSalvar }: Props) {
  // O protocolo guarda "0.5"; a pessoa lê e escreve "0,5".
  const [inicial] = useState({ tipo: ponto.tipo, texto: ponto.texto || '', dosagem: (ponto.dosagem || '').replace(/^(\d+)\.(\d+)$/, '$1,$2'), produto: ponto.produto || '' });
  const [f, setF] = useState(inicial);
  const mudar = (parte: Partial<typeof f>) => setF((atual) => ({ ...atual, ...parte }));
  const unidade = f.tipo === ponto.tipo ? ponto.unidade : tipos.find((t) => t.key === f.tipo)?.unidadePadrao || '';

  function salvar() {
    const novo = { tipo: f.tipo, texto: f.texto.trim(), dosagem: f.dosagem.trim(), produto: f.produto.trim() };
    const mudancas = Object.fromEntries(Object.entries(novo).filter(([campo, valor]) => valor !== inicial[campo as keyof typeof inicial])) as Partial<typeof novo>;
    if (Object.keys(mudancas).length) onSalvar('tipo' in mudancas ? { ...mudancas, unidade } : mudancas);
    onFechar();
  }

  return (
    <Modal open onClose={onFechar} perguntarAoFechar={JSON.stringify(f) !== JSON.stringify(inicial)} maxWidth="md" hideCloseButton panelClassName="flex max-h-[90vh] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh]">
      <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-4 pt-5">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-neutral-900">Editar ponto</h3>
          <p className="mt-1 text-xs text-neutral-500">Sessão de {formatarDia(ponto.sessao || ponto.data)}</p>
        </div>
        <button type="button" onClick={onFechar} className="-mr-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:mr-0 sm:h-8 sm:w-8" aria-label="Fechar"><X size={16} /></button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-1">
        <div>
          <span className={campoLabel}>Procedimento</span>
          <CustomSelect value={f.tipo} onChange={(v) => mudar({ tipo: v })} options={tipos.map((t) => ({ value: t.key, label: t.label }))} />
        </div>
        <label className="block">
          <span className={campoLabel}>Observação <span className="text-red-500">*</span></span>
          <textarea value={f.texto} onChange={(e) => mudar({ texto: e.target.value })} className="h-20 w-full resize-none rounded-md border border-neutral-200 bg-white p-3 text-sm text-neutral-900 outline-none focus:border-neutral-900 max-sm:text-base" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label><span className={campoLabel}>Dosagem{unidade ? ` (${unidade})` : ''}</span><input value={f.dosagem} onChange={(e) => mudar({ dosagem: e.target.value })} className={campo} /></label>
          <label><span className={campoLabel}>Produto</span><input value={f.produto} onChange={(e) => mudar({ produto: e.target.value })} className={campo} /></label>
        </div>
      </div>
      <div className="flex shrink-0 justify-end gap-2 px-5 pb-5 pt-4">
        <button type="button" onClick={onFechar} className="h-10 rounded-md px-3 text-sm font-medium text-neutral-500 hover:bg-neutral-50 sm:h-9">Cancelar</button>
        <button type="button" onClick={salvar} disabled={!f.texto.trim()} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60 sm:h-9"><Save size={14} /> Salvar</button>
      </div>
    </Modal>
  );
}
