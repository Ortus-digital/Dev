import type { CSSProperties, ReactNode } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  CalendarCheck2,
  FileText,
  Layers,
  MessageCircle,
  MonitorSmartphone,
  Stethoscope,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react';
import { numerosSuporte } from '@/lib/suporte';
import {
  CONTATO_EMAIL,
  agendaExemplo,
  ctaFinalCopy,
  diaTipicoCopy,
  footerCopy,
  marqueeItens,
  missaoCopy,
  problemaCopy,
  recursosCopy,
} from './conteudo';
import {
  CabecalhoSecao,
  CheckAnimado,
  Estrela,
  ItemRodape,
  PalavrasQueAcendem,
  Rabisco,
} from './LandingComum';
import HeroFormaOrtus from './HeroFormaOrtus';
import LandingFaq from './LandingFaq';
import LandingHeader from './LandingHeader';
import LandingPlanos from './LandingPlanos';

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

/** Mini gráfico do financeiro: barras + linha que se desenha no rolo (SVG). */
function MiniCaixa() {
  const barras = [18, 25, 21, 31, 27, 38, 24];
  const dias = ['S', 'T', 'Q', 'Q', 'S', 'S', 'D'];
  const linha = barras
    .map((altura, indice) => `${indice === 0 ? 'M' : 'L'}${19 + indice * 36} ${64 - altura - 6}`)
    .join(' ');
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
      <svg viewBox="0 0 260 72" className="mt-2 w-full" role="img" aria-label="Exemplo de entradas da semana">
        <line x1="4" y1="65" x2="256" y2="65" stroke="rgba(26,47,74,0.14)" strokeWidth="1.5" strokeDasharray="2 4" />
        {barras.map((altura, indice) => (
          <rect
            key={indice}
            x={8 + indice * 36}
            y={64 - altura}
            width="22"
            height={altura}
            rx="5"
            fill={indice === 5 ? '#2563eb' : 'rgba(13,79,154,0.24)'}
          />
        ))}
        <path className="land-caixa-linha" pathLength={1} d={linha} />
        {dias.map((dia, indice) => (
          <text
            key={indice}
            x={19 + indice * 36}
            y="70"
            textAnchor="middle"
            fontSize="7"
            fill="rgba(26,47,74,0.45)"
          >
            {dia}
          </text>
        ))}
      </svg>
    </div>
  );
}

