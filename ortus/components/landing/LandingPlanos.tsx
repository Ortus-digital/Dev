'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check } from 'lucide-react';
import { PLANOS_VITRINE, reais, type PlanoPublico } from '@/lib/assinaturas';
import { numerosSuporte } from '@/lib/suporte';
import { CONTATO_EMAIL } from './conteudo';
import s from './LandingPagina.module.css';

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
    <section id="precos" className={s.planos}>
      <h2 id="planos">Planos</h2>
      <div className={s.lista}>
        {planos.map(plano => (
          <article key={plano.codigo} className={plano.destaque ? s.destaque : undefined}>
            <h3>{plano.nome}</h3>
            {plano.descricao && <p>{plano.descricao}</p>}
            <strong>{reais(plano.valor_centavos)} <small>/ mês</small></strong>
            <ul>
              {plano.recursos.map(item => (
                <li key={item}><Check size={17} aria-hidden />{item}</li>
              ))}
            </ul>
            {disponivel === false ? (
              <a
                href={whatsappHref}
                target={contato ? '_blank' : undefined}
                rel={contato ? 'noopener noreferrer' : undefined}
                className={s.botao}
              >
                Falar com a gente
              </a>
            ) : (
              <Link
                href={`/checkout?plano=${encodeURIComponent(plano.codigo)}`}
                prefetch={false}
                className={s.botao}
              >
                Escolher {plano.nome}<ArrowRight size={18} aria-hidden />
              </Link>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
