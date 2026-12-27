'use client';

import { useState, type CSSProperties } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  CalendarCheck2,
  Check,
  CircleDollarSign,
  FileCheck2,
  MessageCircle,
  MoveHorizontal,
  type LucideIcon,
} from 'lucide-react';
import DenteHero from './DenteHero';
import InstrumentosHero from './InstrumentosHero';
import { heroAvisos, heroCopy, heroFundos } from './conteudo';

const ICONES: Record<(typeof heroAvisos)[number]['id'], LucideIcon> = {
  agenda: CalendarCheck2,
  financeiro: CircleDollarSign,
  orcamento: FileCheck2,
  whatsapp: MessageCircle,
};

/** Posição, inclinação e ritmo de cada cartão que flutua em volta do molar. */
const POSICOES: Record<
  (typeof heroAvisos)[number]['id'],
  { classe: string; rot: string; dur: string; delay: string; vel: string }
> = {
  agenda: {
    classe: 'left-[2%] top-[7%] md:left-[4%] md:top-[10%]',
    rot: '-5deg',
    dur: '6.4s',
    delay: '-0.6s',
    vel: '1.25',
  },
  financeiro: {
    classe: 'right-[2%] top-[5%] md:right-[4%] md:top-[7%]',
    rot: '4deg',
    dur: '7.1s',
    delay: '-2.2s',
    vel: '0.9',
  },
  orcamento: {
    classe: 'hidden sm:block sm:left-[5%] sm:bottom-[17%] md:left-[8%] md:bottom-[15%]',
    rot: '3deg',
    dur: '6.8s',
    delay: '-3.4s',
    vel: '1.05',
  },
  whatsapp: {
    classe: 'hidden sm:block sm:right-[4%] sm:bottom-[18%] md:right-[6%] md:bottom-[16%]',
    rot: '-3deg',
    dur: '6.1s',
    delay: '-1.3s',
    vel: '1.35',
  },
};

