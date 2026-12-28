// As decisões da esteira, sem disco, rede nem relógio: dá para provar cada uma (testes/esteira.test.mjs).

/** Recusa com a frase que a pessoa vai ler. */
export class Recusa extends Error {
  constructor(frase, status = 409) { super(frase); this.status = status; }
}

/** O caminho de uma mudança. A ordem é a da tela. */
export const CAMINHO = ['develop', 'staging', 'main'];
export const depoisDe = (ramo) => CAMINHO[CAMINHO.indexOf(ramo) + 1] ?? null;

/** NOME=valor de sistemas/<nome>.conf, com ou sem aspas. */
export function lerConf(texto) {
  return Object.fromEntries([...texto.matchAll(/^([A-Z_]+)=(?:"([^"]*)"|(\S*))\s*$/gm)].map(([, nome, comAspas, solto]) => [nome, comAspas ?? solto]));
}

export const ambienteVazio = () => ({ visto: null, noAr: null, pausado: null, falha: null, enviado: null });

/**
 * O que publicar, dado onde cada branch está agora. Marca em `visto` o que virou trabalho: o mesmo push não publica duas
 * vezes, e voltar uma versão não a traz de novo sozinha. Sem memória (`visto` nulo) e com algo no ar, só anota onde a branch está:
 * pode ser uma versão voltada, e quem decide sair dela é uma pessoa.
 */
export function aoVerRamos({ sistemas, ambientes, pontas }) {
  const trabalhos = [];
  for (const { sistema, ramo } of sistemas) {
    const ponta = pontas[ramo];
    const ambiente = ambientes[sistema];
    if (!ponta || ambiente.pausado || ponta === ambiente.visto) continue;
    const semMemoria = ambiente.visto === null && ambiente.noAr !== null;
    ambiente.visto = ponta;
    if (semMemoria) continue;
    const enviado = ambiente.enviado?.commit === ponta ? ambiente.enviado : null;
    trabalhos.push({ sistema, acao: 'publicar', alvo: ponta, como: enviado ? 'envio' : 'push', quem: enviado?.quem ?? null });
  }
  return trabalhos;
}

/**
 * Entra na fila. Um push novo toma o lugar do que ainda esperava no mesmo ambiente: só a última versão interessa. E voltar
 * uma versão tira da fila o que ia ser publicado ali.
 */
export function enfileirar(fila, trabalho) {
  const substitui = (t) => t.sistema === trabalho.sistema && (t.acao === trabalho.acao || (trabalho.acao === 'voltar' && t.acao === 'publicar'));
  return [...fila.filter((t) => !substitui(t)), trabalho];
}

/**
 * Pausar também vale para o que já esperava na fila por um push. Fica o que alguém pediu à mão. Ao retomar, a branch é olhada de
 * novo e publica a mais nova.
 */
export function pausarFila(fila, ambiente, sistema) {
  const fica = fila.filter((t) => t.sistema !== sistema || t.acao !== 'publicar' || t.como === 'pedido');
  if (fica.length < fila.length) ambiente.visto = 'esperava na fila';
  return fica;
}

/**
 * O próximo da fila, ou null se ele tem de esperar. Publicar é um por vez: a máquina tem dois núcleos e é dividida com outros
 * sistemas. Voltar uma versão não compila nada e só espera o próprio ambiente. Depois disso, vai antes o que está mais perto
 * de quem usa.
 */
export function proximo(fila, sistemas, fazendo = {}) {
  const publicando = Object.values(fazendo).some((t) => t.acao !== 'voltar');
  const perto = (t) => sistemas.length - sistemas.findIndex((s) => s.sistema === t.sistema);
  const peso = (t) => (t.acao === 'voltar' ? 0 : 1);
  return fila.filter((t) => !fazendo[t.sistema] && (t.acao === 'voltar' || !publicando))
    .sort((a, b) => peso(a) - peso(b) || perto(a) - perto(b))[0] ?? null;
}

// ---------------------------------------------------------------- registro
/** As etapas de uma publicação, como deploy/publicar.sh as anuncia ("== etapa"), e o que a tela mostra. */
export const ETAPAS = [
  ['commit', 'Buscando o código'], ['código', 'Separando o código'], ['dependências', 'Instalando as dependências'], ['API', 'Compilando a API'],
  ['site', 'Compilando as telas'], ['banco', 'Atualizando o banco'], ['experimentar', 'Testando se a versão sobe'], ['trocar', 'Pondo no ar'],
];

/** Em que etapa o registro está. A compilação já feita pula do código para o banco. */
export function etapaDe(registro) {
  const anunciadas = [...registro.matchAll(/^== (.+)$/gm)].map((m) => m[1].trim());
  for (const nome of anunciadas.reverse()) {
    const indice = ETAPAS.findIndex(([etapa]) => etapa === nome);
    if (indice >= 0) return { indice, total: ETAPAS.length, texto: ETAPAS[indice][1] };
    if (nome.startsWith('voltar para')) return { indice: ETAPAS.length - 1, total: ETAPAS.length, texto: 'Voltando a versão' };
  }
  return { indice: 0, total: ETAPAS.length, texto: 'Começando' };
}

/** Por que parou, em uma frase: a que o próprio programa escreveu, ou a última linha. */
export function motivoDe(registro) {
  const linhas = registro.split('\n').map((l) => l.trim()).filter(Boolean);
  const parei = linhas.findLast((l) => l.startsWith('PAREI: '));
  return (parei ? parei.slice(7) : linhas.at(-1) ?? 'parou sem dizer por quê').slice(0, 300);
}

/** Só segue adiante o que está no ar no ambiente de origem: é o que alguém pôde testar. */
export const podeSeguir = (ambiente, commit) => Boolean(commit) && ambiente?.noAr?.commit === commit;

// ----------------------------------------------------------------- pedidos
const COMMIT = /^[0-9a-f]{40}$/;
const VERSAO = /^[0-9a-f]{7}(\.[0-9a-f]{6})?$/;

/**
 * Um pedido da tela, conferido. Quem o cumpre é o root, então nada passa sem estar numa lista: o ambiente existe, a versão é
 * uma das guardadas, e o commit tem cara de commit.
 */
export function conferirPedido(corpo, { sistemas, versoesDe }) {
  const { acao, quem } = corpo ?? {};
  if (typeof quem !== 'string' || !quem.trim() || quem.length > 80) throw new Recusa('Pedido sem autor.', 400);
  const autor = quem.trim();
  if (acao === 'levar' || acao === 'trazer') {
    const { de, para, esperado } = corpo;
    const vale = acao === 'levar' ? CAMINHO.includes(de) && depoisDe(de) === para : CAMINHO.includes(de) && para === 'develop' && de !== 'develop';
    if (!vale) throw new Recusa('Esse caminho não existe.', 400);
    if (!COMMIT.test(esperado ?? '')) throw new Recusa('Abra a tela de novo e repita.', 400);
    return { acao, de, para, esperado, quem: autor };
  }
  const sistema = sistemas.find((s) => s.sistema === corpo?.sistema);
  if (!sistema) throw new Recusa('Esse ambiente não existe.', 400);
  const base = { acao, sistema: sistema.sistema, quem: autor };
  switch (acao) {
    case 'publicar': return base;
    case 'pausar': return { ...base, pausar: corpo.pausar === true };
    case 'voltar':
      if (!VERSAO.test(corpo.versao ?? '') || !versoesDe(sistema.sistema).includes(corpo.versao)) throw new Recusa('Essa versão não está mais guardada.');
      return { ...base, versao: corpo.versao };
    case 'banco-do-zero':
      if (!sistema.exemplo) throw new Recusa('Só os ambientes com dados de exemplo podem recomeçar o banco.', 403);
      return base;
    default: throw new Recusa('Ação desconhecida.', 400);
  }
}
