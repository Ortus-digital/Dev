'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUp } from 'lucide-react';
import HeroFormaOrtus from './HeroFormaOrtus';
import LandingNav from './LandingNav';
import PlaceholderMidia from './PlaceholderMidia';
import SeloSecao from './SeloSecao';
import TituloSecao from './TituloSecao';
import { landingConteudo, landingMenuRodape } from './conteudo';

export default function LandingPagina() {
  const [faqAberto, setFaqAberto] = useState<number | null>(0);
  const [email, setEmail] = useState('');
  const [aviso, setAviso] = useState<string | null>(null);
  const c = landingConteudo;

  useEffect(() => {
    document.documentElement.classList.add('landing-scroll');
    return () => document.documentElement.classList.remove('landing-scroll');
  }, []);

  function enviarContato(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.trim()) {
      setAviso('Informe o e-mail.');
      return;
    }
    setAviso('Recebemos o e-mail. Esta área ainda não envia mensagens.');
    setEmail('');
  }

  return (
    <div className="min-h-dvh bg-white pb-28 font-poppins text-neutral-900">
      <HeroFormaOrtus />

      <section aria-label={c.marcas.rotulo} className="border-y border-neutral-100 py-8 md:py-10">
        <p className="mb-4 text-center text-[10px] font-medium uppercase tracking-[0.18em] text-neutral-400 md:text-[11px]">
          {c.marcas.rotulo}
        </p>
        <div className="ortus-marquee w-full overflow-hidden">
          <div className="ortus-marquee-track">
            {[0, 1].map((copia) => (
              <ul key={copia} className="ortus-marquee-group" aria-hidden={copia === 1}>
                {c.marcas.itens.map((marca, indice) => (
                  <li key={`${copia}-${indice}`} className="flex shrink-0 items-center gap-2 px-5 text-lg text-neutral-400 md:px-8 md:text-xl">
                    <span aria-hidden>✳</span>
                    {marca}
                  </li>
                ))}
              </ul>
            ))}
          </div>
        </div>
      </section>

      <section id="trabalhos" className="px-4 py-16 md:px-8 md:py-24">
        <SeloSecao>{c.trabalhos.selo}</SeloSecao>
        <TituloSecao titulo={c.trabalhos.titulo} forte={c.trabalhos.tituloForte} texto={c.trabalhos.texto} />
        <div className="mx-auto mt-10 grid max-w-6xl grid-cols-1 gap-6 md:mt-14 md:grid-cols-2 md:gap-8">
          {c.trabalhos.itens.map((item, indice) => (
            <article key={`trabalho-${indice}`} className="min-w-0">
              <div className="relative aspect-[4/3] overflow-hidden rounded-[1.6rem] md:rounded-[2rem]">
                <PlaceholderMidia src={item.imagem} alt={item.titulo} />
                <span className="absolute left-3 top-3 rounded-full bg-white/90 px-2.5 py-1 text-[11px] font-medium text-neutral-700 md:left-4 md:top-4">
                  {item.categoria}
                </span>
              </div>
              <div className="mt-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-base font-medium text-neutral-900 md:text-lg">{item.titulo}</h3>
                  <p className="text-sm text-neutral-500">{item.cliente}</p>
                </div>
                <span className="shrink-0 text-sm text-neutral-400">{item.ano}</span>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section id="sobre" className="px-4 py-16 md:px-8 md:py-24">
        <div className="mx-auto grid max-w-6xl items-center gap-8 md:grid-cols-2 md:gap-12">
          <div className="aspect-[4/5] overflow-hidden rounded-[1.8rem] md:rounded-[2.2rem]">
            <PlaceholderMidia src={c.sobre.foto} alt={c.sobre.titulo} rotulo="Foto" />
          </div>
          <div>
            <div className="mb-4 flex items-center gap-2">
              <span className="text-neutral-400" aria-hidden>
                ✳
              </span>
              <span className="rounded-full border border-neutral-200 px-3 py-1 text-[10px] font-medium uppercase tracking-[0.16em] text-neutral-500">
                {c.sobre.selo}
              </span>
            </div>
            <h2 className="text-[1.75rem] font-medium leading-tight tracking-tight md:text-5xl">
              {c.sobre.titulo} <span className="font-semibold">{c.sobre.tituloForte}</span>
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-neutral-500 md:text-base">{c.sobre.texto}</p>
            <p className="mt-6 text-xs font-medium uppercase tracking-[0.16em] text-neutral-400">{c.sobre.ferramentasRotulo}</p>
            <ul className="mt-3 flex flex-wrap gap-2">
              {c.sobre.ferramentas.map((item, indice) => (
                <li key={`ferramenta-${indice}`} className="rounded-full border border-neutral-200 px-3 py-1.5 text-sm text-neutral-700">
                  {item}
                </li>
              ))}
            </ul>
            <p className="mt-6 text-xs font-medium uppercase tracking-[0.16em] text-neutral-400">{c.sobre.reconhecimentoRotulo}</p>
            <ul className="mt-3 space-y-2">
              {c.sobre.reconhecimentos.map((item, indice) => (
                <li key={`reconhecimento-${indice}`} className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-neutral-800">{item.titulo}</span>
                  <span className="text-neutral-400">{item.ano}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section id="servicos" className="px-4 py-16 md:px-8 md:py-24">
        <div className="mx-auto grid max-w-6xl gap-8 md:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] md:gap-12">
          <div className="md:sticky md:top-10 md:self-start">
            <div className="mb-4 flex items-center gap-2">
              <span className="text-neutral-400" aria-hidden>
                ✳
              </span>
              <span className="rounded-full border border-neutral-200 px-3 py-1 text-[10px] font-medium uppercase tracking-[0.16em] text-neutral-500">
                {c.servicos.selo}
              </span>
            </div>
            <h2 className="text-[1.75rem] font-medium leading-tight tracking-tight md:text-5xl">
              {c.servicos.titulo} <span className="font-semibold">{c.servicos.tituloForte}</span>
            </h2>
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-neutral-500 md:text-base">{c.servicos.texto}</p>
            <p className="mt-6 text-sm italic text-neutral-400">{c.servicos.dica}</p>
          </div>
          <div className="space-y-5 md:space-y-8">
            {c.servicos.itens.map((item, indice) => (
              <article
                key={`servico-${indice}`}
                className="rounded-[1.6rem] border border-neutral-200 bg-white p-3 shadow-[0_10px_30px_rgba(23,23,23,0.04)] md:sticky md:rounded-[2rem] md:p-4"
                style={{ top: `${5.5 + indice * 0.75}rem` }}
              >
                <div className="aspect-[16/10] overflow-hidden rounded-[1.2rem] md:rounded-[1.5rem]">
                  <PlaceholderMidia src={item.imagem} alt={item.titulo} />
                </div>
                <div className="px-1 pb-2 pt-4 md:px-2">
                  <h3 className="text-xl font-medium md:text-2xl">
                    <span className="font-semibold">{item.curto}</span> {item.titulo}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-neutral-500">{item.texto}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="diferenciais" className="px-4 py-16 md:px-8 md:py-24">
        <SeloSecao>{c.diferenciais.selo}</SeloSecao>
        <TituloSecao titulo={c.diferenciais.titulo} forte={c.diferenciais.tituloForte} texto={c.diferenciais.texto} />
        <div className="mx-auto mt-10 grid max-w-6xl grid-cols-1 gap-3 md:mt-14 md:grid-cols-3 md:gap-4">
          {c.diferenciais.itens.map((item, indice) => (
            <article
              key={`${item.valor}-${indice}`}
              className={`relative overflow-hidden rounded-[1.5rem] bg-neutral-100 p-5 md:rounded-[1.8rem] ${
                indice === 0 || indice === 4 ? 'min-h-[180px] md:min-h-[240px]' : 'min-h-[140px] md:min-h-[180px]'
              }`}
            >
              {item.imagem ? (
                <PlaceholderMidia src={item.imagem} alt={item.texto} className="absolute inset-0" />
              ) : null}
              <div className="relative">
                <p className="text-3xl font-semibold tracking-tight md:text-4xl">{item.valor}</p>
                {item.rotulo ? <p className="mt-1 text-sm text-neutral-500">{item.rotulo}</p> : null}
                <p className="mt-6 text-lg font-medium text-neutral-900">{item.texto}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section id="depoimentos" className="px-4 py-16 md:px-8 md:py-24">
        <SeloSecao>{c.depoimentos.selo}</SeloSecao>
        <TituloSecao titulo={c.depoimentos.titulo} forte={c.depoimentos.tituloForte} texto={c.depoimentos.texto} />
        <div className="mx-auto mt-10 grid max-w-6xl gap-4 md:mt-14 md:grid-cols-[1.35fr_1fr]">
          <article className="flex min-h-[280px] flex-col justify-between rounded-[1.8rem] bg-neutral-900 p-6 text-white md:min-h-[420px] md:rounded-[2.2rem] md:p-8">
            <p className="text-4xl leading-none text-neutral-500">”</p>
            <p className="mt-4 text-xl font-medium leading-snug md:text-3xl">{c.depoimentos.destaque.texto}</p>
            <div className="mt-8 flex items-center gap-3">
              <div className="h-11 w-11 overflow-hidden rounded-full">
                <PlaceholderMidia src={c.depoimentos.destaque.foto} alt={c.depoimentos.destaque.nome} rotulo="" />
              </div>
              <div>
                <p className="text-sm font-medium">{c.depoimentos.destaque.nome}</p>
                <p className="text-xs text-neutral-400">{c.depoimentos.destaque.cargo}</p>
              </div>
            </div>
          </article>
          <div className="grid gap-4">
            {c.depoimentos.itens.map((item, indice) => (
              <article key={`depoimento-${indice}`} className="rounded-[1.5rem] bg-neutral-100 p-5 md:rounded-[1.8rem] md:p-6">
                <p className="text-sm leading-relaxed text-neutral-700 md:text-base">{item.texto}</p>
                <div className="mt-5 flex items-center gap-3">
                  <div className="h-10 w-10 overflow-hidden rounded-full">
                    <PlaceholderMidia src={item.foto} alt={item.nome} rotulo="" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-neutral-900">{item.nome}</p>
                    <p className="text-xs text-neutral-500">{item.cargo}</p>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="precos" className="px-4 py-16 md:px-8 md:py-24">
        <SeloSecao>{c.precos.selo}</SeloSecao>
        <TituloSecao titulo={c.precos.titulo} forte={c.precos.tituloForte} texto={c.precos.texto} />
        <div className="mx-auto mt-10 grid max-w-6xl grid-cols-1 gap-4 md:mt-14 lg:grid-cols-3">
          {c.precos.itens.map((item, indice) => (
            <article key={`preco-${indice}`} className="flex flex-col rounded-[1.6rem] border border-neutral-200 p-5 md:rounded-[2rem] md:p-6">
              <p className="text-sm text-neutral-500">{item.periodo}</p>
              <p className="mt-3 text-3xl font-semibold tracking-tight md:text-4xl">
                {item.preco} <span className="text-base font-medium text-neutral-400">{item.ciclo}</span>
              </p>
              <p className="mt-4 flex-1 text-sm leading-relaxed text-neutral-500">{item.texto}</p>
              <Link
                href="/checkout"
                className="mt-6 inline-flex h-10 items-center justify-center rounded-full border border-neutral-200 px-4 text-sm font-medium text-neutral-900 hover:bg-neutral-50"
              >
                {item.acao}
              </Link>
            </article>
          ))}
        </div>
      </section>

      <section id="faq" className="px-4 py-16 md:px-8 md:py-24">
        <SeloSecao>{c.faq.selo}</SeloSecao>
        <TituloSecao titulo={c.faq.titulo} forte={c.faq.tituloForte} texto={c.faq.texto} />
        <div className="mx-auto mt-10 max-w-3xl space-y-3 md:mt-14">
          {c.faq.itens.map((item, indice) => {
            const aberto = faqAberto === indice;
            return (
              <div key={`faq-${indice}`} className="rounded-[1.3rem] bg-neutral-100 md:rounded-[1.6rem]">
                <button
                  type="button"
                  aria-expanded={aberto}
                  onClick={() => setFaqAberto(aberto ? null : indice)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left md:px-5"
                >
                  <span className="text-sm font-medium text-neutral-900 md:text-base">{item.pergunta}</span>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-lg text-neutral-700">
                    {aberto ? '–' : '+'}
                  </span>
                </button>
                {aberto ? <p className="px-4 pb-4 text-sm leading-relaxed text-neutral-500 md:px-5">{item.resposta}</p> : null}
              </div>
            );
          })}
        </div>
      </section>

      <section id="contato" className="px-4 py-16 md:px-8 md:py-24">
        <SeloSecao>{c.contato.selo}</SeloSecao>
        <TituloSecao titulo={c.contato.titulo} forte={c.contato.tituloForte} texto={c.contato.texto} />
        <form onSubmit={enviarContato} className="mx-auto mt-10 max-w-3xl md:mt-14">
          <label htmlFor="landing-email" className="mb-1.5 block text-xs font-medium text-neutral-500">
            E-mail <span className="text-red-500">*</span>
          </label>
          <div className="flex flex-col gap-2 rounded-[1.6rem] border border-neutral-200 bg-neutral-50 p-2 sm:flex-row sm:items-center sm:rounded-full">
            <input
              id="landing-email"
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={c.contato.campo}
              className="h-10 min-w-0 flex-1 rounded-full bg-transparent px-4 text-sm text-neutral-900 outline-none"
            />
            <button
              type="submit"
              className="h-10 shrink-0 rounded-full bg-neutral-900 px-5 text-sm font-medium text-white hover:bg-neutral-800"
            >
              {c.contato.enviar}
            </button>
          </div>
          {aviso ? <p className="mt-3 text-sm text-neutral-600">{aviso}</p> : null}
        </form>
        <div className="mx-auto mt-10 grid max-w-3xl grid-cols-1 gap-5 text-center sm:grid-cols-3">
          <div>
            <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-neutral-400">{c.contato.emailRotulo}</p>
            <p className="mt-1 text-sm text-neutral-800">{c.contato.email}</p>
          </div>
          <div>
            <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-neutral-400">{c.contato.localRotulo}</p>
            <p className="mt-1 text-sm text-neutral-800">{c.contato.local}</p>
          </div>
          <div>
            <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-neutral-400">{c.contato.statusRotulo}</p>
            <p className="mt-1 text-sm text-neutral-800">{c.contato.status}</p>
          </div>
        </div>
      </section>

      <footer className="px-3 pb-6 md:px-5">
        <div className="rounded-[1.8rem] bg-neutral-900 px-5 py-8 text-white md:rounded-[2.4rem] md:px-10 md:py-12">
          <div className="grid gap-8 md:grid-cols-[1.4fr_0.8fr_0.6fr]">
            <div>
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-sm font-semibold text-neutral-900">
                N
              </div>
              <p className="mt-4 max-w-sm text-sm leading-relaxed text-neutral-400">{c.rodape.texto}</p>
              <p className="mt-5 text-xl font-medium md:text-2xl">{c.rodape.email}</p>
            </div>
            <div>
              <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-neutral-500">Menu</p>
              <ul className="mt-3 space-y-2">
                {landingMenuRodape.map((item) => (
                  <li key={item.href}>
                    <a href={item.href} className="text-sm text-neutral-200 hover:text-white">
                      {item.rotulo}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-neutral-500">Redes</p>
              <ul className="mt-3 space-y-2">
                {c.rodape.redes.map((item) => (
                  <li key={item.rotulo}>
                    <a href={item.href} className="text-sm text-neutral-200 hover:text-white">
                      {item.rotulo}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <p className="mt-10 text-[2.4rem] font-medium leading-none tracking-tight md:text-7xl">
            {c.rodape.nome} {c.rodape.sobrenome}
          </p>
          <div className="mt-8 flex flex-col gap-3 border-t border-white/10 pt-5 text-sm text-neutral-400 sm:flex-row sm:items-center sm:justify-between">
            <p>{c.rodape.copia}</p>
            <a href="#inicio" className="inline-flex items-center gap-2 text-neutral-200 hover:text-white">
              Topo
              <ArrowUp size={16} />
            </a>
          </div>
        </div>
      </footer>

      <LandingNav />
    </div>
  );
}
