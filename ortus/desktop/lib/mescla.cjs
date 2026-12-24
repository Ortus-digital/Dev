'use strict';

/**
 * Mescla de edições feitas em lugares diferentes. Só funções puras: não lê
 * banco, relógio nem rede.
 *
 * Uma "mudança" diz, por coluna, de que valor a pessoa partiu e em que valor
 * deixou:
 *   { telefone: { de: '829', para: '821' } }
 * Coluna JSON (ficha clínica, respostas, configuração) guarda só o que mudou
 * lá dentro, por caminho:
 *   { ficha_medica: { json: [{ caminho: ['odontograma', '16'], de: …, para: … }] } }
 * `de` ausente = não existia; `para` ausente = foi retirado; `nasce` = a lista de
 * textos passou a existir (os textos dela vêm em seguida, um a um).
 *
 * As unidades da ficha são as mesmas de lib/fichaMescla.ts e da função
 * `ficha_mesclar` do banco: dente a dente, marcação e foto pelo id, condição e
 * medicamento texto a texto. Mudou lá, muda aqui.
 */

function ehObjeto(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

const tem = (objeto, chave) => Object.prototype.hasOwnProperty.call(objeto, chave);

/** Igualdade de valores já convertidos, sem depender da ordem das chaves. */
function igual(a, b) {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return (a ?? null) === (b ?? null);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((item, i) => igual(item, b[i]));
  const chavesA = Object.keys(a);
  const chavesB = Object.keys(b);
  return chavesA.length === chavesB.length && chavesA.every((chave) => tem(b, chave) && igual(a[chave], b[chave]));
}

/** Lista em que cada item é um objeto com `id` próprio (marcações, fotos): mescla item a item. */
function listaPorId(valor) {
  if (!Array.isArray(valor)) return false;
  const ids = new Set();
  for (const item of valor) {
    if (!ehObjeto(item) || (typeof item.id !== 'string' && typeof item.id !== 'number')) return false;
    ids.add(String(item.id));
  }
  return ids.size === valor.length;
}

/** Quem está nas duas listas aparece na mesma ordem? Trocar a ordem é mudar a lista, não os itens. */
function mesmaOrdem(antes, depois) {
  const comuns = (de, em) => [...de.keys()].filter((id) => em.has(id));
  return igual(comuns(antes, depois), comuns(depois, antes));
}

const LISTAS_DE_TEXTO = new Set(['condicoes', 'medicamentos']);
const chaveDoTexto = (texto) => String(texto).trim().toLowerCase();
const soTextos = (valor) => Array.isArray(valor) && valor.every((item) => typeof item === 'string');
const porTexto = (lista) => new Map((lista ?? []).map((texto) => [chaveDoTexto(texto), texto]));

/** O caminho é o da lista de textos inteira, e não o de um texto dela. */
const ehListaDeTextos = (caminho) => LISTAS_DE_TEXTO.has(caminho.at(-1));

/** Dente e item de lista mudam inteiros: metade de um com metade do outro não quer dizer nada. */
function ehUnidade(caminho) {
  return ehObjeto(caminho.at(-1)) || (caminho.length === 2 && caminho[0] === 'odontograma');
}

/** Partes da ficha em que vazio quer dizer o mesmo que não ter. */
const VAZIO_E_NADA = new Set(['odontograma', 'marcacoes_hof', 'hof_fotos']);
/** Parte da ficha com o registro clínico de mais de uma pessoa: dentes, marcações, fotos, condições, medicamentos. */
const ehParteDaFicha = (caminho) => caminho.length === 1 && (VAZIO_E_NADA.has(caminho[0]) || LISTAS_DE_TEXTO.has(caminho[0]));

/**
 * De que valor parte o pedaço que nasce agora. Na ficha em branco, o primeiro dente de uma pessoa não disputa com o
 * primeiro dente de outra: cada dente, marcação e foto vale por si. Vazio que a pessoa escolheu (lista de taxas sem
 * nenhuma) continua sendo uma mudança.
 */
function deOndeNasce(para, caminho) {
  if (para === null || typeof para !== 'object') return undefined;
  if (caminho.length && !Object.keys(para).length && !VAZIO_E_NADA.has(caminho.at(-1))) return undefined;
  if (ehObjeto(para)) return {};
  return listaPorId(para) ? [] : undefined;
}

/** Ficha de formato antigo guardava cada condição como marcador solto: `{ "Gestante": true }`. */
const temCondicaoSolta = (ficha) => ehObjeto(ficha) && Object.values(ficha).some((valor) => valor === true);

/** O que mudou de `antes` para `para`, em caminhos. `raiz` é o valor inteiro de antes. */
function diferenca(antes, para, caminho = [], raiz = antes) {
  if (igual(antes, para) && (antes === undefined) === (para === undefined)) return [];
  if (!ehUnidade(caminho)) {
    const de = antes == null && caminho.length < 2 ? deOndeNasce(para, caminho) ?? antes : antes;
    if (ehObjeto(de) && ehObjeto(para)) {
      const saida = [];
      for (const chave of new Set([...Object.keys(de), ...Object.keys(para)])) {
        saida.push(...diferenca(tem(de, chave) ? de[chave] : undefined, tem(para, chave) ? para[chave] : undefined, [...caminho, chave], raiz));
      }
      return saida;
    }
    if (listaPorId(de) && listaPorId(para)) {
      const tinha = new Map(de.map((item) => [String(item.id), item]));
      const ficou = new Map(para.map((item) => [String(item.id), item]));
      if (mesmaOrdem(tinha, ficou)) {
        const saida = [];
        for (const [id, item] of tinha) saida.push(...diferenca(item, ficou.get(id), [...caminho, { id }]));
        for (const [id, item] of ficou) if (!tinha.has(id)) saida.push(...diferenca(undefined, item, [...caminho, { id }]));
        return saida;
      }
    }
    if (ehListaDeTextos(caminho) && soTextos(de ?? []) && soTextos(para ?? [])) {
      const tinha = porTexto(de);
      const ficou = porTexto(para);
      // A lista que nasce, mesmo vazia, é uma mudança: é ela que tira da ficha as condições soltas do formato antigo.
      const nasce = de == null && para != null
        ? [{ caminho, ...(antes === null ? { de: null } : {}), para: [], nasce: true, ...(temCondicaoSolta(raiz) ? { soltas: true } : {}) }] : [];
      return [
        ...nasce,
        ...[...tinha].filter(([chave]) => !ficou.has(chave)).map(([texto, valor]) => ({ caminho: [...caminho, { texto }], de: valor })),
        ...[...ficou].filter(([chave]) => chave && !tinha.has(chave)).map(([texto, valor]) => ({ caminho: [...caminho, { texto }], para: valor.trim() })),
      ];
    }
  }
  const mudanca = { caminho };
  if (antes !== undefined) mudanca.de = antes;
  if (para !== undefined) mudanca.para = para;
  return [mudanca];
}

/** O item da lista que o passo aponta: pelo `id`, ou pelo próprio texto. */
const noPasso = (item, passo) => ('texto' in passo
  ? typeof item === 'string' && chaveDoTexto(item) === passo.texto
  : ehObjeto(item) && String(item.id) === String(passo.id));

function ler(raiz, caminho) {
  let atual = raiz;
  for (const passo of caminho) {
    if (atual == null) return undefined;
    if (ehObjeto(passo)) atual = Array.isArray(atual) ? atual.find((item) => noPasso(item, passo)) : undefined;
    else atual = ehObjeto(atual) && tem(atual, passo) ? atual[passo] : undefined;
  }
  return atual;
}

/** Devolve uma cópia de `raiz` com `valor` no caminho (`undefined` retira). Cria os níveis que faltarem. */
function escrever(raiz, caminho, valor) {
  if (!caminho.length) return valor;
  const [passo, ...resto] = caminho;
  if (ehObjeto(passo)) {
    const lista = Array.isArray(raiz) ? [...raiz] : [];
    const i = lista.findIndex((item) => noPasso(item, passo));
    const novo = escrever(i >= 0 ? lista[i] : undefined, resto, valor);
    if (novo === undefined) {
      if (i >= 0) lista.splice(i, 1);
    } else if (i >= 0) lista[i] = novo;
    else lista.push(novo);
    return lista;
  }
  const objeto = ehObjeto(raiz) ? { ...raiz } : {};
  const novo = escrever(tem(objeto, passo) ? objeto[passo] : undefined, resto, valor);
  if (novo === undefined) delete objeto[passo];
  else objeto[passo] = novo;
  return objeto;
}

/** Refaz uma lista de caminhos sobre um valor. */
const refazer = (valor, lista) => lista.reduce((v, m) => escrever(v, m.caminho, m.para), valor ?? {});
/** Desfaz: volta ao que era antes da lista de caminhos. */
const desfazer = (valor, lista) => lista.reduceRight((v, m) => escrever(v, m.caminho, m.de), valor ?? {});

/**
 * O que uma gravação mudou de fato. `colunas` são as que a tela informou.
 * @param {{ pk: string, colunas: Record<string, string> }} t
 */
function mudancasDe(t, antes, depois, colunas) {
  const saida = {};
  for (const coluna of colunas) {
    if (!(coluna in t.colunas) || coluna === 'updated_at' || coluna === t.pk) continue;
    const de = antes?.[coluna] ?? null;
    const para = depois?.[coluna] ?? null;
    if (igual(de, para)) continue;
    if (t.colunas[coluna] === 'json' && para !== null && (de !== null || ehObjeto(para))) {
      const json = diferenca(de, para);
      if (json.length) saida[coluna] = { json };
    } else saida[coluna] = { de, para };
  }
  return saida;
}

/** Um caminho está dentro do outro? `['anamnese', 'queixa']` está dentro de `['anamnese']`. */
const dentroDe = (caminho, pai) => pai.length < caminho.length && pai.every((passo, n) => igual(passo, caminho[n]));
const valeAlgo = (m) => !(igual(m.de, m.para) && ('de' in m) === ('para' in m));

/** O mesmo pedaço mudado duas vezes vira uma mudança só: de onde partiu até onde chegou. */
function juntarCaminhos(primeira, segunda) {
  let saida = [...primeira];
  for (const nova of segunda) {
    // Mexeu dentro de um pedaço que a primeira tinha criado ou trocado inteiro: continua sendo o mesmo pedaço. Lista de
    // textos fica de fora: cada texto vale por si, também na lista que acabou de nascer.
    const pai = saida.findIndex((m) => dentroDe(nova.caminho, m.caminho) && !ehListaDeTextos(m.caminho));
    if (pai >= 0) {
      const m = saida[pai];
      const junta = { ...m, para: escrever(m.para, nova.caminho.slice(m.caminho.length), nova.para) };
      if (valeAlgo(junta)) saida[pai] = junta;
      else saida.splice(pai, 1);
      continue;
    }
    // Trocou inteiro um pedaço em que a primeira tinha mudado partes: partiu do que havia antes das duas.
    const partes = saida.filter((m) => dentroDe(m.caminho, nova.caminho));
    saida = saida.filter((m) => !partes.includes(m));
    const mesma = saida.find((m) => igual(m.caminho, nova.caminho));
    saida = saida.filter((m) => m !== mesma);
    const { de: _de, para: _para, ...resto } = mesma ?? nova;
    const junta = { ...resto };
    if (mesma ? 'de' in mesma : 'de' in nova) {
      junta.de = mesma ? mesma.de : desfazer(nova.de, partes.map((m) => ({ ...m, caminho: m.caminho.slice(nova.caminho.length) })));
    }
    if ('para' in nova) junta.para = nova.para;
    if (valeAlgo(junta)) saida.push(junta);
  }
  return saida;
}

/** Junta duas edições seguidas da mesma linha numa só. */
function juntar(primeira, segunda) {
  const saida = { ...primeira };
  for (const [coluna, nova] of Object.entries(segunda)) {
    const antiga = saida[coluna];
    if (!antiga) {
      saida[coluna] = nova;
      continue;
    }
    saida[coluna] = antiga.json && nova.json
      ? { json: juntarCaminhos(antiga.json, nova.json) }
      // Coluna trocada inteira em uma das duas: vale de onde a primeira partiu até onde a segunda chegou.
      : { de: antiga.json ? desfazer(nova.de, antiga.json) : antiga.de, para: nova.json ? refazer(antiga.para, nova.json) : nova.para };
    if (saida[coluna].json ? !saida[coluna].json.length : igual(saida[coluna].de, saida[coluna].para)) delete saida[coluna];
  }
  return saida;
}

/** Texto de lista está ou não está: maiúscula e espaço a mais não são diferença. */
const soPresenca = (caminho) => ehObjeto(caminho.at(-1)) && 'texto' in caminho.at(-1);
const mesmoPedaco = (caminho, a, b) => (a === undefined) === (b === undefined) && (soPresenca(caminho) || igual(a, b));

/** A coluna trocada inteira é um pedaço só, o de fora. */
const pedacos = (m) => m.json ?? [{ caminho: [], ...(m.de == null ? {} : { de: m.de }), ...(m.para == null ? {} : { para: m.para }) }];

/**
 * Da primeira edição, o que a segunda continuou. O resto ficou para trás: a nuvem mandou outro valor no meio, e foi
 * dele que a segunda partiu.
 */
function soOQueContinua(primeira, segunda) {
  const saida = {};
  for (const [coluna, antes] of Object.entries(primeira)) {
    let ficam = pedacos(antes);
    for (const nova of segunda[coluna] ? pedacos(segunda[coluna]) : []) {
      ficam = ficam.filter((m) => !dentroDe(m.caminho, nova.caminho) || mesmoPedaco(m.caminho, ler(nova.de, m.caminho.slice(nova.caminho.length)), m.para));
      // De onde a nova partiu: o pedaço mais de dentro que a primeira deixou naquele lugar.
      const [dono] = ficam.filter((m) => igual(m.caminho, nova.caminho) || dentroDe(nova.caminho, m.caminho)).sort((a, b) => b.caminho.length - a.caminho.length);
      if (dono && !mesmoPedaco(nova.caminho, ler(dono.para, nova.caminho.slice(dono.caminho.length)), nova.de)) ficam = ficam.filter((m) => m !== dono);
    }
    if (ficam.length) saida[coluna] = antes.json ? { json: ficam } : antes;
  }
  return saida;
}

/** Do que a primeira edição mudou: o que a segunda também mexe (`juntas`), e o `resto`. */
function dividir(primeira, segunda) {
  const juntas = {};
  const resto = {};
  for (const [coluna, m] of Object.entries(primeira)) {
    const outra = segunda[coluna];
    const noMesmoLugar = (a) => !outra.json || outra.json.some((b) => igual(a.caminho, b.caminho) || dentroDe(a.caminho, b.caminho) || dentroDe(b.caminho, a.caminho));
    if (!outra || !m.json) {
      (outra ? juntas : resto)[coluna] = m;
      continue;
    }
    for (const [parte, json] of [[juntas, m.json.filter(noMesmoLugar)], [resto, m.json.filter((a) => !noMesmoLugar(a))]]) if (json.length) parte[coluna] = { json };
  }
  return { juntas, resto };
}

/** Desfaz de trás para a frente só o que ainda está como estas mudanças deixaram: o que mudou depois não é delas. */
const desfazerSoIsto = (valor, lista) => lista.reduceRight((v, m) => (mesmoPedaco(m.caminho, ler(v, m.caminho), m.para) ? escrever(v, m.caminho, m.de) : v), valor ?? {});

/** O que há em `nosso` e falta em `deles`, dente a dente, texto a texto ou marcação a marcação: `[passo, valor]`. */
function soOQueFaltaLa(parte, deles, nosso) {
  if (parte === 'odontograma') return Object.entries(ehObjeto(nosso) ? nosso : {}).filter(([dente]) => !tem(deles, dente));
  const daqui = Array.isArray(nosso) ? nosso : [];
  const passos = LISTAS_DE_TEXTO.has(parte)
    ? [...porTexto(daqui.filter((item) => typeof item === 'string'))].filter(([texto]) => texto).map(([texto, escrito]) => [{ texto }, escrito.trim()])
    : daqui.filter((item) => ehObjeto(item) && item.id != null).map((item) => [{ id: item.id }, item]);
  return passos.filter(([passo]) => ler(deles, [passo]) === undefined);
}

/** Aplica as mudanças de uma coluna JSON sobre o valor da nuvem. */
function aplicarJson(valor, lista, oNossoVale) {
  let atual = valor ?? undefined;
  const ficam = [];
  const disputas = [];
  const por = ({ caminho, para, de: _de, ...marcas }, deles) => {
    atual = escrever(atual, caminho, para);
    ficam.push({ caminho, ...(deles !== undefined ? { de: deles } : {}), ...(para !== undefined ? { para } : {}), ...marcas });
  };
  for (const mudanca of lista) {
    const { caminho, para } = mudanca;
    const deles = ler(atual, caminho);
    if (mesmoPedaco(caminho, deles, para)) continue;
    const intocado = mesmoPedaco(caminho, deles, mudanca.de);
    // A lista já existe lá: nada a criar. Só há o que decidir se aqui saíram todas as condições do formato antigo.
    if (mudanca.nasce && Array.isArray(deles) && (!mudanca.soltas || lista.some((m) => dentroDe(m.caminho, caminho)))) continue;
    if (!intocado && ehParteDaFicha(caminho) && deles !== null && typeof deles === 'object') {
      // A parte inteira contra o que outra pessoa pôs nela no mesmo tempo. Dente, condição ou medicamento não sai da ficha
      // sem alguém escolher: o que é daqui entra, o que é de lá fica, e a pessoa decide na lista.
      if (Object.keys(deles).length) disputas.push({ caminho, nosso: para, deles, fica: 'remoto' });
      for (const [passo, pedaco] of soOQueFaltaLa(caminho[0], deles, para)) por({ caminho: [...caminho, passo], para: pedaco });
      continue;
    }
    if (!intocado) disputas.push({ caminho, nosso: para, deles });
    if (intocado || oNossoVale) por(mudanca, deles);
  }
  return { valor: atual, ficam, disputas };
}

/** Conta que o banco refaz sozinho (o que falta de um débito recebido em partes): nunca é disputa, vale a dele. */
const ehCalculada = (t, coluna, linha) => Boolean(t.calculadas?.[coluna]) && linha[t.calculadas[coluna]] != null;

/** Tudo o que uma edição queria mudar, com o que há na nuvem no lugar. */
function edicaoInteira(t, remota, mudancas) {
  const saida = [];
  for (const [coluna, m] of Object.entries(mudancas)) {
    const deles = remota[coluna] ?? null;
    if (ehCalculada(t, coluna, remota)) continue;
    if (!m.json) {
      if (!igual(deles, m.para)) saida.push({ coluna, nosso: m.para, deles });
      continue;
    }
    for (const { caminho, para } of m.json) {
      const la = ler(deles, caminho);
      if (!igual(la, para)) saida.push({ coluna, caminho, nosso: para, deles: la });
    }
  }
  return saida;
}

/**
 * Põe as mudanças feitas aqui por cima da versão nova da nuvem.
 *
 * - campo que só um dos lados mudou: vale quem mudou;
 * - os dois chegaram ao mesmo valor: nada a fazer;
 * - os dois mudaram para valores diferentes: disputa. `oNossoVale` diz quem fica,
 *   menos na disputa que vem com `fica: 'remoto'`: nela o que é de lá já ficou;
 * - coluna que só acompanha as outras (`semDisputa`: a hora da aprovação): sozinha não é
 *   disputa, vale a de lá; com outra em disputa, vai junto com ela.
 *
 * `decidirJunto`: numa tabela em que os campos da edição andam juntos (receber um
 * débito muda situação, data e forma), uma disputa decide a edição inteira, e a
 * lista traz todos os campos dela: nada do que ficou de fora some sem a pessoa ver.
 *
 * `soNossa`: a versão da nuvem é a que acabou de subir daqui, e estas mudanças vieram depois dela.
 * O que falta do débito é o daqui: o recebimento vai com o valor que a pessoa viu.
 */
function mesclar(t, remota, mudancas, { oNossoVale, decidirJunto = false, soNossa = false }) {
  // Aqui o débito só foi dividido (o valor de antes virou `valor_original`), e alguém corrigiu o valor na nuvem: a divisão
  // continua valendo, sobre o valor corrigido.
  for (const [conta, original] of Object.entries(t.calculadas || {})) {
    const [v, o] = [mudancas[conta], mudancas[original]];
    if (v && o && o.de == null && remota[original] == null && igual(o.para, v.de) && !igual(remota[conta] ?? null, v.de)) {
      const { [conta]: _conta, ...resto } = mudancas;
      mudancas = { ...resto, [original]: { de: null, para: remota[conta] } };
    }
  }
  const linha = { ...remota };
  const ficam = {};
  const disputas = [];
  const acompanham = [];
  for (const [coluna, m] of Object.entries(mudancas)) {
    const deles = remota[coluna] ?? null;
    if (!soNossa && ehCalculada(t, coluna, remota)) continue;
    if (m.json) {
      const r = aplicarJson(deles, m.json, oNossoVale);
      for (const d of r.disputas) disputas.push({ coluna, ...d });
      if (r.ficam.length) {
        linha[coluna] = r.valor;
        ficam[coluna] = { json: r.ficam };
      }
      continue;
    }
    if (igual(deles, m.para)) continue;
    const intocado = igual(deles, m.de);
    if (!intocado && t.semDisputa?.includes(coluna)) {
      acompanham.push([coluna, m, deles]);
      continue;
    }
    // Ficha ou configuração inteira apagada aqui e mudada lá: vazio nunca toma o lugar do que alguém escreveu.
    const apagaria = !intocado && m.para === null && t.colunas[coluna] === 'json' && !decidirJunto;
    if (!intocado) disputas.push({ coluna, nosso: m.para, deles, ...(apagaria ? { fica: 'remoto' } : {}) });
    if (intocado || (oNossoVale && !apagaria)) {
      linha[coluna] = m.para;
      ficam[coluna] = { de: deles, para: m.para };
    }
  }
  if (!decidirJunto || !disputas.length) return { linha, ficam, disputas };
  for (const [coluna, m, deles] of oNossoVale ? acompanham : []) {
    linha[coluna] = m.para;
    ficam[coluna] = { de: deles, para: m.para };
  }
  const tudo = edicaoInteira(t, remota, mudancas);
  return oNossoVale ? { linha, ficam, disputas: tudo } : { linha: { ...remota }, ficam: {}, disputas: tudo };
}

module.exports = { igual, diferenca, ler, escrever, refazer, desfazer, desfazerSoIsto, mudancasDe, juntar, soOQueContinua, dividir, mesclar };
