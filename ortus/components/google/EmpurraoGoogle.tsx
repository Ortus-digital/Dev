'use client';

/**
 * Mantém a Agenda e o Google em dia sem esperar a rotina do servidor:
 *  - depois que uma consulta é salva, cancelada ou excluída
 *    (evento ortus:agenda-changed), manda já o que está na fila;
 *  - com a Agenda aberta, relê de tempos em tempos os horários ocupados no
 *    Google (o servidor pergunta no máximo a cada 5 minutos por agenda).
 * Sem efeito visível: se falhar, a rotina do servidor faz depois. No aplicativo
 * de computador é sempre ela, depois que a consulta sincroniza.
 */
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { api } from '@/lib/api';
import { modoDados } from '@/lib/local/cliente';

type Resposta = { processados?: number; bloqueios?: number; ignorado?: string };

const A_CADA_MS = 5 * 60_000;
/** No aplicativo, ou sem a integração ligada, não há o que pedir: para até a página ser recarregada. */
let desligado = false;

export default function EmpurraoGoogle() {
  const naAgenda = usePathname()?.startsWith('/agenda') ?? false;

  useEffect(() => {
    let timer: number | null = null;
    const empurrar = (espera: number) => {
      if (desligado) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        timer = null;
        if (navigator.onLine === false || document.visibilityState !== 'visible') return;
        if ((await modoDados()) === 'local') { desligado = true; return; }
        const { data } = await api.post<Resposta>('/google/empurrar');
        if (data?.ignorado) desligado = true;
        // Enviou, falhou ou mudou um horário ocupado: o aviso e a grade da agenda releem na hora.
        else if (data?.processados || data?.bloqueios) window.dispatchEvent(new CustomEvent('ortus:google-atualizado'));
      }, espera);
    };
    const depoisDeSalvar = () => empurrar(1500);
    window.addEventListener('ortus:agenda-changed', depoisDeSalvar);
    let relogio: number | null = null;
    if (naAgenda) {
      empurrar(3000);
      relogio = window.setInterval(() => empurrar(0), A_CADA_MS);
    }
    return () => {
      window.removeEventListener('ortus:agenda-changed', depoisDeSalvar);
      if (timer) window.clearTimeout(timer);
      if (relogio) window.clearInterval(relogio);
    };
  }, [naAgenda]);
  return null;
}
