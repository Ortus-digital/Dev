import { dados as tabelas } from '@/lib/local/consulta';
import { aoSairDaConta } from '@/lib/rascunhos';

type Linha = Record<string, unknown>;

/** Inclusões que ficaram sem resposta: o id que cada uma levou, pelo conteúdo. */
const semResposta = new Map<string, string>();
/** O mesmo para as tabelas em que o id é do banco: quando a primeira tentativa saiu, pelo conteúdo. */
const tentadas = new Map<string, number>();
/** Linhas que esta janela sabe que gravou: dois débitos iguais lançados de propósito são dois. */
const sabidas = new Set<string>();
const esquecer = () => { semResposta.clear(); tentadas.clear(); sabidas.clear(); };

/**
 * Inclui um registro no banco da nuvem. Quando a internet cai no meio, ninguém sabe se ele entrou, e a pessoa toca de
 * novo: o mesmo conteúdo vai com o mesmo id, e a segunda tentativa acha a primeira em vez de gravar em dobro.
 * `conteudo` = o que identifica a tentativa, quando a linha leva algo que muda a cada toque (a hora da emissão).
 */
export async function incluir(tabela: string, linha: Linha, conteudo: unknown = linha): Promise<Linha> {
  aoSairDaConta(esquecer);
  const chave = JSON.stringify([tabela, conteudo]);
  const deAntes = semResposta.get(chave);
  const id = deAntes ?? crypto.randomUUID();
  semResposta.set(chave, id);

  const { data, error } = await tabelas.from(tabela).insert({ id, legacy_id: Date.now().toString(), ...linha }).select('*').single();
  if (error && deAntes && error.code === '23505') {
    const achada = await tabelas.from(tabela).select('*').eq('id', id).maybeSingle();
    if (achada.error) throw achada.error;
    if (achada.data) {
      semResposta.delete(chave);
      return achada.data as Linha;
    }
  }
  // Erro com código é o banco respondendo que não gravou. Sem código, a resposta é que não chegou.
  if (!error || error.code) semResposta.delete(chave);
  if (error) throw error;
  return data as Linha;
}

/** O conteúdo de uma tentativa. O encaixe é a resposta a uma pergunta da tela, e muda de um toque para o outro. */
const conteudoDe = (tabela: string, linha: Linha) => JSON.stringify([tabela, { ...linha, encaixe: undefined }]);
function gravou(tabela: string, linha: Linha, gravada: Linha): Linha {
  tentadas.delete(conteudoDe(tabela, linha));
  sabidas.add(`${tabela}:${gravada.id}`);
  return gravada;
}

/**
 * A linha que uma tentativa sem resposta pode ter gravado; null = não houve tentativa igual, ou ela não chegou ao banco.
 * Quem confere alguma coisa antes de gravar (o horário da consulta) pergunta aqui primeiro, senão esbarra na própria linha.
 */
export async function acharSemResposta(tabela: string, linha: Linha, iguais: string[]): Promise<Linha | null> {
  const saiu = tentadas.get(conteudoDe(tabela, linha));
  if (saiu === undefined) return null;
  // Dez minutos de folga: o relógio do computador não é o do banco.
  let busca = tabelas.from(tabela).select('*').gte('created_at', new Date(saiu - 600_000).toISOString());
  for (const coluna of iguais) busca = linha[coluna] == null ? busca.is(coluna, null) : busca.eq(coluna, linha[coluna]);
  const { data, error } = await busca.limit(20);
  if (error) throw error;
  const achada = ((data as Linha[] | null) ?? []).find((l) => !sabidas.has(`${tabela}:${l.id}`));
  return achada ? gravou(tabela, linha, achada) : null;
}

/**
 * Débito, lançamento, consulta e tarefa, em que quem dá o id é o banco: depois de uma tentativa sem resposta, o toque
 * seguinte com o mesmo conteúdo procura a linha que a primeira pode ter gravado, antes de gravar outra. `iguais` = as
 * colunas que dizem que é a mesma, com quem lançou, quando a linha diz: o lançamento igual de outra pessoa é outro.
 */
export async function incluirSemDobrar(tabela: string, linha: Linha, iguais: string[]): Promise<Linha> {
  aoSairDaConta(esquecer);
  const achada = await acharSemResposta(tabela, linha, iguais);
  if (achada) return achada;
  const chave = conteudoDe(tabela, linha);
  if (!tentadas.has(chave)) tentadas.set(chave, Date.now());
  const { data, error } = await tabelas.from(tabela).insert(linha).select('*').single();
  if (error?.code) tentadas.delete(chave);
  if (error) throw error;
  return gravou(tabela, linha, data as Linha);
}