export default function HeroFormaOrtus() {
  const [indiceFundo, setIndiceFundo] = useState(0);
  const fundo = heroFundos[indiceFundo];

  return (
    <section id="inicio" className="land-hero relative overflow-clip">
      <div className="land-hero-topo mx-auto max-w-[1200px] px-5 pt-[104px] text-center md:pt-[132px]">
        <span className="land-hero-chip land-chip text-[#1a2f4a]/80">{heroCopy.selo}</span>
        <h1 className="land-display mx-auto mt-5 max-w-[1120px] text-[clamp(2.15rem,7.4vw,7rem)] leading-[0.9] text-balance text-[#1a2f4a]">
          <span className="land-hero-linha-1 block">{heroCopy.tituloLinha1}</span>
          <span className="land-hero-linha-2 block">{heroCopy.tituloLinha2}</span>
        </h1>
        <p className="land-hero-sub mx-auto mt-6 max-w-[640px] text-[15px] leading-relaxed text-[#1a2f4a]/70 md:mt-7 md:text-[18px]">
          {heroCopy.texto}
        </p>
        <div className="land-hero-cta mt-7 flex flex-col items-center justify-center gap-2.5 sm:flex-row">
          <Link href={heroCopy.ctaPrimario.href} className="land-btn land-btn--navy w-full sm:w-auto">
            {heroCopy.ctaPrimario.rotulo}
            <ArrowRight className="h-4 w-4" strokeWidth={2.4} />
          </Link>
          <a href={heroCopy.ctaSecundario.href} className="land-btn land-btn--outline w-full sm:w-auto">
            {heroCopy.ctaSecundario.rotulo}
          </a>
        </div>
        <ul className="land-hero-micro mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5 text-[12.5px] text-[#1a2f4a]/70 md:text-[13px]">
          {heroCopy.micro.map((item) => (
            <li key={item} className="flex items-center gap-1.5">
              <Check className="h-3.5 w-3.5 text-[#0d4f9a]" strokeWidth={2.8} aria-hidden />
              {item}
            </li>
          ))}
        </ul>
      </div>

      <div className="relative mx-auto mt-4 w-full max-w-[1400px] px-2 sm:px-4 md:mt-6">
        <div className="relative h-[350px] w-full sm:h-[440px] md:h-[500px] lg:h-[clamp(480px,42vw,600px)]">
          {/* círculo colorido atrás do dente (a cor muda pelo seletor) */}
          <div
            aria-hidden
            className="land-hero-circulo absolute left-1/2 top-[47%] aspect-square h-[88%] max-w-none -translate-x-1/2 -translate-y-1/2 rounded-full shadow-[inset_0_0_90px_rgba(255,255,255,0.16)] transition-[background] duration-500"
            style={{ background: fundo.gradiente }}
          />
          <div
            aria-hidden
            className="land-orbita pointer-events-none absolute left-1/2 top-[47%] aspect-square h-[98%] max-w-none -translate-x-1/2 -translate-y-1/2"
          >
            <svg viewBox="0 0 100 100" className="land-orbita-aro h-full w-full overflow-visible">
              <circle
                cx="50"
                cy="50"
                r="48.6"
                fill="none"
                stroke="rgba(26,47,74,0.16)"
                strokeWidth="0.35"
                strokeDasharray="1.1 1.7"
              />
              <g transform="translate(50 1.6)">
                <path
                  d="M0 -3.6 Q0.45 -0.6 3.6 0 Q0.45 0.6 0 3.6 Q-0.45 0.6 -3.6 0 Q-0.45 -0.6 0 -3.6 Z"
                  fill="#2563eb"
                />
              </g>
            </svg>
          </div>

          {heroAvisos.map((aviso, indice) => {
            const Icone = ICONES[aviso.id];
            const pos = POSICOES[aviso.id];
            return (
              <div
                key={aviso.id}
                className={`land-aviso absolute z-20 w-[168px] sm:w-[214px] md:w-[242px] ${pos.classe}`}
                style={
                  {
                    '--i': indice,
                    '--vel': pos.vel,
                    '--rot': pos.rot,
                    '--bob-dur': pos.dur,
                    '--bob-delay': pos.delay,
                  } as CSSProperties
                }
              >
                <article className="rounded-[1.1rem] border border-[rgba(26,47,74,0.12)] bg-[#f7f3ec] p-3 text-left shadow-[0_18px_44px_rgba(26,47,74,0.16)] sm:p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="land-display text-[9.5px] tracking-[0.18em] text-[#0d4f9a]">
                      {aviso.selo}
                    </span>
                    <span className="h-2 w-2 rounded-full bg-[#3fa377]" aria-hidden />
                  </div>
                  <div className="mt-2 flex items-start gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1a2f4a] text-[#efe6d6] sm:h-8 sm:w-8">
                      <Icone className="h-3.5 w-3.5 sm:h-4 sm:w-4" strokeWidth={2.1} aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <p className="land-display text-[12.5px] leading-[1.05] text-[#1a2f4a] sm:text-[14px]">
                        {aviso.titulo}
                      </p>
                      <p className="mt-1 text-[10px] leading-snug text-[#1a2f4a]/70 sm:text-[11px]">
                        {aviso.detalhe}
                      </p>
                    </div>
                  </div>
                </article>
              </div>
            );
          })}

          <div className="absolute inset-0 z-10 flex items-center justify-center">
            <div className="land-hero-dente relative aspect-[13/10] h-[96%] max-w-[94%]">
              <DenteHero />
            </div>
          </div>

          <InstrumentosHero />

          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
            <span className="land-chip border-[#1a2f4a]/25 bg-[#efe6d6]/70 px-2.5 py-1.5 text-[9.5px] tracking-[0.12em] text-[#1a2f4a]/60 backdrop-blur-sm">
              <MoveHorizontal className="h-3 w-3" aria-hidden />
              {heroCopy.arraste}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-center gap-3 pb-8 pt-2 md:pb-12">
          <span className="land-display text-[10px] tracking-[0.16em] text-[#1a2f4a]/50">
            Cor do fundo
          </span>
          <div role="group" aria-label="Cor do fundo" className="flex items-center gap-1.5">
            {heroFundos.map((item, indice) => {
              const ativo = indiceFundo === indice;
              return (
                <button
                  key={item.nome}
                  type="button"
                  onClick={() => setIndiceFundo(indice)}
                  aria-label={item.nome}
                  aria-pressed={ativo}
                  className={`flex h-7 w-7 items-center justify-center rounded-full border transition-colors ${
                    ativo
                      ? 'border-[#1a2f4a] bg-[#f7f3ec]'
                      : 'border-transparent hover:border-[#1a2f4a]/30'
                  }`}
                >
                  <span
                    className="h-4 w-4 rounded-full"
                    style={{ background: item.amostra }}
                    aria-hidden
                  />
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
