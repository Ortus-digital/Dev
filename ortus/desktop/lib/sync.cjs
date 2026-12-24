'use strict';

const { ORDEM_SYNC, TABELAS, def } = require('./esquema.cjs');
const { mudancasDe } = require('./mescla.cjs');
const { CRIACAO, VEIO_DE_LA, instante } = require('./sqlite.cjs');
const log = require('./log.cjs');

/**
 * Motor de sincronização (processo principal do Electron).
 *
 * Modelo: o SQLite é a verdade local e a nuvem é o backup.
 *
 * Cada ciclo RECEBE antes de ENVIAR:
 *
 *  - ACESSO: em que clínicas a pessoa entra agora. O que ela perdeu sai deste
 *    computador; o que ganhou desce inteiro.
 *  - PULL: a partir da posição guardada de cada tabela, baixa o que chegou
 *    de outro computador e aplica no SQLite.
 *  - MESCLA: o pull trouxe uma linha que tem escrita local na fila. O que só
 *    um dos lados mudou fica; se os dois mudaram a mesma coisa para valores
 *    diferentes, vale por ora o editado por último, pela hora do servidor, e
 *    as duas versões vão para `sync_conflitos`: quem decide de vez é a pessoa,
 *    em Configurações > Sincronização.
 *  - PUSH: o que sobrou na fila sobe em ordem (tabela pai antes da filha), com
 *    o login de quem está aqui — nunca com chave de servidor. Inclusão leva só
 *    o que tem valor; edição leva só o que mudou e só entra se a linha da
 *    nuvem ainda for a versão de que ela partiu.
 *  - SEM REDE: nada é descartado; a fila fica no SQLite e o ciclo recomeça
 *    sozinho quando a conexão volta.
 *  - RECUSA: escrita que a nuvem nega (modo de consulta, permissão, regra do
 *    banco) não fica em laço de tentativas: sai da fila como "recusado", com o
 *    que a pessoa tinha feito guardado, e aparece na mesma tela.
 *  - OUTRA PESSOA: a fila guarda quem escreveu. O que quem está aqui agora não
 *    pode enviar espera a autora entrar neste computador de novo.
 */

const INTERVALO_MS = 5_000;
const LOTE_PUSH = 80;
const PAGINA_PULL = 500;
/** Com a internet lenta e fichas pesadas, a página diminui até aqui. */
const PAGINA_MINIMA = 20;
const MAX_TENTATIVAS = 12;
const ACESSO_A_CADA_MS = 60_000;
/** Escrita que depende de outra coisa acontecer antes: sem insistir a cada ciclo. */
const ADIAR_MS = {
  /** A nuvem ainda não tem a coluna ou a função que ela usa. */
  atualizacao: 60_000,
  /** O registro de que ela depende foi criado aqui e ainda não subiu. */
  mae: 15_000,
  /** Outra pessoa muda a mesma linha sem parar. */
  movimento: 15_000,
  /** Só ela derruba o servidor. */
  defeito: 5 * 60_000,
};
const DEFEITOS_SEGUIDOS = 3;
// Conexão que aceita e não responde (rede de hotel, modem travado) não pode
// segurar a fila de sincronização para sempre.
const TEMPO_LIMITE_MS = 30_000;
// Teto de páginas por tabela em um ciclo (2 milhões de linhas): defesa contra
// um laço sem fim, não um limite de uso.
const MAX_PAGINAS = 4_000;
/**
 * O carimbo de uma linha é o da hora em que a gravação COMEÇOU. Uma que demora (devolver a cópia de segurança, esperar
 * outra terminar) só aparece depois de outras mais novas já terem sido lidas. Por isso, de minuto em minuto, a leitura
 * recomeça um pouco antes de onde a anterior começou: o banco corta em 55 s a gravação mais longa.
 */
const RELER_A_CADA_MS = 60_000;
const SOBREPOSICAO_MS = 75_000;

/** Só a própria pessoa vê. */
const PESSOAIS = ['notificacoes', 'convites_equipe'];
const RANK = Object.fromEntries(ORDEM_SYNC.map((tabela, indice) => [tabela, indice]));
/**
 * A aprovação do orçamento sobe depois dos itens e da cobrança dele, como no site: aprovado, o banco não aceita mais
 * mudar item nem lançar à parte um tratamento que ele já cobre.
 */
const RANK_DA_APROVACAO = RANK.paciente_debitos + 0.5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function agoraISO() {
  return new Date().toISOString();
}

/** Sem rede, DNS fora ou conexão que não respondeu no prazo. (Outro `TypeError` é defeito do programa, e não "sem internet".) */
function falhaDeRede(err) {
  if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) return true;
  return /fetch failed|terminated|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network/i.test(String(err?.message || ''));
}

/**
 * As linhas que a nuvem devolveu. Rede de empresa e antivírus respondem com uma página deles, às vezes com "ok":
 * nada foi lido nem gravado, e isso não pode passar por lista vazia. Conexão que cai no meio é falha de rede.
 */
async function linhasDe(resposta, operacao, tabela) {
  const linhas = await resposta.json().catch((err) => {
    if (falhaDeRede(err)) throw err;
    return null;
  });
  if (!Array.isArray(linhas)) throw Object.assign(new Error(`${operacao} ${tabela}: a resposta não é da nuvem`), { status: 502, codigo: '' });
  return linhas;
}

/** Erro de um pedido recusado, com o status HTTP e o que o PostgREST disse. */
function erroDaNuvem(operacao, tabela, status, texto) {
  let corpo = null;
  try {
    corpo = JSON.parse(texto);
  } catch {
    /* resposta que não é do PostgREST */
  }
  const codigo = typeof corpo?.code === 'string' ? corpo.code : '';
  const mensagem = String(corpo?.message || '');
  // Só a regra do banco escrita por nós é frase para a pessoa; o resto é texto do Postgres.
  const paraPessoa = codigo === 'P0001' || (codigo === '42501' && !/row-level security|permission denied/i.test(mensagem));
  return Object.assign(new Error(`${operacao} ${tabela}: ${status} ${texto.slice(0, 300)}`), {
    status,
    codigo,
    dica: typeof corpo?.hint === 'string' ? corpo.hint : '',
    // Em 23505: qual chave se repetiu.
    chave: /unique constraint "([^"]+)"/.exec(mensagem)?.[1] ?? '',
    frase: paraPessoa ? mensagem : null,
  });
}

/** A nuvem ainda não tem a coluna, a tabela ou a função que esta versão do programa usa. */
function faltaNaNuvem(err) {
  return ['PGRST202', 'PGRST204', 'PGRST205', '42703', '42P01', '42883'].includes(String(err?.codigo || ''));
}

/**
 * Recusa que repetir não resolve, e por isso vira na hora um "recusado" (sem
 * gastar as tentativas):
 *  - PT402: a rede da clínica está em modo de consulta (assinatura
 *    suspensa) e a nuvem só aceita leitura;
 *  - 42501: a RLS ou um gatilho negou esta escrita a este usuário;
 *  - P0001: uma regra do Ortus no banco (horário, prontuário, débito);
 *  - 23503: o registro a que ela pertence não está mais na nuvem;
 *  - a linha a editar não está mais na nuvem.
 *
 * Vale o código do banco, nunca só o número da resposta: um 403 sem código é da rede no caminho.
 */
function recusaDefinitiva(err) {
  const codigo = String(err?.codigo || '');
  if (codigo === 'sumiu') return 'sumiu';
  if (codigo === 'PT402') return 'consulta';
  if (codigo === '42501') return 'permissao';
  if (codigo === 'P0001') return 'regra';
  if (codigo === '23503') return 'vinculo';
  return null;
}

/** Os dois carimbos apontam para a mesma versão da linha? */
function mesmoInstante(a, b) {
  const x = instante(a);
  return x != null && x === instante(b);
}

/** Carimbo do Postgres em microssegundos (`Date` corta em milissegundos). */
function micros(carimbo) {
  const ms = instante(carimbo);
  return ms == null ? null : Math.floor(ms / 1000) * 1_000_000 + Number((/\.(\d+)/.exec(String(carimbo))?.[1] ?? '').padEnd(6, '0').slice(0, 6));
}

/** Relógio que não anda para trás quando alguém acerta a hora do Windows: só para contar espera. */
const contador = () => performance.now();
const semNulos = (linha) => Object.fromEntries(Object.entries(linha).filter(([, v]) => v !== null && v !== undefined));
/** Carimbos que o banco acerta sozinho: diferença neles não é edição de ninguém. */
const CARIMBOS = new Set(['updated_at', ...CRIACAO]);
const porId = (t, id) => `${t.pk}=eq.${encodeURIComponent(id)}`;
/** As colunas a pedir: todas, ou só as que ficam neste computador quando as outras são dado pessoal. */
const colunasDe = (t) => (t.pedePeloNome ? Object.keys(t.colunas).join(',') : '*');

/**
 * A linha que a nuvem tem com este número é a que esta inclusão criou? Dois computadores podem ter dado o mesmo número a
 * registros diferentes. A que nunca saiu daqui não pode estar lá; a que saiu se reconhece pela data de criação. Vale
 * também para a que foi excluída aqui sem ninguém ter respondido se nasceu.
 */
function ehEstaMesma(t, item, linha) {
  if (t.pkTipo === 'uuid' || (item.op !== 'insert' && !(item.op === 'delete' && item.na_hora_da_nuvem))) return true;
  if (!item.na_hora_da_nuvem) return false;
  const daqui = JSON.parse(item.payload);
  const data = CRIACAO.find((c) => c in t.colunas);
  if (data) return !daqui[data] || mesmoInstante(daqui[data], linha[data]);
  return (t.unica?.colunas ?? []).every((c) => String(daqui[c] ?? '') === String(linha[c] ?? ''));
}

