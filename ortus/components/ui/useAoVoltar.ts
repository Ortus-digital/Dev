'use client';

import { useEffect, useRef } from 'react';

/** Relê os dados quando a pessoa volta para a aba (ou para a janela do aplicativo) depois de um tempo fora. */
export function useAoVoltar(recarregar: () => void, aposMs = 60_000) {
  const atual = useRef(recarregar);
  useEffect(() => { atual.current = recarregar; });
  useEffect(() => {
    let saiu = 0;
    const mudou = () => {
      if (document.visibilityState === 'hidden') {
        saiu = Date.now();
        return;
      }
      if (saiu && Date.now() - saiu >= aposMs) atual.current();
      saiu = 0;
    };
    document.addEventListener('visibilitychange', mudou);
    return () => document.removeEventListener('visibilitychange', mudou);
  }, [aposMs]);
}
