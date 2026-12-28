/**
 * Regra de mescla da ficha clínica (`pacientes.ficha_medica`).
 *
 * A ficha é um JSON só, e mais de uma pessoa mexe nela ao mesmo tempo. Por isso cada gravação
 * leva só a lista do que mudou, e cada parte tem a sua unidade:
 *   - odontograma: dente a dente;
 *   - marcacoes_hof e hof_fotos: item a item, pelo id;
 *   - condicoes e medicamentos: texto a texto (incluir e retirar);
 *   - texto_livre e anamnese (observações clínicas): o texto inteiro.
 *
 * `esperado` é o que a tela via antes de mudar. Se o banco já tem outra coisa ali, a alteração não
 * entra e volta em `conflitos`: quem decide é a tela.
 *
 * A mesma regra existe no banco (função `ficha_mesclar`, migration 20261224_prontuario). Os casos de
 * testes/ficha-mescla-casos.json rodam nas duas: mudou aqui, muda lá.
 */

/** Um passo do caminho: nome da parte, número do dente, ou `{ id }` para um item de lista. */
export type PassoDaFicha = string | { id: string };
export type FichaJson = Record<string, unknown>;
export type AlteracaoFicha = {
  caminho: PassoDaFicha[];
  valor?: unknown;
  /** O que a tela via ali antes de mudar; `null` = não havia nada. */
  esperado?: unknown;
  remover?: boolean;
  incluir?: string[];
  retirar?: string[];
};
export type ConflitoFicha = { caminho: PassoDaFicha[]; atual: unknown };
/** A ficha depois de gravar, com o carimbo da versão. */
export type FichaGravada = { ficha: FichaJson; updated_at: string | null; conflitos: ConflitoFicha[] };
/** Condições e medicamentos lidos do formato antigo do JSON (marcadores soltos, texto único). */
export type ListasAntigas = { condicoes?: string[]; medicamentos?: string[] };

type Item = Record<string, unknown>;

const TEXTOS = ['texto_livre', 'anamnese'] as const;
const LISTAS_DE_TEXTO = ['condicoes', 'medicamentos'] as const;
const LISTAS_DE_ITENS = ['marcacoes_hof', 'hof_fotos'] as const;

const objeto = (v: unknown): Item => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Item) : {});
const lista = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const chaveDoTexto = (t: unknown) => String(t).trim().toLowerCase();
const ouNulo = (v: unknown) => (v === undefined ? null : v);

/** Mesmo conteúdo, sem depender da ordem das chaves (como o jsonb). */
export function igual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => igual(item, b[i]));
  const x = a as Item;
  const y = b as Item;
  const chavesX = Object.keys(x).filter((k) => x[k] !== undefined);
  const chavesY = Object.keys(y).filter((k) => y[k] !== undefined);
  return chavesX.length === chavesY.length && chavesX.every((k) => y[k] !== undefined && igual(x[k], y[k]));
}

/** Textos aparados, sem vazios nem repetidos, na ordem em que vieram. */
export function limparTextos(valor: unknown): string[] {
  const vistos = new Set<string>();
  const saida: string[] = [];
  for (const item of lista(valor)) {
    if (typeof item !== 'string') continue;
    const chave = chaveDoTexto(item);
    if (!chave || vistos.has(chave)) continue;
    vistos.add(chave);
    saida.push(item.trim());
  }
  return saida;
}

/** Dente sem marcação nenhuma é o mesmo que dente ausente do JSON. */
function denteLimpo(valor: unknown): { cond: unknown; faces: Item } | null {
  const dente = objeto(valor);
  const cond = dente.cond || 'normal';
  const faces: Item = {};
  for (const [face, situacao] of Object.entries(objeto(dente.faces))) if (situacao) faces[face] = situacao;
  return cond === 'normal' && Object.keys(faces).length === 0 ? null : { cond, faces };
}

const idDe = (item: unknown) => objeto(item).id;
const mesmoId = (item: unknown, id: string) => idDe(item) != null && String(idDe(item)) === id;

function valorNoCaminho(ficha: FichaJson, caminho: PassoDaFicha[]): unknown {
  const parte = ficha[caminho[0] as string];
  const passo = caminho[1];
  if (passo === undefined) return parte;
  if (typeof passo === 'string') return objeto(parte)[passo];
  return lista(parte).find((item) => mesmoId(item, String(passo.id)));
}

/** Aplica as alterações sobre a ficha, sem mudar o objeto recebido. */
export function aplicarAlteracoes(
  fichaAtual: FichaJson | null | undefined,
  alteracoes: AlteracaoFicha[],
): { ficha: FichaJson; conflitos: ConflitoFicha[]; mudou: boolean } {
  const original = objeto(fichaAtual);
  const ficha: FichaJson = { ...original };
  const conflitos: ConflitoFicha[] = [];
  for (const item of alteracoes) {
    const chave = item.caminho[0] as string;
    const passo = item.caminho[1];
    const atual = valorNoCaminho(ficha, item.caminho);
    const novo = item.remover ? undefined : item.valor;

    if (item.incluir || item.retirar) {
      const fora = new Set(lista(item.retirar).map(chaveDoTexto));
      const ficam = lista(ficha[chave]).filter((t) => typeof t === 'string' && !fora.has(chaveDoTexto(t)));
      ficha[chave] = limparTextos([...ficam, ...lista(item.incluir)]);
      continue;
    }
    if ('esperado' in item && !igual(atual, item.esperado)) {
      // Já está como a pessoa quer: não há o que decidir.
      if (!igual(atual, novo)) conflitos.push({ caminho: item.caminho, atual: ouNulo(atual) });
      continue;
    }

    if (passo === undefined) {
      if (item.remover) delete ficha[chave];
      else ficha[chave] = novo;
    } else if (typeof passo === 'string') {
      const parte = { ...objeto(ficha[chave]) };
      if (item.remover) delete parte[passo];
      else parte[passo] = novo;
      ficha[chave] = parte;
    } else {
      const itens = lista(ficha[chave]);
      const id = String(passo.id);
      if (item.remover) ficha[chave] = itens.filter((x) => !mesmoId(x, id));
      else ficha[chave] = itens.some((x) => mesmoId(x, id)) ? itens.map((x) => (mesmoId(x, id) ? novo : x)) : [...itens, novo];
    }
  }
  return { ficha, conflitos, mudou: !igual(original, ficha) };
}

