'use strict';

/**
 * A nuvem, vista deste computador: a API do site.
 *
 * Só este arquivo fala com ela para ler, gravar, renovar o login e chamar
 * rota. É ele que sabe o endereço, leva o login, conta o prazo, mede o relógio
 * e diz o que houve quando a resposta não serve.
 *
 * Ler e gravar tabela é sempre `POST /api/dados`, com o pedido de
 * lib/dados/pedido.ts. Vai com o login de quem está aqui: quem decide o que
 * este computador lê e grava são as regras de acesso do banco.
 */

// Conexão que aceita e não responde (rede de hotel, modem travado) não pode
// segurar a fila de sincronização para sempre.
const PRAZO_MS = 30_000;
const PRAZO_DO_LOGIN_MS = 10_000;

/**
 * O que a API respondeu quando não deu certo. Quem chama decide pelo `status` e pelo `codigo` (o do Postgres, quando
 * foi o banco quem recusou).
 */
function erroDaApi(oque, status, corpo) {
  const codigo = typeof corpo.code === 'string' ? corpo.code : '';
  const mensagem = String(corpo.message ?? corpo.erro ?? corpo.error);
  // Do banco, só a regra escrita por nós é frase para a pessoa: o resto é texto do Postgres. Recusa de rota é sempre frase.
  const paraPessoa = !codigo || codigo === 'P0001' || (codigo === '42501' && !/row-level security|permission denied/i.test(mensagem));
  return Object.assign(new Error(`${oque}: ${[status, codigo, mensagem].filter(Boolean).join(' ').slice(0, 300)}`), {
    status,
    codigo,
    dica: typeof corpo.hint === 'string' ? corpo.hint : '',
    // Em 23505: qual chave se repetiu.
    chave: /unique constraint "([^"]+)"/.exec(mensagem)?.[1] ?? '',
    frase: paraPessoa ? mensagem : null,
  });
}

/**
 * Rede de empresa, antivírus e servidor sem a API atrás respondem com uma página deles, às vezes com "ok". Nada foi
 * lido nem gravado, e isso não é recusa de ninguém: vale como servidor fora do ar. Só o pedido grande demais (413) e o
 * excesso de pedidos (429) continuam dizendo o que são: quem os barra, sem a API saber, é o Nginx na frente dela.
 */
function naoEDaNuvem(oque, status) {
  return Object.assign(new Error(`${oque}: a resposta não é da nuvem (${status})`), {
    status: [413, 429].includes(status) ? status : 502, codigo: '', dica: '', chave: '', frase: null,
  });
}

function lerJson(texto) {
  try {
    const lido = JSON.parse(texto);
    return lido && typeof lido === 'object' ? lido : null;
  } catch {
    return null;
  }
}

/**
 * @param {object} ctx
 * @param {object} ctx.banco  instância de criarBanco(): guarda a diferença do relógio
 * @param {string} ctx.site  o endereço do site, sem barra no fim
 * @param {(opcoes?: { forcar?: boolean }) => Promise<{ situacao: string, sessao: object|null }>} ctx.sessaoAtual
 *   o login deste computador, renovado quando precisa (desktop/lib/login.cjs)
 */
