import { semAcento } from '@/lib/textoBusca';

/**
 * O nome é de consulta ou avaliação? Ao cadastrar o tratamento, a chave "Consulta ou avaliação" liga sozinha por ele,
 * com a mesma regra que marcou os que já existiam (20261129_orcamentos). Sem a chave, quem foi avaliado e não ganhou
 * orçamento não aparece em Oportunidades.
 */
export function pareceAvaliacao(nome: string): boolean {
  return /avalia|consulta/i.test(nome);
}

/**
 * Preço do procedimento na agenda: coberto pelo convênio usa a tabela do plano; o resto (Particular, sem
 * plano ou fora do convênio) usa o catálogo.
 */

export type PlanoTipo = { id: string; tipo: string | null };

/** Convênio como está cadastrado na unidade que atende. */
export type PlanoDaUnidade = PlanoTipo & { nome: string; ativo: boolean | null };

export type LinhaPreco = {
  plano_id: string;
  tratamento_id: string | number;
  valor: number | string | null;
  ativo: boolean;
};

/**
 * O convênio do paciente na unidade que atende. Ele é cadastrado por unidade: com o cadastro do paciente em outra, vale o
 * de mesmo nome daqui (`nomeDeFora` é o nome do de lá), que tem os preços daqui. null = Particular, ou não há aqui.
 */
export function planoNaUnidade(planos: PlanoDaUnidade[], doPaciente: string | null | undefined, nomeDeFora: string): PlanoDaUnidade | null {
  const doCadastro = doPaciente ? planos.find((p) => p.id === doPaciente) : undefined;
  if (doCadastro || !nomeDeFora) return doCadastro ?? null;
  const igual = (nome: string) => semAcento(nome).trim();
  return planos.find((p) => p.tipo !== 'particular' && p.ativo !== false && igual(p.nome) === igual(nomeDeFora)) ?? null;
}

export function valorNaAgenda(
  tratamento: { id: string | number; valor_sugerido?: number | string | null } | null | undefined,
  plano: PlanoTipo | null,
  linhas: LinhaPreco[],
): string | null {
  if (!tratamento) return null;
  if (plano && plano.tipo !== 'particular') {
    const linha = linhas.find(
      (item) => item.plano_id === plano.id && String(item.tratamento_id) === String(tratamento.id) && item.ativo,
    );
    // Coberto e sem preço na tabela do plano fica sem sugestão: não é o preço do particular.
    if (linha) return linha.valor == null || linha.valor === '' ? null : String(linha.valor);
  }
  if (tratamento.valor_sugerido == null || tratamento.valor_sugerido === '') return null;
  return String(tratamento.valor_sugerido);
}

export function tratamentosVisiveis<T extends { id: string | number }>(
  catalogo: T[],
  plano: PlanoTipo | null,
  linhas: LinhaPreco[],
): T[] {
  if (!plano || plano.tipo === 'particular') return catalogo;
  const cobertos = new Set(
    linhas.filter((item) => item.plano_id === plano.id && item.ativo).map((item) => String(item.tratamento_id)),
  );
  return catalogo.filter((item) => cobertos.has(String(item.id)));
}

/** O catálogo inteiro para este paciente: primeiro o que o convênio cobre, depois o resto, marcado. */
export function procedimentosDoPaciente<T extends { id: string | number }>(
  catalogo: T[],
  plano: PlanoTipo | null,
  linhas: LinhaPreco[],
): (T & { foraDoConvenio: boolean })[] {
  const cobertos = new Set(tratamentosVisiveis(catalogo, plano, linhas).map((item) => String(item.id)));
  const marcados = catalogo.map((item) => ({ ...item, foraDoConvenio: !cobertos.has(String(item.id)) }));
  return [...marcados.filter((item) => !item.foraDoConvenio), ...marcados.filter((item) => item.foraDoConvenio)];
}
