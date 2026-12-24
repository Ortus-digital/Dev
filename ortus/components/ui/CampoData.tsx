'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { avisarMudanca, useFecharComEsc, useLista } from '@/components/ui/popup';
import { dataPorExtenso, formatarDataDigitada, lerData } from '@/lib/dataDigitada';

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const SEMANA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];

function isoParaData(iso: string) {
  if (!iso) return null;
  const data = new Date(`${iso}T12:00:00`);
  return Number.isNaN(data.getTime()) ? null : data;
}

function paraIso(data: Date) {
  const mes = String(data.getMonth() + 1).padStart(2, '0');
  const dia = String(data.getDate()).padStart(2, '0');
  return `${data.getFullYear()}-${mes}-${dia}`;
}

type Props = {
  /** AAAA-MM-DD, ou '' sem data. */
  value: string;
  /**
   * Recebe a data assim que ela está inteira e certa. Campo limpo, data pela metade ou que não existe chegam como
   * '' quando a pessoa sai do campo: a tela nunca salva a data antiga no lugar do que foi digitado.
   */
  onChange: (iso: string) => void;
  disabled?: boolean;
  className?: string;
  /** Data que já aconteceu (nascimento): 85 é 1985, 30 é 1930, e depois de hoje não vale. */
  passado?: boolean;
  /**
   * O que há de errado no texto, ou null. Quem aceita ficar sem data precisa disto para não salvar em branco uma
   * data que a pessoa digitou errado.
   */
  onErro?: (erro: string | null) => void;
};

