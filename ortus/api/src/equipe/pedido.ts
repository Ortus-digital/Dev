/** O texto de um campo do pedido, sem espaço nas pontas e do tamanho que cabe. O que não é texto vira vazio. */
export const texto = (valor: unknown, maximo: number): string => (typeof valor === 'string' ? valor.trim().slice(0, maximo) : '');

/** Um número de registro: inteiro e maior que zero, ou `null`. */
export const numero = (valor: unknown): number | null => {
  const n = typeof valor === 'string' || typeof valor === 'number' ? Number(valor) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** Uma lista de números de registro, sem repetir. `null` se não é lista ou se algum não serve. */
export function numeros(valor: unknown): number[] | null {
  if (!Array.isArray(valor)) return null;
  const lista = [...new Set(valor.map(numero))];
  return lista.includes(null) ? null : (lista as number[]);
}
