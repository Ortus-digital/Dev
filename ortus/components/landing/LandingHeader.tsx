'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Menu, X } from 'lucide-react';
import { landingNav } from './conteudo';

export default function LandingHeader() {
  const [rolou, setRolou] = useState(false);
  const [menuAberto, setMenuAberto] = useState(false);
  const [ativo, setAtivo] = useState('');
  const [montado, setMontado] = useState(false);
  const barraRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    setMontado(true);
    const ids = landingNav.map((item) => item.href.slice(1));
    let rodando = false;
    const medir = () => {
      rodando = false;
      const corpo = document.body;
      const y = Math.max(window.scrollY, corpo.scrollTop, document.documentElement.scrollTop);
      setRolou(y > 24);
      // Seção ativa: a última que já cruzou a linha de 35% da tela.
      const linha = window.innerHeight * 0.35;
      let atual = '';
      ids.forEach((id) => {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= linha) atual = `#${id}`;
      });
      setAtivo(atual);
      // Barrinha de progresso da leitura no pé do cabeçalho.
      if (barraRef.current) {
        const total = Math.max(corpo.scrollHeight, document.documentElement.scrollHeight) - window.innerHeight;
        const p = total > 0 ? Math.min(1, Math.max(0, y / total)) : 0;
        barraRef.current.style.transform = `scaleX(${p.toFixed(4)})`;
      }
    };
    const atualizar = () => {
      if (rodando) return;
      rodando = true;
      requestAnimationFrame(medir);
    };
    atualizar();
    window.addEventListener('scroll', atualizar, { passive: true });
    document.body.addEventListener('scroll', atualizar, { passive: true });
    window.addEventListener('resize', atualizar);
    return () => {
      window.removeEventListener('scroll', atualizar);
      document.body.removeEventListener('scroll', atualizar);
      window.removeEventListener('resize', atualizar);
    };
  }, []);

  useEffect(() => {
    if (!menuAberto) return;
    const fechar = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuAberto(false);
    };
    window.addEventListener('keydown', fechar);
    return () => window.removeEventListener('keydown', fechar);
  }, [menuAberto]);

  return (
    <>
      <header
        className={`fixed inset-x-0 top-0 z-50 border-b transition-[background-color,border-color,backdrop-filter] duration-300 ${
          rolou || menuAberto
            ? 'border-[rgba(26,47,74,0.14)] bg-[#efe6d6]/90 backdrop-blur-md'
            : 'border-transparent bg-transparent'
        }`}
      >
        <div className="mx-auto grid h-[72px] max-w-[1320px] grid-cols-[1fr_auto_1fr] items-center px-5 md:h-[80px] md:px-8">
          <nav aria-label="Principal" className="hidden items-center gap-7 lg:flex">
            {landingNav.map((item) => {
              const selecionado = ativo === item.href;
              return (
                <a
                  key={item.href}
                  href={item.href}
                  aria-current={selecionado ? 'true' : undefined}
                  className={`land-display relative py-1 text-[13px] tracking-[0.08em] transition-opacity ${
                    selecionado ? 'opacity-100' : 'opacity-65 hover:opacity-100'
                  }`}
                >
                  {item.rotulo}
                  {selecionado ? (
                    <span className="absolute -bottom-0.5 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-[#1a2f4a]" />
                  ) : null}
                </a>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => setMenuAberto(true)}
            aria-label="Abrir menu"
            aria-expanded={menuAberto}
            className="flex h-10 w-10 items-center justify-center justify-self-start rounded-full border border-[rgba(26,47,74,0.18)] text-[#1a2f4a] lg:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>

          <a href="#inicio" aria-label="Ortus — início" className="justify-self-center text-[#1a2f4a]">
            <span className="land-logo land-logo--header" />
          </a>

          <div className="hidden items-center justify-end gap-2 lg:flex">
            <Link
              href="/login"
              className="land-display px-3 py-2 text-[13px] tracking-[0.08em] opacity-70 transition-opacity hover:opacity-100"
            >
              Entrar
            </Link>
            <Link href="/checkout" className="land-btn land-btn--navy land-btn--sm">
              Começar agora
            </Link>
          </div>

          <Link
            href="/login"
            aria-label="Entrar"
            className="land-display justify-self-end text-[12px] tracking-[0.08em] opacity-70 lg:hidden"
          >
            Entrar
          </Link>
        </div>
        <span ref={barraRef} aria-hidden className="land-progress absolute inset-x-0 bottom-0 h-[2px]" />
      </header>

      {montado && menuAberto
        ? createPortal(
            <div className="fixed inset-0 z-[90] lg:hidden">
              <button
                type="button"
                aria-label="Fechar menu"
                className="absolute inset-0 bg-[#1a2f4a]/40"
                onClick={() => setMenuAberto(false)}
              />
              <div className="absolute inset-x-2 top-2 rounded-[1.5rem] border border-[rgba(26,47,74,0.14)] bg-[#efe6d6] px-5 pb-6 pt-4 shadow-2xl">
                <div className="flex items-center justify-between">
                  <span className="land-logo land-logo--header text-[#1a2f4a]" />
                  <button
                    type="button"
                    onClick={() => setMenuAberto(false)}
                    aria-label="Fechar menu"
                    className="flex h-10 w-10 items-center justify-center rounded-full border border-[rgba(26,47,74,0.18)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <nav aria-label="Menu" className="mt-6 flex flex-col">
                  {landingNav.map((item) => (
                    <a
                      key={item.href}
                      href={item.href}
                      onClick={() => setMenuAberto(false)}
                      className="land-display border-b border-[rgba(26,47,74,0.12)] py-4 text-[1.7rem] leading-none"
                    >
                      {item.rotulo}
                    </a>
                  ))}
                </nav>
                <div className="mt-5 flex flex-col gap-2">
                  <Link href="/checkout" onClick={() => setMenuAberto(false)} className="land-btn land-btn--navy w-full">
                    Começar agora
                  </Link>
                  <Link href="/login" onClick={() => setMenuAberto(false)} className="land-btn land-btn--outline w-full">
                    Entrar
                  </Link>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
