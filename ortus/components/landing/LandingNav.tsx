'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Menu, X } from 'lucide-react';
import { landingNav } from './conteudo';

export default function LandingNav() {
  const [aberto, setAberto] = useState(false);
  const [ativo, setAtivo] = useState('#inicio');
  const [montado, setMontado] = useState(false);
  const [visivel, setVisivel] = useState(false);

  useEffect(() => {
    setMontado(true);
    const atualizar = () => {
      const limiar = Math.max(360, window.innerHeight * 0.65);
      const y = Math.max(window.scrollY, document.body.scrollTop, document.documentElement.scrollTop);
      setVisivel(y > limiar);
    };
    atualizar();
    window.addEventListener('scroll', atualizar, { passive: true });
    document.body.addEventListener('scroll', atualizar, { passive: true });
    return () => {
      window.removeEventListener('scroll', atualizar);
      document.body.removeEventListener('scroll', atualizar);
    };
  }, []);

  useEffect(() => {
    const ids = landingNav.map((item) => item.href.slice(1));
    const observer = new IntersectionObserver(
      (entries) => {
        const visivel = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visivel?.target.id) setAtivo(`#${visivel.target.id}`);
      },
      { rootMargin: '-35% 0px -50% 0px', threshold: [0.15, 0.4, 0.7] },
    );

    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!aberto) return;
    const fechar = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAberto(false);
    };
    window.addEventListener('keydown', fechar);
    return () => window.removeEventListener('keydown', fechar);
  }, [aberto]);

  return (
    <>
      {visivel ? (
        <nav
          aria-label="Seções da página"
          className="fixed bottom-4 left-1/2 z-40 flex w-[min(36rem,calc(100%-1.25rem))] -translate-x-1/2 items-center gap-1 rounded-full border border-neutral-200 bg-white/90 p-1.5 shadow-[0_12px_40px_rgba(23,23,23,0.12)] backdrop-blur-md md:bottom-6 md:p-2"
        >
        <a
          href="#inicio"
          aria-label="Início"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-[11px] font-semibold text-white md:h-10 md:w-10"
        >
          N
        </a>

        <ul className="hidden min-w-0 flex-1 items-center justify-center gap-0.5 md:flex">
          {landingNav.map((item) => {
            const selecionado = ativo === item.href;
            return (
              <li key={item.href}>
                <a
                  href={item.href}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] transition-colors ${
                    selecionado ? 'bg-neutral-100 font-medium text-neutral-900' : 'text-neutral-500 hover:text-neutral-900'
                  }`}
                >
                  {item.rotulo}
                  {selecionado ? <span className="h-1.5 w-1.5 rounded-full bg-neutral-900" /> : null}
                </a>
              </li>
            );
          })}
        </ul>

        <Link
          href="/login"
          className="ml-auto hidden h-9 items-center rounded-full px-3 text-[13px] text-neutral-600 hover:text-neutral-900 md:inline-flex"
        >
          Entrar
        </Link>

        <button
          type="button"
          className="ml-auto flex h-9 items-center gap-2 rounded-full px-3 text-[13px] font-medium text-neutral-800 md:hidden"
          aria-expanded={aberto}
          aria-label={aberto ? 'Fechar menu' : 'Abrir menu'}
          onClick={() => setAberto((valor) => !valor)}
        >
          Menu
          {aberto ? <X size={16} /> : <Menu size={16} />}
        </button>
      </nav>
      ) : null}

      {montado && aberto
        ? createPortal(
            <div className="fixed inset-0 z-[80] md:hidden">
              <button
                type="button"
                aria-label="Fechar menu"
                className="absolute inset-0 bg-neutral-900/30"
                onClick={() => setAberto(false)}
              />
              <div className="absolute inset-x-3 bottom-[4.75rem] max-h-[min(28rem,calc(100dvh-7rem))] overflow-y-auto rounded-3xl border border-neutral-200 bg-white p-3 shadow-[0_16px_50px_rgba(23,23,23,0.16)]">
                <ul className="flex flex-col">
                  {landingNav.map((item) => (
                    <li key={item.href}>
                      <a
                        href={item.href}
                        onClick={() => setAberto(false)}
                        className="block rounded-2xl px-3 py-3 text-sm font-medium text-neutral-800"
                      >
                        {item.rotulo}
                      </a>
                    </li>
                  ))}
                  <li>
                    <Link
                      href="/login"
                      onClick={() => setAberto(false)}
                      className="block rounded-2xl px-3 py-3 text-sm font-medium text-neutral-800"
                    >
                      Entrar
                    </Link>
                  </li>
                </ul>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