/**
 * @param {object} ctx
 * @param {object} ctx.banco  instância de criarBanco()
 * @param {() => { url: string, anonKey: string }} ctx.obterConfig
 * @param {(opcoes?: { forcar?: boolean }) => Promise<{ situacao: string, sessao: object|null }>} ctx.sessaoAtual
 *   o login deste computador, renovado quando precisa (desktop/lib/login.cjs)
 * @param {(caminho: string) => boolean} [ctx.segurar]  o arquivo deste documento ainda não subiu
 * @param {(clinicaId: number, dados: { pacientes: string[], manterFila: boolean, definitivo: boolean }) => void} [ctx.aoPerderClinica]
 *   `manterFila`: só trocou a pessoa, e a anterior ainda vai voltar; `definitivo`: ninguém mais deste computador entra lá
 * @param {(clinica: string|null, quantas: number) => void} [ctx.aoDescartar]  o acesso acabou antes de o trabalho da pessoa subir
 * @param {(pacientes: string[]) => void} [ctx.aoSairPaciente]  paciente excluído, ou de outra unidade
 * @param {(caminho: string) => void} [ctx.aoExcluirDocumento]  a nuvem aceitou a exclusão: o arquivo dele também pode sair
 * @param {() => void} [ctx.aoDesligar]  a clínica desligou a conta de quem está aqui
 * @param {() => void} [ctx.aoTerminarCiclo]  houve conversa com a nuvem
 */
