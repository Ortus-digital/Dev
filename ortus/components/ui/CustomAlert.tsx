'use client';
import { createContext, useContext, useEffect, useId, useRef, useState, useCallback, ReactNode } from 'react';
import { AlertTriangle, CheckCircle, Info, XCircle, X } from 'lucide-react';
import { useCamada, useFecharComEsc } from '@/components/ui/popup';

type AlertType = 'info' | 'success' | 'warning' | 'error';

interface AlertConfig {
  title?: string;
  message: string;
  type?: AlertType;
}

interface ConfirmConfig {
  title?: string;
  message: string;
  type?: AlertType;
  confirmLabel?: string;
  cancelLabel?: string;
  /** O Enter responde "não": para pergunta que aparece no meio da digitação e joga algo fora. */
  focoNoCancelar?: boolean;
}

interface AlertState {
  id: number;
  config: AlertConfig | ConfirmConfig;
  isConfirm: boolean;
  resolve: (value: boolean) => void;
}

interface CustomAlertContextType {
  showAlert: (message: string, config?: Partial<AlertConfig>) => Promise<void>;
  showConfirm: (message: string, config?: Partial<ConfirmConfig>) => Promise<boolean>;
}

const CustomAlertContext = createContext<CustomAlertContextType | null>(null);

let idCounter = 0;

export function CustomAlertProvider({ children }: { children: ReactNode }) {
  const [dialogs, setDialogs] = useState<AlertState[]>([]);

  const showAlert = useCallback((message: string, config?: Partial<AlertConfig>): Promise<void> => {
    return new Promise(resolve => {
      const id = ++idCounter;
      setDialogs(prev => [...prev, {
        id,
        config: { message, type: 'info', ...config },
        isConfirm: false,
        resolve: () => resolve(),
      }]);
    });
  }, []);

  const showConfirm = useCallback((message: string, config?: Partial<ConfirmConfig>): Promise<boolean> => {
    return new Promise(resolve => {
      const id = ++idCounter;
      setDialogs(prev => [...prev, {
        id,
        config: { message, type: 'warning', confirmLabel: 'Confirmar', cancelLabel: 'Cancelar', ...config },
        isConfirm: true,
        resolve,
      }]);
    });
  }, []);

  const dismiss = useCallback((id: number, result: boolean) => {
    setDialogs(prev => {
      const dialog = prev.find(d => d.id === id);
      if (dialog) dialog.resolve(result);
      return prev.filter(d => d.id !== id);
    });
  }, []);

  // ESC responde só ao aviso de cima: antes ele fechava o formulário que estava atrás.
  useFecharComEsc(dialogs.length > 0, () => dismiss(dialogs[dialogs.length - 1].id, false));

  // Segurar o Enter aperta uma vez só. Repetido, ele confirmaria a pergunta que acabou de abrir, com o foco já no
  // botão, ou apertaria de novo o botão que recebeu o foco de volta quando ela fechou.
  useEffect(() => {
    const repetido = (evento: KeyboardEvent) => {
      if (evento.key !== 'Enter' || !evento.repeat) return;
      if (evento.target instanceof Element && evento.target.closest('button, a[href], input')) evento.preventDefault();
    };
    window.addEventListener('keydown', repetido, true);
    return () => window.removeEventListener('keydown', repetido, true);
  }, []);

  return (
    <CustomAlertContext.Provider value={{ showAlert, showConfirm }}>
      {children}
      {dialogs.map(dialog => (
        <Dialogo key={dialog.id} dialog={dialog} responder={(sim) => dismiss(dialog.id, sim)} />
      ))}
    </CustomAlertContext.Provider>
  );
}

const ICONES: Record<AlertType, ReactNode> = {
  info: <Info size={16} />,
  success: <CheckCircle size={16} />,
  warning: <AlertTriangle size={16} />,
  error: <XCircle size={16} />,
};

function Dialogo({ dialog, responder }: { dialog: AlertState; responder: (sim: boolean) => void }) {
  const cfg = dialog.config as ConfirmConfig;
  const caixa = useRef<HTMLDivElement>(null);
  const padrao = useRef<HTMLButtonElement>(null);
  const id = useId();
  useCamada(true, caixa);
  // Janela que abre por baixo no mesmo instante (o orçamento que acabou de ser criado) leva o foco que o autoFocus deu, e
  // o Enter deixava de responder ao aviso. A camada traz o foco de volta para a caixa; daqui ele vai ao botão.
  useEffect(() => { if (document.activeElement === caixa.current) padrao.current?.focus({ preventScroll: true }); }, []);

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={() => responder(false)}
    >
      <div className="absolute inset-0 bg-black/25 backdrop-blur-md" />
      <div
        ref={caixa}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={cfg.title ? `${id}-titulo` : `${id}-texto`}
        aria-describedby={cfg.title ? `${id}-texto` : undefined}
        className="relative w-full max-w-sm overflow-hidden rounded-xl border border-neutral-200 bg-white outline-none"
        onClick={e => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => responder(false)}
          className="absolute right-3 top-3 inline-flex h-10 w-10 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:h-8 sm:w-8"
          aria-label="Fechar"
        >
          <X size={16} />
        </button>

        <div className="px-5 pb-2 pt-5">
          <div className="mb-3 flex h-8 w-8 items-center justify-center rounded-md bg-neutral-100 text-neutral-700">
            {ICONES[cfg.type || 'info']}
          </div>
          {cfg.title && (
            <h3 id={`${id}-titulo`} className="text-base font-semibold text-neutral-900">{cfg.title}</h3>
          )}
          <p id={`${id}-texto`} className="mt-1 text-sm leading-relaxed text-neutral-600 whitespace-pre-line">
            {cfg.message}
          </p>
        </div>

        <div className="flex justify-end gap-2 px-5 py-4">
          {dialog.isConfirm ? (
            <>
              <button
                type="button"
                ref={cfg.focoNoCancelar ? padrao : undefined}
                autoFocus={cfg.focoNoCancelar}
                onClick={() => responder(false)}
                className="h-10 rounded-md px-3 text-sm font-medium text-neutral-500 hover:bg-neutral-50 sm:h-9"
              >
                {cfg.cancelLabel || 'Cancelar'}
              </button>
              <button
                type="button"
                ref={cfg.focoNoCancelar ? undefined : padrao}
                autoFocus={!cfg.focoNoCancelar}
                onClick={() => responder(true)}
                className="h-10 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 sm:h-9"
              >
                {cfg.confirmLabel || 'Confirmar'}
              </button>
            </>
          ) : (
            <button
              type="button"
              ref={padrao}
              autoFocus
              onClick={() => responder(true)}
              className="h-10 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 sm:h-9"
            >
              OK
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function useCustomAlert() {
  const ctx = useContext(CustomAlertContext);
  if (!ctx) {
    return {
      showAlert: async (message: string) => { window.alert(message); },
      showConfirm: async (message: string) => window.confirm(message),
    };
  }
  return ctx;
}