function idsUnicos(itens: unknown[]): boolean {
  const ids = itens.map(idDe);
  return ids.every((id) => id != null && id !== '') && new Set(ids.map(String)).size === ids.length;
}

/** O que mudou de `base` (a ficha como está no banco) para `tela`. Só olha as partes que a tela informou. */
export function diferencas(base: FichaJson | null | undefined, tela: FichaJson, antigas: ListasAntigas = {}): AlteracaoFicha[] {
  const antes = objeto(base);
  const saida: AlteracaoFicha[] = [];

  if (tela.odontograma !== undefined) {
    const dentesAntes = objeto(antes.odontograma);
    const dentesAgora = objeto(tela.odontograma);
    for (const num of new Set([...Object.keys(dentesAntes), ...Object.keys(dentesAgora)])) {
      const para = denteLimpo(dentesAgora[num]);
      if (igual(denteLimpo(dentesAntes[num]), para)) continue;
      const esperado = ouNulo(dentesAntes[num]);
      saida.push(para
        ? { caminho: ['odontograma', num], valor: { ...objeto(dentesAntes[num]), ...para }, esperado }
        : { caminho: ['odontograma', num], remover: true, esperado });
    }
  }

  for (const chave of TEXTOS) {
    if (tela[chave] == null) continue;
    const de = typeof antes[chave] === 'string' ? antes[chave] : '';
    if (de !== tela[chave]) saida.push({ caminho: [chave], valor: tela[chave], esperado: ouNulo(antes[chave]) });
  }

  for (const chave of LISTAS_DE_TEXTO) {
    if (tela[chave] == null) continue;
    const para = limparTextos(tela[chave]);
    const de = limparTextos(Array.isArray(antes[chave]) ? antes[chave] : antigas[chave]);
    const tem = (itens: string[], texto: string) => itens.some((t) => chaveDoTexto(t) === chaveDoTexto(texto));
    const incluir = para.filter((t) => !tem(de, t));
    const retirar = de.filter((t) => !tem(para, t));
    if (!incluir.length && !retirar.length) continue;
    // Formato antigo: a lista nasce inteira, com o que ele já dizia.
    saida.push(Array.isArray(antes[chave])
      ? { caminho: [chave], incluir, retirar }
      : { caminho: [chave], valor: para, esperado: ouNulo(antes[chave]) });
  }

  for (const chave of LISTAS_DE_ITENS) {
    if (tela[chave] === undefined) continue;
    const de = lista(antes[chave]);
    const para = lista(tela[chave]);
    if (!idsUnicos(de) || !idsUnicos(para)) {
      // Linha antiga sem id: não há como apontar o item, vai a lista inteira.
      if (!igual(de, para)) saida.push({ caminho: [chave], valor: para, esperado: ouNulo(antes[chave]) });
      continue;
    }
    const porId = new Map(de.map((item) => [String(idDe(item)), item]));
    // Ponto se corrige: vai junto o que a tela via, e a dose que outra pessoa acabou de mudar não volta calada. Foto só
    // entra e sai, e a antiga leva a imagem dentro dela: não vai.
    const visto = (item: unknown) => (chave === 'marcacoes_hof' ? { esperado: ouNulo(item) } : {});
    for (const item of para) {
      const id = String(idDe(item));
      if (!igual(porId.get(id), item)) saida.push({ caminho: [chave, { id }], valor: item, ...visto(porId.get(id)) });
      porId.delete(id);
    }
    for (const [id, item] of porId) saida.push({ caminho: [chave, { id }], remover: true, ...visto(item) });
  }
  return saida;
}

/**
 * Duas pessoas escreveram no mesmo campo a partir do mesmo texto, e nada se perde: quem só
 * acrescentou no fim tem o acréscimo levado para o texto da outra; quando as duas mudaram o miolo,
 * os dois textos ficam, um embaixo do outro.
 */
export function juntarTextos(base: string, deles: string, meu: string): string {
  if (deles === meu || meu === base) return deles;
  if (deles === base) return meu;
  const emendar = (texto: string, resto: string) => (!texto || /\s$/.test(texto) || /^\s/.test(resto) ? texto + resto : `${texto}\n${resto}`);
  if (meu.startsWith(base)) return emendar(deles, meu.slice(base.length));
  if (deles.startsWith(base)) return emendar(meu, deles.slice(base.length));
  return `${deles}\n\n${meu}`;
}