function criarSync({
  banco, obterConfig, sessaoAtual, aoMudarEstado, segurar = () => false, tempoLimiteMs = TEMPO_LIMITE_MS,
  aoPerderClinica = () => {}, aoDescartar = () => {}, aoSairPaciente = () => {}, aoExcluirDocumento = () => {}, aoDesligar = () => {}, aoTerminarCiclo = () => {},
}) {
  let timer = null;
  let fila = Promise.resolve();
  let acessoConferidoEm = -Infinity;
  let perdidaVista = null;
  /** Linhas que esperam outra coisa acontecer: `tabela linha` → { seq, ate, porque }. */
  const adiadas = new Map();
  /** Quantas vezes seguidas o servidor falhou com cada linha. */
  const defeitos = new Map();
  /** Tabelas que estão descendo em páginas menores. */
  const paginas = new Map();

  // Um ciclo por vez. Quem chama no meio espera o que já está rodando,
  // em vez de receber "ocupado" e seguir com o banco ainda vazio.
  function enfileirar(trabalho) {
    const execucao = fila.then(trabalho, trabalho);
    fila = execucao.then(
      () => undefined,
      () => undefined,
    );
    return execucao;
  }

  const estado = {
    estado: 'iniciando', // iniciando | sincronizando | sincronizado | offline | erro | login
    pendentes: 0,
    conflitos: 0,
    avisos: 0,
    // Outras pessoas que usam este computador e têm algo esperando por elas.
    outros: [],
    ultimoEnvioOk: banco.obterMeta('ultimo_envio_ok') || null,
    ultimaTentativa: null,
    ultimoErro: null,
    // A nuvem ainda não recebeu a atualização do banco que esta versão usa.
    faltaAtualizacao: false,
    online: null,
    // A agenda desceu nesta volta? Só assim o WhatsApp sabe que a deste computador é a de agora.
    agendaLida: false,
    bootstrap: banco.obterMeta('bootstrap_completo') === '1',
    relogioMs: Number(banco.obterMeta('desvio_ms') || 0),
  };

  function publicar(mudanca) {
    Object.assign(estado, mudanca);
    if (typeof aoMudarEstado === 'function') {
      try {
        aoMudarEstado({ ...estado });
      } catch (err) {
        log.aviso('sync: falha ao publicar estado', err);
      }
    }
    return { ...estado };
  }

  function atualizarContadores() {
    const usuario = banco.usuarioAtual();
    const minhas = new Set();
    const outros = new Map();
    const deOutro = (id) => {
      if (!outros.has(id)) outros.set(id, { nome: nomeDe(id), enviar: 0, conferir: 0 });
      return outros.get(id);
    };
    for (const item of banco.listarOutbox()) {
      // A auditoria sobe sozinha e não é trabalho que a pessoa espere ver chegar.
      if (def(item.tabela).soInclui) continue;
      if (esperaOutraPessoa(item, usuario)) deOutro(item.usuario_id ?? '').enviar += 1;
      else if (!presaPeloArquivo(item)) minhas.add(`${item.tabela} ${item.linha_id}`);
    }
    const conflitos = banco.contarConflitos();
    for (const { usuario: id, quantos } of conflitos.deOutros) deOutro(id).conferir = quantos;
    Object.assign(estado, { pendentes: minhas.size, conflitos: conflitos.decidir, avisos: conflitos.avisos, outros: [...outros.values()], relogioMs: desvioMs });
  }

  const nomeDe = (userId) => banco.consultar('profissionais', { filtros: [{ col: 'user_id', op: 'eq', valor: userId }], limite: 1 })[0]?.nome ?? null;

  /**
   * O ciclo é de quem estava logado quando ele começou. Se outra pessoa entrou no meio, nada do que
   * vier com o login da anterior pode ser anotado como lido por esta.
   */
  function mesmaPessoa(sessao) {
    const agora = banco.usuarioAtual();
    if (agora && agora !== sessao.user?.id) throw Object.assign(new Error('outra pessoa entrou no meio do ciclo'), { trocou: true });
  }

  // --------------------------------------------------------------- relógio
  // Diferença entre o relógio da nuvem e o deste computador. O cabeçalho `Date` vem cortado
  // no segundo, então cada resposta só diz uma faixa; a interseção de várias a estreita.
  let faixaDoRelogio = null;
  let desvioMs = estado.relogioMs;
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

  /** Hora do servidor em que uma edição daqui foi feita (nunca no futuro). */
  function horaDaEdicao(iso) {
    const ms = instante(iso);
    return ms == null ? null : Math.min(ms, Date.now()) + desvioMs;
  }

  /** Em disputa vale quem editou por último, pela hora do servidor: a do computador nunca decide sozinha. */
  function editouDepois(item, remotoIso) {
    const daqui = horaDaEdicao(item.updated_at);
    const deLa = instante(remotoIso);
    return daqui != null && (deLa == null || daqui >= deLa);
  }

  // ------------------------------------------------------------------ HTTP
  /**
   * Toda chamada à nuvem leva a chave pública do projeto e o JWT de quem está
   * logado: quem decide o que este computador lê e grava é a RLS do Postgres.
   */
  function cabecalhos(sessao) {
    const { anonKey } = obterConfig();
    return {
      apikey: anonKey,
      Authorization: `Bearer ${sessao.access_token}`,
      'Content-Type': 'application/json',
    };
  }

  async function pedir(sessao, caminho, opcoes = {}) {
    const antes = Date.now();
    const resposta = await fetch(`${obterConfig().url}/rest/v1/${caminho}`, {
      ...opcoes,
      headers: { ...cabecalhos(sessao), ...opcoes.headers },
      signal: AbortSignal.timeout(tempoLimiteMs),
    });
    medirRelogio(antes, Date.now(), resposta.headers.get('date'));
    return resposta;
  }

  async function ler(sessao, tabela, busca) {
    const resposta = await pedir(sessao, `${tabela}?${busca}`);
    if (!resposta.ok) throw erroDaNuvem('ler', tabela, resposta.status, await resposta.text());
    return linhasDe(resposta, 'ler', tabela);
  }

  const lerLinha = async (sessao, tabela, filtro) => (await ler(sessao, tabela, `select=${colunasDe(def(tabela))}&${filtro}&limit=1`))[0] ?? null;

  async function lerTudo(sessao, tabela, { select = colunasDe(def(tabela)), filtro = '' } = {}) {
    const linhas = [];
    for (let de = 0; ; de += PAGINA_PULL) {
      const pagina = await ler(sessao, tabela, `select=${select}${filtro ? `&${filtro}` : ''}&order=id.asc&limit=${PAGINA_PULL}&offset=${de}`);
      linhas.push(...pagina);
      if (pagina.length < PAGINA_PULL) return linhas;
    }
  }

  async function escreverNaNuvem(sessao, metodo, tabela, busca, corpo) {
    // Quem grava a auditoria não pode lê-la: pedir a linha de volta faria a nuvem recusar.
    const semVolta = def(tabela).soInclui === true;
    const volta = metodo !== 'DELETE' && def(tabela).pedePeloNome ? `select=${colunasDe(def(tabela))}` : '';
    const tudo = [busca, volta].filter(Boolean).join('&');
    const resposta = await pedir(sessao, `${tabela}${tudo ? `?${tudo}` : ''}`, {
      method: metodo,
      headers: { Prefer: semVolta ? 'return=minimal' : 'return=representation' },
      ...(corpo ? { body: JSON.stringify(corpo) } : {}),
    });
    if (!resposta.ok) throw erroDaNuvem(metodo, tabela, resposta.status, await resposta.text());
    return semVolta && resposta.status === 201 ? [] : linhasDe(resposta, metodo, tabela);
  }

  /** A versão de que a edição partiu. O carimbo guardado aqui é cortado em milissegundos; o do Postgres tem microssegundos. */
  function filtroDeVersao(base) {
    const ms = instante(base);
    const texto = (n) => encodeURIComponent(new Date(n).toISOString());
    return `&updated_at=gte.${texto(ms)}&updated_at=lt.${texto(ms + 1)}`;
  }

  // ------------------------------------------------------------------ PUSH
  /**
   * O que outra pessoa escreveu neste computador sobe com o login de quem está aqui agora quando
   * esta também cuida daquela clínica e a nuvem deixa: a consulta marcada de manhã não pode esperar a
   * recepcionista voltar amanhã. `espera_autor` = já tentamos com outro login e a nuvem não deixou.
   */
  function esperaOutraPessoa(item, usuario) {
    if (item.usuario_id && item.usuario_id === usuario) return false;
    const clinicas = clinicasDaPessoa();
    const naMinha = item.clinica_id != null && (!clinicas || clinicas.includes(Number(item.clinica_id)));
    // Sem dono: fila de versão anterior, ou mensagem do WhatsApp que chegou sem ninguém logado.
    if (!item.usuario_id) return item.clinica_id != null && !naMinha;
    return Boolean(def(item.tabela).comAutor || item.espera_autor || !naMinha);
  }

  /** A linha do documento espera o arquivo dela: senão o site mostraria um documento que não abre. */
  function presaPeloArquivo(item) {
    if (item.tabela !== 'paciente_documentos' || item.op !== 'insert') return false;
    const caminho = item.arquivo ?? (item.payload ? JSON.parse(item.payload).storage_path : null);
    return Boolean(caminho) && segurar(caminho);
  }

  function adiar(item, porque) {
    adiadas.set(`${item.tabela} ${item.linha_id}`, { seq: item.seq, ate: contador() + ADIAR_MS[porque], porque });
  }

  const quantasEsperam = (porque) => [...adiadas.values()].filter((a) => a.porque === porque).length;
  /** Ainda há o que suba sozinho? O que está preso a um registro recusado espera a decisão da pessoa, não a internet. */
  const aindaSobe = () => estado.pendentes > quantasEsperam('mae');

  /**
   * O que vai neste ciclo, uma vez por linha, na ordem de envio (tabela pai antes da filha). O orçamento que vai ser
   * aprovado passa duas vezes: na dele, com o que veio antes da aprovação, e depois da cobrança, com ela.
   */
  function filaEmOrdem(usuario) {
    const linhas = new Map();
    const aprovam = new Set();
    for (const item of banco.listarOutbox()) {
      if (esperaOutraPessoa(item, usuario) || presaPeloArquivo(item)) continue;
      const chave = `${item.tabela} ${item.linha_id}`;
      if (item.aprova) aprovam.add(chave);
      const espera = adiadas.get(chave);
      // Editou de novo (a entrada é outra): tenta já.
      if (espera && espera.seq === item.seq && espera.ate > contador()) continue;
      if (!linhas.has(chave)) linhas.set(chave, { tabela: item.tabela, linhaId: item.linha_id, vez: item.vez, rank: RANK[item.tabela] ?? 99 });
    }
    return [...linhas].flatMap(([chave, linha]) => (aprovam.has(chave) ? [{ ...linha, antesDeAprovar: true }, { ...linha, rank: RANK_DA_APROVACAO }] : [linha]))
      .sort((a, b) => a.rank - b.rank || a.vez - b.vez)
      .slice(0, LOTE_PUSH);
  }

  /** A nuvem gravou: a linha daqui passa a ser a que o servidor devolveu, com o que veio depois por cima. */
  function gravadaNaNuvem(item, linha) {
    banco.removerOutbox([item.seq]);
    const restam = banco.juntarFila(item.tabela, item.linha_id);
    if (!restam.length) {
      banco.aplicarRemoto(item.tabela, linha);
      return;
    }
    // A pessoa editou de novo com este envio no ar. Ninguém mais mexeu na linha: não há disputa.
    if (restam.every((i) => i.seq > item.seq && i.op === 'update' && i.mudancas)) banco.mesclarRemota(item.tabela, linha, restam, () => true, { soNossa: true });
    // Excluiu, ou há edição de outra pessoa esperando desde antes: só anota a versão nova para o que veio depois.
    else banco.definirBaseDaPendencia(item.tabela, item.linha_id, linha.updated_at, item.seq);
  }

  /** Inclusão: só o que tem valor. Coluna vazia fica de fora e o banco usa o padrão dele. */
  function corpoDaInclusao(t, payload, naHoraDaNuvem) {
    const corpo = {};
    for (const coluna of Object.keys(t.colunas)) {
      if (coluna === 'updated_at' || payload[coluna] === null || payload[coluna] === undefined) continue;
      corpo[coluna] = payload[coluna];
    }
    for (const coluna of CRIACAO) {
      if (corpo[coluna] && desvioMs && !naHoraDaNuvem) corpo[coluna] = new Date(horaDaEdicao(corpo[coluna])).toISOString();
    }
    return corpo;
  }

  /**
   * Edição: só as colunas que a pessoa mudou. Coluna JSON vai inteira, já mesclada, como está neste computador (menos o
   * que foi recusado antes e espera decisão). A linha pode ter saído daqui (outra pessoa a excluiu, ou entrou alguém de
   * outra clínica no meio): aí vale a que a fila guardou com a edição. Sem nenhuma das duas não se manda vazio no lugar
   * da ficha: espera a linha descer.
   */
  function corpoDaEdicao(item) {
    const linha = banco.semOQueFoiRecusado(item.tabela, item.linha_id, banco.obter(item.tabela, item.linha_id) ?? JSON.parse(item.payload || '{}'), item.base);
    const corpo = {};
    for (const [coluna, m] of Object.entries(item.mudancas)) {
      if (m.json && linha[coluna] == null) throw Object.assign(new Error(`editar ${item.tabela}: ${coluna} não está neste computador`), { status: 409, codigo: 'movimento' });
      corpo[coluna] = m.json ? linha[coluna] : m.para;
    }
    return corpo;
  }

  /** Horário que outra pessoa ocupou enquanto isto esperava: entra como encaixe, e a tela avisa. */
  async function comEncaixe(item, corpo, enviar) {
    try {
      return await enviar(corpo);
    } catch (err) {
      if (err.dica !== 'horario_ocupado' || corpo.encaixe === true) throw err;
      const linhas = await enviar({ ...corpo, encaixe: true });
      if (linhas[0]) avisarEncaixe(item, linhas[0]);
      return linhas;
    }
  }

  function avisarEncaixe(item, linha) {
    // A resposta do envio pode se perder: o mesmo encaixe não vira dois avisos.
    const jaAvisado = banco.listarConflitos().some((c) => c.tabela === item.tabela && String(c.linha_id) === String(item.linha_id) && c.motivo === 'horario_ocupado');
    if (jaAvisado) return;
    banco.registrarConflito({
      tabela: item.tabela, linhaId: item.linha_id, clinicaId: item.clinica_id,
      versaoLocal: item.payload ? JSON.parse(item.payload) : null, versaoRemota: linha,
      escolhido: 'local', resolucao: 'aviso', motivo: 'horario_ocupado',
    });
  }

  // As três formas de enviar devolvem: `false` = a nuvem gravou; `null` = não havia o que enviar; `true` = o que falta
  // enviar mudou, e vale tentar a linha outra vez; `{ numeroNovo }` = o mesmo, e a linha agora tem outro número.

  /** Débitos que ganharam parte ou parcela neste envio: quanto falta neles é conta do banco (ver `empurrar`). */
  const divididos = new Set();

  async function incluir(sessao, item) {
    const t = def(item.tabela);
    const payload = JSON.parse(item.payload);
    const corpo = corpoDaInclusao(t, payload, item.na_hora_da_nuvem);
    // Daqui até a resposta a linha pode já existir lá: o que a pessoa editar agora continua sendo edição.
    banco.marcarSaida(item, { ...payload, ...Object.fromEntries(CRIACAO.filter((c) => corpo[c]).map((c) => [c, corpo[c]])) });
    let linha;
    try {
      [linha] = await comEncaixe(item, corpo, (c) => escreverNaNuvem(sessao, 'POST', item.tabela, '', [c]));
    } catch (err) {
      const existia = err.codigo === '23505' && await jaExistia(sessao, t, item, payload, err);
      if (existia) return existia;
      // O banco respondeu que não: a linha não nasceu, e a próxima edição volta a somar com ela. Sem o código dele quem
      // respondeu foi a rede no caminho, e a linha pode ter nascido.
      if (err.codigo && err.status < 500) banco.marcarNaoNasceu(item.seq);
      throw err;
    }
    if (linha) {
      gravadaNaNuvem(item, linha);
      if (item.tabela === 'paciente_debitos' && linha.origem_debito_id != null) divididos.add(linha.origem_debito_id);
      // Horário já ocupado quando a consulta chegou: o banco a aceita como encaixe, e a tela avisa.
      if (linha.encaixe === true && corpo.encaixe !== true) avisarEncaixe(item, linha);
    } else {
      // Auditoria não volta, e ninguém a lê neste computador. Nas outras tabelas, vazio é o banco
      // dizendo que descartou a linha (comissão, que é ele quem lança): a daqui sobra.
      banco.descartarPendencias(item.tabela, item.linha_id);
      banco.removerRemoto(item.tabela, item.linha_id);
    }
    return false;
  }

  /** A chave já está na nuvem: é a própria linha, outro computador criou o mesmo registro antes, ou o número lá é de outro. */
  async function jaExistia(sessao, t, item, payload, err) {
    const outroNumero = () => (t.pkTipo === 'inteiro' && /_pkey$/.test(err.chave) ? { numeroNovo: banco.renumerar(item.tabela, item.linha_id) } : false);
    if (t.soInclui) {
      // Ninguém a lê de volta para conferir: se já tinha saído daqui, é ela.
      if (!item.enviado) return outroNumero();
      banco.descartarPendencias(item.tabela, item.linha_id);
      banco.removerRemoto(item.tabela, item.linha_id);
      return true;
    }
    const minha = await lerLinha(sessao, item.tabela, porId(t, item.linha_id));
    if (minha && !ehEstaMesma(t, item, minha)) return outroNumero();
    if (minha) {
      // Já tinha saído daqui: a resposta é que se perdeu. O que veio depois segue como edição.
      if (item.enviado) banco.removerOutbox([item.seq]);
      receberLinha(t, minha);
      return true;
    }
    const filtro = t.unica?.colunas.map((c) => (payload[c] == null ? `${c}=is.null` : `${c}=eq.${encodeURIComponent(payload[c])}`)).join('&');
    const deOutro = filtro ? await lerLinha(sessao, item.tabela, filtro) : null;
    if (!deOutro) {
      // Existe e esta pessoa não a vê. Se a linha já tinha estado na nuvem, é ela mesma, que passou para outra unidade:
      // com outro número, a conta em aberto dobraria. Se não, é de outra clínica, que tem o mesmo número.
      if (item.na_hora_da_nuvem === VEIO_DE_LA) throw Object.assign(new Error(`incluir ${item.tabela}: a linha é de outra unidade`), { status: 403, codigo: '42501' });
      return outroNumero();
    }
    // A pessoa pode ter completado o cadastro depois de ele sair: vale a hora da última escrita.
    const ultima = banco.pendenciasDe(item.tabela, item.linha_id).at(-1) ?? item;
    banco.adotar(item.tabela, item.linha_id, deOutro, {
      nossa: t.unica.quem === 'mescla' ? payload : null, oNossoVale: editouDepois(ultima, deOutro.updated_at), autor: item.usuario_id ?? sessao.user?.id ?? null,
    });
    return true;
  }

  async function editar(sessao, item) {
    const t = def(item.tabela);
    const alvo = porId(t, item.linha_id);
    if (item.mudancas && !Object.keys(item.mudancas).length) {
      // Mudou e voltou ao que era antes de subir.
      banco.removerOutbox([item.seq]);
      if (item.base && !banco.temPendencia(item.tabela, item.linha_id)) banco.definirVersao(item.tabela, item.linha_id, item.base);
      return null;
    }
    if (item.mudancas && item.base) {
      const corpo = corpoDaEdicao(item);
      const [linha] = await comEncaixe(item, corpo, (c) => escreverNaNuvem(sessao, 'PATCH', item.tabela, `${alvo}${filtroDeVersao(item.base)}`, c));
      if (linha) {
        gravadaNaNuvem(item, linha);
        return false;
      }
    }
    // Nenhuma linha mudou: a versão andou, a pessoa não pode, ou a linha não existe mais. (Ou a
    // entrada é de uma versão anterior do programa, que não dizia o que mudou nem de onde partiu.)
    const deLa = await lerLinha(sessao, item.tabela, alvo);
    if (!deLa) {
      if (!item.base && item.payload) return incluir(sessao, item);
      throw Object.assign(new Error(`editar ${item.tabela}: a linha não está mais na nuvem`), { status: 404, codigo: 'sumiu' });
    }
    if (item.mudancas && mesmoInstante(deLa.updated_at, item.base)) {
      throw Object.assign(new Error(`editar ${item.tabela}: sem permissão`), { status: 403, codigo: '42501' });
    }
    receberLinha(t, deLa);
    return true;
  }

  async function excluir(sessao, item) {
    const t = def(item.tabela);
    const alvo = porId(t, item.linha_id);
    let nemChegou = Boolean(item.nunca_saiu);
    if (!nemChegou && item.na_hora_da_nuvem && t.pkTipo === 'inteiro') {
      // Criada aqui, saiu sem resposta e foi excluída: o número pode ser de outro registro, que não se apaga.
      const la = await lerLinha(sessao, item.tabela, alvo);
      nemChegou = !la || !ehEstaMesma(t, item, la);
    }
    if (!nemChegou) {
      const apagadas = await escreverNaNuvem(sessao, 'DELETE', item.tabela, `${alvo}&select=${t.pk}`);
      // A RLS barra a exclusão sem dar erro: só não apaga.
      if (!apagadas.length && await lerLinha(sessao, item.tabela, alvo)) {
        throw Object.assign(new Error(`excluir ${item.tabela}: sem permissão`), { status: 403, codigo: '42501' });
      }
    }
    banco.removerOutbox([item.seq]);
    banco.apagarFilhas(item.tabela, item.linha_id);
    // Daqui para a frente quem manda é o aviso de exclusão da nuvem, com a hora dela.
    banco.removerTumulo(item.tabela, item.linha_id);
    excluidaDeVez(item.tabela, item.linha_id, item.payload);
    return nemChegou ? null : false;
  }

  /** A nuvem não tem mais a linha que a pessoa excluiu aqui: os arquivos dela saem também. */
  function excluidaDeVez(tabela, linhaId, payload) {
    if (tabela === 'pacientes') aoSairPaciente([String(linhaId)]);
    const arquivo = tabela === 'paciente_documentos' && payload ? JSON.parse(payload).storage_path : null;
    if (arquivo) aoExcluirDocumento(arquivo);
  }

  /** Envia o que há de uma linha, na ordem em que foi escrito, até o fim ou até a primeira falha. */
  async function enviarLinha(sessao, tabela, numero, antesDeAprovar) {
    const vistos = new Set();
    let linhaId = numero;
    let enviou = false;
    let item = null;
    for (let volta = 0; volta < 8; volta += 1) {
      mesmaPessoa(sessao);
      item = banco.juntarFila(tabela, linhaId).find((i) => !vistos.has(i.seq));
      if (!item) return { enviou, err: null };
      if (antesDeAprovar && item.mudancas?.status?.para === 'aprovado') return { enviou, err: null };
      if (esperaOutraPessoa(item, sessao.user?.id) || presaPeloArquivo(item)) {
        // O que veio depois é edição de uma linha que ainda não nasceu lá.
        if (item.op === 'insert') return { enviou, err: null };
        vistos.add(item.seq);
        continue;
      }
      try {
        const enviar = { insert: incluir, update: editar, delete: excluir }[item.op];
        const deNovo = await enviar(sessao, item);
        if (deNovo?.numeroNovo != null) linhaId = deNovo.numeroNovo;
        if (!deNovo) vistos.add(item.seq);
        if (deNovo === false) enviou = true;
      } catch (err) {
        return { enviou, item, err };
      }
    }
    return { enviou, item, err: Object.assign(new Error(`enviar ${tabela}: a linha muda sem parar`), { status: 409, codigo: 'movimento' }) };
  }

  /** Esta escrita aponta para um registro criado aqui que ainda não está na nuvem? */
  function esperaOutraLinha(item) {
    if (!item.payload) return false;
    const ids = Object.entries(JSON.parse(item.payload))
      .filter(([coluna, v]) => coluna !== def(item.tabela).pk && (typeof v === 'string' ? UUID.test(v) : Number.isInteger(v) && v < 0))
      .map(([, v]) => String(v));
    return banco.esperaNascer(ids);
  }

  /** O que a nuvem recusou de vez: guarda o que a pessoa fez, tira da fila e deixa o computador igual à nuvem quando dá. */
  async function anotarRecusa(sessao, item, err, motivo) {
    // Exclusão recusada: o registro continua valendo para todo mundo e volta a aparecer aqui também. Lido
    // antes de mexer na fila: se a internet cair agora, a próxima vez recomeça do mesmo ponto.
    const continua = item.op === 'delete' ? await lerLinha(sessao, item.tabela, porId(def(item.tabela), item.linha_id)) : null;
    // Não há o que decidir sobre ela. Só em modo de consulta dá para tentar depois.
    const soAviso = item.op === 'delete' && motivo !== 'consulta';
    banco.emTransacao(() => {
      banco.removerOutbox([item.seq]);
      banco.registrarConflito({
        tabela: item.tabela, linhaId: item.linha_id, clinicaId: item.clinica_id,
        versaoLocal: item.payload ? JSON.parse(item.payload) : null, versaoRemota: null, escolhido: 'local',
        resolucao: soAviso ? 'aviso' : 'recusado', motivo: soAviso ? 'exclusao_recusada' : motivo, frase: err.frase ?? null,
        operacao: item.op === 'update' && !item.mudancas ? null : { op: item.op, mudancas: item.mudancas, base: item.base, ...(item.na_hora_da_nuvem === VEIO_DE_LA ? { recriada: true } : {}) },
        usuarioId: item.usuario_id ?? sessao.user?.id ?? null,
      });
      if (item.op === 'delete') {
        banco.removerTumulo(item.tabela, item.linha_id);
        if (continua) banco.aplicarRemoto(item.tabela, continua);
      } else if (item.base && !banco.temPendencia(item.tabela, item.linha_id)) {
        // A próxima edição da linha parte da versão que a nuvem tem, não da recusada.
        banco.definirVersao(item.tabela, item.linha_id, item.base);
      }
    });
  }

  /**
   * Uma vez para cada pessoa, na primeira abertura desta versão: o que a anterior não conseguia enviar
   * (consulta nova, perfil, dados da clínica) volta para a fila. Se a nuvem mudou o registro
   * depois da recusa, alguém já resolveu por outro caminho: fica na lista para a pessoa ver.
   */
  async function reenviarRecusasAntigas(sessao) {
    // Cada pessoa vê as suas: quem entra depois neste computador também tem a vez dela.
    const feito = `recusas_antigas:${sessao.user?.id}`;
    if (banco.obterMeta(feito) === '1') return;
    for (const c of banco.listarConflitos({ limite: 5000 })) {
      if (c.resolucao !== 'recusado' || c.operacao || !['rejeitado', 'permissao'].includes(c.motivo) || !TABELAS[c.tabela]) continue;
      if (!banco.obter(c.tabela, c.linha_id)) continue;
      try {
        const deLa = await lerLinha(sessao, c.tabela, porId(def(c.tabela), c.linha_id));
        if (deLa && instante(deLa.updated_at) > horaDaEdicao(c.detectado_em)) continue;
      } catch (err) {
        if (falhaDeRede(err) || err.status === 401) throw err;
        log.aviso('sync: recusa antiga não conferida', err.message);
        continue;
      }
      banco.resolverConflito(c.id, 'local');
    }
    banco.definirMeta(feito, '1');
  }

  async function empurrar(sessaoDoCiclo) {
    let sessao = sessaoDoCiclo;
    let enviados = 0;
    let renovou = false;
    // O que saiu da fila por outro caminho (a pessoa descartou, a nuvem já tinha) não espera mais nada.
    const naFila = new Set(banco.listarOutbox().map((i) => `${i.tabela} ${i.linha_id}`));
    for (const espera of [adiadas, defeitos]) for (const chave of [...espera.keys()]) if (!naFila.has(chave)) espera.delete(chave);

    banco.completarAprovacoesDesfeitas();
    for (const { tabela, linhaId, antesDeAprovar } of filaEmOrdem(sessao.user?.id)) {
      // Mais de uma volta só quando parte da linha é de outra pessoa e o resto ainda pode ir.
      for (let volta = 0; volta < 4; volta += 1) {
        const { enviou, item, err } = await enviarLinha(sessao, tabela, linhaId, antesDeAprovar);
        if (enviou) enviados += 1;
        const chave = `${tabela} ${linhaId}`;
        if (!err) {
          adiadas.delete(chave);
          defeitos.delete(chave);
          break;
        }
        const status = Number(err.status || 0);
        if (err.trocou) throw err;
        if (status === 401 && !renovou) {
          // O login venceu no meio do caminho: renova e manda a mesma linha de novo.
          renovou = true;
          const { sessao: nova } = await sessaoAtual({ forcar: true });
          if (!nova || nova.user?.id !== sessao.user?.id) return { enviados, parado: 'sessao' };
          sessao = nova;
          continue;
        }
        if (status === 401) return { enviados, parado: 'sessao' };
        if (status === 0) {
          if (!falhaDeRede(err)) log.erro('sync: falha inesperada no envio', err);
          return { enviados, parado: 'rede' };
        }
        if (faltaNaNuvem(err)) {
          // O banco da nuvem ainda não recebeu a atualização. Repetir a cada ciclo não resolve e desistir
          // perderia o trabalho: fica guardado aqui e sobe quando ela chegar.
          log.aviso('sync: a nuvem ainda não tem o que esta versão usa', err.message);
          adiar(item, 'atualizacao');
          break;
        }
        if (err.codigo === 'movimento') {
          log.aviso('sync: fica para depois', err.message);
          adiar(item, 'movimento');
          break;
        }
        if (tabela === 'agendamentos' && err.dica === 'consulta_com_debito' && banco.filaApontaPara('paciente_debitos', 'agendamento_id', item.linha_id)) {
          // A cobrança dela foi cancelada aqui e ainda não subiu: vai primeiro.
          adiar(item, 'mae');
          break;
        }
        const motivo = recusaDefinitiva(err);
        // 5xx, 408 e 429 são do servidor, não deste registro, e recusa sem código é da rede no caminho: para o
        // ciclo e tenta depois. Quando é sempre o mesmo que o derruba, ele espera e os outros passam na frente.
        const daRede = !err.codigo && [402, 403, 407, 451].includes(status);
        if (!motivo && (status >= 500 || status === 408 || status === 429 || daRede)) {
          defeitos.set(chave, (defeitos.get(chave) || 0) + 1);
          if (defeitos.get(chave) >= DEFEITOS_SEGUIDOS) adiar(item, 'defeito');
          return { enviados, parado: 'servidor', erro: err.message };
        }
        // O item do orçamento cujo tratamento não está lá é recusado por uma regra, e não pela chave.
        const faltaOutra = motivo === 'vinculo' || (motivo === 'regra' && tabela === 'orcamento_itens');
        if (faltaOutra && item.op !== 'delete' && esperaOutraLinha(item)) {
          // O paciente (ou o que for) criado aqui ainda não subiu: vai primeiro.
          adiar(item, 'mae');
          break;
        }
        if (motivo === 'regra' && tabela === 'paciente_debitos' && item.op === 'insert' && JSON.parse(item.payload).status === 'cancelado') {
          // Cobrança criada e cancelada aqui antes de subir (a consulta virou falta, por exemplo): não há dívida nem o que decidir.
          banco.descartarPendencias(tabela, item.linha_id);
          banco.removerRemoto(tabela, item.linha_id);
          break;
        }
        if (def(tabela).soInclui) {
          // Registro de auditoria recusado não tem decisão para a pessoa tomar.
          log.aviso('sync: auditoria não aceita', err.message);
          banco.removerOutbox([item.seq]);
          break;
        }
        if (motivo === 'permissao' && item.usuario_id && item.usuario_id !== sessao.user?.id) {
          // Quem está logado não pode isto, mas quem escreveu pode: espera por ela.
          banco.esperarAutor(item.seq);
          continue;
        }
        // Um registro recusado não pode travar o backup dos demais. O que a pessoa fez fica
        // guardado e quem decide é ela, em Configurações > Sincronização.
        banco.marcarErroOutbox(item.seq, err.message);
        if (motivo || Number(item.tentativas || 0) + 1 >= MAX_TENTATIVAS) await anotarRecusa(sessao, item, err, motivo || 'rejeitado');
        log.aviso('sync: item rejeitado pelo servidor', err.message);
        break;
      }
    }

    // O débito sobe antes das partes dele, e a resposta voltou com o valor cheio. Relido agora: senão a tela diria, até a próxima
    // volta, que quem acabou de pagar uma parte ainda deve tudo.
    for (const id of divididos) {
      divididos.delete(id);
      const t = def('paciente_debitos');
      const linha = await lerLinha(sessao, t.nome, porId(t, id)).catch(() => null);
      mesmaPessoa(sessao);
      if (linha) receberLinha(t, linha);
    }

    if (enviados > 0) {
      estado.ultimoEnvioOk = agoraISO();
      banco.definirMeta('ultimo_envio_ok', estado.ultimoEnvioOk);
    }
    return {
      enviados, parado: null, faltaAtualizacao: quantasEsperam('atualizacao') > 0,
      erro: quantasEsperam('defeito') ? 'uma das alterações derruba o servidor' : null,
    };
  }

  // ------------------------------------------------------------------ PULL
  /** `pessoa tabela` → hora da nuvem em que começou a última leitura que voltou um pouco atrás (ver RELER_A_CADA_MS). */
  const relidaEm = new Map();

  /**
   * De onde continuar: da posição guardada ou, na vez de reler, de antes da leitura anterior. Na primeira desde que o
   * programa abriu não se sabe quando ela foi: vale a posição, que é de antes dela.
   */
  function deOndeLer(guardada, relida) {
    const ate = instante(guardada?.t);
    if (ate == null || (relida != null && horaDaNuvem - relida < RELER_A_CADA_MS)) return { posicao: guardada, reler: ate == null };
    const desde = (relida ?? ate) - SOBREPOSICAO_MS;
    // Nada de novo desde então: a posição já é mais antiga que isso.
    return { posicao: ate > desde ? { t: new Date(desde).toISOString(), id: null } : guardada, reler: true };
  }

  /**
   * Lê uma tabela da nuvem em páginas, na ordem (carimbo, chave), a partir da
   * posição guardada (ver `deOndeLer`).
   *
   * A posição tem o carimbo E a chave da última linha lida. Só o carimbo não
   * diz onde a leitura parou quando muitas linhas têm o mesmo — e têm: todas
   * as que existiam quando `updated_at` foi criada receberam o mesmo valor.
   * Com `carimbo >= cursor` e página de 500, uma tabela com mais de 500
   * linhas iguais nunca terminava de baixar (ou pulava o resto).
   *
   * Os valores vão sem aspas dentro de `or=(…)`: carimbo e chave não têm
   * vírgula nem parêntese, que são os únicos separadores dessa sintaxe.
   *
   * `aoLer(linhas, jaVista)`: `jaVista(linha)` = ela está no trecho relido.
   */
  async function lerPaginas(sessao, { tabela, select = '*', colTempo, colChave, aoLer }) {
    const guardada = banco.obterPosicao(tabela);
    const leitura = `${sessao.user?.id} ${tabela}`;
    const comecou = horaDaNuvem;
    const partida = deOndeLer(guardada, relidaEm.get(leitura));
    let { posicao } = partida;
    let lidas = 0;
    const jaVista = (linha) => {
      if (!guardada) return false;
      const antes = micros(linha[colTempo]) - micros(guardada.t);
      return antes < 0 || (antes === 0 && guardada.id != null && !(linha[colChave] > guardada.id));
    };

    for (let pagina = 0; pagina < MAX_PAGINAS; pagina += 1) {
      const limite = paginas.get(tabela) ?? PAGINA_PULL;
      let filtro = '';
      if (posicao && posicao.id != null) {
        const aPartir = `(${colTempo}.gt.${posicao.t},and(${colTempo}.eq.${posicao.t},${colChave}.gt.${posicao.id}))`;
        filtro = `&or=${encodeURIComponent(aPartir)}`;
      } else if (posicao) {
        // Posição só com o carimbo: inclui o próprio carimbo, porque não se
        // sabe quais linhas dele já vieram.
        filtro = `&${colTempo}=gte.${encodeURIComponent(posicao.t)}`;
      }
      let linhas;
      try {
        const resposta = await pedir(sessao, `${tabela}?select=${select}${filtro}&order=${colTempo}.asc,${colChave}.asc&limit=${limite}`);
        if (resposta.status === 401) return { lidas, parado: 'sessao' };
        if (!resposta.ok) throw erroDaNuvem('pull', tabela, resposta.status, await resposta.text());
        linhas = await linhasDe(resposta, 'pull', tabela);
      } catch (err) {
        if (err?.name !== 'TimeoutError' || limite <= PAGINA_MINIMA) throw err;
        // Não coube no tempo (internet lenta, fichas com foto antiga embutida): pede menos de cada vez.
        paginas.set(tabela, Math.max(PAGINA_MINIMA, Math.floor(limite / 5)));
        continue;
      }
      if (!linhas.length) break;

      const ultima = linhas[linhas.length - 1];
      const proxima = { t: ultima[colTempo], id: ultima[colChave] };
      // Sem carimbo ou sem chave não há como continuar de onde parou.
      const continuavel = proxima.t != null && proxima.id != null;
      // A nuvem devolveu de novo a última linha já lida: não está avançando.
      if (continuavel && posicao && posicao.id != null && posicao.t === proxima.t && String(posicao.id) === String(proxima.id)) {
        throw new Error(`pull ${tabela}: a leitura não avançou`);
      }
      mesmaPessoa(sessao);
      // A página e a posição são gravadas juntas: se o programa fechar no
      // meio, a leitura recomeça exatamente de onde o banco parou. O trecho
      // relido não volta a posição para trás.
      banco.emTransacao(() => {
        aoLer(linhas, jaVista);
        if (continuavel && !jaVista(ultima)) banco.definirPosicao(tabela, proxima);
      });
      lidas += linhas.length;
      if (!continuavel) break;
      posicao = proxima;
      if (linhas.length < limite) break;
      if (limite < PAGINA_PULL) paginas.set(tabela, Math.min(PAGINA_PULL, Math.ceil(limite * 1.5)));
    }
    if (partida.reler && comecou != null) relidaEm.set(leitura, comecou);
    return { lidas, parado: null };
  }

  /**
   * Escrita que não diz o que mudou: fila de uma versão anterior do programa, ou inclusão de uma linha
   * que já está lá. A diferença entre a linha daqui e a de lá é o que resta enviar.
   */
  function oQueFalta(t, item, linha) {
    const deLa = banco.paraApi(t.nome, banco.paraLinha(t.nome, linha));
    const payload = JSON.parse(item.payload);
    const mesmaVersao = item.op !== 'insert' && mesmoInstante(item.base, linha.updated_at);
    // Campo vazio só conta como "a pessoa apagou" quando lá ainda está a versão que ela via.
    const daqui = mesmaVersao ? payload : semNulos(payload);
    const mudancas = mudancasDe(t, deLa, { ...deLa, ...daqui }, Object.keys(daqui).filter((c) => !CARIMBOS.has(c)));
    if (mesmaVersao || (item.op !== 'insert' && !item.base)) return mudancas;
    // Alguém mexeu lá depois. Não se sabe qual lado mudou cada coisa: sem o valor de partida, o que
    // está diferente vira disputa, e o que só um dos lados tem fica.
    for (const m of Object.values(mudancas)) {
      if (m.json) m.json = m.json.filter((x) => 'para' in x).map(({ caminho, para }) => ({ caminho, para }));
      else delete m.de;
    }
    return mudancas;
  }

  /** Uma linha vinda da nuvem. Devolve 'aplicada', 'ignorada' (a escrita daqui segue na fila) ou 'conflito'. */
  function receberLinha(t, linha) {
    const tabela = t.nome;
    const linhaId = linha[t.pk];
    const itens = banco.juntarFila(tabela, linhaId);
    const nasceuAqui = itens[0] ?? (t.pkTipo === 'inteiro' && banco.inclusoesRecusadas(tabela).find((i) => i.linha_id === String(linhaId)));
    if (nasceuAqui && !ehEstaMesma(t, nasceuAqui, linha)) {
      // Outro computador deu este número a outro registro. O daqui, que ainda não subiu, troca o dele.
      banco.renumerar(tabela, linhaId);
      itens.length = 0;
    }
    if (!itens.length) {
      banco.aplicarRemoto(tabela, linha);
      return 'aplicada';
    }
    if (itens.some((i) => i.op === 'delete')) return receberSobreExclusao(t, linha, itens);
    if (itens[0].op === 'insert' && itens[0].enviado) {
      // A inclusão já tinha saído daqui e a linha está lá: chegou. Só a resposta se perdeu.
      const [nasceu] = itens.splice(0, 1);
      banco.removerOutbox([nasceu.seq]);
      if (linha.encaixe === true && JSON.parse(nasceu.payload).encaixe !== true) avisarEncaixe(nasceu, linha);
      if (!itens.length) {
        banco.aplicarRemoto(tabela, linha);
        return 'aplicada';
      }
    }

    // A linha pode ter saído daqui enquanto outra pessoa usava o computador: volta, e a edição que
    // esperava entra por cima dela logo abaixo.
    const antes = banco.obter(tabela, linhaId);
    // A nuvem continua na versão sobre a qual a escrita daqui foi feita.
    if (antes && itens.every((i) => i.mudancas && mesmoInstante(i.base, linha.updated_at))) return 'ignorada';

    const escritas = itens.map((i) => (i.op === 'update' && i.mudancas ? i : { ...i, mudancas: oQueFalta(t, i, linha) }));
    const resultados = banco.mesclarRemota(tabela, linha, escritas, (item) => editouDepois(item, linha.updated_at));
    for (const { item, vale, disputas } of resultados) {
      for (const escolhido of ['local', 'remoto']) {
        const campos = disputas.filter((d) => (d.fica ?? (vale ? 'local' : 'remoto')) === escolhido).map(({ fica: _fica, ...campo }) => campo);
        if (!campos.length) continue;
        banco.registrarConflito({
          tabela, linhaId, clinicaId: linha[t.clinicaCol || 'clinica_id'] ?? item.clinica_id,
          versaoLocal: antes, versaoRemota: linha, escolhido, campos, usuarioId: item.usuario_id,
        });
      }
    }
    if (resultados.some((r) => r.disputas.length)) return 'conflito';
    return resultados.some((r) => r.resta) ? 'ignorada' : 'aplicada';
  }

  /**
   * Excluída aqui (ainda sem subir) e editada lá. `itens` é tudo o que espera desta linha: antes da exclusão pode haver
   * edição de outra pessoa deste computador; depois dela, a mesma linha criada de novo.
   */
  function receberSobreExclusao(t, linha, itens) {
    const linhaId = linha[t.pk];
    const exclusao = itens.find((i) => i.op === 'delete');
    if (mesmoInstante(exclusao.base, linha.updated_at)) return 'ignorada';
    if (exclusao.na_hora_da_nuvem && !Object.keys(oQueFalta(t, { ...exclusao, op: 'insert' }, linha)).length) {
      // Criada e excluída aqui, com a resposta da criação perdida: lá está como foi, e ninguém mexeu.
      banco.definirBaseDaPendencia(t.nome, linhaId, linha.updated_at);
      return 'ignorada';
    }
    const antes = itens.slice(0, itens.indexOf(exclusao));
    const vale = editouDepois(itens.at(-1), linha.updated_at);
    banco.registrarConflito({
      tabela: t.nome, linhaId, clinicaId: linha[t.clinicaCol || 'clinica_id'] ?? exclusao.clinica_id,
      versaoLocal: banco.obter(t.nome, linhaId), versaoRemota: linha, escolhido: vale ? 'local' : 'remoto', usuarioId: exclusao.usuario_id,
    });
    if (vale) {
      // As edições de antes vão primeiro, agora por cima desta versão, e a exclusão atrás delas.
      banco.mesclarRemota(t.nome, linha, antes.filter((i) => i.mudancas), () => true, { naTela: false });
      banco.definirBaseDaPendencia(t.nome, linhaId, linha.updated_at, antes.at(-1)?.seq ?? 0);
      return 'conflito';
    }
    banco.removerOutbox(itens.slice(antes.length).map((i) => i.seq));
    banco.removerTumulo(t.nome, linhaId);
    if (antes.length) receberLinha(t, linha);
    else banco.aplicarRemoto(t.nome, linha);
    return 'conflito';
  }

  async function puxarTabela(sessao, tabela) {
    const t = def(tabela);
    let aplicados = 0;
    let conflitos = 0;
    // Fora da cópia inicial, paciente que aparece aqui pela primeira vez pode ter vindo de outra unidade.
    const jaTinhaPosicao = Boolean(banco.obterPosicao(tabela));

    const leitura = await lerPaginas(sessao, {
      tabela,
      select: colunasDe(t),
      colTempo: 'updated_at',
      colChave: t.pk,
      aoLer: (linhas, jaVista) => {
        const chegaram = [];
        const comEscrita = new Set([...banco.listarOutbox().filter((i) => i.tabela === tabela), ...(t.pkTipo === 'inteiro' ? banco.inclusoesRecusadas(tabela) : [])].map((i) => i.linha_id));
        for (const linha of linhas) {
          if (linha[t.pk] == null) continue;
          try {
            const versao = banco.versaoDe(tabela, linha[t.pk]);
            const esperaSubir = comEscrita.has(String(linha[t.pk]));
            // Relida, na mesma versão: nada mudou, e o que a nuvem recusou e espera decisão continua na tela.
            if (!esperaSubir && jaVista(linha) && mesmoInstante(versao, linha.updated_at)) continue;
            let resultado = 'aplicada';
            if (esperaSubir) resultado = receberLinha(t, linha);
            else banco.aplicarRemoto(tabela, linha);
            if (tabela === 'pacientes' && jaTinhaPosicao && !versao && banco.versaoDe(tabela, linha[t.pk])) chegaram.push(linha[t.pk]);
            if (resultado === 'aplicada') aplicados += 1;
            if (resultado === 'conflito') conflitos += 1;
          } catch (err) {
            // Uma linha que o banco local não aceita não pode segurar a tabela inteira.
            log.aviso('sync: linha não aplicada', tabela, String(linha[t.pk]), err instanceof Error ? err.message : err);
          }
        }
        // Junto com a posição: se a internet cair agora, o prontuário deles não fica para trás.
        if (chegaram.length) definirChegados([...chegados(), ...chegaram]);
      },
    });
    if (tabela === 'pacientes' && !leitura.parado) await puxarFilhas(sessao);
    return { aplicados, conflitos, parado: leitura.parado };
  }

  const chegados = () => JSON.parse(banco.obterMeta('filhas_a_buscar') || '[]');
  const definirChegados = (ids) => banco.definirMeta('filhas_a_buscar', ids.length ? JSON.stringify([...new Set(ids)]) : null);

  /**
   * O que é do paciente que acabou de chegar (prontuário, tratamentos, débitos, prótese): é mais antigo que a posição
   * guardada, e a nuvem mostra a quem entra na clínica de hoje dele, mesmo o que diz a clínica antiga.
   */
  async function puxarFilhas(sessao) {
    const filhas = Object.values(TABELAS).filter((t) => t.pai?.tabela === 'pacientes' || t.le?.paciente);
    // De vários pacientes por pedido: uma lista importada traz centenas de uma vez.
    let porPedido = 50;
    for (let grupo = chegados().slice(0, porPedido); grupo.length; grupo = chegados().slice(0, porPedido)) {
      const daVez = grupo;
      try {
        for (const t of filhas) {
          const linhas = await lerTudo(sessao, t.nome, { filtro: `paciente_id=in.(${daVez.map(encodeURIComponent).join(',')})` });
          mesmaPessoa(sessao);
          banco.emTransacao(() => linhas.forEach((linha) => receberLinha(t, linha)));
        }
      } catch (err) {
        if (err?.name !== 'TimeoutError' || daVez.length === 1) throw err;
        // Não coube no tempo: menos pacientes de cada vez.
        porPedido = Math.ceil(daVez.length / 5);
        continue;
      }
      definirChegados(chegados().filter((id) => !daVez.includes(id)));
    }
  }

  /**
   * Exclusões feitas em outras máquinas.
   *
   * Sem isso, um registro apagado no computador da recepção continuaria
   * aparecendo no consultório e poderia até ser reenviado (ressuscitando).
   */
  async function puxarExclusoes(sessao) {
    let aplicados = 0;
    const sairam = [];

    let leitura;
    try {
      leitura = await lerPaginas(sessao, {
        tabela: 'sync_exclusoes',
        select: 'id,tabela,linha_id,excluido_em',
        colTempo: 'excluido_em',
        colChave: 'id',
        aoLer: (linhas, jaVista) => {
          for (const linha of linhas) {
            if (!TABELAS[linha.tabela] || !linha.linha_id || !linha.excluido_em) continue;
            if (jaVista(linha) && mesmoInstante(banco.tumuloDe(linha.tabela, linha.linha_id), linha.excluido_em)) continue;
            try {
              // A pessoa excluiu aqui, a nuvem aceitou e só a resposta se perdeu.
              const daqui = banco.pendenciasDe(linha.tabela, linha.linha_id).find((i) => i.op === 'delete');
              const { apagou, motivo } = banco.aplicarTumulo(linha.tabela, linha.linha_id, linha.excluido_em, { horaDaEdicao });
              if (daqui && motivo === 'excluido') excluidaDeVez(linha.tabela, linha.linha_id, daqui.payload);
              else if (apagou && linha.tabela === 'pacientes') sairam.push(String(linha.linha_id));
              aplicados += 1;
            } catch (err) {
              log.aviso('sync: falha ao aplicar exclusão', linha.tabela, err instanceof Error ? err.message : err);
            }
          }
        },
      });
    } catch (err) {
      // Tabela ainda não migrada: não trava o resto da sincronização.
      if (err && (err.status === 404 || err.status === 400)) return { aplicados, parado: null };
      throw err;
    } finally {
      if (sairam.length) aoSairPaciente(sairam);
    }
    return { aplicados, parado: leitura.parado };
  }

  /**
   * Recebe todas as tabelas. Uma tabela que a nuvem recusa (migration que
   * falta, por exemplo) não impede as outras de descer nem o envio de subir:
   * o erro é devolvido para aparecer no indicador.
   */
  async function puxar(sessao) {
    let aplicados = 0;
    let conflitos = 0;
    let erro = null;
    const anotar = (err, oque) => {
      // Sem código não foi o banco quem respondeu (servidor fora, bloqueio da rede): as outras tabelas dariam no mesmo.
      if (falhaDeRede(err) || err?.trocou || (err?.status && !err.codigo)) throw err;
      log.aviso(`sync: ${oque}`, err instanceof Error ? err.message : err);
      erro = erro || (err instanceof Error ? err.message : String(err));
    };

    for (const tabela of ORDEM_SYNC) {
      if (def(tabela).soInclui) continue;
      try {
        const resultado = await puxarTabela(sessao, tabela);
        aplicados += resultado.aplicados;
        conflitos += resultado.conflitos;
        if (resultado.parado === 'sessao') return { aplicados, conflitos, parado: 'sessao', erro };
        if (tabela === 'agendamentos') estado.agendaLida = true;
      } catch (err) {
        anotar(err, 'tabela não recebida');
      }
    }

    try {
      const exclusoes = await puxarExclusoes(sessao);
      aplicados += exclusoes.aplicados;
      if (exclusoes.parado === 'sessao') return { aplicados, conflitos, parado: 'sessao', erro };
    } catch (err) {
      anotar(err, 'exclusões não recebidas');
    }
    return { aplicados, conflitos, parado: null, erro };
  }

  // ----------------------------------------------------------------- acesso
  const acessoGuardado = () => JSON.parse(banco.obterMeta('acesso') || 'null');
  /** Clínicas em que a pessoa entra, ou `null` enquanto não se sabe. */
  const clinicasDaPessoa = () => {
    const guardado = acessoGuardado();
    return guardado ? Object.keys(guardado.clinicas).map(Number) : null;
  };

  /**
   * Em que clínicas esta pessoa entra AGORA, segundo a nuvem. O que ela perdeu
   * sai deste computador; o que ganhou desce inteiro. O pull comum não vê
   * nenhum dos dois: linha que a RLS passou a esconder não chega, e a que já
   * existia antes do acesso é mais velha que a posição guardada.
   */
  async function conferirAcesso(sessao, { forcar = false } = {}) {
    const usuario = sessao.user?.id;
    if (!usuario) return;
    const guardado = acessoGuardado();
    const mesma = guardado?.usuario === usuario;
    if (!forcar && (mesma || !guardado) && contador() - acessoConferidoEm < ACESSO_A_CADA_MS) return;
    const acesso = await acessoNaNuvem(sessao, usuario);
    mesmaPessoa(sessao);
    acessoConferidoEm = contador();
    if (!acesso) return;
    const { clinicas } = acesso;
    // O que ela podia da última vez que usou este computador.
    const antes = mesma ? guardado.clinicas : acessoConhecido(usuario) ?? {};

    const sobram = [...new Set([...banco.clinicasComDados(), ...(mesma ? Object.keys(antes).map(Number) : [])])].filter((id) => !(id in clinicas));
    // Só tira com a mesma resposta em duas leituras seguidas. Quem acabou de entrar no lugar de outra
    // pessoa não espera: o que sai é o da outra, a fila dela fica, e o resto está na nuvem.
    const assinatura = JSON.stringify([usuario, ...sobram].sort());
    if (sobram.length && mesma && perdidaVista !== assinatura) {
      perdidaVista = assinatura;
      acessoConferidoEm = -Infinity;
      return;
    }
    perdidaVista = null;
    for (const id of sobram) tirarClinica(usuario, id, mesma && id in antes);

    // Estas tabelas não deixam registro de exclusão na nuvem para quem perdeu o acesso: a lista de lá é a
    // verdade. Quem saiu leva junto o que é pessoal (avisos, convites) e a equipe das clínicas que perdeu.
    const mudouGente = !mesma || sobram.length > 0;
    const pessoais = ['profissionais', ...PESSOAIS];
    const sempre = ['profissionais_clinicas', 'clinicas'];
    if (mudouGente) banco.esquecerPosicoesDosOutros([...sempre, ...pessoais]);
    for (const tabela of [...sempre, ...(mudouGente ? pessoais : [])]) await conferirLista(sessao, tabela);

    // Clínica ou módulo novo: o que já existia lá é mais antigo que a posição guardada, e só desce do começo.
    const ganhou = Object.entries(clinicas).some(([id, modulos]) => !antes[id]
      || (!antes[id].includes('*') && modulos.some((m) => !antes[id].includes(m))));
    if (ganhou) banco.limparPosicoes();
    assumir(usuario, clinicas);
    // Conta desligada pela clínica: além de esvaziar, fecha a sessão deste computador.
    if (!acesso.ativo) aoDesligar();
  }

  const acessoConhecido = (usuario) => JSON.parse(banco.obterMeta(`acesso:${usuario}`) || 'null');

  /** O computador passa a mostrar o que é desta pessoa. */
  function assumir(usuario, clinicas) {
    const mesma = acessoGuardado()?.usuario === usuario;
    banco.definirMeta('acesso', JSON.stringify({ usuario, clinicas }));
    banco.definirMeta(`acesso:${usuario}`, JSON.stringify(clinicas));
    if (!mesma) banco.reporDaFila(usuario);
  }

  /** `eraDela`: ela entrava nessa clínica e não entra mais. Senão, os dados são de quem usou o computador antes. */
  function tirarClinica(usuario, id, eraDela) {
    const nome = banco.obter('clinicas', id)?.nome ?? null;
    const definitivo = eraDela && !outraGenteEntra(id, usuario);
    const { pacientes, descartadas } = banco.esquecerClinica(id, { manterFila: !eraDela, semDono: definitivo });
    if (descartadas.length) avisarDescarte(usuario, id, nome, descartadas);
    aoPerderClinica(id, { pacientes, manterFila: !eraDela, definitivo });
  }

  // Computador que vem de uma versão anterior: o que está nele é de quem estava logado na troca de versão.
  if (!acessoGuardado() && estado.bootstrap && banco.obterMeta('dados_de') === null) banco.definirMeta('dados_de', banco.usuarioAtual() ?? 'ninguém');

  /** O que está neste computador já é só o que a pessoa que está aqui pode ver? */
  function acessoPronto() {
    const usuario = banco.usuarioAtual();
    const de = acessoGuardado()?.usuario ?? banco.obterMeta('dados_de');
    return !usuario || !de || de === usuario;
  }

  /** Deixa a tabela com as linhas que a nuvem mostra: tira a que saiu e volta a ler do começo se falta alguma. */
  async function conferirLista(sessao, tabela) {
    const ids = new Set((await lerTudo(sessao, tabela, { select: 'id' })).map((l) => String(l.id)));
    mesmaPessoa(sessao);
    const aqui = new Set(banco.consultar(tabela).map((l) => String(l.id)));
    for (const id of aqui) if (!ids.has(id) && !banco.temPendencia(tabela, id)) banco.removerRemoto(tabela, id);
    if ([...ids].some((id) => !aqui.has(id))) banco.limparPosicoes([tabela]);
  }

  /** O acesso foi retirado antes de o trabalho subir: não há como enviá-lo, e a pessoa precisa saber. */
  function avisarDescarte(usuario, clinicaId, nome, tabelas) {
    const contagem = {};
    for (const tabela of tabelas) contagem[tabela] = (contagem[tabela] || 0) + 1;
    banco.registrarConflito({
      tabela: 'clinicas', linhaId: clinicaId, clinicaId: null, versaoLocal: { nome, descartadas: contagem }, versaoRemota: null,
      escolhido: 'remoto', resolucao: 'aviso', motivo: 'acesso_retirado', usuarioId: usuario,
    });
    aoDescartar(nome, tabelas.length);
  }

  /** Outra pessoa que usa este computador entra nessa clínica? Então o WhatsApp dela continua ligado aqui. */
  function outraGenteEntra(clinicaId, usuario) {
    return banco.bruto.prepare("SELECT valor FROM sync_meta WHERE chave LIKE 'acesso:%' AND chave <> ?").all(`acesso:${usuario}`)
      .some(({ valor }) => String(clinicaId) in JSON.parse(valor || '{}'));
  }

  /** `{ ativo, clinicas: { '1': ['agenda', 'ficha_paciente'], '2': ['*'] } }`: onde a pessoa entra e o que pode. */
  async function acessoNaNuvem(sessao, usuario) {
    const resposta = await pedir(sessao, 'rpc/acesso_do_aplicativo', { method: 'POST', body: '{}' });
    if (resposta.ok) {
      const acesso = await resposta.json();
      return acesso?.clinicas ? { ativo: acesso.ativo !== false, clinicas: acesso.clinicas } : null;
    }
    const erro = erroDaNuvem('acesso', 'acesso_do_aplicativo', resposta.status, await resposta.text());
    if (!faltaNaNuvem(erro)) throw erro;
    // Banco que ainda não tem a função: monta pelos vínculos, que são a mesma regra.
    const perfil = await lerLinha(sessao, 'profissionais', `user_id=eq.${encodeURIComponent(usuario)}`);
    if (!perfil) return null;
    if (perfil.is_super_admin === true) {
      return { ativo: true, clinicas: Object.fromEntries((await lerTudo(sessao, 'clinicas', { select: 'id' })).map((c) => [c.id, ['*']])) };
    }
    const vinculos = await lerTudo(sessao, 'profissionais_clinicas', { filtro: `profissional_id=eq.${perfil.id}` });
    const permissoes = (await lerTudo(sessao, 'permissoes_modulos', { filtro: `profissional_id=eq.${perfil.id}` })).filter((p) => p.pode_acessar === true);
    const modulos = (v) => (perfil.nivel_acesso === 'admin' && v.convidado !== true
      ? ['*'] : permissoes.filter((p) => Number(p.clinica_id) === Number(v.clinica_id)).map((p) => p.modulo).sort());
    return { ativo: perfil.ativo !== false, clinicas: Object.fromEntries(vinculos.map((v) => [v.clinica_id, modulos(v)])) };
  }

  /**
   * Outra pessoa acabou de entrar: tira da frente o que ela não pode ver, sem esperar a vez do ciclo. Se a
   * nuvem não responde, vale o último acesso que ela teve neste computador; quem nunca o usou espera.
   */
  function trocouDePessoa() {
    return enfileirar(async () => {
      try {
        const { situacao, sessao } = await sessaoAtual();
        if (sessao && situacao !== 'sem_rede') await conferirAcesso(sessao, { forcar: true });
      } catch (err) {
        log.aviso('sync: acesso não conferido na entrada', err instanceof Error ? err.message : err);
      }
      const usuario = banco.usuarioAtual();
      const conhecido = usuario && acessoConhecido(usuario);
      if (acessoPronto() || !conhecido) return;
      for (const id of banco.clinicasComDados()) if (!(id in conhecido)) tirarClinica(usuario, id, false);
      for (const tabela of PESSOAIS) for (const linha of banco.consultar(tabela)) if (!banco.temPendencia(tabela, linha.id)) banco.removerRemoto(tabela, linha.id);
      banco.limparPosicoes(PESSOAIS);
      assumir(usuario, conhecido);
      acessoConferidoEm = -Infinity;
    });
  }

  /** O acesso não pôde ser conferido. Com a mesma pessoa, a nuvem continua barrando cada pedido: o resto segue. */
  async function conferirAcessoSemParar(sessao) {
    try {
      await conferirAcesso(sessao);
    } catch (err) {
      if (falhaDeRede(err) || err.trocou || err.status === 401 || !acessoPronto()) throw err;
      log.aviso('sync: acesso não conferido', err instanceof Error ? err.message : err);
    }
  }

  // --------------------------------------------------------------- bootstrap
  /**
   * Cópia inicial: zera as posições e recebe tudo o que a RLS deixa este
   * usuário ver. Usa o mesmo caminho do pull, então uma escrita local que
   * já estivesse na fila continua valendo (e é mesclada com o que descer).
   */
  async function executarBootstrap({ doZero = false } = {}) {
    try {
      const { situacao, sessao } = await sessaoAtual();
      if (!sessao || situacao === 'sem_rede') {
        semLogin(situacao);
        return { ok: false, motivo: 'sem-sessao' };
      }
      publicar({ estado: 'sincronizando', online: true });

      // Uma cópia que falhou no meio continua de onde parou. Recomeçar do zero
      // a cada ciclo baixaria a clínica inteira de novo, de 5 em 5 segundos.
      if (doZero || banco.obterMeta('bootstrap_em_andamento') !== '1') {
        banco.limparPosicoes();
        banco.definirMeta('bootstrap_em_andamento', '1');
      }
      await conferirAcesso(sessao, { forcar: true });
      const pull = await puxar(sessao);
      if (pull.parado === 'sessao') {
        publicar({ estado: 'login', online: true });
        return { ok: false, motivo: 'sem-sessao' };
      }
      // Cópia pela metade não libera o trabalho: a tela ficaria sem parte dos dados.
      if (pull.erro) throw new Error(pull.erro);

      banco.definirMeta('bootstrap_completo', '1');
      banco.definirMeta('bootstrap_em_andamento', null);
      banco.definirMeta('bootstrap_em', agoraISO());
      atualizarContadores();
      publicar({ estado: 'sincronizado', online: true, bootstrap: true, ultimoErro: null, ultimoEnvioOk: agoraISO() });
      banco.definirMeta('ultimo_envio_ok', estado.ultimoEnvioOk);
      log.info(`sync: bootstrap concluído (${pull.aplicados} linhas)`);
      aoTerminarCiclo();
      return { ok: true, linhas: pull.aplicados };
    } catch (err) {
      if (err?.trocou) {
        publicar({ estado: 'sincronizando', online: true });
        return { ok: false, motivo: 'sem-sessao' };
      }
      const semRede = falhaDeRede(err);
      log.erro('sync: falha no bootstrap', err);
      publicar({
        estado: semRede ? 'offline' : 'erro',
        online: !semRede,
        ultimoErro: err instanceof Error ? err.message : String(err),
      });
      return { ok: false, motivo: err instanceof Error ? err.message : 'erro' };
    } finally {
      atualizarContadores();
    }
  }

  /** Pedido explícito de cópia completa: baixa tudo de novo, do começo. */
  function bootstrap() {
    return enfileirar(() => executarBootstrap({ doZero: true }));
  }

  // ------------------------------------------------------------------ ciclo
  /** Sem internet para renovar o login não é "entre de novo": a pessoa continua trabalhando. */
  function semLogin(situacao) {
    atualizarContadores();
    return publicar(situacao === 'sem_rede' ? { estado: 'offline', online: false } : { estado: 'login', online: null });
  }

  async function executarCiclo() {
    estado.ultimaTentativa = agoraISO();
    estado.agendaLida = false;
    const terminar = (mudanca) => {
      atualizarContadores();
      return publicar(typeof mudanca === 'function' ? mudanca() : mudanca);
    };
    try {
      const { situacao, sessao } = await sessaoAtual();
      if (!sessao || situacao === 'sem_rede') return semLogin(situacao);

      const primeiraVez = banco.obterMeta('bootstrap_completo') !== '1';
      if (primeiraVez && !(await executarBootstrap()).ok) return { ...estado };

      // Ciclo sem novidade não faz o indicador piscar.
      atualizarContadores();
      if (estado.estado !== 'sincronizado' || estado.pendentes > 0) publicar({ estado: 'sincronizando', online: true });

      if (!primeiraVez) await conferirAcessoSemParar(sessao);
      // Recebe antes de enviar (ver o comentário no topo do arquivo). A cópia inicial já recebeu tudo.
      const pull = primeiraVez ? { parado: null, erro: null } : await puxar(sessao);
      if (pull.parado === 'sessao') return terminar({ estado: 'login', online: true });

      await reenviarRecusasAntigas(sessao);
      const push = await empurrar(sessao);
      if (push.parado === 'rede') return terminar({ estado: 'offline', online: false });
      if (push.parado === 'sessao') return terminar({ estado: 'login', online: true });

      const erro = push.erro || pull.erro;
      const { faltaAtualizacao = false } = push;
      const fim = terminar(() => ({
        estado: erro || faltaAtualizacao ? 'erro' : aindaSobe() ? 'sincronizando' : 'sincronizado',
        online: true,
        ultimoErro: erro || null,
        faltaAtualizacao,
      }));
      aoTerminarCiclo();
      return fim;
    } catch (err) {
      // Outra pessoa entrou: o próximo ciclo é dela.
      if (err?.trocou) return terminar({ estado: 'sincronizando', online: true });
      if (err?.status === 401) return terminar({ estado: 'login', online: true });
      const semRede = falhaDeRede(err);
      log.aviso('sync: ciclo com erro', err instanceof Error ? err.message : err);
      return terminar({
        estado: semRede ? 'offline' : 'erro',
        online: !semRede,
        ultimoErro: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Quantos ciclos estão rodando ou esperando a vez.
  let ciclosNaFila = 0;

  /** `semEsperar`: a pessoa pediu agora (ou acabou de entrar). O que estava adiado tenta de novo, e o acesso e as últimas leituras são conferidos. */
  function sincronizarAgora({ semEsperar = false } = {}) {
    if (semEsperar) {
      adiadas.forEach((espera) => { espera.ate = -Infinity; });
      relidaEm.clear();
      acessoConferidoEm = -Infinity;
    }
    ciclosNaFila += 1;
    return enfileirar(() => executarCiclo()).finally(() => {
      ciclosNaFila -= 1;
    });
  }

  function iniciar() {
    atualizarContadores();
    publicar({});
    if (timer) return;
    timer = setInterval(() => {
      // Com a rede lenta um ciclo passa do intervalo: o relógio não empilha
      // outro atrás, senão a fila só cresce.
      if (ciclosNaFila === 0) void sincronizarAgora();
    }, INTERVALO_MS);
    if (typeof timer.unref === 'function') timer.unref();
    void sincronizarAgora();
  }

  function parar() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    estado: () => ({ ...estado }),
    /** Diferença para o relógio da nuvem, em milissegundos (positivo = este computador está atrasado). */
    desvio: () => desvioMs,
    sincronizarAgora,
    trocouDePessoa,
    acessoPronto,
    bootstrap,
    iniciar,
    parar,
  };
}

module.exports = { criarSync, INTERVALO_MS };
