'use client';

import Image from 'next/image';
import s from './LandingProntuario.module.css';

export const etapas = [
  {
    titulo: 'Anamnese',
    tela: 'anamnese',
    texto: 'Envie o link para o paciente preencher antes da consulta.',
  },
  {
    titulo: 'Odontograma',
    tela: 'odontograma',
    texto: 'Marque as faces de cada dente e veja o que falta tratar.',
  },
  {
    titulo: 'Tratamentos',
    tela: 'tratamentos',
    texto: 'O orçamento aprovado vira tratamento na ficha do paciente.',
  },
  {
    titulo: 'Pagamento',
    tela: 'debitos',
    texto: 'Combine Pix e cartão e confira o valor líquido.',
  },
];

type Props = {
  selecionada: number;
  selecionar: (indice: number) => void;
};

export default function LandingProntuario({ selecionada, selecionar }: Props) {
  const etapa = etapas[selecionada];
  return (
    <section id="sobre" className={s.jornada} aria-labelledby="titulo-jornada">
      <h2 id="titulo-jornada" className={s.titulo}>Prontuário digital</h2>
      <div className={s.etapas} role="group" aria-label="Telas do prontuário">
        {etapas.map(({ titulo }, i) => (
          <button type="button" key={titulo} aria-pressed={selecionada === i}
            aria-controls="tablet-ortus" onClick={() => selecionar(i)}>
            <span aria-hidden="true">0{i + 1}</span>
            {titulo}
          </button>
        ))}
        <p aria-live="polite">{etapa.texto}</p>
      </div>
      <div id="tablet-ortus" className={s.vitrine}>
        <div className={s.tablet}>
          <div className={s.vidro}>
            <Image src={`/landing/marca/prontuario-${etapa.tela}.webp`}
              width={2640} height={1864} alt={`${etapa.titulo} no prontuário da Ortus`}
              draggable={false} unoptimized />
          </div>
        </div>
      </div>
    </section>
  );
}
