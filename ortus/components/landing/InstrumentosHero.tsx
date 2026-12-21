/**
 * "Grama" do hero: instrumentos odontológicos (espelho, sonda, explorador,
 * cureta e pinça) saindo da borda de baixo, como no site da Carnilove.
 *
 * Cada instrumento é um SVG completo e fechado (sem peças soltas): assim
 * nenhuma parte some ou se desconecta em telas de tamanhos diferentes.
 * Traço em azul-marinho, aço claro por dentro e um anel azul no cabo.
 */
import type { ReactElement } from 'react';

type Tipo = 'explorador' | 'espelho' | 'sonda' | 'cureta' | 'pinca';

/** Haste de aço com contorno: primeiro o traço grosso (borda) e depois o fino. */
function Haste({ d, largura = 6 }: { d: string; largura?: number }) {
  return (
    <>
      <path className="metal-borda" d={d} strokeWidth={largura + 4.5} />
      <path className="metal-stroke" d={d} strokeWidth={largura} />
    </>
  );
}

function Bola({ x, y, r }: { x: number; y: number; r: number }) {
  return (
    <>
      <circle className="metal-borda-fill" cx={x} cy={y} r={r + 2.5} />
      <circle className="metal" cx={x} cy={y} r={r} />
    </>
  );
}

function Espelho() {
  return (
    <>
      <rect className="grip" x="28" y="204" width="16" height="256" rx="8" />
      <rect className="band" x="28" y="226" width="16" height="9" rx="4.5" />
      <Haste d="M36 208 C36 178 38 158 45 138 L48 126" largura={7} />
      <circle className="glass-ring" cx="48" cy="92" r="32" strokeWidth="8" />
      <circle className="glass" cx="48" cy="92" r="28" />
      <path className="brilho" d="M31 86 A19 19 0 0 1 45 70" strokeWidth="5" />
    </>
  );
}

function Sonda() {
  return (
    <>
      <rect className="grip" x="28" y="236" width="16" height="224" rx="8" />
      <rect className="band" x="28" y="256" width="16" height="9" rx="4.5" />
      <Haste d="M36 240 L36 150" largura={7} />
      <Haste d="M36 150 C36 124 35 108 30 92 C27 80 21 70 14 61" largura={5} />
      <Bola x={14} y={61} r={5} />
    </>
  );
}

function Explorador() {
  return (
    <>
      <rect className="grip" x="28" y="222" width="16" height="238" rx="8" />
      <rect className="band" x="28" y="242" width="16" height="9" rx="4.5" />
      <Haste d="M36 226 L36 104" largura={7} />
      <Haste d="M36 104 L55 70" largura={5} />
      <Bola x={57} y={67} r={5} />
    </>
  );
}

function Cureta() {
  return (
    <>
      <rect className="grip" x="28" y="230" width="16" height="230" rx="8" />
      <rect className="band" x="28" y="250" width="16" height="9" rx="4.5" />
      <Haste d="M36 234 L36 128" largura={7} />
      <ellipse className="glass-ring" cx="36" cy="102" rx="16" ry="26" strokeWidth="8" />
      <ellipse className="glass" cx="36" cy="102" rx="12" ry="22" />
      <path className="brilho" d="M28 97 C30 90 33 86 37 85" strokeWidth="4" />
    </>
  );
}

function Pinca() {
  return (
    <>
      <path className="grip-stroke" d="M36 458 C34 380 27 302 21 234" strokeWidth="11" />
      <path className="grip-stroke" d="M36 458 C38 380 45 302 51 234" strokeWidth="11" />
      <Haste d="M21 234 C19 204 15 174 11 148" largura={6} />
      <Haste d="M51 234 C53 204 57 174 61 148" largura={6} />
      <Haste d="M11 148 C10 134 13 121 19 113" largura={5} />
      <Haste d="M61 148 C62 134 59 121 53 113" largura={5} />
    </>
  );
}

const DESENHOS: Record<Tipo, () => ReactElement> = {
  espelho: Espelho,
  sonda: Sonda,
  explorador: Explorador,
  cureta: Cureta,
  pinca: Pinca,
};

const SEQUENCIA: Tipo[] = ['explorador', 'espelho', 'sonda', 'cureta', 'pinca'];

function Peca({ tipo, slot }: { tipo: Tipo; slot: string }) {
  const Desenho = DESENHOS[tipo];
  return (
    <div className={`land-inst ${slot}`} data-tipo={tipo}>
      <svg viewBox="0 0 72 460" aria-hidden focusable="false">
        <Desenho />
      </svg>
    </div>
  );
}

function Lado({ lado }: { lado: 'esq' | 'dir' }) {
  return (
    <div className={`land-inst-lado land-inst-${lado}`}>
      {SEQUENCIA.map((tipo, indice) => (
        <Peca key={tipo} tipo={tipo} slot={`i${indice + 1}`} />
      ))}
    </div>
  );
}

export default function InstrumentosHero() {
  return (
    <div className="land-instrumentos" aria-hidden>
      <Lado lado="esq" />
      <Lado lado="dir" />
    </div>
  );
}
