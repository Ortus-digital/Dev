'use client';

import { useEffect, useState } from 'react';
import { listarMeusConvites, obterStatusConvite, type MeuConvite } from '@/lib/convites';

export const CONVITES_EVENTO = 'ortus:convites-changed';

let cache: MeuConvite[] | null = null;
/** O menu do computador, o do celular e a tela perguntam juntos: uma leitura serve a todos. */
let emVoo: Promise<MeuConvite[]> | null = null;

function lerAbertos(): Promise<MeuConvite[]> {
  if (emVoo) return emVoo;
  const pedido: Promise<MeuConvite[]> = listarMeusConvites()
    .then((lista) => {
      const abertos = lista.filter((convite) => obterStatusConvite(convite) === 'pendente');
      if (emVoo === pedido) cache = abertos;
      return abertos;
    })
    .finally(() => { if (emVoo === pedido) emVoo = null; });
  emVoo = pedido;
  return pedido;
}

/** Outra pessoa vai entrar neste navegador: os convites guardados são de quem saiu. */
export function esquecerConvites() {
  cache = null;
  emVoo = null;
}

export function avisarConvitesMudaram() {
  esquecerConvites();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CONVITES_EVENTO));
}

/** Convites de equipe ainda sem resposta da pessoa logada. `falhou`: não deu para ler, então a lista vazia não quer dizer nada. */
export function useConvitesRecebidos() {
  const [pendentes, setPendentes] = useState<MeuConvite[]>(() => cache ?? []);
  const [pronto, setPronto] = useState(cache !== null);
  const [falhou, setFalhou] = useState(false);

  useEffect(() => {
    let vivo = true;
    async function ler() {
      try {
        const abertos = await lerAbertos();
        if (!vivo) return;
        setPendentes(abertos);
        setFalhou(false);
      } catch {
        if (vivo) setFalhou(true);
      }
      if (vivo) setPronto(true);
    }
    void ler();
    window.addEventListener(CONVITES_EVENTO, ler);
    return () => {
      vivo = false;
      window.removeEventListener(CONVITES_EVENTO, ler);
    };
  }, []);

  return { pendentes, pronto, falhou };
}
