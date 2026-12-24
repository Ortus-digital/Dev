'use client';

import { useState } from 'react';
import { Loader2, RotateCcw } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { chamarApi } from '@/lib/apiAutenticada';
import { mensagemDeErro } from '@/lib/saas';

type Envio = { enviados: number; falhos: number; dispensados: number; pendentes: number; sem_destino: number };

type Props = {
  avisoId: number;
  redeId: string;
  /** A tela relê a lista e mostra a frase: `deu` diz se é boa notícia. */
  onFeito: (frase: string, deu: boolean) => Promise<void>;
  className?: string;
};

const NA_FILA = 'O e-mail voltou para a fila e vai na próxima passada da rotina.';

function fraseDoEnvio({ enviados, falhos, dispensados, pendentes, sem_destino }: Envio): [string, boolean] {
  if (sem_destino > 0) return ['Ainda não há para quem mandar: ponha o e-mail do contato em Cadastro.', false];
  if (falhos > 0) return ['O e-mail ainda não saiu. O motivo está na lista.', false];
  if (pendentes > 0) return ['O e-mail espera na fila: a cota de e-mails do dia acabou ou o Mercado Pago não está pronto. Ele sai sozinho depois.', false];
  if (enviados > 0) return ['E-mail enviado.', true];
  if (dispensados > 0) return ['Este e-mail não era mais necessário e saiu da lista.', true];
  return [NA_FILA, true];
}

/**
 * Manda de novo um e-mail de cobrança que parou: zera as tentativas e despacha já o que está na fila desta
 * clínica. O que perdeu o sentido (a fatura foi paga, por exemplo) sai da lista sem ser enviado.
 */
export default function TentarAviso({ avisoId, redeId, onFeito, className }: Props) {
  const [tentando, setTentando] = useState(false);

  async function tentar() {
    if (tentando) return;
    setTentando(true);
    const { error } = await supabase.rpc('saas_aviso_tentar', { p_aviso: avisoId });
    // Saiu ou foi dispensado nesse meio-tempo: a lista relida já não mostra.
    if (error && (error.code === 'P0002' || error.hint === 'aviso_fechado')) await onFeito('Este e-mail já tinha saído da lista.', true);
    else if (error) await onFeito(mensagemDeErro(error, 'Não foi possível tentar de novo.'), false);
    else {
      const r = await chamarApi<Envio>('/api/super-admin/assinaturas', { metodo: 'POST', corpo: { acao: 'mandar_avisos', rede: redeId } });
      await onFeito(...(r.ok ? fraseDoEnvio(r.dados) : [NA_FILA, true] as [string, boolean]));
    }
    setTentando(false);
  }

  return (
    <button type="button" onClick={() => void tentar()} disabled={tentando} className={className}>
      {tentando ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
      Tentar de novo
    </button>
  );
}
