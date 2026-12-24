'use client';

import { useEffect, useId, useLayoutEffect, useState, useRef, KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { avisarMudanca, useFecharComEsc } from '@/components/ui/popup';

type TagInputProps = {
  value: string[];
  onChange: (tags: string[]) => void;
  suggestions?: string[];
  placeholder?: string;
  className?: string;
};

/** Dois Backspace mais perto do que isto são a mesma tecla segurada. */
const SEGURANDO_MS = 600;

export default function TagInput({
  value,
  onChange,
  suggestions = [],
  placeholder = 'Digite e pressione Enter',
  className = '',
}: TagInputProps) {
  const [input, setInput] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  /** Sugestão escolhida com as setas. Sem ela, vale o que a pessoa escreveu. */
  const [destacada, setDestacada] = useState<string | null>(null);
  /** O que estava na tela ao sair do campo (ver sair). */
  const [parada, setParada] = useState<{ tags: string[]; sugestoes: string[]; texto: string } | null>(null);
  /** Quando o Backspace apagou alguma coisa por último. */
  const apagouEm = useRef(-Infinity);
  const inputRef = useRef<HTMLInputElement>(null);
  const caixaRef = useRef<HTMLDivElement>(null);
  const listaRef = useRef<HTMLUListElement>(null);
  const idLista = useId();

  const normalized = (s: string) => s.trim().toLowerCase();
  const alreadyHas = (tag: string) => value.some((t) => normalized(t) === normalized(tag));

  const filteredSuggestions = suggestions.filter(
    (s) =>
      !alreadyHas(s) &&
      normalized(s).includes(normalized(input)) &&
      input.trim().length > 0,
  );
  const visiveis = parada ? parada.sugestoes : showSuggestions ? filteredSuggestions.slice(0, 8) : [];

  // ESC fecha só as sugestões; o popup que está embaixo continua aberto.
  useFecharComEsc(!parada && visiveis.length > 0, () => { setShowSuggestions(false); setDestacada(null); });

  useEffect(() => {
    if (!parada) return;
    const timer = window.setTimeout(() => setParada(null), 200);
    return () => window.clearTimeout(timer);
  }, [parada]);

  // A lista rola por dentro no computador: a escolhida com as setas fica à vista.
  useEffect(() => {
    if (destacada) listaRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [destacada]);

  function addTag(raw: string) {
    const tag = raw.trim();
    setInput('');
    setShowSuggestions(false);
    setDestacada(null);
    if (!tag || alreadyHas(tag)) return;
    onChange([...value, tag]);
    avisarMudanca(caixaRef.current);
  }

  function removeTag(index: number) {
    onChange(value.filter((_, i) => i !== index));
    avisarMudanca(caixaRef.current);
  }

  /**
   * O que entra com Enter ou ao sair do campo: a sugestão escolhida com as setas ou, sem nenhuma, o que a pessoa
   * escreveu. A primeira da lista nunca entra sozinha: "Insulina" viraria "Insulina NPH" no prontuário.
   */
  const aGravar = () => destacada ?? suggestions.find((s) => normalized(s) === normalized(input)) ?? input;

  /**
   * Sair do campo guarda o que foi escrito: a alergia digitada sem o Enter sumia. O desenho espera o clique terminar,
   * porque a lista muda de altura e o botão clicado escapava de baixo do dedo.
   */
  function sair() {
    // Trocou de janela, e não de campo: ela volta e continua escrevendo.
    if (document.activeElement === inputRef.current) return;
    if (!input.trim()) { setShowSuggestions(false); return; }
    setParada({ tags: value, sugestoes: visiveis, texto: input });
    addTag(aGravar());
  }

  // O voltar do celular tira o campo da tela sem ninguém sair dele: o que está escrito entra antes, enquanto a ficha
  // ainda grava (por isso useLayoutEffect).
  const aoSumir = useRef<() => void>(() => undefined);
  useEffect(() => { aoSumir.current = () => addTag(aGravar()); });
  useLayoutEffect(() => () => aoSumir.current(), []);
  // Recarregar e fechar não dão tempo de gravar: perguntam.
  const porEntrar = input.trim() !== '';
  useEffect(() => {
    if (!porEntrar) return;
    const perguntar = (evento: BeforeUnloadEvent) => evento.preventDefault();
    window.addEventListener('beforeunload', perguntar);
    return () => window.removeEventListener('beforeunload', perguntar);
  }, [porEntrar]);

  /** Setas: desce da caixa para as sugestões e volta para o próprio texto. */
  function andar(passo: 1 | -1) {
    const indice = visiveis.indexOf(destacada ?? '') + passo;
    setDestacada(indice < 0 ? null : visiveis[Math.min(indice, visiveis.length - 1)]);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      addTag(aGravar());
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && filteredSuggestions.length > 0) {
      e.preventDefault();
      if (visiveis.length > 0) andar(e.key === 'ArrowDown' ? 1 : -1);
      else setShowSuggestions(true);
    } else if (e.key === 'Backspace' && !input && value.length > 0) {
      // Só num toque novo: quem segura a tecla para apagar o que escreveu não apaga junto as alergias já registradas. No
      // celular a tecla segurada chega como vários toques.
      const segurando = e.repeat || e.timeStamp - apagouEm.current < SEGURANDO_MS;
      apagouEm.current = e.timeStamp;
      if (!segurando) onChange(value.slice(0, -1));
    }
  }

  return (
    <div ref={caixaRef} className={`flex min-h-0 flex-1 flex-col ${className}`}>
      <div
        className="flex h-10 shrink-0 cursor-text items-center rounded-md border border-neutral-200 bg-white px-3 focus-within:border-neutral-900"
        onClick={() => inputRef.current?.focus()}
      >
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={visiveis.length > 0}
          aria-controls={idLista}
          aria-activedescendant={destacada ? `${idLista}-${visiveis.indexOf(destacada)}` : undefined}
          value={parada?.texto ?? input}
          onChange={(e) => {
            if (e.target.value.length < input.length) apagouEm.current = e.timeStamp;
            setInput(e.target.value);
            setShowSuggestions(true);
            setDestacada(null);
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => { setParada(null); setShowSuggestions(true); }}
          onBlur={sair}
          placeholder={placeholder}
          className="h-full w-full bg-transparent text-sm text-neutral-900 outline-none placeholder:text-neutral-400"
        />
      </div>
      {/* No celular a lista (no máximo 8) aparece inteira, sem caixa de rolagem dentro da página que já rola. */}
      {visiveis.length > 0 && (
        <ul ref={listaRef} id={idLista} role="listbox" className="mt-2 shrink-0 rounded-md border border-neutral-200 bg-white py-1 sm:max-h-40 sm:overflow-y-auto">
          {visiveis.map((s, i) => (
            <li key={s} role="presentation">
              <button
                type="button"
                id={`${idLista}-${i}`}
                role="option"
                aria-selected={s === destacada}
                tabIndex={-1}
                className={`w-full px-3 py-2.5 text-left text-sm sm:py-2 ${s === destacada ? 'bg-neutral-900 text-white' : 'text-neutral-800 hover:bg-neutral-50'}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  addTag(s);
                }}
              >
                {s}
              </button>
            </li>
          ))}
        </ul>
      )}
      <ul className="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto">
        {(parada?.tags ?? value).map((tag, i) => (
          <li
            key={`${tag}-${i}`}
            className="flex items-center justify-between gap-2 rounded-md border border-neutral-100 bg-neutral-50 pl-2.5 sm:px-2.5 sm:py-1.5"
          >
            <span className="min-w-0 truncate text-sm font-medium text-neutral-800">{tag}</span>
            {/* No celular o X ocupa 40x40 na ponta da etiqueta (a linha fica com 42px); do sm em diante volta a 18px. */}
            <button
              type="button"
              onClick={() => removeTag(i)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-white hover:text-neutral-900 sm:h-auto sm:w-auto sm:p-0.5"
              aria-label={`Remover ${tag}`}
            >
              <X size={14} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
