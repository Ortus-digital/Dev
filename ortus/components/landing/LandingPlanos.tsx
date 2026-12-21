'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Check } from 'lucide-react';
import { PLANOS_VITRINE, type PlanoPublico } from '@/lib/assinaturas';
import { numerosSuporte } from '@/lib/suporte';
import { CONTATO_EMAIL, planosCopy } from './conteudo';
import { CabecalhoSecao } from './LandingComum';

/**
 * Ilha client só do bloco de planos: pinta a vitrine na hora e confirma no
 * servidor (quem cobra é o servidor). O resto da landing é estático.
 */
function CardPlano({
  plano,
  disponivel,
  whatsappHref,
  temWhatsapp,
}: {
  plano: PlanoPublico;
  disponivel: boolean | null;
  whatsappHref: string;
  temWhatsapp: boolean;
}) {
  const destaque = plano.destaque;
  const valor = (plano.valor_centavos / 100).toLocaleString('pt-BR', {
    minimumFractionDigits: plano.valor_centavos % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  });
  const semPagamento = disponivel === false;
  const classeBotao = destaque ? 'land-btn--cream' : 'land-btn--navy';

  return (
    <article
      className={`land-reveal land-cartao-hover relative flex flex-col rounded-[1.8rem] border p-6 md:rounded-[2.2rem] md:p-8 ${
        destaque
          ? 'border-transparent bg-[#1a2f4a] text-[#efe6d6] shadow-[0_26px_60px_rgba(26,47,74,0.25)]'
          : 'border-[rgba(26,47,74,0.18)] bg-transparent text-[#1a2f4a]'
      }`}
    >
      {destaque ? (
        <span className="land-chip absolute right-5 top-5 border-[#efe6d6]/50 px-2 py-1.5 text-[9.5px] text-[#efe6d6]">
          Mais escolhido
        </span>
      ) : null}
      <p className={`land-display text-[12px] tracking-[0.16em] ${destaque ? 'text-[#efe6d6]/55' : 'text-[#1a2f4a]/45'}`}>
        Plano
      </p>
      <h3 className="land-display mt-2 pr-24 text-[clamp(2rem,3.2vw,2.8rem)] leading-none">
        {plano.nome}
      </h3>
      {plano.descricao ? (
        <p className={`mt-3 text-[14px] leading-snug ${destaque ? 'text-[#efe6d6]/75' : 'text-[#1a2f4a]/60'}`}>
          {plano.descricao}
        </p>
      ) : null}
      <div className="mt-6 flex items-end gap-1.5">
        <span className="land-display text-[clamp(2.8rem,4.8vw,4.1rem)] leading-[0.8]">
          R$ {valor}
        </span>
        <span className={`mb-1 text-[13px] ${destaque ? 'text-[#efe6d6]/60' : 'text-[#1a2f4a]/50'}`}>
          /mês
        </span>
      </div>
      <ul
        className={`mt-6 flex-1 space-y-3 border-t pt-5 ${
          destaque ? 'border-[#efe6d6]/15' : 'border-[rgba(26,47,74,0.14)]'
        }`}
      >
        {plano.recursos.map((recurso) => (
          <li key={recurso} className="flex items-start gap-2.5 text-[14px] leading-snug">
            <Check
              className={`mt-0.5 h-4 w-4 shrink-0 ${destaque ? 'text-[#a6c8ff]' : 'text-[#0d4f9a]'}`}
              strokeWidth={2.8}
              aria-hidden
            />
            <span className={destaque ? 'text-[#efe6d6]/90' : 'text-[#1a2f4a]/80'}>{recurso}</span>
          </li>
        ))}
      </ul>
      {semPagamento ? (
        <a
          href={whatsappHref}
          target={temWhatsapp ? '_blank' : undefined}
          rel={temWhatsapp ? 'noopener noreferrer' : undefined}
          className={`land-btn mt-7 w-full ${classeBotao}`}
        >
          Falar com a gente
        </a>
      ) : (
        <Link
          href={`/checkout?plano=${plano.codigo}`}
          prefetch={false}
          className={`land-btn mt-7 w-full ${classeBotao}`}
        >
          Assinar agora
          <ArrowUpRight className="h-4 w-4" strokeWidth={2.4} aria-hidden />
        </Link>
      )}
    </article>
  );
}

export default function LandingPlanos() {
  const [planos, setPlanos] = useState<PlanoPublico[]>(PLANOS_VITRINE);
  const [disponivel, setDisponivel] = useState<boolean | null>(null);
  const contato = numerosSuporte()[0] ?? null;
  const whatsappHref = contato
    ? `https://wa.me/${contato.digitos}?text=${encodeURIComponent('Olá! Quero saber mais sobre o Ortus.')}`
    : `mailto:${CONTATO_EMAIL}`;

  useEffect(() => {
    let cancelado = false;
    fetch('/api/public/assinatura/planos', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { disponivel?: boolean; planos?: PlanoPublico[] } | null) => {
        if (cancelado) return;
        if (d?.planos?.length) setPlanos(d.planos);
        setDisponivel(d ? d.disponivel === true : false);
      })
      .catch(() => {
        if (!cancelado) setDisponivel(false);
      });
    return () => {
      cancelado = true;
    };
  }, []);

  return (
    <section id="planos" className="bg-[#f7f3ec] px-5 py-20 md:px-8 md:py-28">
      <div className="mx-auto max-w-[1200px]">
        <CabecalhoSecao selo={planosCopy.selo} titulo={planosCopy.titulo} texto={planosCopy.texto} />
        <div className="mt-10 grid gap-4 md:mt-14 lg:grid-cols-3 lg:gap-5">
          {planos.map((plano) => (
            <CardPlano
              key={plano.codigo}
              plano={plano}
              disponivel={disponivel}
              whatsappHref={whatsappHref}
              temWhatsapp={Boolean(contato)}
            />
          ))}
        </div>
        <p className="land-reveal mt-6 text-center text-[12.5px] text-[#1a2f4a]/55">
          {planosCopy.rodape}
        </p>
      </div>
    </section>
  );
}
