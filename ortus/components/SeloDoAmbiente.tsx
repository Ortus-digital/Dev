'use client';

import { useSyncExternalStore } from 'react';

/** develop.ortus.digital, staging.ortus.digital: o começo do endereço diz o ambiente. */
const AMBIENTES: Record<string, string> = { develop: 'Develop', staging: 'Staging' };
const semMudanca = () => () => undefined;

/** Fora da produção, um selo no canto: os dados são de exemplo, e ninguém confunde com o Ortus de verdade. */
export default function SeloDoAmbiente() {
  const ambiente = useSyncExternalStore(semMudanca, () => AMBIENTES[window.location.hostname.split('.')[0]] ?? null, () => null);
  if (!ambiente) return null;
  return (
    <div className="pointer-events-none fixed bottom-2 left-2 z-[60] rounded-md bg-neutral-900/80 px-2 py-1 text-[11px] font-medium text-white print:hidden">
      {ambiente} · dados de exemplo
    </div>
  );
}
