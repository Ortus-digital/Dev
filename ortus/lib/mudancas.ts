/**
 * Edição que grava só o que a pessoa mudou. O popup mostra a linha de quando abriu; mandando tudo, quem salva por último
 * desfaz o que outra pessoa mudou nesse meio-tempo, sem ninguém perceber. Puro, sem banco.
 */

const vazio = (v: unknown) => v === null || v === undefined || v === '';

/** O banco guarda o objeto com as chaves em outra ordem: compara sem olhar a ordem delas. */
const canonico = (v: unknown) => JSON.stringify(v, (_chave, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** Vazio, nulo e ausente são a mesma coisa; número e texto do mesmo número também (o banco devolve ids como número). */
export function mesmoValor(a: unknown, b: unknown): boolean {
  if (vazio(a) || vazio(b)) return vazio(a) && vazio(b);
  if (typeof a === 'object' || typeof b === 'object') return canonico(a) === canonico(b);
  return String(a) === String(b);
}

/** Os campos de `novo` que são diferentes do que estava gravado em `antes`. */
export function soOQueMudou<T extends Record<string, unknown>>(
  novo: T, antes: Record<string, unknown>, igual: (campo: string, a: unknown, b: unknown) => boolean = (_campo, a, b) => mesmoValor(a, b),
): Partial<T> {
  return Object.fromEntries(Object.entries(novo).filter(([campo, valor]) => !igual(campo, valor, antes[campo]))) as Partial<T>;
}

/**
 * Uma gravação de cada vez, na ordem dos toques. Dois "Avançar" seguidos no mesmo cartão saem juntos, e o segundo, que
 * confere a etapa no banco, chegava antes de o primeiro terminar e era recusado.
 */
export function criarFila(): <T>(gravar: () => PromiseLike<T>) => Promise<T> {
  let ultima: Promise<unknown> = Promise.resolve();
  return (gravar) => {
    const vez = ultima.then(gravar);
    ultima = vez.then(() => undefined, () => undefined);
    return vez;
  };
}
