'use client';
import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Check, Search } from 'lucide-react';
import { andarComSetas, avisarMudanca, entrarNaLista, useFecharComEsc, useLista } from '@/components/ui/popup';
import { semAcento } from '@/lib/textoBusca';

export interface SelectOption {
  value: string;
  label: string;
  /** Segunda linha, menor: telefone, clínica. */
  detalhe?: string;
  /** Nome comprido quebra a linha em vez de ser cortado, também no campo fechado: o que muda entre duas unidades está no fim. */
  inteiro?: boolean;
}

interface CustomSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  triggerClassName?: string;
  disabled?: boolean;
  searchable?: boolean;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  /** Campo em pílula — barra de filtros */
  pill?: boolean;
  /** Renderiza o menu via portal (evita corte em modais com overflow hidden) */
  menuPortal?: boolean;
  /** Avisa quando a lista abre e quando fecha (a tela só busca com ela aberta). */
  onAberto?: (aberto: boolean) => void;
  /** Quem filtra é a tela (busca no servidor): o campo só diz o que foi digitado, e '' quando a lista fecha. */
  onBuscar?: (texto: string) => void;
  /** No lugar de "Nenhuma opção encontrada" ("Buscando…", "Digite o nome"). */
  textoVazio?: string;
  /** Linha no fim da lista, montada com o que foi digitado (usar o texto, cadastrar novo). null não mostra. */
  acao?: (texto: string) => { rotulo: string; aoEscolher: () => void } | null;
  /** Clicar fora com algo digitado e nada escolhido ainda usa a `acao`, em vez de jogar o texto fora. ESC continua só fechando. */
  acaoAoSair?: boolean;
  /** Nome do valor atual quando ele não está entre as opções carregadas. */
  rotuloValor?: string;
  dicaBusca?: string;
}

