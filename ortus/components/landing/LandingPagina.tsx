'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  CalendarCheck2,
  Check,
  Layers,
  MessageCircle,
  Minus,
  MonitorSmartphone,
  Plus,
  Stethoscope,
  Users,
  Wallet,
  FileText,
  X,
  type LucideIcon,
} from 'lucide-react';
import { PLANOS_VITRINE, type PlanoPublico } from '@/lib/assinaturas';
import { numerosSuporte } from '@/lib/suporte';
import { CONTATO_EMAIL, agendaExemplo, ctaFinalCopy, diaTipicoCopy, faqCopy, footerCopy, marqueeItens, missaoCopy, planosCopy, problemaCopy, recursosCopy } from './conteudo';
import HeroFormaOrtus from './HeroFormaOrtus';
import LandingHeader from './LandingHeader';

const ICONES_RECURSO: Record<string, LucideIcon> = {
  agenda: CalendarCheck2,
  prontuario: Stethoscope,
  financeiro: Wallet,
  orcamentos: FileText,
  proteses: Layers,
  whatsapp: MessageCircle,
  equipe: Users,
  desktop: MonitorSmartphone,
};

/** Distribuição do mosaico de recursos (2 colunas no tablet, 12 no desktop largo). */
const TAMANHOS_RECURSO: Record<string, string> = {
  agenda: 'md:col-span-2 xl:col-span-7',
  prontuario: 'xl:col-span-5',
  financeiro: 'xl:col-span-5',
  orcamentos: 'xl:col-span-3',
  proteses: 'xl:col-span-4',
  whatsapp: 'xl:col-span-5',
  equipe: 'xl:col-span-4',
  desktop: 'md:col-span-2 xl:col-span-3',
};

function Estrela({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className}>
      <path
        fill="currentColor"
        d="M12 0c.6 5.4 2.7 8.9 12 12-9.3 3.1-11.4 6.6-12 12-.6-5.4-2.7-8.9-12-12C9.3 8.9 11.4 5.4 12 0Z"
      />
    </svg>
  );
}

