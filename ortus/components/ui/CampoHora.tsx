'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, Clock } from 'lucide-react';
import { avisarMudanca, useFecharComEsc, useLista } from '@/components/ui/popup';
import { formatarHoraDigitada, lerHora } from '@/lib/dataDigitada';

function partes(valor: string) {
  const [h = '08', m = '00'] = (valor || '').split(':');
  return { h: h.padStart(2, '0').slice(0, 2), m: m.padStart(2, '0').slice(0, 2) };
}

type Props = {
  /** HH:MM, ou '' sem hora. */
  value: string;
  onChange: (hora: string) => void;
  disabled?: boolean;
  className?: string;
  passo?: number;
  /**
   * Hora apagada ou que não existe chega à tela como '' (que confere antes de salvar). Sem isto o campo volta à
   * última hora certa e diz que voltou: é o que serve a quem grava a hora sem conferir (Equipe, Automáticas).
   */
  permiteVazio?: boolean;
};

export default function CampoHora({ value, onChange, disabled, className = '', passo = 5, permiteVazio = false }: Props) {
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState(value || '');
  const [erro, setErro] = useState<string | null>(null);
  const conhecido = useRef(value);
  const atual = partes(value || '08:00');
  const campoRef = useRef<HTMLDivElement>(null);
  const painelRef = useRef<HTMLDivElement>(null);
  const botaoRef = useRef<HTMLButtonElement>(null);
  const [posicao, setPosicao] = useState<{ top?: number; bottom?: number; left: number }>({ left: 0 });

  useLayoutEffect(() => {
    if (!aberto || !campoRef.current) return;
    const atualizar = () => {
      const rect = campoRef.current!.getBoundingClientRect();
      const altura = 148;
      const abaixo = window.innerHeight - rect.bottom;
      const abrirCima = abaixo < altura && rect.top > abaixo;
      setPosicao({
        left: Math.min(rect.left, window.innerWidth - 196),
        top: abrirCima ? undefined : rect.bottom + 6,
        bottom: abrirCima ? window.innerHeight - rect.top + 6 : undefined,
      });
    };
    atualizar();
    window.addEventListener('resize', atualizar);
    window.addEventListener('scroll', atualizar, true);
    return () => {
      window.removeEventListener('resize', atualizar);
      window.removeEventListener('scroll', atualizar, true);
    };
  }, [aberto]);

  useEffect(() => {
    if (!aberto) return;
    function fechar(evento: MouseEvent) {
      const alvo = evento.target as Node;
      if (campoRef.current?.contains(alvo) || painelRef.current?.contains(alvo)) return;
      setAberto(false);
    }
    document.addEventListener('mousedown', fechar);
    return () => document.removeEventListener('mousedown', fechar);
  }, [aberto]);

  // Só a mudança que vem de fora reescreve o que está digitado.
  useEffect(() => {
    if (value === conhecido.current) return;
    conhecido.current = value;
    setTexto(value || '');
    setErro(null);
  }, [value]);

  useFecharComEsc(aberto, () => setAberto(false));
  const peloTeclado = useLista(aberto, painelRef, botaoRef);

  function enviar(hora: string) {
    conhecido.current = hora;
    if (hora !== value) onChange(hora);
  }

  /** Setas e números do painel. */
  function aplicar(hora: number, minuto: number) {
    const total = ((hora * 60 + minuto) % 1440 + 1440) % 1440;
    const nova = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    setTexto(nova);
    setErro(null);
    enviar(nova);
    avisarMudanca(campoRef.current);
  }

  function aoDigitar(bruto: string) {
    const novo = formatarHoraDigitada(bruto, texto);
    setTexto(novo);
    setErro(null);
    if (!/^\d{2}:\d{2}$/.test(novo)) return;
    const lida = lerHora(novo);
    if (lida.hora) enviar(lida.hora);
    else setErro(lida.erro);
  }

  function aoSair() {
    if (texto === (value || '')) return;
    const lida = lerHora(texto);
    if (lida.hora) {
      setTexto(lida.hora);
      setErro(null);
      enviar(lida.hora);
      return;
    }
    if (permiteVazio) {
      setErro(lida.erro);
      enviar('');
      return;
    }
    setTexto(value || '');
    setErro(value ? `${lida.erro ?? 'Falta a hora.'} Ficou ${value}.` : lida.erro);
  }

  function digitarHora(texto: string) {
    aplicar(Number(texto), Number(atual.m));
  }

  function digitarMinuto(texto: string) {
    aplicar(Number(atual.h), Number(texto));
  }

  const painel = (
    <div
      ref={painelRef}
      className="fixed z-[9999] w-[11.5rem] rounded-lg border border-neutral-200 bg-white p-2 shadow-[0_8px_24px_rgba(0,0,0,0.08)]"
      style={{ top: posicao.top, bottom: posicao.bottom, left: posicao.left }}
    >
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
        <Coluna
          valor={atual.h}
          max={23}
          subir={() => aplicar(Number(atual.h) + 1, Number(atual.m))}
          descer={() => aplicar(Number(atual.h) - 1, Number(atual.m))}
          onCommit={digitarHora}
        />
        <span className="pb-0.5 text-sm font-medium text-neutral-400">:</span>
        <Coluna
          valor={atual.m}
          max={59}
          subir={() => aplicar(Number(atual.h), Number(atual.m) + passo)}
          descer={() => aplicar(Number(atual.h), Number(atual.m) - passo)}
          onCommit={digitarMinuto}
        />
      </div>
    </div>
  );

  return (
    <div className={className}>
      <div ref={campoRef} className="relative">
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          disabled={disabled}
          value={texto}
          placeholder="hh:mm"
          aria-label="Hora"
          aria-invalid={erro ? true : undefined}
          onChange={(evento) => aoDigitar(evento.target.value)}
          onBlur={aoSair}
          onKeyDown={(evento) => { if (evento.key === 'Enter') aoSair(); }}
          className={`box-border h-10 w-full rounded-md border bg-white px-3 pr-10 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 disabled:cursor-default disabled:bg-neutral-100 disabled:text-neutral-500 ${erro ? 'border-red-500 focus:border-red-500' : 'border-neutral-200 focus:border-neutral-900'}`}
        />
        <button
          ref={botaoRef}
          type="button"
          disabled={disabled}
          onMouseDown={(evento) => evento.preventDefault()}
          onClick={(evento) => {
            if (disabled) return;
            peloTeclado.current = evento.detail === 0;
            setAberto((v) => !v);
          }}
          aria-expanded={aberto}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-neutral-400 hover:text-neutral-900 disabled:cursor-default"
          aria-label="Escolher a hora"
        >
          <Clock size={16} />
        </button>
      </div>
      {erro && <p role="alert" className="mt-1 text-xs text-red-600">{erro}</p>}
      {aberto && typeof document !== 'undefined' && createPortal(painel, document.body)}
    </div>
  );
}

