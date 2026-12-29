import { NO_APLICATIVO } from '@/lib/local/renovacao';
import s from './Painel.module.css';

export default function DashboardLoading() {
  return (
    <div className={`${s.painel} flex h-full min-h-0 flex-col overflow-hidden px-2.5 py-2.5 sm:px-3 sm:py-3 md:px-4 md:py-3.5`}>
      {/* Celular: o esqueleto segue a ordem da tela pronta (topo escuro, calendário, linha do dia),
          para nada mudar de lugar quando ela chega. */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 lg:hidden">
        <div className="-mx-2.5 -mt-2.5 flex shrink-0 flex-col items-center gap-3 rounded-b-[2rem] bg-[var(--painel-noite)] px-3 pb-3 pt-[calc(env(safe-area-inset-top)+1rem)] sm:-mx-3 sm:-mt-3 md:-mx-4 md:-mt-3.5">
          <div className={`${s.topo} w-full`}>
            <div className="h-40 animate-pulse rounded-[1.35rem] bg-white/90" />
            <Atalhos />
          </div>
          <div className="h-11 w-full animate-pulse rounded-xl bg-white/10" />
        </div>
        <div className="flex shrink-0 items-center justify-between">
          <div className="h-10 w-10 animate-pulse rounded-full bg-neutral-200" />
          <div className="h-6 w-24 animate-pulse rounded-full bg-neutral-200" />
          <div className="h-10 w-10 animate-pulse rounded-full bg-neutral-200" />
        </div>
        <div className="h-[14.5rem] shrink-0 animate-pulse rounded-2xl bg-neutral-200/70" />
        <div className="h-11 shrink-0 animate-pulse rounded-full bg-neutral-200" />
        <div className="h-[3.25rem] shrink-0 animate-pulse rounded-xl bg-white" />
        <div className="h-[3.25rem] shrink-0 animate-pulse rounded-xl bg-white" />
      </div>

      <div className="hidden min-h-0 flex-1 grid-cols-[minmax(0,1fr)_17.75rem] gap-3 lg:grid" aria-hidden="true">
        <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-3">
          <div className={s.topo}>
            <div className="rounded-[1.35rem] bg-[var(--painel-noite)]" />
            <Atalhos />
          </div>
          {NO_APLICATIVO ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="grid grid-rows-[6rem_1fr] gap-3">
                <div className="rounded-[1.35rem] bg-white" />
                <div className="rounded-[1.35rem] bg-white" />
              </div>
              <div className="grid grid-rows-[1.6fr_1fr] gap-3">
                <div className="rounded-[1.35rem] bg-white" />
                <div className="rounded-[1.35rem] bg-white" />
              </div>
            </div>
          ) : (
            <div className={s.area}>
              <div className={s.bento}>
                <span className={`${s.resumo} ${s.card}`} />
                <span className={`${s.calculadora} ${s.card}`} />
                <span className={`${s.tarefas} ${s.card}`} />
                <span className="rounded-[1.35rem] bg-neutral-200" style={{ gridArea: 'som' }} />
                <span className="rounded-[1.35rem] bg-neutral-200" style={{ gridArea: 'consulta' }} />
              </div>
            </div>
          )}
        </div>
        <div className="grid grid-rows-[13rem_1fr] gap-3">
          <div className="animate-pulse rounded-2xl bg-neutral-200/70" />
          <div className="rounded-[1.35rem] bg-white" />
        </div>
      </div>
    </div>
  );
}

function Atalhos() {
  return (
    <div className={s.ferramentas} aria-hidden>
      {[1, 2, 3].map((n) => <span key={n} className={`${s.icone} animate-pulse`} />)}
    </div>
  );
}
