'use client';

import Image from 'next/image';
import { useState } from 'react';
import s from './LandingPagina.module.css';

const consultas = [
  { hora: '09:00', nome: 'Ana Costa', procedimento: 'Restauração', dente: 16, visita: '15 out.', saldo: 'R$ 480,00' },
  { hora: '10:30', nome: 'Lucas Reis', procedimento: 'Tratamento de canal', dente: 14, visita: '22 out.', saldo: 'R$ 350,00' },
  { hora: '11:15', nome: 'Sofia Lima', procedimento: 'Ajuste de coroa', dente: 12, visita: '3 nov.', saldo: 'R$ 0,00' },
];

// Vista oclusal do quadrante superior direito. Cada desenho usa a mesma escala.
const quadrante = [
  [18, 'M11 11Q16 6 23 8C31 7 36 13 35 21L33 30C31 37 22 37 16 34C9 34 5 28 7 20Q7 14 11 11Z', 'M14 14Q14 22 25 22L30 18M15 29L19 21M25 22L27 29'],
  [17, 'M6 15C7 8 14 5 21 7C29 4 36 9 36 16L35 28C35 36 26 39 19 36C9 37 5 31 5 25Z', 'M12 12L16 19L13 27M16 19L25 23L31 18M25 23L24 31M21 13L21 19'],
  [16, 'M5 14C6 6 15 3 22 6C30 2 38 10 37 18L36 28C35 37 28 40 20 37C11 40 4 34 4 27Z', 'M10 15L16 20L14 29M16 20L21 17L26 22L32 19M21 17L21 11M26 22L25 28L30 32M13 30Q17 24 22 26'],
  [15, 'M10 14C12 7 20 4 27 9C33 13 33 26 29 33Q21 42 13 33C10 29 8 21 10 14Z', 'M15 15L18 19L15 26M18 19L24 22L27 18M24 22L24 29'],
  [14, 'M10 18Q10 8 20 5Q31 7 32 18L31 28Q29 36 21 38Q12 36 11 29Z', 'M15 16L18 20L15 26M18 20L24 21L27 16M24 21L27 26'],
  [13, 'M10 15Q12 9 21 7Q31 8 32 16C32 24 27 34 21 36C16 34 9 23 10 15Z', 'M15 18Q20 13 27 17M17 24L21 29L25 23'],
  [12, 'M10 14Q11 8 22 9Q32 10 31 17Q29 31 21 34Q10 30 10 14Z', 'M14 16Q19 13 27 16M15 21Q22 31 26 21'],
] as const;

export default function LandingAgenda() {
  const [indice, selecionar] = useState(0);
  const consulta = consultas[indice];
  return (
    <section id="demonstracao" className={s.recursos} aria-labelledby="como-funciona">
      <div id="servicos" className={s.textoSecao}>
        <h2 id="como-funciona">Próximas consultas</h2>
        <div className={s.horarios} role="group" aria-label="Selecionar consulta">
          {consultas.map(({ hora, nome }, i) => (
            <button type="button" key={hora} aria-pressed={indice === i}
              aria-controls="consulta-ortus" onClick={() => selecionar(i)}>
              <span className={s.avatar} style={{ backgroundPosition: `${i * 50}% center` }} />
              {nome}
              <time dateTime={hora}>{hora}</time>
            </button>
          ))}
        </div>
      </div>
      <div className={s.painel}>
        <Image className={s.mao} src="/landing/marca/mao-instrumentos.webp" alt="" width={1536} height={1024} unoptimized />
        <article id="consulta-ortus" className={s.ficha} aria-live="polite" aria-atomic="true">
          <h3 key={consulta.nome}><span className="sr-only">{consulta.nome}, </span>{consulta.procedimento}</h3>
          <span className={s.dente}>Dente {consulta.dente}</span>
          <div className={s.arcada} aria-hidden="true">
            {quadrante.map(([numero, coroa, sulcos]) => (
              <span key={numero} data-ativo={numero === consulta.dente}>
                <svg viewBox="0 0 42 42" fill="none" strokeLinecap="round">
                  <path d={coroa} stroke="currentColor" />
                  <path d={sulcos} stroke="currentColor" opacity=".6" />
                </svg>
                {numero}
              </span>
            ))}
          </div>
          <dl>
            <div><dt>Última visita</dt><dd>{consulta.visita}</dd></div>
            <div><dt>Saldo em aberto</dt><dd>{consulta.saldo}</dd></div>
          </dl>
        </article>
      </div>
    </section>
  );
}