function CabecalhoSecao({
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

function MiniAgenda() {
  return (
    <div className="relative w-full shrink-0 rounded-[1.25rem] bg-[#efe6d6] p-3.5 text-[#1a2f4a] shadow-[0_22px_46px_rgba(0,0,0,0.3)] md:w-[300px]">
      <div className="flex items-center justify-between">
        <span className="land-display text-[10px] tracking-[0.16em] text-[#1a2f4a]/55">
          Agenda · hoje
        </span>
        <span className="land-display rounded-full bg-[#1a2f4a] px-2 py-1 text-[8.5px] tracking-[0.14em] text-[#efe6d6]">
          Terça, 16
        </span>
      </div>
      <ul className="mt-3 space-y-2">
        {agendaExemplo.map((linha, indice) => {
          const atual = indice === 1;
          return (
            <li
              key={linha.hora}
              className={`flex items-center gap-2.5 rounded-xl px-2.5 py-2 ${
                atual ? 'bg-[#1a2f4a] text-[#efe6d6]' : 'bg-white/70'
              }`}
            >
              <span className="land-display w-[2.65rem] shrink-0 text-[13px] leading-none">
                {linha.hora}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px]">{linha.nome}</span>
                <span className={`block truncate text-[10px] ${atual ? 'text-[#efe6d6]/65' : 'text-[#1a2f4a]/55'}`}>
                  {linha.proc}
                </span>
              </span>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] ${
                  atual ? 'bg-white/15 text-[#dbe9ff]' : 'bg-[#1a2f4a]/10 text-[#1a2f4a]/60'
                }`}
              >
                {linha.estado}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex items-center justify-between text-[10px] text-[#1a2f4a]/55">
        <span>3 consultas · 1 encaixe</span>
        <span className="land-display tracking-[0.1em] text-[#0d4f9a]">+ Novo</span>
      </div>
    </div>
  );
}

function CardRecurso({
  numero,
  chave,
  titulo,
  texto,
  tags,
}: {
  numero: string;
  chave: string;
  titulo: string;
  texto: string;
  tags: readonly string[];
}) {
  const destaque = chave === 'agenda';
  const Icone = ICONES_RECURSO[chave] ?? CalendarCheck2;

  return (
    <article
      className={`land-reveal land-cartao-hover relative flex flex-col overflow-hidden rounded-[1.6rem] border p-6 md:rounded-[2rem] md:p-8 ${
        TAMANHOS_RECURSO[chave] ?? 'md:col-span-4'
      } ${
        destaque
          ? 'border-transparent bg-[#1a2f4a] text-[#efe6d6]'
          : 'border-[rgba(26,47,74,0.14)] bg-[#efe6d6]/55 text-[#1a2f4a]'
      }`}
    >
      {destaque ? (
        <div className="flex flex-col gap-6 md:flex-row md:items-center">
          <div className="md:flex-1">
            <CabecalhoCard numero={numero} Icone={Icone} destaque titulo={titulo} texto={texto} tags={tags} />
          </div>
          <MiniAgenda />
        </div>
      ) : (
        <CabecalhoCard
          numero={numero}
          Icone={Icone}
          titulo={titulo}
          texto={texto}
          tags={tags}
          extra={chave === 'financeiro' ? <MiniCaixa /> : undefined}
        />
      )}
    </article>
  );
}

function MiniCaixa() {
  const barras = [42, 58, 47, 74, 63, 88, 54];
  const dias = ['S', 'T', 'Q', 'Q', 'S', 'S', 'D'];
  return (
    <div className="mt-5 rounded-2xl border border-[rgba(26,47,74,0.12)] bg-[#f7f3ec]/85 p-3">
      <div className="flex items-center justify-between">
        <span className="land-display text-[9.5px] tracking-[0.16em] text-[#1a2f4a]/50">
          Entradas · semana
        </span>
        <span className="flex items-center gap-1 text-[10px] text-[#0d4f9a]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#2563eb]" aria-hidden /> Pronto
        </span>
      </div>
      <div className="mt-2 flex h-[54px] items-end gap-1.5" aria-hidden>
        {barras.map((altura, indice) => (
          <span key={indice} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
            <span
              className={`w-full rounded-t-[4px] ${indice === 5 ? 'bg-[#2563eb]' : 'bg-[#0d4f9a]/30'}`}
              style={{ height: `${altura}%` }}
            />
          </span>
        ))}
      </div>
      <div className="mt-1 flex gap-1.5" aria-hidden>
        {dias.map((dia, indice) => (
          <span key={indice} className="flex-1 text-center text-[8px] text-[#1a2f4a]/40">
            {dia}
          </span>
        ))}
      </div>
    </div>
  );
}

function CabecalhoCard({
  numero,
  Icone,
  titulo,
  texto,
  tags,
  destaque = false,
  extra,
}: {
  numero: string;
  Icone: LucideIcon;
  titulo: string;
  texto: string;
  tags: readonly string[];
  destaque?: boolean;
  extra?: ReactNode;
}) {
  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <span
          className={`land-display text-[13px] tracking-[0.14em] ${
            destaque ? 'text-[#efe6d6]/45' : 'text-[#1a2f4a]/40'
          }`}
        >
          {numero}
        </span>
        <span
          className={`flex h-9 w-9 items-center justify-center rounded-full border ${
            destaque
              ? 'border-[#efe6d6]/25 text-[#efe6d6]'
              : 'border-[rgba(26,47,74,0.2)] text-[#1a2f4a]'
          }`}
        >
          <Icone className="h-4 w-4" strokeWidth={2} aria-hidden />
        </span>
      </div>
      <h3 className="land-display mt-5 text-[clamp(1.5rem,2.3vw,2.1rem)] leading-[0.95]">{titulo}</h3>
      <p
        className={`mt-3 text-[14.5px] leading-relaxed md:text-[15.5px] ${
          destaque ? 'text-[#efe6d6]/75' : 'text-[#1a2f4a]/65'
        }`}
      >
        {texto}
      </p>
      {extra}
      <ul className="mt-auto flex flex-wrap gap-1.5 pt-5">
        {tags.map((tag) => (
          <li
            key={tag}
            className={`rounded-full border px-2.5 py-1 text-[11px] ${
              destaque
                ? 'border-[#efe6d6]/20 text-[#efe6d6]/80'
                : 'border-[rgba(26,47,74,0.16)] text-[#1a2f4a]/70'
            }`}
          >
            {tag}
          </li>
        ))}
      </ul>
    </>
  );
}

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
        <Link href={`/checkout?plano=${plano.codigo}`} className={`land-btn mt-7 w-full ${classeBotao}`}>
          Assinar agora
          <ArrowUpRight className="h-4 w-4" strokeWidth={2.4} aria-hidden />
        </Link>
      )}
    </article>
  );
}

function ItemRodape({ href, children }: { href: string; children: ReactNode }) {
  const classe = 'text-[13.5px] text-[#efe6d6]/70 transition-colors hover:text-[#efe6d6]';
  if (href.startsWith('#') || href.startsWith('mailto:')) {
    return (
      <a href={href} className={classe}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={classe}>
      {children}
    </Link>
  );
}

export default function LandingPagina() {
  const [faqAberto, setFaqAberto] = useState<number | null>(0);
  const [planos, setPlanos] = useState<PlanoPublico[]>(PLANOS_VITRINE);
  const [disponivel, setDisponivel] = useState<boolean | null>(null);
  const contato = numerosSuporte()[0] ?? null;
  const whatsappHref = contato
    ? `https://wa.me/${contato.digitos}?text=${encodeURIComponent('Olá! Quero saber mais sobre o Ortus.')}`
    : `mailto:${CONTATO_EMAIL}`;

  useEffect(() => {
    document.documentElement.classList.add('landing-scroll');
    return () => document.documentElement.classList.remove('landing-scroll');
  }, []);

  // A vitrine pinta na hora e confirma no servidor, que é quem cobra.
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

  // Seções e cartões aparecem suavemente ao rolar (respeita quem pediu menos movimento).
  useEffect(() => {
    const elementos = Array.from(document.querySelectorAll<HTMLElement>('.land-reveal'));
    const semMovimento = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (semMovimento || !('IntersectionObserver' in window)) {
      elementos.forEach((el) => el.classList.add('is-in'));
      return;
    }
    const observador = new IntersectionObserver(
      (entradas) => {
        entradas.forEach((entrada) => {
          if (entrada.isIntersecting) {
            entrada.target.classList.add('is-in');
            observador.unobserve(entrada.target);
          }
        });
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.06 },
    );
    elementos.forEach((el) => observador.observe(el));
    return () => observador.disconnect();
  }, []);

  return (
    <div className="land min-h-full">
      <LandingHeader />

      <HeroFormaOrtus />

      {/* letreiro correndo */}
      <div className="bg-[#1a2f4a] py-4 text-[#efe6d6] md:py-5" aria-hidden>
        <div className="land-marquee">
          <div className="land-marquee__track">
            {[0, 1].map((copia) => (
              <div key={copia} className="land-marquee__grupo">
                {marqueeItens.map((item) => (
                  <span
                    key={`${copia}-${item}`}
                    className="land-display flex items-center gap-8 whitespace-nowrap text-[clamp(1.3rem,2.6vw,2.2rem)] leading-none"
                  >
                    {item}
                    <Estrela className="h-[0.55em] w-[0.55em] text-[#a6c8ff]" />
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* o problema */}
      <section id="problema" className="px-5 py-20 md:px-8 md:py-28">
        <div className="mx-auto max-w-[1200px]">
          <CabecalhoSecao
            selo={problemaCopy.selo}
            titulo={problemaCopy.titulo}
            texto={problemaCopy.texto}
          />
          <div className="mt-10 grid gap-4 md:mt-14 md:grid-cols-2 md:gap-6">
            <article className="land-reveal rounded-[1.8rem] border border-[rgba(26,47,74,0.14)] bg-[#f7f3ec]/70 p-6 md:rotate-[-1deg] md:rounded-[2.2rem] md:p-9">
              <h3 className="land-display text-[1.05rem] tracking-[0.1em] text-[#1a2f4a]/45">
                {problemaCopy.antes.titulo}
              </h3>
              <ul className="mt-5 space-y-4">
                {problemaCopy.antes.itens.map((item) => (
                  <li key={item} className="flex gap-3 text-[15px] leading-relaxed text-[#1a2f4a]/65 md:text-[17px]">
                    <X className="mt-1 h-4 w-4 shrink-0 text-[#1a2f4a]/35" strokeWidth={2.4} aria-hidden />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </article>
            <article className="land-reveal rounded-[1.8rem] bg-[#1a2f4a] p-6 text-[#efe6d6] md:rotate-[1deg] md:rounded-[2.2rem] md:p-9">
              <h3 className="land-display text-[1.05rem] tracking-[0.1em] text-[#efe6d6]/55">
                {problemaCopy.depois.titulo}
              </h3>
              <ul className="mt-5 space-y-4">
                {problemaCopy.depois.itens.map((item) => (
                  <li key={item} className="flex gap-3 text-[15px] leading-relaxed text-[#efe6d6]/90 md:text-[17px]">
                    <Check className="mt-1 h-4 w-4 shrink-0 text-[#a6c8ff]" strokeWidth={2.8} aria-hidden />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </article>
          </div>
        </div>
      </section>

      {/* recursos */}
      <section id="recursos" className="bg-[#f7f3ec] px-5 py-20 md:px-8 md:py-28">
        <div className="mx-auto max-w-[1200px]">
          <CabecalhoSecao
            selo={recursosCopy.selo}
            titulo={recursosCopy.titulo}
            texto={recursosCopy.texto}
          />
          <div className="mt-10 grid grid-cols-1 gap-4 md:mt-14 md:grid-cols-2 xl:grid-cols-12 xl:gap-5">
            {recursosCopy.itens.map((item) => (
              <CardRecurso
                key={item.chave}
                numero={item.numero}
                chave={item.chave}
                titulo={item.titulo}
                texto={item.texto}
                tags={item.tags}
              />
            ))}
          </div>
        </div>
      </section>

      {/* missão */}
      <section className="land-missao relative overflow-hidden bg-[#0d4f9a] px-5 py-20 text-center text-[#efe6d6] md:px-8 md:py-28">
        <Estrela className="absolute left-[6%] top-[18%] h-10 w-10 text-[#efe6d6]/20 md:h-16 md:w-16" />
        <Estrela className="absolute bottom-[16%] right-[8%] h-8 w-8 text-[#efe6d6]/20 md:h-12 md:w-12" />
        <div className="land-reveal mx-auto max-w-[1100px]">
          <span className="land-chip border-[#efe6d6]/60 text-[#efe6d6]/90">{missaoCopy.selo}</span>
          <h2 className="land-display mt-6 text-[clamp(2.5rem,7.4vw,6.6rem)] leading-[0.86] text-balance">
            {missaoCopy.titulo.split(' ').map((palavra, indice) => (
              <span
                key={`${palavra}-${indice}`}
                className="land-palavra"
                style={{ '--i': indice } as CSSProperties}
              >
                {palavra}{' '}
              </span>
            ))}
          </h2>
          <p className="mx-auto mt-6 max-w-[560px] text-[15px] leading-relaxed text-[#efe6d6]/80 md:text-[18px]">
            {missaoCopy.texto}
          </p>
          <a href={missaoCopy.botao.href} className="land-btn land-btn--cream mt-8">
            {missaoCopy.botao.rotulo}
            <ArrowRight className="h-4 w-4" strokeWidth={2.4} aria-hidden />
          </a>
        </div>
      </section>

      {/* um dia típico */}
      <section id="como-funciona" className="relative overflow-hidden px-5 py-20 md:px-8 md:py-28">
        <div className="mx-auto max-w-[1200px]">
          <CabecalhoSecao
            selo={diaTipicoCopy.selo}
            titulo={diaTipicoCopy.titulo}
            texto={diaTipicoCopy.texto}
          />
        </div>

        <div className="land-reveal relative mx-auto mt-10 w-full max-w-[1320px] md:mt-14">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.85fr)] lg:items-start lg:gap-10">
            {/* a cena fica presa enquanto os passos do dia passam ao lado */}
            <div className="land-cena-moldura lg:sticky lg:top-[104px]">
              <div className="land-cena relative aspect-[16/10] w-full overflow-hidden rounded-[1.6rem] border border-[rgba(26,47,74,0.1)] md:rounded-[2.4rem]">
                <img
                  src="/landing/hero/parque.webp"
                  srcSet="/landing/hero/parque-800.webp 800w, /landing/hero/parque.webp 1600w"
                  sizes="(min-width: 1024px) 800px, 100vw"
                  width={1600}
                  height={1000}
                  loading="lazy"
                  decoding="async"
                  alt=""
                  aria-hidden
                  className="absolute inset-0 h-full w-full object-cover"
                />
                <img
                  src="/landing/hero/notebook.webp"
                  srcSet="/landing/hero/notebook-800.webp 800w, /landing/hero/notebook.webp 1600w"
                  sizes="(min-width: 1024px) 800px, 100vw"
                  width={1600}
                  height={1000}
                  loading="lazy"
                  decoding="async"
                  alt="Notebook aberto sobre uma mesa de madeira com o painel do Ortus na tela"
                  className="absolute inset-0 h-full w-full object-cover"
                />
                <span className="land-display absolute left-4 top-4 rounded-full bg-[#f7f3ec]/90 px-3 py-1.5 text-[10px] tracking-[0.14em] text-[#1a2f4a] backdrop-blur-sm md:left-5 md:top-5">
                  Um dia no Ortus
                </span>
              </div>
            </div>

            <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 lg:gap-5">
              {diaTipicoCopy.passos.map((passo, indice) => (
                <li
                  key={passo.hora}
                  className="land-passo flex items-start gap-4 rounded-[1.4rem] border border-[rgba(26,47,74,0.12)] bg-[#f7f3ec] p-5 md:p-6 lg:min-h-[158px] lg:items-center lg:p-7"
                >
                  <span className="land-display shrink-0 text-[1.45rem] leading-none text-[#0d4f9a] md:text-[1.7rem]">
                    {passo.hora}
                  </span>
                  <div className="min-w-0">
                    <p className="land-display text-[15px] leading-[1.05] text-[#1a2f4a] md:text-[17px]">
                      {passo.titulo}
                    </p>
                    <p className="mt-1.5 text-[13px] leading-snug text-[#1a2f4a]/65 md:text-[14px]">
                      {passo.texto}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      {/* planos */}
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

      {/* dúvidas */}
      <section id="duvidas" className="px-5 py-20 md:px-8 md:py-28">
        <div className="mx-auto max-w-[1000px]">
          <CabecalhoSecao selo={faqCopy.selo} titulo={faqCopy.titulo} texto={faqCopy.texto} />
          <div className="mt-10 space-y-2.5 md:mt-14">
            {faqCopy.itens.map((item, indice) => {
              const aberto = faqAberto === indice;
              return (
                <div
                  key={item.pergunta}
                  className={`land-reveal overflow-hidden rounded-[1.2rem] border transition-colors ${
                    aberto
                      ? 'border-[#1a2f4a]/35 bg-[#f7f3ec]'
                      : 'border-[rgba(26,47,74,0.14)] bg-[#f7f3ec]/50'
                  }`}
                >
                  <button
                    type="button"
                    aria-expanded={aberto}
                    aria-controls={`faq-${indice}`}
                    onClick={() => setFaqAberto(aberto ? null : indice)}
                    className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left md:px-6 md:py-5"
                  >
                    <span className="land-display text-[15px] leading-[1.1] text-[#1a2f4a] md:text-[19px]">
                      {item.pergunta}
                    </span>
                    <span
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors ${
                        aberto
                          ? 'border-[#1a2f4a] bg-[#1a2f4a] text-[#efe6d6]'
                          : 'border-[rgba(26,47,74,0.22)] text-[#1a2f4a]'
                      }`}
                    >
                      {aberto ? (
                        <Minus className="h-4 w-4" strokeWidth={2.4} aria-hidden />
                      ) : (
                        <Plus className="h-4 w-4" strokeWidth={2.4} aria-hidden />
                      )}
                    </span>
                  </button>
                  {aberto ? (
                    <p
                      id={`faq-${indice}`}
                      className="px-5 pb-5 text-[14px] leading-relaxed text-[#1a2f4a]/70 md:px-6 md:pb-6 md:text-[15.5px]"
                    >
                      {item.resposta}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* chamada final + rodapé */}
      <div className="bg-[#1a2f4a] px-5 pt-20 text-[#efe6d6] md:px-8 md:pt-28">
        <section id="contato" className="land-cta land-reveal relative mx-auto max-w-[1000px] text-center">
          <Estrela className="absolute -left-2 top-0 hidden h-8 w-8 text-[#a6c8ff]/50 md:block" />
          <span className="land-chip border-[#efe6d6]/45 text-[#efe6d6]/85">{ctaFinalCopy.selo}</span>
          <h2 className="land-display mt-5 text-[clamp(2.3rem,6.4vw,5.6rem)] leading-[0.86] text-balance">
            {ctaFinalCopy.titulo.split(' ').map((palavra, indice) => (
              <span
                key={`${palavra}-${indice}`}
                className="land-palavra"
                style={{ '--i': indice } as CSSProperties}
              >
                {palavra}{' '}
              </span>
            ))}
          </h2>
          <p className="mx-auto mt-5 max-w-[560px] text-[15px] leading-relaxed text-[#efe6d6]/75 md:text-[17px]">
            {ctaFinalCopy.texto}
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-2.5 sm:flex-row">
            <Link href={ctaFinalCopy.primario.href} className="land-btn land-btn--cream w-full sm:w-auto">
              {ctaFinalCopy.primario.rotulo}
              <ArrowRight className="h-4 w-4" strokeWidth={2.4} aria-hidden />
            </Link>
            <a
              href={whatsappHref}
              target={contato ? '_blank' : undefined}
              rel={contato ? 'noopener noreferrer' : undefined}
              className="land-btn land-btn--ghost-cream w-full sm:w-auto"
            >
              {ctaFinalCopy.secundario.rotulo}
            </a>
          </div>
        </section>

        <footer className="mx-auto mt-20 max-w-[1240px] md:mt-28">
          <div className="grid gap-8 border-t border-[#efe6d6]/15 pt-10 md:grid-cols-[1.4fr_repeat(4,minmax(0,1fr))] md:gap-6">
            <div>
              <span className="land-logo land-logo--header text-[#efe6d6]" />
              <p className="mt-4 max-w-[300px] text-[13.5px] leading-relaxed text-[#efe6d6]/60">
                {footerCopy.texto}
              </p>
            </div>
            {footerCopy.colunas.map((coluna) => (
              <div key={coluna.titulo}>
                <p className="land-display text-[11px] tracking-[0.16em] text-[#efe6d6]/45">
                  {coluna.titulo}
                </p>
                <ul className="mt-3 space-y-2">
                  {coluna.itens.map((item) => (
                    <li key={item.rotulo}>
                      <ItemRodape href={item.href}>{item.rotulo}</ItemRodape>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          <div className="mt-12 text-[#efe6d6]/90 md:mt-16" aria-hidden>
            <span className="land-wordmark-gigante" />
          </div>

          <div className="mt-4 flex flex-col gap-2 border-t border-[#efe6d6]/15 py-6 text-[12.5px] text-[#efe6d6]/55 sm:flex-row sm:items-center sm:justify-between">
            <p>{footerCopy.copia}</p>
            <p>{footerCopy.assinatura}</p>
          </div>
        </footer>
      </div>
    </div>
  );
}