/** Mini odontograma (SVG): 8 dentes em arco que acendem em sequência no rolo. */
function MiniOdontograma() {
  const DENTE =
    'M12 3.2 C9.4 3.2 7.2 4.8 7.2 7.9 C7.2 10.3 8.3 12.2 8.9 14.4 C9.5 16.5 9.8 20.4 10.6 20.4 C11.5 20.4 11.4 17.5 12 15.6 C12.6 17.5 12.5 20.4 13.4 20.4 C14.2 20.4 14.5 16.5 15.1 14.4 C15.7 12.2 16.8 10.3 16.8 7.9 C16.8 4.8 14.6 3.2 12 3.2 Z';
  const dentes = [
    { x: 30, y: 30, r: -14 },
    { x: 60, y: 23, r: -10 },
    { x: 90, y: 18, r: -6 },
    { x: 120, y: 16, r: -2 },
    { x: 150, y: 16, r: 2 },
    { x: 180, y: 18, r: 6 },
    { x: 210, y: 23, r: 10 },
    { x: 240, y: 30, r: 14 },
  ];
  return (
    <div className="mt-5 rounded-2xl border border-[rgba(26,47,74,0.12)] bg-[#f7f3ec]/85 p-3">
      <div className="flex items-center justify-between">
        <span className="land-display text-[9.5px] tracking-[0.16em] text-[#1a2f4a]/50">
          Odontograma
        </span>
        <span className="flex items-center gap-1 text-[10px] text-[#0d4f9a]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#2563eb]" aria-hidden /> Prontuário
        </span>
      </div>
      <svg viewBox="0 0 270 56" className="mt-1 w-full" role="img" aria-label="Exemplo de odontograma com dentes marcados">
        {dentes.map((d, indice) => (
          <g key={indice} transform={`translate(${d.x} ${d.y}) rotate(${d.r}) translate(-12 -12)`}>
            <path className="land-dente" d={DENTE} />
            <path
              className="land-dente-brilho"
              d={DENTE}
              style={{ '--i': indice } as CSSProperties}
            />
          </g>
        ))}
      </svg>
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
  const extra =
    chave === 'financeiro' ? (
      <MiniCaixa />
    ) : chave === 'prontuario' ? (
      <MiniOdontograma />
    ) : undefined;

  return (
    <article
      className={`land-reveal land-cartao-hover relative flex flex-col overflow-clip rounded-[1.6rem] border p-6 md:rounded-[2rem] md:p-8 ${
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
          extra={extra}
        />
      )}
    </article>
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

export default function LandingPagina() {
  const contato = numerosSuporte()[0] ?? null;
  const whatsappHref = contato
    ? `https://wa.me/${contato.digitos}?text=${encodeURIComponent('Olá! Quero saber mais sobre o Ortus.')}`
    : `mailto:${CONTATO_EMAIL}`;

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
                {problemaCopy.depois.itens.map((item, indice) => (
                  <li key={item} className="flex gap-3 text-[15px] leading-relaxed text-[#efe6d6]/90 md:text-[17px]">
                    <CheckAnimado indice={indice} />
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
      <section className="land-missao relative overflow-clip bg-[#0d4f9a] px-5 py-20 text-center text-[#efe6d6] md:px-8 md:py-28">
        <Estrela className="absolute left-[6%] top-[18%] h-10 w-10 text-[#efe6d6]/20 md:h-16 md:w-16" />
        <Estrela className="absolute bottom-[16%] right-[8%] h-8 w-8 text-[#efe6d6]/20 md:h-12 md:w-12" />
        <div className="land-reveal mx-auto max-w-[1100px]">
          <span className="land-chip border-[#efe6d6]/60 text-[#efe6d6]/90">{missaoCopy.selo}</span>
          <h2 className="land-display mt-6 text-[clamp(2.5rem,7.4vw,6.6rem)] leading-[0.86] text-balance">
            <PalavrasQueAcendem texto={missaoCopy.titulo} />
          </h2>
          <Rabisco />
          <p className="mx-auto mt-5 max-w-[560px] text-[15px] leading-relaxed text-[#efe6d6]/80 md:text-[18px]">
            {missaoCopy.texto}
          </p>
          <a href={missaoCopy.botao.href} className="land-btn land-btn--cream mt-8">
            {missaoCopy.botao.rotulo}
            <ArrowRight className="h-4 w-4" strokeWidth={2.4} aria-hidden />
          </a>
        </div>
      </section>

      {/* um dia típico */}
      <section id="como-funciona" className="relative overflow-clip px-5 py-20 md:px-8 md:py-28">
        <div className="mx-auto max-w-[1200px]">
          <CabecalhoSecao
            selo={diaTipicoCopy.selo}
            titulo={diaTipicoCopy.titulo}
            texto={diaTipicoCopy.texto}
          />
        </div>

        <div className="land-reveal relative mx-auto mt-10 w-full max-w-[1320px] md:mt-14">
          <div className="land-dia-grid grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.85fr)] lg:items-start lg:gap-10">
            {/* a cena fica presa enquanto os passos do dia passam ao lado */}
            <div className="land-cena-moldura lg:sticky lg:top-[104px]">
              <div className="land-cena relative aspect-[16/10] w-full overflow-clip rounded-[1.6rem] border border-[rgba(26,47,74,0.1)] md:rounded-[2.4rem]">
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
                <span className="land-display absolute left-4 top-4 rounded-full bg-[#f7f3ec] px-3 py-1.5 text-[10px] tracking-[0.14em] text-[#1a2f4a] md:left-5 md:top-5">
                  Um dia no Ortus
                </span>
              </div>

              {/* trilha do dia: acende junto com os passos ao lado */}
              <div className="land-trilha hidden lg:block" aria-hidden>
                <div className="land-trilha-cabeca">
                  <span className="land-display">O dia correndo</span>
                  <span>08:45 → 18:00</span>
                </div>
                <div className="land-trilha-pista">
                  <svg className="land-trilha-svg" viewBox="0 0 100 2" preserveAspectRatio="none">
                    <line x1="0" y1="1" x2="100" y2="1" className="land-trilha-base" vectorEffect="non-scaling-stroke" />
                    <line
                      x1="0"
                      y1="1"
                      x2="100"
                      y2="1"
                      pathLength={1}
                      className="land-trilha-cheia"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                  <ol className="land-trilha-pontos">
                    {diaTipicoCopy.passos.map((passo, indice) => (
                      <li key={passo.hora} className="land-trilha-ponto" style={{ '--i': indice } as CSSProperties}>
                        <span className="land-trilha-bola" />
                        <span className="land-trilha-hora">{passo.hora}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            </div>

            <ol className="land-passos-ol grid gap-3 sm:grid-cols-2 lg:grid-cols-1 lg:gap-5">
              {diaTipicoCopy.passos.map((passo) => (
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

      {/* planos (ilha client: preços vêm do servidor) */}
      <LandingPlanos />

      {/* dúvidas (ilha client: accordion) */}
      <LandingFaq />

      {/* chamada final + rodapé */}
      <div className="bg-[#1a2f4a] px-5 pt-20 text-[#efe6d6] md:px-8 md:pt-28">
        <section id="contato" className="land-cta land-reveal relative mx-auto max-w-[1000px] text-center">
          <Estrela className="absolute -left-2 top-0 hidden h-8 w-8 text-[#a6c8ff]/50 md:block" />
          <span className="land-chip border-[#efe6d6]/45 text-[#efe6d6]/85">{ctaFinalCopy.selo}</span>
          <h2 className="land-display mt-5 text-[clamp(2.3rem,6.4vw,5.6rem)] leading-[0.86] text-balance">
            <PalavrasQueAcendem texto={ctaFinalCopy.titulo} />
          </h2>
          <Rabisco />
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
