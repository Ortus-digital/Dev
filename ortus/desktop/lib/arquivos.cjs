'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { gravarInteiro } = require('./gravarInteiro.cjs');
const log = require('./log.cjs');

/**
 * Arquivos da clínica (documentos, fotos, logo) entre este computador e o site.
 *
 * O armazenamento da nuvem só abre para quem tem a chave do servidor, e ela não
 * vem no aplicativo. Tudo passa pelas rotas do site, com o login da pessoa: é lá
 * que se confere a permissão, a cota e o tipo do arquivo.
 *
 * - `enfileirar`: o arquivo já está no disco; sobe quando houver internet.
 * - `buscar`: o que veio do site é guardado aqui na primeira vez que alguém abre.
 *
 * As tabelas `arquivos_fila` e `arquivos_versao` nascem com o banco (sqlite.cjs).
 */

const ESPERAS_MIN = [1, 5, 15, 60, 240];
const DESISTE_DEPOIS = 12;
/** O site limita os envios por pessoa. Quando ele pede calma, a fila inteira espera: não é culpa do arquivo da vez. */
const PAUSA_MS = 5 * 60_000;
const TEMPO_PEDIDO_MS = 30_000;
const TEMPO_ARQUIVO_MS = 5 * 60_000;
/** Ao baixar, o site tem de começar a responder logo; o arquivo pode ser grande e a internet, lenta. */
const TEMPO_RESPOSTA_MS = 15_000;
const TEMPO_BAIXAR_MS = 4 * 60_000;
/** Depois de um pedido sem resposta, os próximos não esperam de novo: a janela só tem seis conexões. */
const PAUSA_SEM_RESPOSTA_MS = 30_000;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Os mesmos caminhos de lib/caminhosArquivo.ts. */
const VALIDO = new RegExp(`^(pacientes/${UUID}/(avatar\\.jpg|hof/[\\w.-]{1,140}\\.jpg|documentos/[\\w.-]{1,160})|clinicas/\\d{1,12}/logo-\\d{1,16}\\.(png|jpe?g|webp)|avatares/${UUID}/avatar\\.jpg)$`);
/** Foto de perfil do tempo antigo: só se lê. */
const SO_LEITURA = /^avatares\/[\w.-]{1,120}\.(png|jpe?g|webp)$/i;
const DO_PACIENTE = new RegExp(`^pacientes/(${UUID})/`);
const DA_CLINICA = /^clinicas\/(\d{1,12})\//;
/** Únicos caminhos em que o arquivo novo ocupa o lugar do velho; os outros têm nome próprio e nunca mudam. */
const TROCA_NO_LUGAR = new RegExp(`^(pacientes|avatares)/${UUID}/avatar\\.jpg$`);
const PUBLICO = /^(avatares|clinicas)\//;
const TIPO_POR_EXTENSAO = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const semPontos = (caminho) => caminho.split('/').every((parte) => parte && parte !== '.' && parte !== '..');

/**
 * @param {object} ctx
 * @param {object} ctx.banco  instância de criarBanco()
 * @param {string} ctx.pasta  onde os arquivos ficam neste computador
 * @param {() => { site: string, url: string, anonKey: string }} ctx.obterConfig
 * @param {() => Promise<{ situacao: string, sessao: object|null }>} ctx.sessaoAtual
 */
