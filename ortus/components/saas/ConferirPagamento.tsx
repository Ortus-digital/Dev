'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { mensagemDeErro } from '@/lib/saas';
import { ErroInline } from './Feedback';

const BOTAO = 'inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50';

type Props = {
  eventoId: number;
  motivo: string | null;
  faturaId: number | null;
  onConferido: () => Promise<void>;
  /** Classe dos botões, quando a lista em volta usa outra. */
  botao?: string;
};

/** Dá um pagamento por conferido, com a anotação do que foi feito. Vale também para pagamento sem clínica. */
export default function ConferirPagamento({ eventoId, motivo, faturaId, onConferido, botao = BOTAO }: Props) {
  const [aberto, setAberto] = useState(false);
  const [nota, setNota] = useState('');
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function confirmar() {
    if (gravando) return;
    if (!nota.trim()) {
      setErro('Anote o que foi feito (ex.: estornado no Mercado Pago).');
      return;
    }
    setGravando(true);
    setErro(null);
    const { error } = await supabase.rpc('saas_pagamento_resolver', { p_evento: eventoId, p_resolucao: nota.trim() });
    if (error) setErro(mensagemDeErro(error, 'Não foi possível dar por conferido.'));
    // P0002: outra pessoa já conferiu este pagamento. A lista relida mostra como ficou.
    if (!error || error.code === 'P0002') {
      if (!error) {
        setAberto(false);
        setNota('');
      }
      await onConferido();
    }
    setGravando(false);
  }

  // O pagamento de outro valor não quita a fatura, e dar por conferido também não: sem isto escrito, a clínica que pagou
  // R$ 290 de R$ 297 seria bloqueada dias depois de o dono ter aceitado o valor.
  const faturaSegueAberta = motivo === 'valor_divergente' && faturaId != null;

  if (!aberto) return <button type="button" onClick={() => setAberto(true)} className={botao}>Conferir</button>;
  return (
    <div className="flex w-full flex-wrap gap-2">
      {faturaSegueAberta && (
        <p className="w-full text-xs text-amber-800">Dar por conferido não quita a fatura. Se este valor vale, abra a clínica e use Marcar como paga em Faturas. Se ela ficar em aberto, a clínica entra em modo de consulta.</p>
      )}
      <input
        value={nota}
        onChange={(e) => setNota(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void confirmar(); } }}
        maxLength={300}
        aria-label="O que foi feito"
        placeholder="O que foi feito (ex.: estornado no Mercado Pago)"
        className="h-10 min-w-0 flex-1 basis-56 rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
      />
      <button type="button" onClick={() => void confirmar()} disabled={gravando} className={botao}>
        {gravando && <Loader2 size={14} className="animate-spin" />} Dar por conferido
      </button>
      <button type="button" onClick={() => { setAberto(false); setErro(null); }} disabled={gravando} className={botao}>Voltar</button>
      <ErroInline mensagem={erro} className="w-full" />
    </div>
  );
}
