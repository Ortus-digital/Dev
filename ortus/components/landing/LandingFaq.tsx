'use client';

import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { faqCopy } from './conteudo';
import { CabecalhoSecao } from './LandingComum';

export default function LandingFaq() {
  const [aberto, setAberto] = useState<number | null>(0);

  return (
    <section id="duvidas" className="px-5 py-20 md:px-8 md:py-28">
      <div className="mx-auto max-w-[1000px]">
        <CabecalhoSecao selo={faqCopy.selo} titulo={faqCopy.titulo} texto={faqCopy.texto} />
        <div className="mt-10 space-y-2.5 md:mt-14">
          {faqCopy.itens.map((item, indice) => {
            const estaAberto = aberto === indice;
            return (
              <div
                key={item.pergunta}
                className={`land-reveal rounded-[1.2rem] border transition-colors ${
                  estaAberto
                    ? 'border-[#1a2f4a]/35 bg-[#f7f3ec]'
                    : 'border-[rgba(26,47,74,0.14)] bg-[#f7f3ec]/50'
                }`}
              >
                <button
                  type="button"
                  aria-expanded={estaAberto}
                  aria-controls={`faq-${indice}`}
                  onClick={() => setAberto(estaAberto ? null : indice)}
                  className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left md:px-6 md:py-5"
                >
                  <span className="land-display text-[15px] leading-[1.1] text-[#1a2f4a] md:text-[19px]">
                    {item.pergunta}
                  </span>
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors ${
                      estaAberto
                        ? 'border-[#1a2f4a] bg-[#1a2f4a] text-[#efe6d6]'
                        : 'border-[rgba(26,47,74,0.22)] text-[#1a2f4a]'
                    }`}
                  >
                    {estaAberto ? (
                      <Minus className="h-4 w-4" strokeWidth={2.4} aria-hidden />
                    ) : (
                      <Plus className="h-4 w-4" strokeWidth={2.4} aria-hidden />
                    )}
                  </span>
                </button>
                <div
                  id={`faq-${indice}`}
                  aria-hidden={!estaAberto}
                  className={`grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none ${
                    estaAberto ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
                  }`}
                >
                  <div className="overflow-hidden">
                    <p className="px-5 pb-5 text-[14px] leading-relaxed text-[#1a2f4a]/70 md:px-6 md:pb-6 md:text-[15.5px]">
                      {item.resposta}
                    </p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
