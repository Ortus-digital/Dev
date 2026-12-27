/**
 * Peças visuais compartilhadas entre as seções da landing (servidor e
 * ilhas client). Sem estado: tudo aqui é marcação + CSS.
 */
import { Fragment, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';

export function Estrela({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className}>
      <path
        fill="currentColor"
        d="M12 0c.6 5.4 2.7 8.9 12 12-9.3 3.1-11.4 6.6-12 12-.6-5.4-2.7-8.9-12-12C9.3 8.9 11.4 5.4 12 0Z"
      />
    </svg>
  );
}

export function CabecalhoSecao({
  selo,
  titulo,
  texto,
}: {
  selo: string;
  titulo: string;
  texto: string;
}) {
  return (
    <div className="land-reveal mx-auto max-w-[860px] text-center">
      <span className="land-chip">{selo}</span>
      <h2 className="land-display mt-5 text-[clamp(2rem,5.2vw,4.6rem)] leading-[0.86] text-balance text-[#1a2f4a]">
        {titulo}
      </h2>
      <p className="mx-auto mt-5 max-w-[620px] text-[15px] leading-relaxed text-[#1a2f4a]/70 md:text-[17px]">
        {texto}
      </p>
    </div>
  );
}

/**
 * Título com palavras que acendem uma a uma conforme o rolo passa
 * (a animação vive no CSS; aqui vai a estrutura: palavra + cópia brilhante
 * com opacidade animada — compositor, sem repintar cor).
 */
export function PalavrasQueAcendem({ texto }: { texto: string }) {
  return (
    <>
      {texto.split(' ').map((palavra, indice) => (
        <Fragment key={`${palavra}-${indice}`}>
          <span className="land-palavra" style={{ '--i': indice } as CSSProperties}>
            {palavra}
            <span className="land-palavra-forte" aria-hidden>
              {palavra}
            </span>
          </span>{' '}
        </Fragment>
      ))}
    </>
  );
}

/**
 * Rabisco à mão (SVG) que se desenha no rolo — usado embaixo do título
 * da missão e da chamada final.
 */
export function Rabisco() {
  return (
    <svg className="land-rabisco" viewBox="0 0 300 20" preserveAspectRatio="none" aria-hidden focusable="false">
      <path
        pathLength={1}
        d="M6 14 C 60 5, 138 4, 200 8 C 240 10, 272 10, 294 5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Confere (SVG) cujo traço se desenha quando chega ao meio da tela. */
export function CheckAnimado({ indice = 0 }: { indice?: number }) {
  return (
    <svg
      className="land-check"
      viewBox="0 0 24 24"
      style={{ '--i': indice } as CSSProperties}
      aria-hidden
      focusable="false"
    >
      <path pathLength={1} d="M4.6 12.6 9.4 17.4 19.4 6.6" />
    </svg>
  );
}

export function ItemRodape({ href, children }: { href: string; children: ReactNode }) {
  const classe = 'text-[13.5px] text-[#efe6d6]/70 transition-colors hover:text-[#efe6d6]';
  if (href.startsWith('#') || href.startsWith('mailto:')) {
    return (
      <a href={href} className={classe}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} prefetch={false} className={classe}>
      {children}
    </Link>
  );
}