function criarArquivos({ banco, pasta, obterConfig, sessaoAtual, buscarHttp = (url, opcoes) => fetch(url, opcoes), tempoRespostaMs = TEMPO_RESPOSTA_MS }) {
  const db = banco.bruto;
  const agora = () => new Date().toISOString();
  const noDisco = (caminho) => path.join(pasta, ...caminho.split('/'));
  const cabecalho = (sessao) => ({ Authorization: `Bearer ${sessao.access_token}`, Cookie: 'ortus_auth=1' });

  function conferirCaminho(caminho) {
    if (typeof caminho === 'string' && VALIDO.test(caminho) && semPontos(caminho)) return;
    throw Object.assign(new Error('Caminho de arquivo inválido.'), { status: 400 });
  }

  function clinicaDe(caminho) {
    const clinica = DA_CLINICA.exec(caminho)?.[1];
    if (clinica) return clinica;
    const paciente = DO_PACIENTE.exec(caminho)?.[1];
    const id = paciente ? banco.obter('pacientes', paciente)?.clinica_id : null;
    return id == null ? null : String(id);
  }

  // ------------------------------------------------------------------ fila
  /** O documento foi excluído aqui e a nuvem ainda não respondeu. */
  const exclusaoPendente = (caminho) => Boolean(db.prepare(`
    SELECT 1 FROM sync_outbox WHERE tabela = 'paciente_documentos' AND op = 'delete' AND json_extract(payload, '$.storage_path') = ?
  `).get(caminho));

  function enfileirar({ caminho, op, tipo = null, usuarioId = banco.usuarioAtual() }) {
    conferirCaminho(caminho);
    if (op !== 'enviar' && op !== 'apagar') throw Object.assign(new Error('Operação de arquivo inválida.'), { status: 400 });
    if (op === 'apagar' && exclusaoPendente(caminho)) {
      // A nuvem pode recusar a exclusão, e aí o documento volta: o arquivo só sai de lá depois dela
      // (quem chama de novo é a sincronização, quando a exclusão é aceita).
      descartar(caminho);
      return;
    }
    const atual = db.prepare('SELECT * FROM arquivos_fila WHERE caminho = ?').get(caminho);
    if (op === 'apagar' && atual?.op === 'enviar' && !atual.tentativas && !TROCA_NO_LUGAR.test(caminho) && emEnvio !== caminho) {
      // Nunca saiu daqui: não há o que apagar lá.
      descartar(caminho);
      return;
    }
    db.prepare(`
      INSERT INTO arquivos_fila (caminho, op, tipo, usuario_id, clinica_id, criado_em) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(caminho) DO UPDATE SET op = excluded.op, tipo = excluded.tipo, usuario_id = excluded.usuario_id, clinica_id = excluded.clinica_id,
        criado_em = excluded.criado_em, tentativas = 0, proxima_em = NULL, parado = 0, espera_autor = 0, frase = NULL
    `).run(caminho, op, tipo, usuarioId, clinicaDe(caminho), agora());
  }

  function descartar(caminho) {
    db.prepare('DELETE FROM arquivos_fila WHERE caminho = ?').run(caminho);
  }

  /** O paciente do arquivo não está mais neste computador: foi excluído, ou passou para uma unidade sem acesso. */
  const semPaciente = (caminho) => {
    const paciente = DO_PACIENTE.exec(caminho)?.[1];
    return Boolean(paciente) && !banco.obter('pacientes', paciente);
  };

  /**
   * A pessoa desiste do que está parado. Exclusão: o arquivo continua no site. Envio: só quando o paciente
   * dele não existe mais aqui; senão a ficha mostraria a todos um documento que não abre.
   */
  async function desistir(caminho) {
    const item = db.prepare('SELECT op FROM arquivos_fila WHERE caminho = ?').get(caminho);
    if (item?.op === 'enviar' && !semPaciente(caminho)) {
      throw Object.assign(new Error('Para desistir deste arquivo, exclua o documento na ficha do paciente.'), { status: 409, codigo: 'P0001' });
    }
    descartar(caminho);
    if (item?.op === 'enviar') await fs.rm(noDisco(caminho), { force: true });
  }

  const esperandoEnvio = (caminho) => Boolean(db.prepare("SELECT 1 FROM arquivos_fila WHERE caminho = ? AND op = 'enviar'").get(caminho));

  /** Clínicas da pessoa que está aqui, ou `null` enquanto não se sabe. */
  function minhasClinicas() {
    const acesso = JSON.parse(banco.obterMeta('acesso') || 'null');
    return acesso?.usuario === banco.usuarioAtual() ? Object.keys(acesso.clinicas) : null;
  }

  /** Arquivo de outra pessoa que usa este computador: sobe com quem está aqui se esta também entra na clínica e o site deixa. */
  function esperaOutraPessoa(item, usuario) {
    if (item.usuario_id && item.usuario_id === usuario) return false;
    const clinicas = minhasClinicas();
    const naMinha = item.clinica_id != null && (!clinicas || clinicas.includes(String(item.clinica_id)));
    if (!item.usuario_id) return item.clinica_id != null && !naMinha;
    return Boolean(item.espera_autor || !naMinha);
  }

  /** O que a pessoa que está aqui tem para subir. */
  function listar() {
    const usuario = banco.usuarioAtual();
    return db.prepare('SELECT * FROM arquivos_fila ORDER BY criado_em').all()
      .filter((item) => !esperaOutraPessoa(item, usuario))
      .map(({ caminho, op, parado, frase, criado_em: criadoEm }) => {
        const paciente = DO_PACIENTE.exec(caminho)?.[1] ?? null;
        const sem = semPaciente(caminho);
        return {
          caminho, op, criado_em: criadoEm,
          parado: parado === 1,
          frase: sem && op === 'enviar' ? 'O paciente deste arquivo foi excluído, ou passou para uma unidade em que você não entra.' : frase,
          paciente: paciente && (banco.obter('pacientes', paciente)?.nome ?? null),
          sem_paciente: sem,
        };
      });
  }

  function contar() {
    const itens = listar();
    const parados = itens.filter((i) => i.parado).length;
    return { esperando: itens.length - parados, parados };
  }

  function tentarDeNovo(caminho = null) {
    pausaAte = 0;
    db.prepare(`UPDATE arquivos_fila SET parado = 0, tentativas = 0, proxima_em = NULL, frase = NULL ${caminho ? 'WHERE caminho = ?' : ''}`).run(...(caminho ? [caminho] : []));
  }

  // ----------------------------------------------------------------- envio
  async function pedirAoSite(sessao, corpo) {
    const resposta = await buscarHttp(`${obterConfig().site}/api/armazenamento`, {
      method: 'POST',
      headers: { ...cabecalho(sessao), 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
      redirect: 'manual',
      signal: AbortSignal.timeout(TEMPO_PEDIDO_MS),
    });
    const dados = await resposta.json().catch(() => null);
    if (resposta.ok && dados) return dados;
    // Página HTML ou redirecionamento não é resposta da rota (site com defeito, bloqueio da rede): passa, e tenta depois.
    const status = dados && resposta.status >= 400 ? resposta.status : 502;
    throw Object.assign(new Error(`armazenamento: ${resposta.status}`), { status, frase: typeof dados?.erro === 'string' ? dados.erro : null });
  }

  async function subirBytes(url, metodo, cabecalhos, bytes) {
    const resposta = await buscarHttp(url, { method: metodo, headers: cabecalhos, body: bytes, signal: AbortSignal.timeout(TEMPO_ARQUIVO_MS) });
    if (!resposta.ok) throw Object.assign(new Error(`envio: ${resposta.status}`), { status: 502 });
  }

  async function enviar(sessao, item) {
    const bytes = await fs.readFile(noDisco(item.caminho)).catch(() => {
      throw Object.assign(new Error('sumiu do disco'), { status: 410, frase: 'O arquivo não está mais neste computador.' });
    });
    const troca = TROCA_NO_LUGAR.test(item.caminho);
    let licenca;
    try {
      licenca = await pedirAoSite(sessao, { caminho: item.caminho, tamanho: bytes.length, contentType: item.tipo, upsert: troca });
    } catch (err) {
      // Já está lá: a confirmação do envio anterior se perdeu no caminho.
      if (err.status === 409 && !troca) return;
      throw err;
    }
    if (licenca.modo === 'r2') {
      await subirBytes(licenca.url, 'PUT', { 'Content-Type': item.tipo }, bytes);
      await pedirAoSite(sessao, { acao: 'confirmar', caminho: item.caminho, tamanho: bytes.length });
      return;
    }
    const { url, anonKey } = obterConfig();
    const comum = { apikey: anonKey, 'Content-Type': item.tipo, 'x-upsert': String(troca) };
    if (licenca.modo === 'supabase') {
      await subirBytes(`${url}/storage/v1/object/upload/sign/arquivos_ortus/${licenca.caminho}?token=${encodeURIComponent(licenca.token)}`, 'PUT', comum, bytes);
    } else if (licenca.modo === 'supabase-avatar') {
      await subirBytes(`${url}/storage/v1/object/avatars/${item.caminho.slice('avatares/'.length)}`, 'POST', { ...comum, Authorization: `Bearer ${sessao.access_token}` }, bytes);
    } else {
      throw Object.assign(new Error(`modo de envio desconhecido: ${licenca.modo}`), { status: 502 });
    }
  }

  async function apagar(sessao, item) {
    try {
      await pedirAoSite(sessao, { acao: 'apagar', caminhos: [item.caminho] });
    } catch (err) {
      // Paciente que já não existe na nuvem: o arquivo foi com ele.
      if (err.status !== 400 && err.status !== 404) throw err;
    }
  }

  function anotarFalha(item, err) {
    const { status } = err;
    // Recusa que não muda sozinha: para e mostra a frase do site. O resto espera e tenta de novo.
    const parar = [400, 403, 409, 410, 413, 415].includes(status) || item.tentativas + 1 >= DESISTE_DEPOIS;
    const minutos = status === 402 ? 60 : ESPERAS_MIN[Math.min(item.tentativas, ESPERAS_MIN.length - 1)];
    const padrao = item.op === 'apagar' ? 'Não foi possível apagar este arquivo do site.' : 'Não foi possível enviar este arquivo.';
    db.prepare('UPDATE arquivos_fila SET tentativas = tentativas + 1, parado = ?, proxima_em = ?, frase = ? WHERE caminho = ? AND criado_em = ?')
      .run(parar ? 1 : 0, new Date(Date.now() + minutos * 60_000).toISOString(), err.frase || (parar ? padrao : null), item.caminho, item.criado_em);
  }

  /** O site confere a permissão pela ficha do paciente: ela vai antes do arquivo. */
  function pacienteAindaNaoSubiu(caminho) {
    const paciente = DO_PACIENTE.exec(caminho)?.[1];
    return Boolean(paciente) && banco.esperaNascer([paciente]);
  }

  let rodando = null;
  let emEnvio = null;
  let pausaAte = 0;
  let semRespostaAte = 0;

  /** Sobe o que está na fila. Um de cada vez, para não disputar a internet da clínica. */
  function rodar() {
    // Quem chama é o ciclo que acabou de falar com a nuvem: a internet está de volta.
    semRespostaAte = 0;
    rodando ??= subirFila().finally(() => {
      rodando = null;
      emEnvio = null;
    });
    return rodando;
  }

  async function subirFila() {
    let feitos = 0;
    if (!obterConfig().site || Date.now() < pausaAte) return feitos;
    const prontos = db.prepare('SELECT * FROM arquivos_fila WHERE parado = 0 AND (proxima_em IS NULL OR proxima_em <= ?) ORDER BY criado_em').all(agora());
    for (const item of prontos) {
      const { situacao, sessao } = await sessaoAtual();
      if (!sessao || situacao === 'sem_rede') return feitos;
      if (esperaOutraPessoa(item, sessao.user?.id) || (item.op === 'enviar' && pacienteAindaNaoSubiu(item.caminho))) continue;
      emEnvio = item.caminho;
      try {
        await (item.op === 'apagar' ? apagar(sessao, item) : enviar(sessao, item));
        // A foto pode ter sido trocada enquanto subia: a entrada nova é outra e vai na próxima.
        db.prepare('DELETE FROM arquivos_fila WHERE caminho = ? AND criado_em = ?').run(item.caminho, item.criado_em);
        feitos += 1;
      } catch (err) {
        if (!err.status || err.status === 401) return feitos; // sem internet, ou login vencido: a próxima rodada tenta
        log.aviso('arquivos: não enviado', err.message);
        if (err.status === 429) {
          pausaAte = Date.now() + PAUSA_MS;
          db.prepare('UPDATE arquivos_fila SET frase = ? WHERE caminho = ?').run(err.frase, item.caminho);
          return feitos;
        }
        if (err.status === 403 && item.usuario_id && item.usuario_id !== sessao.user?.id) {
          // Quem está aqui não pode, mas quem anexou pode: espera por ela.
          db.prepare('UPDATE arquivos_fila SET espera_autor = 1 WHERE caminho = ?').run(item.caminho);
          continue;
        }
        anotarFalha(item, err);
      }
    }
    return feitos;
  }

  // --------------------------------------------------------------- leitura
  async function guardar(caminho, bytes) {
    const alvo = noDisco(caminho);
    await fs.mkdir(path.dirname(alvo), { recursive: true });
    gravarInteiro(alvo, bytes);
  }

  /** O que está no disco ainda é o que a tela pediu? Só a foto de perfil muda no mesmo caminho. */
  async function temNoDisco(caminho, versao) {
    const existe = await fs.access(noDisco(caminho)).then(() => true, () => false);
    if (!existe || !versao || !TROCA_NO_LUGAR.test(caminho) || esperandoEnvio(caminho)) return existe;
    return db.prepare('SELECT versao FROM arquivos_versao WHERE caminho = ?').get(caminho)?.versao === versao;
  }

  function marcarVersao(caminho, versao) {
    db.prepare('INSERT INTO arquivos_versao (caminho, versao) VALUES (?, ?) ON CONFLICT(caminho) DO UPDATE SET versao = excluded.versao').run(caminho, String(versao));
  }

  const baixando = new Map();
  /** Traz do site e guarda. `true` = o arquivo está no disco (novo, ou o de antes se não deu para trazer). */
  async function buscar(caminho, versao = null) {
    if (typeof caminho !== 'string' || !(VALIDO.test(caminho) || SO_LEITURA.test(caminho)) || !semPontos(caminho)) return false;
    if (await temNoDisco(caminho, versao)) return true;
    if (!baixando.has(caminho)) baixando.set(caminho, baixar(caminho, versao).finally(() => baixando.delete(caminho)));
    return (await baixando.get(caminho)) || temNoDisco(caminho, null);
  }

  async function baixar(caminho, versao) {
    const { site } = obterConfig();
    const { situacao, sessao } = await sessaoAtual();
    if (!site || !sessao || situacao === 'sem_rede' || Date.now() < semRespostaAte) return false;
    const publico = PUBLICO.test(caminho);
    const url = publico
      ? `${site}/api/public/midia/${caminho.split('/').map(encodeURIComponent).join('/')}${versao ? `?v=${encodeURIComponent(versao)}` : ''}`
      : `${site}/api/armazenamento/arquivo?caminho=${encodeURIComponent(caminho)}`;
    const corte = new AbortController();
    let relogio = setTimeout(() => {
      semRespostaAte = Date.now() + PAUSA_SEM_RESPOSTA_MS;
      corte.abort(new Error('sem resposta do site'));
    }, tempoRespostaMs);
    try {
      const resposta = await buscarHttp(url, { headers: publico ? {} : cabecalho(sessao), redirect: 'manual', signal: corte.signal });
      clearTimeout(relogio);
      relogio = setTimeout(() => corte.abort(new Error('demorou demais')), TEMPO_BAIXAR_MS);
      // Página de bloqueio da rede também responde "ok", e ficaria no lugar do documento para sempre.
      if (!resposta.ok || /text\/html/i.test(resposta.headers.get('content-type') || '')) return false;
      const bytes = Buffer.from(await resposta.arrayBuffer());
      // Trocada aqui enquanto a de lá descia: a daqui é a mais nova. E quem pediu pode ter saído do computador.
      if (!bytes.length || esperandoEnvio(caminho) || semPaciente(caminho)) return false;
      await guardar(caminho, bytes);
      if (versao) marcarVersao(caminho, versao);
      return true;
    } catch (err) {
      log.aviso('arquivos: não veio do site', err.message);
      return false;
    } finally {
      clearTimeout(relogio);
    }
  }

  /** A tela gravou a versão nova da foto de perfil: é a que está no disco. */
  function aoGravar(tabela, mudancas) {
    if (tabela !== 'pacientes' && tabela !== 'profissionais') return;
    const m = new RegExp(`((?:pacientes|avatares)/${UUID}/avatar\\.jpg)\\?v=(\\d+)`).exec(String(mudancas?.foto_url?.para || ''));
    if (m) marcarVersao(m[1], m[2]);
  }

  /** A foto do site pode ser mais nova: só vale a que este computador pôs na ficha (ou no perfil). */
  async function fotoDaqui(caminho, fotoUrl) {
    const versao = Number(/\?v=(\d+)/.exec(String(fotoUrl || ''))?.[1] || 0);
    const { mtimeMs } = await fs.stat(noDisco(caminho));
    return versao >= mtimeMs - 1_000 && versao <= mtimeMs + 10 * 60_000 ? versao : null;
  }

  /**
   * Uma vez por instalação: o que as versões anteriores guardaram só no disco entra na fila. Roda antes da
   * primeira sincronização, enquanto o banco ainda tem os pacientes de todos os que usam o computador.
   * `copiaCompleta`: o banco acabou de descer da nuvem; o que continua sem paciente conhecido fica no disco.
   */
  async function enfileirarOsDeAntes({ copiaCompleta = false } = {}) {
    if (banco.obterMeta('arquivos_de_antes') === '1') return 0;
    let achados = 0;
    const semDono = new Set();
    const andar = async (partes) => {
      for (const entrada of await fs.readdir(path.join(pasta, ...partes), { withFileTypes: true }).catch(() => [])) {
        const aqui = [...partes, entrada.name];
        if (entrada.isDirectory()) {
          await andar(aqui);
          continue;
        }
        const caminho = aqui.join('/');
        const tipo = TIPO_POR_EXTENSAO[caminho.split('.').pop().toLowerCase()];
        if (!VALIDO.test(caminho) || !tipo || esperandoEnvio(caminho)) continue;
        const dePerfil = caminho.startsWith('avatares/') ? caminho.split('/')[1] : null;
        const paciente = DO_PACIENTE.exec(caminho)?.[1];
        const linha = dePerfil
          ? banco.consultar('profissionais', { filtros: [{ col: 'user_id', op: 'eq', valor: dePerfil }], limite: 1 })[0]
          : paciente && banco.obter('pacientes', paciente);
        if ((dePerfil || paciente) && !linha) {
          semDono.add(aqui.slice(0, 2).join('/'));
          continue;
        }
        if (TROCA_NO_LUGAR.test(caminho)) {
          const versao = await fotoDaqui(caminho, linha.foto_url);
          if (!versao) continue;
          marcarVersao(caminho, versao);
        }
        // Não se sabe quem anexou: sobe com qualquer pessoa que cuide daquela clínica. A de perfil, só com a dona.
        enfileirar({ caminho, op: 'enviar', tipo, usuarioId: dePerfil });
        achados += 1;
      }
    };
    for (const raiz of ['pacientes', 'clinicas', 'avatares']) await andar([raiz]);
    if (!semDono.size || copiaCompleta) banco.definirMeta('arquivos_de_antes', '1');
    if (semDono.size && copiaCompleta) {
      banco.definirMeta('arquivos_sem_dono', JSON.stringify([...semDono]));
      log.aviso('arquivos: ficaram só no disco, porque o paciente não está mais no Ortus:', [...semDono].join(', '));
    }
    return achados;
  }

  /**
   * Tira do disco os arquivos de uma clínica em que a pessoa não entra mais, ou de pacientes que saíram.
   * O que ainda não subiu e é de outra pessoa fica até ela voltar (o que não diz de quem é também, menos com
   * `semDono`); com `manterFila`, fica tudo o que não subiu.
   */
  async function esquecer({ clinicaId = null, pacientes = [], manterFila = false, semDono = false }) {
    const usuario = banco.usuarioAtual();
    const pastas = [...(clinicaId == null ? [] : [`clinicas/${clinicaId}`]), ...pacientes.map((id) => `pacientes/${id}`)];
    for (const p of pastas) {
      const daPasta = db.prepare("SELECT * FROM arquivos_fila WHERE caminho LIKE ? || '/%'").all(p);
      const ficam = daPasta.filter((i) => manterFila || (i.usuario_id ? i.usuario_id !== usuario : !semDono));
      for (const i of daPasta) if (!ficam.includes(i)) descartar(i.caminho);
      const naoApagar = new Set(ficam.filter((i) => i.op === 'enviar').map((i) => i.caminho));
      if (!naoApagar.size) await fs.rm(noDisco(p), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      else await apagarMenos([p], naoApagar);
      db.prepare("DELETE FROM arquivos_versao WHERE caminho LIKE ? || '/%'").run(p);
    }
  }

  /**
   * Uma vez por abertura: pasta de paciente ou de clínica que o banco não tem mais. O programa pode ter
   * fechado (ou o Windows segurado um arquivo) no meio de uma limpeza.
   */
  async function varrer() {
    const clinicas = minhasClinicas();
    if (!clinicas || banco.obterMeta('arquivos_de_antes') !== '1') return;
    // O que as versões anteriores guardaram só aqui, de paciente que não existe mais, não se apaga sozinho.
    const unicos = new Set(JSON.parse(banco.obterMeta('arquivos_sem_dono') || '[]'));
    const nomes = async (raiz) => (await fs.readdir(noDisco(raiz)).catch(() => [])).filter((nome) => !unicos.has(`${raiz}/${nome}`));
    await esquecer({ pacientes: (await nomes('pacientes')).filter((id) => !banco.obter('pacientes', id)), manterFila: true });
    for (const id of (await nomes('clinicas')).filter((nome) => !clinicas.includes(nome))) await esquecer({ clinicaId: id, manterFila: true });
  }

  async function apagarMenos(partes, ficam) {
    for (const entrada of await fs.readdir(noDisco(partes.join('/')), { withFileTypes: true }).catch(() => [])) {
      const aqui = [...partes, entrada.name];
      if (entrada.isDirectory()) await apagarMenos(aqui, ficam);
      else if (!ficam.has(aqui.join('/'))) await fs.rm(noDisco(aqui.join('/')), { force: true });
    }
  }

  return { enfileirar, desistir, listar, contar, tentarDeNovo, esperandoEnvio, rodar, buscar, guardar, marcarVersao, aoGravar, enfileirarOsDeAntes, esquecer, varrer };
}

module.exports = { criarArquivos };
