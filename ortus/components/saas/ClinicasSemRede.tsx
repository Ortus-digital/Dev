'use client';

import type { ClinicaSemRedeSaaS } from '@/lib/saas';

/** Unidades que não pertencem a clínica nenhuma do painel. Resolver abre a mesma janela de mover. */
export default function ClinicasSemRede({ unidades, onResolver }: { unidades: ClinicaSemRedeSaaS[]; onResolver: (unidade: ClinicaSemRedeSaaS) => void }) {
  if (unidades.length === 0) return null;
  return (
    <section aria-labelledby="titulo-soltas" className="shrink-0 border-t border-black/5 p-3">
      <h2 id="titulo-soltas" className="text-sm font-semibold text-neutral-900">Unidades fora de uma clínica</h2>
      <p className="mt-0.5 text-xs text-neutral-500">Não aparecem em nenhuma clínica do painel e não são cobradas.</p>
      <ul className="mt-2 flex max-h-40 flex-col gap-1.5 overflow-y-auto">
        {unidades.map((unidade) => (
          <li key={unidade.id} className="flex items-center gap-2 rounded-md border border-neutral-200 px-3 py-1">
            <span className="min-w-0 flex-1 truncate text-sm text-neutral-900">{unidade.nome}</span>
            <button type="button" onClick={() => onResolver(unidade)} className="inline-flex h-10 shrink-0 items-center rounded-md px-2 text-sm text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900">
              Resolver
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
