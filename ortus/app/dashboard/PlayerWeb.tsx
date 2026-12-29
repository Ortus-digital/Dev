import { useState } from 'react';
import { IconVolume, IconVolumeOff } from '@tabler/icons-react';
import { Check, Play, SkipBack, SkipForward } from 'lucide-react';
import s from './PlayerWeb.module.css';

const ondas = [14, 30, 24, 48, 75, 46, 24, 36, 62, 85, 100, 60, 40, 28, 46, 33, 55, 70, 56, 42, 20, 35, 70, 85, 54, 24, 40, 74, 55, 42, 30, 46, 90, 66, 33, 48, 25, 16];

function Capa() {
  return (
    <svg viewBox="0 0 100 100" className={s.capa} aria-hidden>
      <defs>
        <linearGradient id="ceu-player" x2="0" y2="1">
          <stop stopColor="#07080a" />
          <stop offset=".6" stopColor="#737b86" />
          <stop offset="1" stopColor="#16191f" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill="url(#ceu-player)" />
      <circle cx="63" cy="45" r="20" fill="#f1f2f4" />
      <path d="M0 55 34 48 49 55 73 52 100 42V100H0Z" fill="#2e3136" />
      <path d="M0 36Q18 41 33 55T64 66L100 55V100H0Z" fill="#111316" />
      <path d="M0 72Q31 69 74 78L100 75V100H0Z" fill="#25272b" />
      <path d="M0 95Q29 88 62 73T100 64V100H0Z" fill="#030303" />
    </svg>
  );
}

function Volume() {
  const [nivel, setNivel] = useState(65);
  const [anterior, setAnterior] = useState(65);

  function alternarSom() {
    if (nivel > 0) {
      setAnterior(nivel);
      setNivel(0);
    } else {
      setNivel(anterior);
    }
  }

  return (
    <div className={s.volume}>
      <div className={s.trilho}>
        <div aria-hidden className={s.nivel} style={{ height: nivel + '%' }} />
        <input
          type="range"
          min={0}
          max={100}
          value={nivel}
          aria-label="Volume"
          aria-orientation="vertical"
          aria-valuetext={nivel + '%'}
          onChange={(evento) => setNivel(evento.currentTarget.valueAsNumber)}
        />
      </div>
      <button type="button" aria-label={nivel ? 'Silenciar' : 'Restaurar volume'} onClick={alternarSom}>
        {nivel ? <IconVolume size={16} stroke={1.7} /> : <IconVolumeOff size={16} stroke={1.7} />}
        {nivel}%
      </button>
    </div>
  );
}

/** Modelo visual da web. O tocador do aplicativo continua em PlayerClinica. */
export default function PlayerWeb({ agora }: { agora: number }) {
  const hora = new Date(agora).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return (
    <section className={s.som} aria-label="Spotify, prévia visual sem reprodução">
      <div className={s.player}>
        <div className={s.aba}>
          <svg className={s.curva} viewBox="0 0 100 50" preserveAspectRatio="none" aria-hidden>
            <path d="M0 50V0H51C63 0 59 50 78 50Z" />
          </svg>
          <h2>
            <svg viewBox="0 0 32 32" aria-hidden>
              <circle cx="16" cy="16" r="16" fill="currentColor" />
              <path d="M6 11c6-2 15-1.6 21 1.7m-20 3c5.5-1.6 13-1.3 18 1.8m-17 3c5-1.2 10.5-1.1 15 1.6" fill="none" stroke="#101010" strokeWidth="2.6" strokeLinecap="round" />
            </svg>
            Spotify
          </h2>
          <time suppressHydrationWarning>{hora}</time>
        </div>
        <div className={s.corpo}>
          <div className={s.faixa}>
            <Capa />
            <div className={s.ambiente}>
              <div>Som ambiente <span><Check strokeWidth={3} aria-hidden /></span></div>
              <div className={s.ondas} aria-hidden>
                {ondas.map((altura, i) => <i key={i} style={{ height: altura + '%' }} />)}
              </div>
            </div>
          </div>
          <div className={s.detalhes}>
            <div className={s.titulo}>
              <strong>Maré de Prata</strong>
              <span>Orla Trio</span>
            </div>
            <div className={s.tempo} aria-hidden>
              <div><i /></div>
              <span>1:14</span><span>3:22</span>
            </div>
            <div className={s.controles} title="Prévia sem reprodução">
              <button type="button" disabled aria-label="Faixa anterior"><SkipBack /></button>
              <button type="button" disabled aria-label="Reproduzir"><Play /></button>
              <button type="button" disabled aria-label="Próxima faixa"><SkipForward /></button>
            </div>
          </div>
        </div>
      </div>
      <Volume />
    </section>
  );
}
