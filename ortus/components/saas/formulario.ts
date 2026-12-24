import { useEffect, useRef, useState } from 'react';

/** Campo que a pessoa já mexeu fica como está; os outros acompanham o que mudou no banco. */
export function juntarFormulario<T extends object>(atual: T, antes: T, novo: T): T {
  const saida = { ...novo };
  for (const campo of Object.keys(novo) as (keyof T)[]) {
    if (atual[campo] !== antes[campo]) saida[campo] = atual[campo];
  }
  return saida;
}

/**
 * Formulário que continua aberto enquanto o painel relê os dados. `doBanco` tem de ser estável
 * (useMemo): cada valor novo atualiza só o que a pessoa não mexeu.
 */
export function useFormularioDoBanco<T extends object>(doBanco: T) {
  const lido = useRef(doBanco);
  const [inicial, setInicial] = useState(doBanco);
  const [form, setForm] = useState(doBanco);
  useEffect(() => {
    if (lido.current === doBanco) return;
    const antes = lido.current;
    lido.current = doBanco;
    setInicial(doBanco);
    setForm((atual) => juntarFormulario(atual, antes, doBanco));
  }, [doBanco]);
  return { form, setForm, inicial };
}
