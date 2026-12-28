import type { RespostaAnamnese } from '@/lib/anamneseModelos';

type Respostas = Record<string, RespostaAnamnese>;

/** Resposta é um texto, ou sim/não com um texto. Mais nada entra no prontuário: esta página é aberta. */
export function soRespostas(vindas: object): Respostas {
  const texto = (v: unknown) => (typeof v === 'string' ? v : '');
  return Object.fromEntries(Object.entries(vindas).flatMap(([pergunta, r]): [string, RespostaAnamnese][] => {
    if (typeof r === 'string') return [[pergunta, r]];
    return r && typeof r === 'object' ? [[pergunta, { sim_nao: texto(r.sim_nao), texto: texto(r.texto) }]] : [];
  }));
}

/** O link vale uma vez só: em branco ele se gastaria sem dizer nada à clínica. */
export const algoRespondido = (respostas: Respostas): boolean =>
  Object.values(respostas).some((r) => Boolean(typeof r === 'string' ? r.trim() : r.sim_nao || r.texto.trim()));
