'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import {
  ArrowUpRight,
  ChevronDown,
  Menu,
  Phone,
  Search,
  User,
  X,
} from 'lucide-react';
import DenteHero from './DenteHero';

const FUNDOS = [
  { nome: 'Azul', amostra: '#60a5fa', gradiente: 'radial-gradient(circle at 74% 38%, #2d8ff2 0%, #1665cc 38%, #0a3c8c 72%, #052254 100%)' },
  { nome: 'Verde', amostra: '#45d38c', gradiente: 'radial-gradient(circle at 74% 38%, #249e72 0%, #116f68 38%, #083e63 72%, #042142 100%)' },
  { nome: 'Roxo', amostra: '#a995ff', gradiente: 'radial-gradient(circle at 74% 38%, #5268f0 0%, #2a48ba 38%, #162a80 72%, #09154a 100%)' },
  { nome: 'Coral', amostra: '#ff9d90', gradiente: 'radial-gradient(circle at 74% 38%, #b76365 0%, #854154 38%, #403158 72%, #18254c 100%)' },
];

const NAV_ESQUERDA = [
  { rotulo: 'home', href: '#inicio', ativo: true },
  { rotulo: 'about us', href: '#sobre', ativo: false },
  { rotulo: 'faqs', href: '#faq', ativo: false },
];

const NAV_DIREITA = [
  { rotulo: 'products', href: '#trabalhos' },
  { rotulo: 'team', href: '#diferenciais' },
];

function RetratoEspecialista() {
  return (
    <svg
      viewBox="0 0 110 132"
      className="h-full w-full drop-shadow-[0_10px_18px_rgba(4,24,66,0.2)]"
      aria-hidden
    >
      <defs>
        <linearGradient id="shirt-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#d9edff" />
          <stop offset="55%" stopColor="#afd5f7" />
          <stop offset="100%" stopColor="#81b6e5" />
        </linearGradient>
        <linearGradient id="skin-grad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#f7d8c5" />
          <stop offset="100%" stopColor="#e3b69b" />
        </linearGradient>
        <linearGradient id="hair-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#2c211e" />
          <stop offset="100%" stopColor="#140e0c" />
        </linearGradient>
      </defs>
      <ellipse cx="56" cy="40" rx="21" ry="25" fill="url(#hair-grad)" />
      <path
        d="M14 132 C16 95 28 82 44 79 L68 79 C84 82 96 95 98 132 Z"
        fill="url(#shirt-grad)"
      />
      <path d="M44 79 L56 97 L68 79" fill="#f3f8ff" />
      <path d="M46 79 L56 94 L66 79" fill="url(#skin-grad)" />
      <rect x="49.5" y="64" width="13" height="18" rx="6" fill="url(#skin-grad)" />
      <ellipse cx="56" cy="44" rx="17" ry="21" fill="url(#skin-grad)" />
      <path
        d="M37 42 C37 24 47 16 58 17 C70 18 75 26 75 42 C71 30 63 26 55 27 C46 28 41 34 37 42 Z"
        fill="url(#hair-grad)"
      />
      <path d="M46 43 Q49 41.2 52 43" fill="none" stroke="#241c1a" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M60 43 Q63 41.2 66 43" fill="none" stroke="#241c1a" strokeWidth="1.7" strokeLinecap="round" />
      <path
        d="M50 53 C53 56 59 56 62 53"
        fill="none"
        stroke="#b56c5c"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path
        d="M23 114 C38 106 74 106 89 114 L85 132 L27 132 Z"
        fill="#98c5ee"
        opacity="0.72"
      />
    </svg>
  );
}

