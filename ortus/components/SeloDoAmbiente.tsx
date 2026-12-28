'use client';

import { useSyncExternalStore } from 'react';

/** develop.ortus.digital, staging.ortus.digital: o começo do endereço diz o ambiente. */
const AMBIENTES: Record<string, string> = { develop: 'Develop', staging: 'Staging' };
const semMudanca = () => () => undefined;

/** Fora da produção, uma aba fina no topo: os dados são de exemplo, e ninguém confunde com o Ortus de verdade. */
export default function SeloDoAmbiente() {
  const ambiente = useSyncExternalStore(semMudanca, () => AMBIENTES[window.location.hostname.split('.')[0]] ?? null, () => null);
  if (!ambiente) return null;
  return (
    <div className="pointer-events-none fixed left-1/2 top-[env(safe-area-inset-top)] z-[60] -translate-x-1/2 whitespace-nowrap rounded-b-md bg-neutral-700 px-2.5 text-[10px] font-medium leading-4 text-white print:hidden">
      {ambiente} · dados de exemplo
    </div>
  );
}