function Coluna({ valor, max, subir, descer, onCommit }: { valor: string; max: number; subir: () => void; descer: () => void; onCommit: (texto: string) => void }) {
  const [focado, setFocado] = useState(false);
  const [rascunho, setRascunho] = useState(valor);

  useEffect(() => {
    if (!focado) setRascunho(valor);
  }, [valor, focado]);

  function aoDigitar(texto: string) {
    const limpo = texto.replace(/\D/g, '').slice(0, 2);
    if (!limpo) {
      setRascunho('');
      return;
    }
    const n = Number(limpo);
    // Um dígito que não pode começar um número válido vira 0N na hora (3 vira 03 nas horas, 6 vira 06 nos minutos).
    if (limpo.length === 1 && n > Math.floor(max / 10)) {
      const formatado = String(n).padStart(2, '0');
      setRascunho(formatado);
      onCommit(formatado);
      return;
    }
    if (limpo.length === 2 && n > max) return;
    setRascunho(limpo);
    if (limpo.length === 2) onCommit(limpo);
  }

  function aoSair() {
    setFocado(false);
    if (!rascunho || Number(rascunho) > max) {
      setRascunho(valor);
      return;
    }
    const formatado = String(Number(rascunho)).padStart(2, '0');
    setRascunho(formatado);
    onCommit(formatado);
  }

  return (
    <div className="flex flex-col items-center gap-1">
      <button type="button" onClick={subir} className="inline-flex h-7 w-full items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900" aria-label="Aumentar">
        <ChevronUp size={16} />
      </button>
      <input
        inputMode="numeric"
        value={focado ? rascunho : valor}
        onFocus={(evento) => {
          setFocado(true);
          setRascunho(valor);
          evento.target.select();
        }}
        onBlur={aoSair}
        onChange={(evento) => aoDigitar(evento.target.value)}
        className="h-10 w-full rounded-md border border-neutral-200 bg-white text-center text-sm font-medium text-neutral-900 outline-none focus:border-neutral-900"
      />
      <button type="button" onClick={descer} className="inline-flex h-7 w-full items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900" aria-label="Diminuir">
        <ChevronDown size={16} />
      </button>
    </div>
  );
}
