'use client';

import { useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import Modal from '@/components/ui/Modal';
import CustomSelect from '@/components/ui/CustomSelect';
import SegmentedControl from '@/components/ui/SegmentedControl';
import { mensagemDeErro, type RedeSaaS } from '@/lib/saas';
import { ErroInline } from './Feedback';

export type UnidadeMovida = { redeId: string; redeNome: string; nova: boolean };

type Props = {
  unidade: { id: number; nome: string };
  /** De onde ela sai. null = a unidade não está em clínica nenhuma. */
  origem: { id: string; nome: string; ficaVazia: boolean } | null;
  redes: RedeSaaS[];
  onFechar: () => void;
  onMovida: (destino: UnidadeMovida) => Promise<void>;
};

const ROTULO = 'mb-1.5 block text-xs font-medium text-neutral-500';

/**
 * Leva uma unidade para outra clínica ou faz dela uma clínica separada. Quem confere é o banco
 * (`saas_clinica_mover`): a raiz com filiais não sai, e a unidade só chega como raiz se o destino está vazio.
 */
export default function MoverUnidade({ unidade, origem, redes, onFechar, onMovida }: Props) {
  const destinos = useMemo(
    () => redes.filter((rede) => rede.id !== origem?.id).map((rede) => ({ value: rede.id, label: rede.nome })),
    [redes, origem?.id],
  );
  const [modo, setModo] = useState<'outra' | 'nova'>(destinos.length > 0 ? 'outra' : 'nova');
  const [destino, setDestino] = useState('');
  const [nome, setNome] = useState(unidade.nome);
  const [movendo, setMovendo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function mover() {
    if (movendo) return;
    const nova = modo === 'nova';
    if (!nova && !destino) {
      setErro('Escolha a clínica de destino.');
      return;
    }
    if (nova && !nome.trim()) {
      setErro('Informe o nome da clínica nova.');
      return;
    }
    setMovendo(true);
    setErro(null);
    const { data, error } = await supabase.rpc('saas_clinica_mover', {
      p_clinica: unidade.id,
      p_rede: nova ? null : destino,
      p_rede_nova: nova ? nome.trim() : null,
    });
    if (error) {
      setErro(mensagemDeErro(error, 'Não foi possível mover a unidade. Nada foi alterado.'));
      setMovendo(false);
      return;
    }
    const redeId = String((data as { rede_id?: string } | null)?.rede_id ?? destino);
    await onMovida({ redeId, redeNome: nova ? nome.trim() : destinos.find((d) => d.value === destino)?.label ?? 'outra clínica', nova });
  }

  return (
    <Modal open onClose={movendo ? () => undefined : onFechar} maxWidth="md" zIndex={100} hideCloseButton panelClassName="rounded-xl border border-neutral-200 bg-white">
      <div className="shrink-0 border-b border-black/5 px-4 py-3 sm:px-5">
        <h2 className="text-base font-semibold text-neutral-900">Mover unidade</h2>
        <p className="mt-0.5 truncate text-sm text-neutral-500">{unidade.nome}{origem ? ` · hoje em ${origem.nome}` : ' · fora de uma clínica'}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5">
        <SegmentedControl
          value={modo}
          onChange={(valor) => { setModo(valor); setErro(null); }}
          options={[{ value: 'outra', label: 'Para outra clínica' }, { value: 'nova', label: 'Clínica separada' }]}
          className="w-full"
        />
        <div className="mt-3">
          {modo === 'nova' ? (
            <label className="block">
              <span className={ROTULO}>Nome da clínica nova <span className="text-red-500">*</span></span>
              <input
                value={nome}
                onChange={(event) => setNome(event.target.value)}
                maxLength={120}
                className="h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
              />
            </label>
          ) : destinos.length === 0 ? (
            <p className="text-sm text-neutral-500">Não há outra clínica cadastrada.</p>
          ) : (
            <div>
              <span className={ROTULO}>Clínica de destino <span className="text-red-500">*</span></span>
              <CustomSelect value={destino} onChange={(valor) => { setDestino(valor); setErro(null); }} options={destinos} placeholder="Escolha a clínica" searchable={destinos.length > 6} triggerClassName="!h-10 !rounded-md" size="md" />
            </div>
          )}
        </div>
        <p className="mt-3 text-sm leading-relaxed text-neutral-600">
          Os pacientes, a agenda e as pessoas da unidade vão junto, com os mesmos acessos.{' '}
          {modo === 'nova' ? 'A clínica nova nasce sem cobrança: defina em Cobrança.' : 'A cobrança passa a ser a da clínica de destino.'}
        </p>
        {origem?.ficaVazia && (
          <p className="mt-2 text-sm leading-relaxed text-amber-800">
            {origem.nome} fica sem unidade nenhuma, e a cobrança automática dela é desligada. Fatura que já estava em aberto continua lá, para você receber ou cancelar. Se ela não for mais usada, apague ou desligue em Cadastro depois.
          </p>
        )}
        <ErroInline mensagem={erro} className="mt-3" />
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-black/5 px-4 py-3 sm:px-5">
        <button type="button" onClick={onFechar} disabled={movendo} className="inline-flex h-10 items-center rounded-md px-3 text-sm text-neutral-600 hover:bg-neutral-50 disabled:opacity-50">Cancelar</button>
        <button type="button" onClick={() => void mover()} disabled={movendo || (modo === 'outra' && destinos.length === 0)} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50">
          {movendo && <Loader2 size={14} className="animate-spin" />} Mover
        </button>
      </div>
    </Modal>
  );
}
