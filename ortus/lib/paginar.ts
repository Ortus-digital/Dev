/**
 * Leitura paginada para somas e funis.
 *
 * O PostgREST devolve no máximo 1000 linhas por pedido e não avisa quando
 * corta. Quem soma valores ou monta funis precisa ler tudo: este helper pede
 * página por página (`range`) até a página vir incompleta.
 *
 * Funciona com `dados.from(...)` (nuvem e banco local do desktop), porque só
 * usa `range`, que os dois entendem.
 */

type Resposta<T> = { data: T[] | null; error: { message: string; code?: string } | null };

export type MontarPagina<T> = (de: number, ate: number) => PromiseLike<Resposta<T>>;

/**
 * Lê todas as páginas. `montar(de, ate)` precisa devolver a mesma consulta
 * com `.range(de, ate)` no fim e uma ordem estável (com desempate pela chave).
 */
export async function lerTudo<T>(
  montar: MontarPagina<T>,
  { tamanho = 1000, maximo = 50000 }: { tamanho?: number; maximo?: number } = {},
): Promise<T[]> {
  const todas: T[] = [];
  for (let de = 0; de < maximo; de += tamanho) {
    const { data, error } = await montar(de, de + tamanho - 1);
    // O código vai junto: é por ele que fraseDeErro escolhe a frase.
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    const pagina = data || [];
    todas.push(...pagina);
    if (pagina.length < tamanho) return todas;
  }
  // Parar aqui devolveria uma parte com cara de total: melhor dizer que não coube.
  throw Object.assign(new Error('Há registros demais para mostrar de uma vez. Escolha um período menor ou uma clínica só.'), { code: 'P0001' });
}

/** Divide uma lista de ids em blocos (o banco local recusa `in` com mais de 900 itens). */
export function emBlocos<T>(lista: T[], tamanho = 400): T[][] {
  const blocos: T[][] = [];
  for (let i = 0; i < lista.length; i += tamanho) blocos.push(lista.slice(i, i + tamanho));
  return blocos;
}
