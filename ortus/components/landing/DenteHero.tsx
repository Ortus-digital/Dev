'use client';

import dynamic from 'next/dynamic';
import { Component, type ReactNode, useId, useRef, useState } from 'react';
import Image from 'next/image';

const DenteCena = dynamic(() => import('./DenteHeroCena'), { ssr: false });

class LimiteWebGL extends Component<{ children: ReactNode; onFalha: () => void }, { falhou: boolean }> {
  state = { falhou: false };

  static getDerivedStateFromError() {
    return { falhou: true };
  }

  componentDidCatch() {
    this.props.onFalha();
  }

  render() {
    return this.state.falhou ? null : this.props.children;
  }
}

export default function DenteHero() {
  const [pronto, setPronto] = useState(false);
  const controle = useRef<HTMLDivElement>(null);
  const instrucoes = useId();

  return (
    <figure
      aria-label="Molar 3D com esmalte branco e raízes bem definidas"
      className="relative mx-auto h-[clamp(190px,29dvh,260px)] w-full max-w-[25rem] sm:h-[clamp(218px,34dvh,290px)] lg:h-[min(100cqh,calc(100cqw/1.3))] lg:w-[min(100cqw,calc(100cqh*1.3))] lg:max-w-full"
      data-molar-hero
      data-molar-pronto={pronto}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute bottom-[4%] left-1/2 h-[4%] w-[36%] -translate-x-1/2 rounded-[50%] bg-[#03142c]/55 blur-[7px]"
      />
      <Image
        src="/landing/molar.webp"
        alt=""
        fill
        unoptimized
        loading="eager"
        fetchPriority="high"
        className={`pointer-events-none select-none object-contain ${pronto ? 'invisible' : ''}`}
      />
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <LimiteWebGL onFalha={() => setPronto(false)}>
          <DenteCena controle={controle} onPronto={setPronto} />
        </LimiteWebGL>
      </div>
      <p id={instrucoes} className="sr-only">
        Clique e arraste na horizontal, deslize o dedo ou use as setas esquerda e direita para girar. Pressione Home para voltar à posição inicial.
      </p>
      <div
        ref={controle}
        role="group"
        aria-label="Girar molar"
        aria-describedby={instrucoes}
        tabIndex={pronto ? 0 : -1}
        className={`absolute inset-y-[5%] left-1/2 aspect-[9/10] max-w-full -translate-x-1/2 touch-none cursor-grab select-none rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:cursor-grabbing ${pronto ? '' : 'invisible'}`}
      />
    </figure>
  );
}