export default function CustomSelect({
  value,
  onChange,
  options,
  placeholder = 'Selecione...',
  className = '',
  triggerClassName = '',
  disabled = false,
  searchable = false,
  size = 'md',
  pill = false,
  menuPortal = true,
  onAberto,
  onBuscar,
  textoVazio = 'Nenhuma opção encontrada',
  acao,
  acaoAoSair = false,
  rotuloValor,
  dicaBusca = 'Buscar...',
}: CustomSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  // Altura de cada opção: 40px no celular (py-2.5), 36px do sm em diante (py-2).
  const [alturaOpcao, setAlturaOpcao] = useState(36);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const botaoRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selected = options.find(o => o.value === value);
  const rotulo = selected?.label ?? (value ? rotuloValor : undefined);

  const filtered = search && !onBuscar
    ? options.filter(o => semAcento(o.label).includes(semAcento(search)))
    : options;
  const acaoAtual = searchable && acao ? acao(search.trim()) : null;
  const linhas = filtered.length + (acaoAtual ? 1 : 0);

  function digitar(texto: string) {
    setSearch(texto);
    onBuscar?.(texto);
  }

  function abrir() {
    setOpen(true);
    onAberto?.(true);
  }

  function fechar() {
    setOpen(false);
    onAberto?.(false);
    if (search) digitar('');
  }

  function escolher(valor: string) {
    onChange(valor);
    avisarMudanca(ref.current);
    fechar();
  }

  function usarAcao() {
    acaoAtual?.aoEscolher();
    avisarMudanca(ref.current);
    fechar();
  }

  function igualAoDigitado() {
    return search.trim() ? filtered.find((o) => semAcento(o.label) === semAcento(search.trim())) : undefined;
  }

  function sair() {
    if (acaoAoSair && !value) {
      const igual = igualAoDigitado();
      if (igual) return escolher(igual.value);
      if (acaoAtual) return usarAcao();
    }
    fechar();
  }

  useFecharComEsc(open, fechar);
  const peloTeclado = useLista(open, menuRef, botaoRef);

  const sairRef = useRef(sair);
  useEffect(() => { sairRef.current = sair; });

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      sairRef.current();
    }
    if (open) {
      document.addEventListener('mousedown', handleClick);
      return () => document.removeEventListener('mousedown', handleClick);
    }
  }, [open]);

  useEffect(() => {
    if (open && searchable && searchRef.current) {
      setTimeout(() => searchRef.current?.focus(), 50);
    }
  }, [open, searchable]);

  useLayoutEffect(() => {
    if (!open || !menuPortal || !ref.current) return;

    const updatePosition = () => {
      if (!ref.current) return;
      const raw = ref.current.getBoundingClientRect();
      const zoomEl = ref.current.closest('[style*="zoom"]') as HTMLElement | null;
      const zoom = zoomEl ? Number(getComputedStyle(zoomEl).zoom) || 1 : 1;
      const unscaled = zoom !== 1 && zoomEl!.getBoundingClientRect().width > window.innerWidth * 1.05;
      const scale = unscaled ? zoom : 1;
      const rect = {
        top: raw.top * scale,
        bottom: raw.bottom * scale,
        left: raw.left * scale,
        width: raw.width * scale,
      };
      const gap = 6;
      // Opção com a segunda linha (telefone, clínica) é mais alta.
      const item = (window.innerWidth < 640 ? 40 : 36) + (options.some((o) => o.detalhe) ? 16 : 0);
      setAlturaOpcao(item);
      const contentH = Math.max(1, linhas) * item + (searchable ? 52 : 10);
      const curto = !searchable && filtered.length <= 6;
      const piso = (searchable ? 52 : 0) + 4 * item + 8;
      const needed = curto ? contentH : Math.min(Math.max(contentH, piso), 360);
      const spaceBelow = window.innerHeight - rect.bottom - gap;
      const spaceAbove = rect.top - gap;
      const openUp = (needed > spaceBelow && spaceAbove > spaceBelow) || (!curto && spaceBelow < piso && spaceAbove >= spaceBelow);
      const available = openUp ? spaceAbove : spaceBelow;
      // Lista curta tem a altura do que há nela (nome comprido quebra a linha) e só rola quando não cabe na tela.
      const maxH = curto ? available : Math.max(Math.min(piso, Math.max(spaceAbove, spaceBelow)), Math.min(needed, available));

      setMenuStyle({
        position: 'fixed',
        left: rect.left,
        width: rect.width,
        top: openUp ? undefined : rect.bottom + gap,
        bottom: openUp ? window.innerHeight - rect.top + gap : undefined,
        zIndex: 9999,
        maxHeight: maxH,
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, menuPortal, linhas]);

  const sizeClasses = {
    xs: 'h-8 gap-1.5 px-2.5 text-sm',
    sm: 'h-10 gap-2 px-3 text-sm',
    md: 'h-10 gap-2 px-3 text-sm',
    lg: 'h-10 gap-2 px-3 text-sm',
  };

  const menuContent = (
    <div
      ref={menuRef}
      className={`${menuPortal ? 'flex flex-col' : 'absolute z-50 mt-1.5 flex max-h-72 w-full flex-col'} overflow-hidden rounded-lg border border-neutral-200 bg-white shadow-[0_8px_24px_rgba(0,0,0,0.08)]`}
      style={menuPortal ? menuStyle : undefined}
      onKeyDown={andarComSetas}
    >
      {searchable && (
        <div className="border-b border-black/5 p-2">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400" />
            <input
              ref={searchRef}
              value={search}
              onChange={e => digitar(e.target.value)}
              onKeyDown={e => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                // Nome igual ao digitado; depois o texto livre (quem digitou tudo e apertou Enter quer aquilo); depois o primeiro.
                const igual = igualAoDigitado();
                if (igual) escolher(igual.value);
                else if (acaoAtual) usarAcao();
                else if (filtered[0]) escolher(filtered[0].value);
              }}
              placeholder={dicaBusca}
              aria-label={dicaBusca}
              className="w-full rounded-lg border border-black/10 bg-[#f8f8f6] py-2 pl-8 pr-3 text-xs font-medium text-neutral-800 outline-none focus:border-neutral-400"
            />
          </div>
        </div>
      )}
      <div
        role="listbox"
        className="custom-scrollbar overflow-y-auto py-1"
        style={!searchable && filtered.length <= 6 ? undefined : {
          maxHeight: menuPortal && typeof menuStyle.maxHeight === 'number'
            ? Math.max(4 * alturaOpcao + 8, Number(menuStyle.maxHeight) - (searchable ? 52 : 0))
            : 288,
        }}
      >
        {filtered.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs font-medium text-neutral-400">
            {textoVazio}
          </div>
        ) : (
          filtered.map(option => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              onClick={() => escolher(option.value)}
              className={`flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm transition-colors sm:py-2 ${
                option.value === value
                  ? 'bg-neutral-900 font-medium text-white'
                  : 'font-medium text-neutral-700 hover:bg-[#f6f6f4]'
              }`}
            >
              {option.detalhe || option.inteiro ? (
                <span className="min-w-0">
                  <span className="block break-words">{option.label}</span>
                  {option.detalhe && <span className={`block truncate text-xs font-normal ${option.value === value ? 'text-neutral-300' : 'text-neutral-400'}`}>{option.detalhe}</span>}
                </span>
              ) : (
                <span className="truncate">{option.label}</span>
              )}
              {option.value === value && <Check size={14} strokeWidth={2.5} className="shrink-0" />}
            </button>
          ))
        )}
        {acaoAtual && (
          <button
            type="button"
            role="option"
            aria-selected={false}
            onClick={usarAcao}
            className="flex w-full items-center border-t border-black/5 px-3 py-2.5 text-left text-sm font-medium text-neutral-900 hover:bg-[#f6f6f4] sm:py-2"
          >
            <span className="min-w-0 break-words">{acaoAtual.rotulo}</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div ref={ref} className={`relative w-full min-w-0 ${className}`}>
      <button
        ref={botaoRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(e) => {
          if (disabled) return;
          peloTeclado.current = e.detail === 0;
          if (open) sair(); else abrir();
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          if (open) { entrarNaLista(menuRef.current); return; }
          peloTeclado.current = true;
          abrir();
        }}
        disabled={disabled}
        className={`box-border flex w-full items-center justify-between border font-medium text-neutral-900 outline-none transition-colors disabled:cursor-default disabled:opacity-100 ${
          pill
            ? 'h-10 gap-2 rounded-full border-neutral-200 bg-white px-4 text-sm hover:border-neutral-300 focus:border-neutral-900 disabled:bg-neutral-50'
            : `rounded-md border-neutral-200 bg-white hover:border-neutral-300 focus:border-neutral-900 disabled:border-neutral-200 disabled:bg-white ${sizeClasses[size]}`
        } ${open ? 'border-neutral-900' : ''} ${selected?.inteiro ? '!h-auto min-h-10 py-1' : ''} ${triggerClassName}`}
      >
        <span className={`min-w-0 flex-1 text-left ${selected?.inteiro ? 'line-clamp-3 break-words leading-tight' : 'truncate'} ${!rotulo ? 'text-neutral-400' : 'font-medium'}`}>
          {rotulo || placeholder}
        </span>
        <ChevronDown
          size={16}
          className={`shrink-0 text-neutral-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (menuPortal && typeof document !== 'undefined'
        ? createPortal(menuContent, document.body)
        : menuContent
      )}
    </div>
  );
}
