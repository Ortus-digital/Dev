'use client';

import { useState } from 'react';

/**
 * Número que só grava ao sair do campo (ou com Enter). Gravar a cada tecla passava por valores que a pessoa não
 * quis, como 0 e 1 no caminho até "1,5". Vazio ou fora do intervalo volta ao que estava.
 */
export default function CampoNumero({ valor, onGravar, maximo, minimo = 0, inteiro = false, disabled, className, rotulo }: {
  valor: number;
  onGravar: (valor: number) => void;
  maximo: number;
  minimo?: number;
  inteiro?: boolean;
  disabled?: boolean;
  className: string;
  rotulo: string;
}) {
  const [texto, setTexto] = useState<string | null>(null);
  function sair() {
    if (texto === null) return;
    setTexto(null);
    const lido = Number(texto.trim().replace(',', '.'));
    if (!texto.trim() || !Number.isFinite(lido) || lido < minimo || lido > maximo) return;
    const final = inteiro ? Math.round(lido) : Math.round(lido * 100) / 100;
    if (final !== valor) onGravar(final);
  }
  return (
    <input
      type="text"
      inputMode={inteiro ? 'numeric' : 'decimal'}
      aria-label={rotulo}
      value={texto ?? String(valor).replace('.', ',')}
      onChange={(e) => setTexto(e.target.value.replace(inteiro ? /\D/g : /[^\d.,]/g, '').slice(0, 6))}
      onBlur={sair}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      disabled={disabled}
      className={className}
    />
  );
}