export default function HeroFormaOrtus() {
  const [indiceCor, setIndiceCor] = useState(0);
  const [menuAberto, setMenuAberto] = useState(false);
  const [buscaAberta, setBuscaAberta] = useState(false);
  const [termoBusca, setTermoBusca] = useState('');
  const [montado, setMontado] = useState(false);

  useEffect(() => {
    setMontado(true);
  }, []);

  useEffect(() => {
    if (!menuAberto && !buscaAberta) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuAberto(false);
        setBuscaAberta(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuAberto, buscaAberta]);

  return (
    <section
      id="inicio"
      className="relative w-full bg-white p-2 font-poppins sm:p-3 md:p-4 lg:h-dvh lg:min-h-[540px] lg:p-5"
    >
      {/* Blue rounded hero stage framed by crisp white border */}
      <div
        className="relative flex h-full w-full flex-col justify-between overflow-hidden rounded-[1.75rem] text-white md:rounded-[2.35rem]"
        style={{ background: FUNDOS[indiceCor].gradiente }}
      >
        {/* Subtle atmospheric studio vignette */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 65% 52% at 50% 60%, rgba(86,174,255,0.22) 0%, rgba(5,30,74,0) 70%), linear-gradient(180deg, rgba(3,21,54,0.36) 0%, rgba(3,21,54,0) 28%, rgba(3,21,54,0.4) 100%)',
          }}
        />

        {/* TOP-CENTER WHITE SCULPTED NOTCH WITH ORTUS LOGO */}
        <div className="pointer-events-none absolute left-1/2 top-0 z-30 -translate-x-1/2">
          <div className="relative flex h-[44px] w-[184px] items-center justify-center sm:h-[48px] sm:w-[216px] md:h-[54px] md:w-[248px]">
            <svg
              viewBox="0 0 280 62"
              preserveAspectRatio="none"
              className="absolute inset-0 h-full w-full text-white"
              aria-hidden
            >
              <path
                d="M0 0 H280 C252 0 246 8 236 28 C227 48 214 60 190 60 H90 C66 60 53 48 44 28 C34 8 28 0 0 0 Z"
                fill="currentColor"
              />
            </svg>
            <a
              href="#inicio"
              aria-label="ORTUS"
              className="pointer-events-auto relative z-10 -mt-1 flex items-center justify-center"
            >
              <img
                src="/landing/ortus-wordmark.svg"
                alt="ortus"
                className="h-[22px] w-auto sm:h-6 md:h-[26px]"
              />
            </a>
          </div>
        </div>

        {/* TOP NAVIGATION BAR */}
        <header className="relative z-20 flex shrink-0 items-center justify-between px-4 pt-3 sm:px-6 sm:pt-3.5 lg:px-10 lg:pt-4">
          {/* Left desktop links */}
          <nav aria-label="Primary navigation" className="hidden items-center gap-5 lg:flex xl:gap-7">
            {NAV_ESQUERDA.map((item) => (
              <a
                key={item.rotulo}
                href={item.href}
                className={
                  item.ativo
                    ? 'rounded-full bg-white px-4 py-1 text-[12.5px] font-medium text-[#0D4F9A] shadow-sm transition-transform hover:scale-[1.03]'
                    : 'text-[12.5px] font-normal text-white/85 transition-colors hover:text-white'
                }
              >
                {item.rotulo}
              </a>
            ))}
          </nav>

          {/* Mobile left menu button */}
          <button
            type="button"
            onClick={() => setMenuAberto((v) => !v)}
            aria-label={menuAberto ? 'Fechar menu' : 'Abrir menu'}
            aria-expanded={menuAberto}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-md transition-colors hover:bg-white/25 lg:hidden"
          >
            {menuAberto ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>

          {/* Spacer for center logo notch */}
          <div className="w-36 shrink-0 sm:w-44 md:w-56" aria-hidden />

          {/* Right desktop links + utilities */}
          <div className="hidden items-center gap-5 lg:flex xl:gap-7">
            <nav aria-label="Secondary navigation" className="flex items-center gap-5 xl:gap-7">
              {NAV_DIREITA.map((item) => (
                <a
                  key={item.rotulo}
                  href={item.href}
                  className="text-[12.5px] font-normal text-white/85 transition-colors hover:text-white"
                >
                  {item.rotulo}
                </a>
              ))}
            </nav>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setBuscaAberta(true)}
                aria-label="Search"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#0D4F9A] shadow-sm transition-transform hover:scale-105"
              >
                <Search className="h-3.5 w-3.5" strokeWidth={2.2} />
              </button>
              <Link
                href="/login"
                aria-label="Entrar na conta"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#0D4F9A] shadow-sm transition-transform hover:scale-105"
              >
                <User className="h-3.5 w-3.5" strokeWidth={2.2} />
              </Link>
              <a
                href="#contato"
                className="inline-flex h-8 items-center gap-2 rounded-full bg-white pl-3.5 pr-1 text-[12.5px] font-medium text-[#0D4F9A] shadow-sm transition-transform hover:scale-[1.03]"
              >
                Contact
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#0D4F9A] text-white">
                  <Phone className="h-3 w-3" strokeWidth={2.2} />
                </span>
              </a>
            </div>
          </div>

          {/* Mobile right login button */}
          <Link
            href="/login"
            aria-label="Entrar na conta"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#0D4F9A] shadow-sm lg:hidden"
          >
            <User className="h-3.5 w-3.5" strokeWidth={2.2} />
          </Link>
        </header>

        <div className="relative z-10 flex min-h-0 flex-1 flex-col gap-3 px-5 pb-10 pt-5 sm:px-8 lg:gap-0 lg:px-10 lg:pb-[clamp(1.75rem,4.2dvh,2.75rem)] lg:pt-[clamp(0.35rem,1.3dvh,0.9rem)] xl:px-14">
          <div className="flex shrink-0 flex-col items-center text-center">
            <h1 className="max-w-[94%] select-none text-balance font-bold leading-[1.08] tracking-[-0.035em] text-white drop-shadow-[0_12px_32px_rgba(3,20,56,0.24)] text-[clamp(1.65rem,7.5vw,2.6rem)] sm:text-[clamp(2.4rem,6vw,3.9rem)] lg:text-[clamp(2.8rem,min(5.8vw,9.1vh),5.6rem)]">
              <span className="block">Gestão inteligente</span>
              <span className="block">
                <span className="font-light text-white/85">para </span>
                <span className="font-bold text-white">odontologia</span>
              </span>
            </h1>
          </div>

          <div className="relative z-10 mx-auto grid w-full max-w-[1720px] grid-cols-1 items-end gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(200px,0.86fr)_minmax(460px,1.9fr)_minmax(240px,0.96fr)] lg:items-stretch lg:gap-[clamp(0.75rem,1.4vw,1.75rem)] lg:pt-[clamp(0.7rem,2.3dvh,1.6rem)]">
            <div className="order-2 flex flex-col items-start text-left lg:order-1 lg:h-full lg:justify-center">
              <p className="max-w-[238px] text-[11px] leading-relaxed text-white/85 sm:text-xs lg:max-w-[min(100%,18.5rem)] lg:text-[clamp(13px,1.8vh,20px)]">
                We create designer chairs that don&apos;t just complement an interior – they become its accent.
              </p>
              <p className="mt-2 max-w-[238px] text-[11px] leading-relaxed text-white/80 sm:text-xs lg:mt-[clamp(0.5rem,1.2vh,0.9rem)] lg:max-w-[min(100%,18.5rem)] lg:text-[clamp(13px,1.8vh,20px)]">
                Each product is a combination of architectural form, tactile pleasure and visual harmony.
              </p>

              <a
                href="#trabalhos"
                className="mt-3.5 inline-flex h-10 items-center justify-center rounded-full bg-white px-6 text-xs font-semibold text-[#0D4F9A] shadow-[0_14px_30px_rgba(3,18,52,0.28)] transition-transform hover:scale-[1.03] lg:mt-[clamp(0.9rem,2vh,1.5rem)] lg:h-[clamp(44px,6.1vh,66px)] lg:px-[clamp(1.5rem,2vw,2.3rem)] lg:text-[clamp(13px,1.7vh,18px)]"
              >
                View All Collections
              </a>

              <div className="mt-4 flex items-center gap-2 lg:mt-[clamp(1rem,2.3vh,1.7rem)] lg:gap-[clamp(0.5rem,0.9vh,0.75rem)]">
                <a
                  href="#contato"
                  aria-label="Facebook"
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-[12px] font-bold text-[#0D4F9A] shadow-sm transition-transform hover:scale-105 lg:h-[clamp(34px,4.4vh,46px)] lg:w-[clamp(34px,4.4vh,46px)] lg:text-[clamp(14px,1.6vh,17px)]"
                >
                  f
                </a>
                <a
                  href="#contato"
                  aria-label="Instagram"
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-[#0D4F9A] shadow-sm transition-transform hover:scale-105 lg:h-[clamp(34px,4.4vh,46px)] lg:w-[clamp(34px,4.4vh,46px)]"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="h-3.5 w-3.5 lg:h-[clamp(16px,1.9vh,20px)] lg:w-[clamp(16px,1.9vh,20px)]"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                  >
                    <rect x="3" y="3" width="18" height="18" rx="5" />
                    <circle cx="12" cy="12" r="4" />
                    <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                  </svg>
                </a>
                <a
                  href="#contato"
                  aria-label="X"
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-[10.5px] font-bold text-[#0D4F9A] shadow-sm transition-transform hover:scale-105 lg:h-[clamp(34px,4.4vh,46px)] lg:w-[clamp(34px,4.4vh,46px)] lg:text-[clamp(13px,1.5vh,16px)]"
                >
                  𝕏
                </a>
              </div>
            </div>

            <div className="order-1 flex min-h-0 min-w-0 items-end justify-center lg:order-2 lg:h-full lg:items-center lg:[container-type:size]">
              <DenteHero />
            </div>

            <div className="order-3 flex flex-col items-start gap-4 lg:h-full lg:items-end lg:justify-center lg:gap-[clamp(1rem,2.6vh,1.9rem)]">
              <div role="group" aria-label="Cor do fundo" className="flex flex-wrap items-center gap-2.5 lg:justify-end lg:gap-[clamp(0.6rem,1.1vh,0.9rem)]">
                <span className="text-[11px] font-normal text-white/85 sm:text-xs lg:text-[clamp(13px,1.8vh,20px)]">
                  Cor do fundo
                </span>
                <div className="flex items-center gap-1.5 lg:gap-[clamp(0.4rem,0.8vh,0.65rem)]">
                  {FUNDOS.map(({ nome, amostra }, index) => (
                    <button
                      key={nome}
                      type="button"
                      onClick={() => setIndiceCor(index)}
                      aria-label={nome}
                      aria-pressed={indiceCor === index}
                      className="flex h-8 w-8 items-center justify-center rounded-full border border-white/35 bg-white/10 transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white aria-pressed:border-white aria-pressed:bg-white/20 lg:h-[clamp(36px,4.6vh,48px)] lg:w-[clamp(36px,4.6vh,48px)]"
                    >
                      <span className="size-3 rounded-full lg:size-[clamp(13px,1.6vh,17px)]" style={{ backgroundColor: amostra }} />
                    </button>
                  ))}
                </div>
              </div>

              <div className="relative mt-3 w-full max-w-[288px] rounded-[1.35rem] bg-white px-4 py-3 text-left text-[#0D4F9A] shadow-[0_18px_40px_rgba(3,18,52,0.28)] sm:px-5 lg:mt-0 lg:max-w-[min(100%,clamp(20rem,40vh,28rem))] lg:rounded-[clamp(1.35rem,2.2vh,1.8rem)] lg:px-[clamp(1.1rem,1.7vh,1.55rem)] lg:py-[clamp(0.85rem,1.6vh,1.3rem)]">
                <div className="pr-[80px] lg:pr-[clamp(92px,12vh,124px)]">
                  <p className="text-[12.5px] font-semibold leading-snug text-[#0D4F9A] lg:text-[clamp(15px,1.9vh,20px)]">
                    Get a Free Consultation
                  </p>
                  <p className="mt-1 text-[9.5px] leading-relaxed text-[#4f6d96] lg:mt-[clamp(0.3rem,0.7vh,0.55rem)] lg:text-[clamp(12px,1.45vh,15px)]">
                    Fill out the form and our specialist will contact you shortly to help with your request.
                  </p>
                  <a
                    href="#contato"
                    className="mt-2.5 inline-flex h-8 items-center gap-2.5 rounded-full bg-[#0D4F9A] pl-3.5 pr-1 text-[10.5px] font-medium text-white transition-colors hover:bg-[#0A3D78] lg:mt-[clamp(0.7rem,1.5vh,1.1rem)] lg:h-[clamp(36px,4.5vh,46px)] lg:pl-[clamp(0.9rem,1.4vh,1.2rem)] lg:text-[clamp(12px,1.5vh,15px)]"
                  >
                    Request a Call
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white text-[#0D4F9A] lg:h-[clamp(28px,3.3vh,34px)] lg:w-[clamp(28px,3.3vh,34px)]">
                      <ArrowUpRight className="h-3 w-3 lg:h-[clamp(14px,1.6vh,17px)] lg:w-[clamp(14px,1.6vh,17px)]" strokeWidth={2.3} />
                    </span>
                  </a>
                </div>

                <div className="pointer-events-none absolute -top-8 right-1 h-[116px] w-[94px] overflow-hidden rounded-b-[1.2rem] lg:-top-[clamp(2.4rem,5.2vh,3.4rem)] lg:h-[clamp(132px,16.5vh,176px)] lg:w-[clamp(108px,13.4vh,142px)]">
                  <RetratoEspecialista />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* BOTTOM-CENTER INWARD WHITE SCULPTED TAB WITH DOWNWARD BLUE CHEVRON */}
        <div className="pointer-events-none absolute bottom-0 left-1/2 z-30 -translate-x-1/2">
          <div className="relative flex h-[28px] w-[112px] items-end justify-center sm:h-[30px] sm:w-[122px]">
            <svg
              viewBox="0 0 120 32"
              preserveAspectRatio="none"
              className="absolute inset-0 h-full w-full text-white"
              aria-hidden
            >
              <path
                d="M0 32 H120 C100 32 95 26 88 16 C81 6 73 2 60 2 C47 2 39 6 32 16 C25 26 20 32 0 32 Z"
                fill="currentColor"
              />
            </svg>
            <a
              href="#trabalhos"
              aria-label="Scroll to collections"
              className="pointer-events-auto relative z-10 mb-0.5 flex h-7 w-8 items-center justify-center rounded-full text-[#0D4F9A] transition-transform hover:translate-y-0.5"
            >
              <ChevronDown className="h-4 w-4" strokeWidth={2.2} />
            </a>
          </div>
        </div>
      </div>

      {/* MOBILE PORTAL MENU (never clipped by rounded hero frame) */}
      {montado && menuAberto
        ? createPortal(
            <div className="fixed inset-0 z-[90] lg:hidden">
              <button
                type="button"
                aria-label="Fechar menu"
                className="absolute inset-0 bg-[#051a40]/45 backdrop-blur-xs"
                onClick={() => setMenuAberto(false)}
              />
              <div className="absolute inset-x-3 top-16 max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-3xl border border-neutral-200 bg-white p-4 shadow-2xl">
                <div className="mb-3 flex items-center justify-between border-b border-neutral-100 pb-3">
                  <img src="/landing/ortus-wordmark.svg" alt="ortus" className="h-6 w-auto" />
                  <button
                    type="button"
                    onClick={() => setMenuAberto(false)}
                    aria-label="Fechar menu"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-neutral-100 text-neutral-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <ul className="flex flex-col gap-1">
                  {[...NAV_ESQUERDA, ...NAV_DIREITA, { rotulo: 'contact', href: '#contato' }].map((item) => (
                    <li key={item.rotulo}>
                      <a
                        href={item.href}
                        onClick={() => setMenuAberto(false)}
                        className="block rounded-2xl px-3 py-2.5 text-sm font-medium capitalize text-neutral-800 hover:bg-neutral-50"
                      >
                        {item.rotulo}
                      </a>
                    </li>
                  ))}
                  <li className="mt-2 border-t border-neutral-100 pt-2">
                    <Link
                      href="/login"
                      onClick={() => setMenuAberto(false)}
                      className="flex h-10 items-center justify-center rounded-full bg-[#0D4F9A] text-sm font-medium text-white"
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

      {/* SEARCH PORTAL POPOVER */}
      {montado && buscaAberta
        ? createPortal(
            <div className="fixed inset-0 z-[95] flex items-start justify-center pt-20">
              <button
                type="button"
                aria-label="Fechar busca"
                className="absolute inset-0 bg-[#051a40]/45 backdrop-blur-xs"
                onClick={() => setBuscaAberta(false)}
              />
              <div className="relative z-10 w-[min(440px,calc(100%-2rem))] rounded-2xl border border-neutral-200 bg-white p-4 shadow-2xl">
                <div className="flex items-center gap-2 rounded-xl border border-neutral-200 px-3">
                  <Search className="h-4 w-4 text-neutral-400" />
                  <input
                    type="text"
                    autoFocus
                    value={termoBusca}
                    onChange={(e) => setTermoBusca(e.target.value)}
                    placeholder="Search sections..."
                    className="h-10 w-full bg-transparent text-sm text-neutral-900 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setBuscaAberta(false)}
                    aria-label="Fechar busca"
                    className="text-neutral-400 hover:text-neutral-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <ul className="mt-3 max-h-56 overflow-y-auto">
                  {[
                    { rotulo: 'Home', href: '#inicio' },
                    { rotulo: 'Products & Collections', href: '#trabalhos' },
                    { rotulo: 'About us', href: '#sobre' },
                    { rotulo: 'Services', href: '#servicos' },
                    { rotulo: 'Team & Why us', href: '#diferenciais' },
                    { rotulo: 'Pricing', href: '#precos' },
                    { rotulo: 'FAQs', href: '#faq' },
                    { rotulo: 'Contact', href: '#contato' },
                  ]
                    .filter((item) => item.rotulo.toLowerCase().includes(termoBusca.trim().toLowerCase()))
                    .map((item) => (
                      <li key={item.href}>
                        <a
                          href={item.href}
                          onClick={() => {
                            setBuscaAberta(false);
                            setTermoBusca('');
                          }}
                          className="block rounded-xl px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-50 hover:text-[#0D4F9A]"
                        >
                          {item.rotulo}
                        </a>
                      </li>
                    ))}
                </ul>
              </div>
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}