function criarNuvem({ banco, site, sessaoAtual, prazoMs = PRAZO_MS, buscar = (url, opcoes) => fetch(url, opcoes) }) {
  // --------------------------------------------------------------- relógio
  // Diferença entre o relógio da nuvem e o deste computador. O cabeçalho `Date` vem cortado
  // no segundo, então cada resposta só diz uma faixa; a interseção de várias a estreita.
  let faixaDoRelogio = null;
  let desvioMs = Number(banco.obterMeta('desvio_ms') || 0);
  let desvioSalvo = desvioMs;
  /** A hora da nuvem na última resposta, pelo relógio dela. */
  let horaDaNuvem = null;

  function medirRelogio(antes, depois, cabecalho) {
    const servidor = Date.parse(cabecalho || '');
    if (!Number.isFinite(servidor)) return;
    horaDaNuvem = servidor;
    const de = servidor - depois;
    const ate = servidor + 999 - antes;
    const junta = faixaDoRelogio && [Math.max(faixaDoRelogio[0], de), Math.min(faixaDoRelogio[1], ate)];
    // Sem interseção: alguém acertou o relógio do computador. Recomeça desta resposta.
    faixaDoRelogio = junta && junta[0] <= junta[1] ? junta : [de, ate];
    desvioMs = Math.round((faixaDoRelogio[0] + faixaDoRelogio[1]) / 2);
    if (Math.abs(desvioMs - desvioSalvo) > 1_000) {
      desvioSalvo = desvioMs;
      banco.definirMeta('desvio_ms', desvioMs);
    }
  }

  // ---------------------------------------------------------------- pedido
  /** Sem `corpo` é GET. Lança com `status` quando houve resposta; sem ele, o pedido não chegou ou não voltou. */
  async function pedir(oque, caminho, corpo, { passe = '', prazo = prazoMs } = {}) {
    const antes = Date.now();
    const resposta = await buscar(`${site}/api${caminho}`, {
      method: corpo === undefined ? 'GET' : 'POST',
      headers: {
        ...(corpo === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(passe ? { Authorization: `Bearer ${passe}` } : {}),
      },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      // A API não manda para outro endereço. Quem manda é a rede no caminho, e o login não vai atrás.
      redirect: 'manual',
      signal: AbortSignal.timeout(prazo),
    });
    const depois = Date.now();
    const lido = lerJson(await resposta.text());
    const recusou = !resposta.ok && [lido?.message, lido?.erro, lido?.error].some((frase) => typeof frase === 'string');
    if (!lido || !(resposta.ok || recusou)) throw naoEDaNuvem(oque, resposta.status);
    medirRelogio(antes, depois, resposta.headers.get('date'));
    if (recusou) throw erroDaApi(oque, resposta.status, lido);
    return lido;
  }

  /** O passe mais novo da pessoa que começou. Se outra entrou neste meio-tempo, o pedido continua sendo de quem o fez. */
  async function passeDe(sessao, opcoes) {
    const { sessao: atual } = await sessaoAtual(opcoes);
    return (atual && atual.user?.id === sessao.user?.id ? atual : sessao).access_token;
  }

  /**
   * Com o login da pessoa. Recusado antes da hora (ela trocou a senha em outro lugar, ou o relógio deste computador
   * está atrasado), renova uma vez e repete: se o acesso acabou mesmo, é a renovação que descobre.
   */
  async function pedirComo(sessao, oque, caminho, corpo, opcoes) {
    const passe = await passeDe(sessao);
    try {
      return await pedir(oque, caminho, corpo, { ...opcoes, passe });
    } catch (err) {
      if (err.status !== 401) throw err;
      const novo = await passeDe(sessao, { forcar: true });
      if (novo === passe) throw err;
      return pedir(oque, caminho, corpo, { ...opcoes, passe: novo });
    }
  }

  const pedirDados = (sessao, oque, pedido, opcoes) => pedirComo(sessao, `${oque} ${pedido.tabela}`, '/dados', pedido, opcoes);

  /** As linhas que voltaram. Lista que não veio não pode passar por lista vazia. */
  async function linhas(sessao, oque, pedido, opcoes) {
    const { dados } = await pedirDados(sessao, oque, pedido, opcoes);
    if (Array.isArray(dados)) return dados;
    if (dados === null && pedido.volta === false) return [];
    throw naoEDaNuvem(`${oque} ${pedido.tabela}`, 200);
  }

  return {
    /** Diferença para o relógio da nuvem, em milissegundos (positivo = este computador está atrasado). */
    desvio: () => desvioMs,
    hora: () => horaDaNuvem,

    // `pedido`: `campos`, `filtros`, `ordem`, `limite`, `offset`, `dados` e `volta`, como em lib/dados/pedido.ts.
    // Gravar devolve as linhas como o banco as deixou, ou nada com `volta: false`.
    ler: (sessao, tabela, pedido, opcoes) => linhas(sessao, 'ler', { tabela, op: 'select', ...pedido }, opcoes),
    /** Em quais destas leituras (`{ tabela, filtros }`) há linha para ler: um pedido só, resposta na mesma ordem. */
    novidades: async (sessao, pedidos, opcoes) => {
      const { tem } = await pedirComo(sessao, 'novidades', '/dados/novidades', { pedidos }, opcoes);
      if (Array.isArray(tem) && tem.length === pedidos.length) return tem;
      throw naoEDaNuvem('novidades', 200);
    },
    contar: async (sessao, tabela, pedido, opcoes) => Number((await pedirDados(sessao, 'contar', { tabela, op: 'count', ...pedido }, opcoes)).total),
    /** Com `chaves`: a linha que já existe com os mesmos valores nelas fica como está, e nada volta. */
    incluir: (sessao, tabela, pedido, opcoes) => linhas(sessao, 'incluir', {
      tabela, volta: true, ...(pedido.chaves ? { op: 'upsert', ignorarRepetidos: true } : { op: 'insert' }), ...pedido,
    }, opcoes),
    mudar: (sessao, tabela, pedido, opcoes) => linhas(sessao, 'mudar', { tabela, op: 'update', volta: true, ...pedido }, opcoes),
    excluir: (sessao, tabela, pedido, opcoes) => linhas(sessao, 'excluir', { tabela, op: 'delete', volta: true, ...pedido }, opcoes),

    /** Uma rota da API (`/aplicativo/acesso`), como esta pessoa. Com `corpo` é POST. */
    chamar: (sessao, caminho, corpo, opcoes) => pedirComo(sessao, caminho, caminho, corpo, opcoes),
    /** Troca a chave do login por um passe novo e pela chave seguinte. */
    renovar: (chave) => pedir('login', '/login/renovar', { refresh_token: chave }, { prazo: PRAZO_DO_LOGIN_MS }),
  };
}

module.exports = { criarNuvem };