export default function CampoData({ value, onChange, disabled, className = '', passado = false, onErro }: Props) {
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState(() => dataPorExtenso(value));
  const [erro, setErroNaTela] = useState<string | null>(null);
  // O último valor que saiu daqui ou chegou: só a mudança que vem de fora reescreve o que está digitado.
  const conhecido = useRef(value);
  const selecionada = isoParaData(value);
  const [cursor, setCursor] = useState(() => selecionada || new Date());
  const campoRef = useRef<HTMLDivElement>(null);
  const painelRef = useRef<HTMLDivElement>(null);
  const botaoRef = useRef<HTMLButtonElement>(null);
  const [posicao, setPosicao] = useState<{ top?: number; bottom?: number; left: number; width: number; maxHeight?: number }>({ left: 0, width: 220 });

  useFecharComEsc(aberto, () => setAberto(false));
  const peloTeclado = useLista(aberto, painelRef, botaoRef);

  const avisarErro = useRef(onErro);
  useEffect(() => { avisarErro.current = onErro; });

  function setErro(novo: string | null) {
    setErroNaTela(novo);
    avisarErro.current?.(novo);
  }

  useEffect(() => {
    const data = isoParaData(value);
    if (data) setCursor(data);
    if (value === conhecido.current) return;
    conhecido.current = value;
    setTexto(dataPorExtenso(value));
    setErroNaTela(null);
    avisarErro.current?.(null);
  }, [value]);

  function enviar(iso: string) {
    conhecido.current = iso;
    if (iso !== value) onChange(iso);
  }

  function escolher(iso: string) {
    setTexto(dataPorExtenso(iso));
    setErro(null);
    enviar(iso);
    avisarMudanca(campoRef.current);
    setAberto(false);
  }

  useLayoutEffect(() => {
    if (!aberto || !campoRef.current) return;
    const atualizar = () => {
      const rect = campoRef.current!.getBoundingClientRect();
      const celular = window.innerWidth < 640;
      // Mês de seis semanas: moldura 26 + cabeçalho + dias da semana 23 + 6 linhas + rodapé, mais os 6px até o campo.
      // Celular (tudo com 40px): 26 + 48 + 23 + 6 × 42 + 57 = 406. Computador: 26 + 36 + 23 + 6 × 34 + 33 = 322.
      const altura = (celular ? 406 : 322) + 6;
      const abaixo = window.innerHeight - rect.bottom;
      const abrirCima = abaixo < altura && rect.top > abaixo;
      // No celular o painel ganha largura para cada dia ter 40px (7 × 40 + 6 × 2 + 26 = 318).
      const largura = celular ? Math.min(Math.max(rect.width, 318), window.innerWidth - 16) : Math.max(rect.width, 232);
      setPosicao({
        left: celular ? Math.max(8, Math.min(rect.left, window.innerWidth - largura - 8)) : Math.min(rect.left, window.innerWidth - 248),
        width: largura,
        top: abrirCima ? undefined : rect.bottom + 6,
        bottom: abrirCima ? window.innerHeight - rect.top + 6 : undefined,
        // Celular baixo, sem espaço inteiro em nenhum lado: o calendário rola por dentro em vez de sair da tela.
        maxHeight: Math.max(0, (abrirCima ? rect.top : abaixo) - 6),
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

  const ano = cursor.getFullYear();
  const mes = cursor.getMonth();
  const primeiro = new Date(ano, mes, 1).getDay();
  const diasNoMes = new Date(ano, mes + 1, 0).getDate();
  const hoje = paraIso(new Date());
  const celulas: Array<number | null> = [...Array(primeiro).fill(null), ...Array.from({ length: diasNoMes }, (_, i) => i + 1)];

  const painel = (
    <div
      ref={painelRef}
      className="fixed z-[9999] overflow-y-auto overscroll-contain rounded-lg border border-neutral-200 bg-white p-3 shadow-[0_8px_24px_rgba(0,0,0,0.08)]"
      style={{ top: posicao.top, bottom: posicao.bottom, left: posicao.left, width: posicao.width, maxHeight: posicao.maxHeight }}
    >
      <div className="mb-2 flex items-center justify-between">
        <button type="button" onClick={() => setCursor(new Date(ano, mes - 1, 1))} className="flex h-10 w-10 items-center justify-center rounded-md text-neutral-600 hover:bg-neutral-100 sm:h-7 sm:w-7" aria-label="Mês anterior">
          <ChevronLeft size={16} />
        </button>
        <p className="text-sm font-medium capitalize text-neutral-900">{MESES[mes]} {ano}</p>
        <button type="button" onClick={() => setCursor(new Date(ano, mes + 1, 1))} className="flex h-10 w-10 items-center justify-center rounded-md text-neutral-600 hover:bg-neutral-100 sm:h-7 sm:w-7" aria-label="Próximo mês">
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center">
        {SEMANA.map((dia, i) => (
          <span key={`${dia}-${i}`} className="py-1 text-[10px] font-medium text-neutral-400">{dia}</span>
        ))}
        {celulas.map((dia, i) => {
          if (!dia) return <span key={`vazio-${i}`} />;
          const iso = paraIso(new Date(ano, mes, dia));
          const ativo = iso === value;
          const ehHoje = iso === hoje;
          return (
            <button
              key={iso}
              type="button"
              aria-current={ativo || (ehHoje && !value) ? 'date' : undefined}
              onClick={() => escolher(iso)}
              className={`h-10 rounded-md text-xs font-medium sm:h-8 ${ativo ? 'bg-neutral-900 text-white' : ehHoje ? 'text-neutral-900 ring-1 ring-neutral-300' : 'text-neutral-700 hover:bg-neutral-100'}`}
            >
              {dia}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex justify-between border-t border-neutral-100 pt-2">
        <button type="button" onClick={() => escolher('')} className="h-10 min-w-10 text-xs font-medium text-neutral-500 hover:text-neutral-900 sm:h-auto sm:min-w-0">Limpar</button>
        <button type="button" onClick={() => escolher(hoje)} className="h-10 min-w-10 text-xs font-medium text-neutral-900 sm:h-auto sm:min-w-0">Hoje</button>
      </div>
    </div>
  );

  function aoDigitar(bruto: string) {
    const novo = formatarDataDigitada(bruto, texto);
    setTexto(novo);
    setErro(null);
    if (!novo) {
      enviar('');
      return;
    }
    // Só a data inteira vale na hora. O resto (ano com dois números, sem zero à esquerda) espera a pessoa sair do campo.
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(novo)) return;
    const lida = lerData(novo, { passado });
    if (lida.iso) enviar(lida.iso);
    else setErro(lida.erro);
  }

  function aoSair() {
    if (texto === dataPorExtenso(value)) return;
    const lida = lerData(texto, { passado });
    setErro(lida.erro);
    if (lida.iso !== null) setTexto(dataPorExtenso(lida.iso));
    enviar(lida.iso ?? '');
  }

  return (
    <div className={className}>
      <div ref={campoRef} className="relative">
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          disabled={disabled}
          value={texto}
          placeholder="dd/mm/aaaa"
          aria-label="Data"
          onChange={(evento) => aoDigitar(evento.target.value)}
          onBlur={aoSair}
          onKeyDown={(evento) => { if (evento.key === 'Enter') aoSair(); }}
          aria-invalid={erro ? true : undefined}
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
          aria-label="Abrir calendário"
        >
          <Calendar size={16} />
        </button>
      </div>
      {erro && <p role="alert" className="mt-1 text-xs text-red-600">{erro}</p>}
      {aberto && typeof document !== 'undefined' && createPortal(painel, document.body)}
    </div>
  );
}
