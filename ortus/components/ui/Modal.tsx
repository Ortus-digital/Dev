'use client';

import { ReactNode, useEffect, useCallback, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { CAMPO_MUDOU, useCamada, voltarAoComeco } from '@/components/ui/popup';
import { perguntarAoFechar as perguntarAoSair } from '@/lib/rascunhos';

type ModalProps = {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** z-index do overlay (padrão 50; use 100 para modais aninhados) */
  zIndex?: number;
  /** Fechar ao clicar no backdrop */
  closeOnBackdrop?: boolean;
  /** Fechar com ESC */
  closeOnEscape?: boolean;
  /**
   * Pergunta antes de fechar por clique fora ou ESC. Sem informar, o popup percebe sozinho quando a pessoa
   * digitou, marcou ou escolheu algo. `false` em popup de busca ou de filtro, que não perde nada ao fechar;
   * um valor calculado pela tela serve ao popup que salva e continua aberto. O X e o Cancelar não perguntam.
   */
  perguntarAoFechar?: boolean;
  /** Largura máxima do painel interno */
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | 'full';
  /** Ocultar botão X no canto (se o conteúdo já tiver) */
  hideCloseButton?: boolean;
  className?: string;
  panelClassName?: string;
  /** Nome da janela para o leitor de tela. Só para a que não tem título: a que tem usa o título (h1 a h3). */
  rotulo?: string;
};

const MAX_WIDTH: Record<NonNullable<ModalProps['maxWidth']>, string> = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  '3xl': 'max-w-4xl',
  '4xl': 'max-w-6xl',
  full: 'max-w-[95vw]',
};

/** Popups abertos, do primeiro ao de cima. Só o de cima responde ao ESC, e a página volta a rolar quando o último fecha. */
const pilha: symbol[] = [];

const EVENTOS_DE_EDICAO = ['input', 'change', CAMPO_MUDOU];

/** Os abertos, e se cada um tem algo por salvar: recarregar a página ou fechar o navegador pergunta antes, como o clique fora. */
const abertos = new Map<symbol, () => boolean>();
const temPorSalvar = () => [...abertos.values()].some((tem) => tem());

