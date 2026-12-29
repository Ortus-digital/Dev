import s from './Painel.module.css';

export default function DashboardLoading() {
  return (
    <div aria-busy="true" aria-label="Carregando painel" className="flex h-full flex-col overflow-hidden px-2.5 py-2.5 md:px-4 md:py-3.5">
      <div className={s.gradePrincipal} aria-hidden>
        <div className="hidden rounded-[17px] bg-white lg:block" />
        <div className="grid content-start gap-4 lg:col-start-3">
          <div className="h-6 w-44 animate-pulse rounded bg-neutral-200" />
          <div className="h-64 border-b border-neutral-200" />
          <div className="h-48 animate-pulse rounded-[17px] bg-neutral-200" />
        </div>
      </div>
    </div>
  );
}
