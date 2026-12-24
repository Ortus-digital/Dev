/** A ordem das etapas do Laboratório. Puro, sem banco. */

type Etapa = { ordem: number | null };

/**
 * Onde entra uma etapa nova: antes da de entrega. "Avançar" segue a ordem do quadro, e depois da entrega ninguém passaria
 * por ela. Vai para o fim a que também é de entrega, e a do quadro que não tem entrega nenhuma.
 *
 * `andam` são as que precisam de um número maior para dar lugar. O número não é a posição: etapa removida deixa um vago.
 */
export function lugarDaEtapaNova<T extends Etapa>(etapas: T[], ehEntrega: (etapa: T) => boolean, novaEhEntrega: boolean): {
  ordem: number;
  andam: { etapa: T; ordem: number }[];
} {
  const numero = (etapa: T | undefined) => Number(etapa?.ordem) || 0;
  let posicao = etapas.length;
  if (!novaEhEntrega) etapas.forEach((etapa, i) => { if (ehEntrega(etapa)) posicao = i; });
  const ordem = numero(etapas[posicao - 1]) + 1;
  const andam: { etapa: T; ordem: number }[] = [];
  let livre = ordem + 1;
  for (const etapa of etapas.slice(posicao)) {
    if (numero(etapa) < livre) andam.push({ etapa, ordem: livre });
    livre = Math.max(numero(etapa), livre) + 1;
  }
  return { ordem, andam };
}