export default function Modal({
  open,
  onClose,
  children,
  zIndex = 50,
  closeOnBackdrop = true,
  closeOnEscape = true,
  perguntarAoFechar,
  maxWidth = 'lg',
  hideCloseButton = false,
  className = '',
  panelClassName = '',
  rotulo,
}: ModalProps) {
  const janelaRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const esteveAberto = useRef(false);
  const [montado, setMontado] = useState(open);
  const [saindo, setSaindo] = useState(false);
  const { showConfirm } = useCustomAlert();
  const painelRef = useRef<HTMLDivElement>(null);
  const identidade = useRef(Symbol('popup'));
  const idTitulo = useId();
  const mexeu = useRef(false);
  const perguntando = useRef(false);
  // Os ouvintes abaixo ficam ligados enquanto o popup existe; o que muda a cada pintura chega por aqui.
  const atual = useRef({ open, onClose, closeOnEscape, perguntarAoFechar, showConfirm });
  useEffect(() => { atual.current = { open, onClose, closeOnEscape, perguntarAoFechar, showConfirm }; });

  useEffect(() => {
    if (!open) return;
    const meu = identidade.current;
    abertos.set(meu, () => atual.current.perguntarAoFechar ?? mexeu.current);
    perguntarAoSair(temPorSalvar);
    return () => { abertos.delete(meu); };
  }, [open]);

  /** Clique fora e ESC passam por aqui: com algo preenchido, pergunta antes de jogar fora. */
  const tentarFechar = useCallback(async () => {
    if (!(atual.current.perguntarAoFechar ?? mexeu.current)) {
      atual.current.onClose();
      return;
    }
    if (perguntando.current) return;
    perguntando.current = true;
    const fechar = await atual.current.showConfirm('O que foi preenchido aqui ainda não foi salvo.', {
      title: 'Fechar sem salvar?',
      type: 'warning',
      confirmLabel: 'Fechar sem salvar',
      cancelLabel: 'Continuar preenchendo',
      focoNoCancelar: true,
    });
    perguntando.current = false;
    if (fechar && atual.current.open) atual.current.onClose();
  }, []);

  useEffect(() => {
    if (open) {
      mexeu.current = false;
      esteveAberto.current = true;
      setMontado(true);
      setSaindo(false);
      return;
    }
    if (!esteveAberto.current) return;
    esteveAberto.current = false;
    setSaindo(true);
    const timer = window.setTimeout(() => {
      setMontado(false);
      setSaindo(false);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!montado) return;
    const meu = identidade.current;
    pilha.push(meu);
    document.body.style.overflow = 'hidden';
    const aoTeclar = (evento: KeyboardEvent) => {
      if (evento.key !== 'Escape' || pilha[pilha.length - 1] !== meu) return;
      if (atual.current.open && atual.current.closeOnEscape) void tentarFechar();
    };
    window.addEventListener('keydown', aoTeclar);

    const painel = painelRef.current;
    const aoEditar = (evento: Event) => {
      if (evento.target instanceof Element && evento.target.closest('[data-sem-rascunho]')) return;
      mexeu.current = true;
    };
    EVENTOS_DE_EDICAO.forEach((tipo) => painel?.addEventListener(tipo, aoEditar));

    const restaurarBlur = () => {
      const el = backdropRef.current;
      if (!el) return;
      el.style.setProperty('backdrop-filter', 'none');
      el.style.setProperty('-webkit-backdrop-filter', 'none');
      void el.offsetWidth;
      el.style.setProperty('backdrop-filter', 'blur(12px)');
      el.style.setProperty('-webkit-backdrop-filter', 'blur(12px)');
    };
    const restaurarDepois = () => {
      window.setTimeout(restaurarBlur, 0);
      window.setTimeout(restaurarBlur, 80);
      window.setTimeout(restaurarBlur, 220);
    };
    const aoMudarCor = (event: Event) => {
      const alvo = event.target;
      if (alvo instanceof HTMLInputElement && alvo.type === 'color') restaurarDepois();
    };
    window.addEventListener('focus', restaurarDepois);
    document.addEventListener('change', aoMudarCor, true);
    document.addEventListener('input', aoMudarCor, true);
    return () => {
      pilha.splice(pilha.indexOf(meu), 1);
      if (pilha.length === 0) document.body.style.overflow = '';
      window.removeEventListener('keydown', aoTeclar);
      EVENTOS_DE_EDICAO.forEach((tipo) => painel?.removeEventListener(tipo, aoEditar));
      window.removeEventListener('focus', restaurarDepois);
      document.removeEventListener('change', aoMudarCor, true);
      document.removeEventListener('input', aoMudarCor, true);
    };
  }, [montado, tentarFechar]);

  useCamada(open && montado, painelRef);

  // O título já está escrito na janela, mas pode chegar depois de ela abrir ou trocar com ela aberta.
  useEffect(() => {
    const painel = painelRef.current;
    if (!montado || !painel) return;
    let quantos = 0;
    const nomear = () => {
      const titulo = painel.querySelector('h1, h2, h3');
      if (!titulo) {
        janelaRef.current?.removeAttribute('aria-labelledby');
        return;
      }
      if (!titulo.id) titulo.id = `${idTitulo}-${quantos += 1}`;
      janelaRef.current?.setAttribute('aria-labelledby', titulo.id);
    };
    nomear();
    const olho = new MutationObserver(nomear);
    olho.observe(painel, { childList: true, subtree: true });
    return () => olho.disconnect();
  }, [montado, idTitulo]);

  if (!montado || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={janelaRef}
      className={`fixed inset-0 flex items-end sm:items-center justify-center p-2 sm:p-4 ${saindo ? 'animate-out fade-out duration-150' : 'animate-in fade-in duration-200'} ${className}`}
      style={{ zIndex }}
      role="dialog"
      aria-modal="true"
      aria-label={rotulo}
    >
      <div
        aria-hidden
        ref={backdropRef}
        className="absolute inset-0 bg-black/25 backdrop-blur-md"
        style={{ backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)' }}
        onClick={closeOnBackdrop ? () => void tentarFechar() : undefined}
      />
      {/* A altura máxima padrão vai em :where(), sem especificidade. No CSS gerado o Tailwind põe as
          alturas máximas de valor livre em ordem alfabética (a de 90vh vinha depois da de 85vh e vencia);
          assim, a que a tela passa em panelClassName sempre vale. dvh segue a barra do navegador do celular. */}
      <div
        ref={painelRef}
        tabIndex={-1}
        className={`relative w-full ${MAX_WIDTH[maxWidth]} [:where(&)]:max-h-[90dvh] overflow-hidden flex flex-col outline-none ${saindo ? 'animate-out fade-out slide-out-to-bottom-2 duration-150' : 'animate-in fade-in slide-in-from-bottom-2 duration-200'} ${panelClassName}`}
        onClick={(e) => e.stopPropagation()}
      >
        {!hideCloseButton && (
          <button
            type="button"
            onClick={onClose}
            className="absolute right-3 top-3 z-10 inline-flex h-10 w-10 items-center justify-center rounded-lg text-neutral-400 transition-colors hover:bg-neutral-100 sm:h-8 sm:w-8"
            aria-label="Fechar"
          >
            <X size={20} />
          </button>
        )}
        {children}
      </div>
      {/* Saída de um PDF aberto na janela: dali o Tab não passa por aqui, e o foco iria para a tela de trás. */}
      <span tabIndex={0} onFocus={() => voltarAoComeco(painelRef.current)} />
    </div>,
    document.body,
  );
}
