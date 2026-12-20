export default function SeloSecao({ children }: { children: string }) {
  return (
    <div className="mb-4 flex items-center justify-center gap-2 md:mb-5">
      <span className="text-neutral-400" aria-hidden>
        ✳
      </span>
      <span className="rounded-full border border-neutral-200 bg-white px-3 py-1 text-[10px] font-medium uppercase tracking-[0.16em] text-neutral-500 md:px-4 md:text-[11px]">
        {children}
      </span>
    </div>
  );
}
