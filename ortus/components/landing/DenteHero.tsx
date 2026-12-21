'use client';

import dynamic from 'next/dynamic';
import { Component, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import Image from 'next/image';

const DenteCena = dynamic(() => import('./DenteHeroCena'), { ssr: false });

type NavegadorComConexao = Navigator & { connection?: { saveData?: boolean } };
type JanelaComOcio = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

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
  const [com3d, setCom3d] = useState(false);
  const controle = useRef<HTMLDivElement>(null);
  const instrucoes = useId();

  // O 3D é um enfeite pesado (three.js + molar.glb ~700 KB): só carrega no
  // desktop, depois que a página já carregou. No celular (ou com economia de
  // dados / menos movimento) fica a imagem de 12 KB que já aparece de cara.
  useEffect(() => {
    const janela = window as JanelaComOcio;
    const conexao = (navigator as NavegadorComConexao).connection;
    if (
      !window.matchMedia('(min-width: 1024px)').matches ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      conexao?.saveData
    ) {
      return;
    }
    let cancelado = false;
    let ocioso: number | undefined;
    let tempo: number | undefined;
    const acionar = () => {
      if (!cancelado) setCom3d(true);
    };
    const agendar = () => {
      if (janela.requestIdleCallback) {
        ocioso = janela.requestIdleCallback(acionar, { timeout: 2000 });
      } else {
        tempo = window.setTimeout(acionar, 800);
      }
    };
    if (document.readyState === 'complete') agendar();
    else window.addEventListener('load', agendar, { once: true });
    return () => {
      cancelado = true;
      window.removeEventListener('load', agendar);
      if (ocioso !== undefined) janela.cancelIdleCallback?.(ocioso);
      if (tempo !== undefined) window.clearTimeout(tempo);
    };
  }, []);

  return (
    <figure
      aria-label="Molar 3D com esmalte branco e raízes bem definidas"
      className="relative mx-auto h-full w-full"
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
      {com3d ? (
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <LimiteWebGL onFalha={() => setPronto(false)}>
            <DenteCena controle={controle} onPronto={setPronto} />
          </LimiteWebGL>
        </div>
      ) : null}
      {com3d ? (
        <p id={instrucoes} className="sr-only">
          Clique e arraste na horizontal, deslize o dedo ou use as setas esquerda e direita para girar. Pressione Home para voltar à posição inicial.
        </p>
      ) : null}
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
