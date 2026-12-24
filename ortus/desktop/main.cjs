'use strict';

const electron = require('electron');
const { app, BrowserWindow, Menu, dialog, shell } = electron;

// Se ELECTRON_RUN_AS_NODE estiver definido no ambiente (comum em terminais de
// CI/IDE), o binário do Electron roda como Node puro e não existe `app`.
// Sem este aviso o erro que aparece é "Cannot read properties of undefined".
if (!app || typeof electron !== 'object') {
  console.error(
    'Ortus Desktop precisa rodar como Electron.\n' +
      'A variável ELECTRON_RUN_AS_NODE está definida neste ambiente — rode com:\n' +
      '  env -u ELECTRON_RUN_AS_NODE npm run desktop',
  );
  process.exit(1);
}
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');

const env = require('./lib/env.cjs');
const caminhos = require('./lib/caminhos.cjs');
const log = require('./lib/log.cjs');
const segredos = require('./lib/segredos.cjs');
const { chaveDeServidor } = require('./lib/chavePublica.cjs');
const { cabecalhosDaJanela, urlEhLocal } = require('./lib/origemLocal.cjs');
const { portaLivre, portaDaJanela } = require('./lib/porta.cjs');
const { criarRegistroDeFilhos } = require('./lib/filhos.cjs');
const { criarLogin } = require('./lib/login.cjs');
const { abrirBanco } = require('./lib/sqlite.cjs');
const { criarArquivos } = require('./lib/arquivos.cjs');
const { criarReservaWhatsapp } = require('./lib/reservaWhatsapp.cjs');
const { criarApiDados } = require('./lib/dbApi.cjs');
const { criarSync } = require('./lib/sync.cjs');
const { criarServidorNext } = require('./lib/nextServer.cjs');
const { criarServicoWhatsapp } = require('./lib/whatsapp.cjs');
const { criarAvisoDeVersao } = require('./lib/versao.cjs');
const { criarJanelaYtMusic } = require('./lib/ytMusicJanela.cjs');

/**
 * Ponto de entrada do Ortus Desktop.
 *
 * Sobe, nesta ordem: login → SQLite → arquivos → API de dados → sincronizador →
 * WhatsApp → servidor Next local → janela. Tudo em 127.0.0.1.
 */

// Em dev o .env.local é a fonte dos valores públicos do Supabase.
if (!app.isPackaged) env.carregar();

const DESENVOLVIMENTO = !app.isPackaged;
const VERSAO = require(path.join(__dirname, '..', 'package.json')).version;

// Em desenvolvimento usamos uma pasta separada para não misturar com os
// dados reais de uma instalação.
if (DESENVOLVIMENTO) {
  app.setPath('userData', path.join(app.getPath('appData'), 'OrtusDesktopDev'));
}
app.setName('Ortus');

/**
 * Só um Ortus aberto por máquina (evita duas cópias mexendo no mesmo SQLite).
 * `app.quit()` não interrompe este arquivo: a segunda cópia ainda chegaria ao
 * `whenReady`, por isso a inicialização confere esta constante.
 */
const INSTANCIA_UNICA = app.requestSingleInstanceLock();
if (!INSTANCIA_UNICA) {
  app.quit();
}

const estado = {
  janela: null,
  filhos: null,
  login: null,
  banco: null,
  arquivos: null,
  apiDados: null,
  sync: null,
  next: null,
  whatsapp: null,
  versao: null,
  ytMusic: null,
  portas: { db: 0, whatsapp: 0, next: 0 },
  segredos: null,
  // Segredo da prova de janela: nasce a cada execução e nunca vai para o disco.
  segredoJanela: '',
  encerrando: false,
  // A pessoa abriu de novo enquanto este ainda fechava.
  reabrir: false,
  pronto: false,
};

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- configuração
/**
 * Endereço do site publicado: é ele que guarda arquivo, manda e-mail, cria link e avisa de versão nova.
 * Só https (http, apenas o de teste neste computador). Instalador sem o endereço abre normalmente.
 */
function enderecoDoSite(valor) {
  try {
    const url = new URL(String(valor || ''));
    const teste = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    return url.protocol === 'https:' || teste ? url.origin : '';
  } catch {
    return '';
  }
}

/**
 * Antivírus e rede de empresa abrem a conexão segura com um certificado próprio, instalado no Windows. O
 * navegador o aceita; o Node, não: o site abriria e o aplicativo diria "sem internet" o dia todo.
 */
function aceitarCertificadosDoSistema() {
  try {
    tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]);
  } catch (err) {
    log.aviso('rede: certificados do sistema não carregados', err);
  }
}

function obterConfig() {
  const aceitar = (url, anonKey, site, origem) => {
    // O aplicativo nunca roda com chave de servidor, venha de onde vier.
    if (chaveDeServidor(anonKey)) {
      log.erro(`config: a chave do Supabase em ${origem} é de servidor (service role) e foi recusada`);
      return null;
    }
    return { url: String(url).replace(/\/$/, ''), anonKey: String(anonKey), site: enderecoDoSite(site) };
  };

  const envUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const envKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (envUrl && envKey) {
    const doAmbiente = aceitar(envUrl, envKey, process.env.NEXT_PUBLIC_APP_URL, 'NEXT_PUBLIC_SUPABASE_ANON_KEY');
    if (doAmbiente) return doAmbiente;
  }

  const candidatos = [
    path.join(__dirname, 'config.json'),
    path.join(process.resourcesPath || '', 'config.json'),
  ];
  for (const arquivo of candidatos) {
    try {
      const bruto = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
      if (bruto.supabaseUrl && bruto.supabaseAnonKey) {
        const doArquivo = aceitar(bruto.supabaseUrl, bruto.supabaseAnonKey, bruto.siteUrl, 'config.json');
        if (doArquivo) return doArquivo;
      }
    } catch {
      /* tenta o próximo */
    }
  }
  return { url: '', anonKey: '', site: '' };
}

// -------------------------------------------------------------------- login
/** O login mudou neste processo: a janela pergunta de novo e recebe o atual (ou descobre que precisa entrar). */
function avisarJanela() {
  if (!estado.janela || estado.janela.isDestroyed()) return;
  estado.janela.webContents.executeJavaScript("window.dispatchEvent(new Event('ortus:login-renovado'))").catch(() => {});
}

/** Recado para a pessoa por cima da janela, sem parar o que o programa está fazendo. */
function dizer(mensagem, detalhe) {
  if (!estado.janela || estado.janela.isDestroyed()) return;
  void dialog.showMessageBox(estado.janela, { type: 'info', title: 'Ortus', message: mensagem, detail: detalhe, buttons: ['Entendi'], noLink: true });
}

/** A pessoa entrou, ou a tela tem um login mais novo que o guardado. */
async function guardarSessao(dados) {
  const { trocouDePessoa } = estado.login.guardar(dados);
  // Outra pessoa: o que ela não pode ver sai do computador antes de a tela abrir. Com a internet
  // lenta a tela não espera para sempre; o ciclo termina o serviço.
  if (trocouDePessoa && estado.sync) await Promise.race([estado.sync.trocouDePessoa(), esperar(8_000)]);
}

// -------------------------------------------------------------------- janela
/**
 * Onde o app abre.
 *
 * Nunca na landing page (marketing não faz sentido dentro do instalador).
 * Sem sessão em cache → tela de login. Com sessão (mesmo vencida, para o modo
 * offline continuar abrindo) → direto no dashboard.
 */
function urlInicial() {
  const sessao = estado.login.ler();
  const caminho = sessao?.access_token && !sessao.precisa_entrar ? '/dashboard' : '/login';
  return `http://127.0.0.1:${estado.portas.next}${caminho}`;
}

/**
 * Nenhuma API do Node no renderer, sem preload: a janela conversa só com o
 * Next local, por HTTP. As janelas filhas (impressão) herdam o mesmo.
 */
const PREFERENCIAS_WEB = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webviewTag: false,
  spellcheck: false,
};

/** O endereço é do próprio aplicativo (servidor local, na porta desta execução)? */
function ehInterna(url) {
  return urlEhLocal(url, estado.portas.next);
}

/** Abre no programa padrão do sistema — só esquemas que não executam nada local. */
function abrirFora(url) {
  if (/^(https?|mailto):/i.test(String(url || ''))) void shell.openExternal(url);
}

/**
 * O Electron concede toda permissão pedida (câmera, microfone, localização…).
 * As páginas do aplicativo continuam com todas; conteúdo de fora embutido na
 * janela (vídeo de tutorial) só ganha tela cheia.
 */
const PERMISSOES_DE_FORA = new Set(['fullscreen']);

function permissaoAceita(permissao, endereco) {
  const origem = String(endereco || '');
  if (ehInterna(origem) || (DESENVOLVIMENTO && origem.startsWith('devtools://'))) return true;
  return PERMISSOES_DE_FORA.has(permissao);
}

/**
 * Prova de origem: toda requisição que o próprio aplicativo faz ao Next local
 * sai com o segredo desta execução. O valor vive só neste processo e no
 * servidor local; o JavaScript da página não lê cabeçalho de requisição.
 *
 * O cabeçalho é retirado de tudo que vai para outro endereço (inclusive depois
 * de um redirecionamento) e não é posto em requisição iniciada por conteúdo
 * externo embutido na janela.
 */
function protegerSessao(sessao) {
  sessao.webRequest.onBeforeSendHeaders((detalhes, continuar) => {
    try {
      const cabecalhos = cabecalhosDaJanela({
        url: detalhes.url,
        // Ausente quando o pedido é do próprio navegador (loadURL, recarregar).
        iniciador: detalhes.initiatorOrigin,
        cabecalhos: detalhes.requestHeaders,
        porta: estado.portas.next,
        segredo: estado.segredoJanela,
      });
      continuar(cabecalhos ? { requestHeaders: cabecalhos } : {});
    } catch (err) {
      // Nunca deixar a requisição sem resposta: a janela ficaria em branco.
      log.aviso('janela: falha ao preparar a requisição', err);
      continuar({});
    }
  });
  sessao.setPermissionRequestHandler((_conteudo, permissao, decidir, detalhes) => {
    decidir(permissaoAceita(permissao, detalhes?.requestingUrl));
  });
  sessao.setPermissionCheckHandler((_conteudo, permissao, origem) => permissaoAceita(permissao, origem));
}

/**
 * Regras de navegação de qualquer conteúdo web do programa (janela principal
 * e janelas filhas): nada sai do endereço local por dentro do aplicativo.
 */
function protegerConteudo(conteudo) {
  const barrarSaida = (evento, urlLegado, _noLugar, quadroPrincipalLegado) => {
    if (!estado.portas.next) return;
    const url = evento.url || urlLegado || '';
    const quadroPrincipal = evento.isMainFrame ?? quadroPrincipalLegado;
    // Conteúdo embutido (vídeo de tutorial) segue as regras do próprio quadro.
    if (quadroPrincipal === false) return;
    if (ehInterna(url)) return;
    evento.preventDefault();
    abrirFora(url);
  };
  conteudo.on('will-navigate', barrarSaida);
  conteudo.on('will-redirect', barrarSaida);
  conteudo.on('will-attach-webview', (evento) => evento.preventDefault());

  conteudo.setWindowOpenHandler(({ url, referrer }) => {
    const pedinte = String(referrer?.url || '');
    const pedidoDoAplicativo = !pedinte || ehInterna(pedinte);
    // Janela em branco é a impressão (lib/printDocument.ts escreve o documento
    // nela). Endereço do próprio app abre aqui dentro: o navegador de fora não
    // tem a prova de janela e seria recusado pelo servidor local.
    if (pedidoDoAplicativo && (url === '' || url === 'about:blank' || ehInterna(url))) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          webPreferences: { ...PREFERENCIAS_WEB },
        },
      };
    }
    abrirFora(url);
    return { action: 'deny' };
  });
}

/**
 * Confere, uma vez por execução, se o servidor local aceitou a prova de janela.
 * Sem ela as rotas locais recusam a tela e o programa cairia, em silêncio, no
 * modo "site" (sem banco local e sem sincronização).
 */
function conferirProvaDeJanela(janela) {
  janela.webContents.once('did-finish-load', () => {
    janela.webContents
      .executeJavaScript(
        "fetch('/api/local/status',{cache:'no-store'}).then(function(r){return r.status}).catch(function(){return 0})",
      )
      .then((status) => {
        if (status === 200) {
          log.info('janela: prova de origem aceita pelo servidor local');
        } else if (status === 403) {
          log.erro('janela: o servidor local recusou a janela (HTTP 403); banco local e sincronização ficam inacessíveis');
          dialog.showErrorBox(
            'Ortus',
            'O servidor local não reconheceu esta janela, então o banco local e a sincronização ficaram desligados.\n\n' +
              'Feche o Ortus e abra de novo. Se o aviso voltar, envie o arquivo de log (menu Ajuda > Abrir pasta de dados > logs).',
          );
        } else {
          log.aviso(`janela: não foi possível conferir a prova de origem (HTTP ${status})`);
        }
      })
      .catch((err) => log.aviso('janela: não foi possível conferir a prova de origem', err));
  });
}

/** Servidor local reiniciando ou página que caiu: a janela volta sozinha, em vez de ficar em branco. */
function levantarSeCair(janela) {
  const depois = (fazer) => setTimeout(() => {
    if (!janela.isDestroyed()) fazer();
  }, 1_500);
  janela.webContents.on('did-fail-load', (_evento, codigo, _descricao, url, quadroPrincipal) => {
    // -3: a própria navegação foi trocada por outra.
    if (!quadroPrincipal || codigo === -3 || !ehInterna(url)) return;
    log.aviso(`janela: ${url} não carregou (${codigo}); tentando de novo`);
    depois(() => janela.loadURL(url).catch(() => {}));
  });
  janela.webContents.on('render-process-gone', (_evento, { reason }) => {
    if (reason === 'clean-exit') return;
    log.erro(`janela: a página caiu (${reason}); recarregando`);
    depois(() => janela.reload());
  });
}

/** Texto escrito e ainda não registrado: a página pede para não fechar, e quem decide é a pessoa. */
function perguntarAntesDePerder(janela) {
  janela.webContents.on('will-prevent-unload', (evento) => {
    const escolha = dialog.showMessageBoxSync(janela, {
      type: 'question',
      title: 'Ortus',
      message: 'Há texto que ainda não foi registrado.',
      detail: 'Se continuar, ele se perde.',
      buttons: ['Voltar para o texto', 'Continuar sem registrar'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (escolha === 1) evento.preventDefault();
  });
}

function criarJanela() {
  const janela = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#f3f4f1',
    title: 'Ortus',
    autoHideMenuBar: true,
    webPreferences: { ...PREFERENCIAS_WEB },
  });

  janela.once('ready-to-show', () => janela.show());
  janela.on('closed', () => {
    estado.janela = null;
    // A janela do som fica oculta; sem isto o app seguiria aberto sem janela.
    if (estado.ytMusic) estado.ytMusic.destruir();
  });

  // Navegação e abertura de janelas: ver `protegerConteudo`, aplicado a todo
  // conteúdo web no evento `web-contents-created`.
  protegerSessao(janela.webContents.session);
  conferirProvaDeJanela(janela);
  levantarSeCair(janela);
  perguntarAntesDePerder(janela);

  const url = urlInicial();
  log.info(`janela: abrindo ${url}`);
  janela.loadURL(url);
  return janela;
}

function montarMenu() {
  const template = [
    {
      label: 'Ortus',
      submenu: [
        { label: 'Recarregar', accelerator: 'CmdOrCtrl+R', click: () => estado.janela?.reload() },
        { type: 'separator' },
        // Pela janela: é ela que pergunta se há texto por registrar. Fechada, o programa termina.
        { label: 'Sair', accelerator: 'CmdOrCtrl+Q', click: () => (estado.janela ? estado.janela.close() : app.quit()) },
      ],
    },
    {
      label: 'Ver',
      submenu: [
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'resetZoom' },
        { type: 'separator' },
        ...(DESENVOLVIMENTO ? [{ role: 'toggleDevTools' }] : []),
      ],
    },
    {
      label: 'Ajuda',
      submenu: [
        {
          label: `Versão ${VERSAO}`,
          enabled: false,
        },
        {
          label: 'Abrir pasta de dados',
          click: () => shell.openPath(caminhos.raiz(app)),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------- ciclo
function credenciaisMusica() {
  const extra = {};
  for (const nome of env.CHAVES_MUSICA) {
    if (process.env[nome]) extra[nome] = process.env[nome];
  }
  return extra;
}

/** Abre o banco. Danificado, ele é refeito com o que ainda não tinha subido, e a pessoa fica sabendo. */
function prepararBanco(terminouNoSusto) {
  const { banco, refeito } = abrirBanco(caminhos.banco(app), {
    instalacaoId: estado.segredos.instalacaoId,
    // Ler o arquivo inteiro demora: só depois de uma queda.
    conferir: terminouNoSusto,
    // Quem escreveu cada alteração: a fila respeita o que a nuvem deixa essa pessoa fazer.
    usuarioAtual: () => estado.login.ler()?.user?.id ?? null,
    aoGravar: (tabela, mudancas) => estado.arquivos?.aoGravar(tabela, mudancas),
  });
  if (refeito) {
    dialog.showMessageBoxSync({
      type: 'warning',
      title: 'Ortus',
      message: 'O banco deste computador estava danificado e foi refeito.',
      detail: (refeito.recuperadas
        ? `${refeito.recuperadas} ${refeito.recuperadas === 1 ? 'alteração que ainda não tinha subido foi recuperada' : 'alterações que ainda não tinham subido foram recuperadas'}. `
        : 'Se havia alguma alteração que ainda não tinha subido, confira se ela está no site. ')
        + 'O resto vai descer da nuvem: deixe o computador na internet até aparecer "Sincronizado".\n\n'
        + `O arquivo antigo fica guardado por 30 dias em:\n${refeito.guardado}`,
      buttons: ['Entendi'],
    });
  }
  return banco;
}

/** O que ficou só no disco nas versões anteriores entra na fila, uma vez. */
async function juntarArquivosDeAntes(opcoes) {
  const antigos = await estado.arquivos.enfileirarOsDeAntes(opcoes);
  if (antigos) log.info(`arquivos: ${antigos} que só estavam neste computador entraram na fila`);
}

let varreu = false;
/** Depois de cada ciclo com a nuvem, os arquivos que esperam sobem. */
async function subirArquivos() {
  try {
    await juntarArquivosDeAntes({ copiaCompleta: true });
    if (!varreu) {
      varreu = true;
      await estado.arquivos.varrer();
    }
    await estado.arquivos.rodar();
  } catch (err) {
    log.aviso('arquivos: envio interrompido', err);
  }
}

function apagarArquivoDoSite(caminho) {
  try {
    estado.arquivos.enfileirar({ caminho, op: 'apagar' });
  } catch (err) {
    // Documento do tempo em que o arquivo vinha de outro lugar: não há o que apagar.
    log.aviso('arquivos: caminho fora do padrão', err);
  }
}

async function esquecerArquivos(alvo) {
  try {
    await estado.arquivos.esquecer(alvo);
  } catch (err) {
    log.erro('arquivos: não foi possível apagar deste computador', err);
  }
}

async function iniciarTudo() {
  log.abrir(app);
  log.info(`Ortus Desktop ${VERSAO} iniciando (${DESENVOLVIMENTO ? 'dev' : 'produção'})`);
  log.info('dados em', caminhos.raiz(app));
  const musica = env.carregarArquivo(path.join(app.getPath('userData'), 'musica.env'), env.CHAVES_MUSICA);
  if (musica) log.info(`musica: ${musica} credencial(is) da pasta de dados`);
  aceitarCertificadosDoSistema();

  estado.filhos = criarRegistroDeFilhos({ arquivo: caminhos.filhos(app) });
  const terminouNoSusto = estado.filhos.encerrarOrfaos([process.pid, ...app.getAppMetrics().map((m) => m.pid)]);

  estado.segredos = segredos.ler(app);
  estado.segredoJanela = crypto.randomBytes(32).toString('hex');

  const config = obterConfig();
  if (!config.url || !config.anonKey) {
    log.erro('config: Supabase não configurado (NEXT_PUBLIC_SUPABASE_URL / ..._ANON_KEY)');
    dialog.showErrorBox(
      'Configuração ausente',
      'Este instalador não veio com a configuração do Supabase. Gere o build com desktop/config.json preenchido.',
    );
    app.quit();
    return;
  }
  if (!config.site) log.aviso('config: instalador sem o endereço do site; arquivos, links e aviso de versão ficam de fora');

  // 1) login e banco local
  estado.login = criarLogin({
    arquivo: caminhos.sessao(app),
    obterConfig: () => config,
    desvioMs: () => (estado.sync ? estado.sync.desvio() : Number(estado.banco?.obterMeta('desvio_ms') || 0)),
    aoRenovar: avisarJanela,
    aoRecusar: () => {
      avisarJanela();
      dizer('Entre de novo no Ortus.', 'A senha mudou ou o acesso foi encerrado. O que você fez neste computador está guardado e sobe depois que você entrar.');
    },
  });
  estado.banco = prepararBanco(terminouNoSusto);
  log.info('sqlite: aberto', caminhos.banco(app));
  estado.arquivos = criarArquivos({
    banco: estado.banco, pasta: caminhos.arquivos(app), obterConfig: () => config, sessaoAtual: estado.login.sessaoAtual,
  });
  // Antes da primeira sincronização: é ela que tira do banco o que não é de quem está aqui.
  await juntarArquivosDeAntes().catch((err) => log.erro('arquivos: os de antes não entraram na fila', err));

  // Janela dedicada do YouTube Music (sessão isolada, sob demanda)
  estado.ytMusic = criarJanelaYtMusic({
    BrowserWindow,
    log,
    janelaPrincipal: () => estado.janela,
    pastaDados: app.getPath('userData'),
  });

  // 2) API de dados local
  estado.apiDados = criarApiDados({
    banco: estado.banco,
    segredo: estado.segredos.db,
    login: estado.login,
    arquivos: estado.arquivos,
    reservas: criarReservaWhatsapp({ banco: estado.banco, obterConfig: () => config, sessaoAtual: estado.login.sessaoAtual }),
    guardarSessao,
    acessoPronto: () => (estado.sync ? estado.sync.acessoPronto() : true),
    estadoSync: () => ({
      ...(estado.sync ? estado.sync.estado() : { estado: 'iniciando' }),
      arquivos: estado.arquivos.contar(),
      versao: VERSAO,
      atualizacao: estado.versao?.aviso() ?? null,
    }),
    sincronizarAgora: () => (estado.sync ? estado.sync.sincronizarAgora({ semEsperar: true }) : Promise.resolve({})),
    bootstrap: () => (estado.sync ? estado.sync.bootstrap() : Promise.resolve({ ok: false })),
    ytMusic: estado.ytMusic,
  });
  // Porta 0: o sistema escolhe uma livre no próprio `listen`, sem intervalo
  // entre sortear a porta e ocupá-la.
  const portaDb = await estado.apiDados.ouvir(0);
  estado.portas.db = portaDb;
  log.info(`api-dados: http://127.0.0.1:${portaDb}`);

  // 3) motor de sincronização
  estado.sync = criarSync({
    banco: estado.banco,
    obterConfig: () => config,
    sessaoAtual: estado.login.sessaoAtual,
    segurar: estado.arquivos.esperandoEnvio,
    aoPerderClinica: (clinicaId, { pacientes, manterFila, definitivo }) => {
      if (!manterFila) estado.login.tirarClinica(clinicaId);
      void esquecerArquivos({ clinicaId, pacientes, manterFila, semDono: definitivo });
      if (definitivo) void estado.whatsapp?.desconectar(clinicaId);
    },
    // Quem ficou sem clínica nenhuma não chega à lista de avisos: o programa diz.
    aoDescartar: (clinica, quantas) => dizer(
      clinica ? `Você não entra mais na clínica ${clinica}.` : 'Você não entra mais em uma das clínicas.',
      `O acesso foi retirado antes de tudo o que você fez aqui subir. ${quantas} ${quantas === 1 ? 'alteração não chegou' : 'alterações não chegaram'} à nuvem. Avise o administrador da clínica se precisar refazer.`,
    ),
    // O paciente saiu (excluído, ou de outra unidade): os arquivos dele também. O que não chegou a subir
    // fica, parado, com a explicação em Configurações > Sincronização.
    aoSairPaciente: (pacientes) => void esquecerArquivos({ pacientes, manterFila: true }),
    aoExcluirDocumento: (caminho) => apagarArquivoDoSite(caminho),
    aoDesligar: () => {
      estado.login.encerrar();
      avisarJanela();
      dizer('Seu acesso está desativado.', 'Fale com o administrador da clínica.');
    },
    aoTerminarCiclo: () => void subirArquivos(),
  });

  // 4) WhatsApp local (não bloqueia a janela se falhar)
  const portaWhats = await portaLivre();
  estado.portas.whatsapp = portaWhats;
  const pastaSessoes = caminhos.wwebjsRaiz(app);
  estado.whatsapp = criarServicoWhatsapp({
    app,
    porta: portaWhats,
    segredo: estado.segredos.whatsapp,
    pastaSessoes,
    recursos: process.resourcesPath || __dirname,
    raiz: path.join(__dirname, '..'),
    desenvolvimento: DESENVOLVIMENTO,
    aoAbrir: (pid) => estado.filhos.anotar(pid, process.execPath),
    aoFechar: (pid) => estado.filhos.esquecer(pid),
    env: {
      NEXT_PUBLIC_SUPABASE_URL: config.url,
      // Sem service role: o agendador fala com a API de dados local.
      ORTUS_DB_URL: `http://127.0.0.1:${portaDb}`,
      ORTUS_DB_SEGREDO: estado.segredos.db,
    },
  });
  void estado.whatsapp.iniciar();

  // 5) servidor Next local
  // No aplicativo instalado a porta é 3000: o Spotify e o YouTube só aceitam o retorno cadastrado em
  // http://127.0.0.1:3000. Ocupada por outro programa, o Ortus abre em outra e só essas conexões ficam de fora.
  const portaNext = DESENVOLVIMENTO ? await portaLivre() : await portaDaJanela();
  if (!DESENVOLVIMENTO && portaNext !== 3000) log.aviso(`next: porta 3000 ocupada; abrindo na ${portaNext}`);
  estado.portas.next = portaNext;
  const arquivos = caminhos.arquivos(app);
  estado.next = criarServidorNext({
    app,
    porta: portaNext,
    desenvolvimento: DESENVOLVIMENTO,
    raiz: path.join(__dirname, '..'),
    recursos: process.resourcesPath || __dirname,
    filhos: estado.filhos,
    env: {
      ORTUS_DESKTOP: '1',
      ORTUS_VERSAO: VERSAO,
      ORTUS_DB_URL: `http://127.0.0.1:${portaDb}`,
      ORTUS_DB_SEGREDO: estado.segredos.db,
      // Prova de janela: o Next local só atende quem trouxer este segredo,
      // com `Host` nesta porta (lib/local/janela.ts).
      ORTUS_JANELA_SEGREDO: estado.segredoJanela,
      ORTUS_LOCAL_PORTA: String(portaNext),
      ORTUS_ARQUIVOS_DIR: arquivos,
      // O que só o site faz é repassado para lá com o login da pessoa (lib/local/site.ts).
      ORTUS_SITE_URL: config.site,
      NEXT_PUBLIC_APP_URL: config.site,
      // As telas sabem que estão no aplicativo sem precisar perguntar ao servidor.
      NEXT_PUBLIC_ORTUS_APLICATIVO: '1',
      NODE_USE_SYSTEM_CA: '1',
      WHATSAPP_GATEWAY_URL: `http://127.0.0.1:${portaWhats}`,
      WHATSAPP_GATEWAY_SECRET: estado.segredos.whatsapp,
      NEXT_PUBLIC_SUPABASE_URL: config.url,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: config.anonKey,
      NEXT_PUBLIC_WHATSAPP_ATIVO: '1',
      WHATSAPP_CONFIGURADO: '1',
      ...credenciaisMusica(),
    },
  });

  try {
    await estado.next.iniciar();
  } catch (err) {
    log.erro('next: não subiu', err);
    dialog.showErrorBox('Falha ao iniciar', `O servidor local não respondeu.\n\n${err instanceof Error ? err.message : err}`);
    app.quit();
    return;
  }

  // 6) janela
  montarMenu();
  estado.janela = criarJanela();
  estado.sync.iniciar();
  estado.versao = criarAvisoDeVersao({ obterConfig: () => config, versao: VERSAO });
  estado.versao.iniciar();
  estado.pronto = true;
  log.info(`tudo pronto: next=${portaNext} db=${portaDb} whatsapp=${portaWhats}`);
}

// ------------------------------------------------------------------ encerrar
async function encerrarTudo(motivo) {
  if (estado.encerrando) return;
  estado.encerrando = true;
  log.info('encerrando:', motivo);

  try {
    // O que foi feito nos últimos segundos ainda sobe. Sem internet, espera a próxima abertura.
    if (estado.sync?.estado().online && estado.banco.contarOutbox() > 0) await Promise.race([estado.sync.sincronizarAgora(), esperar(4_000)]);
  } catch {
    /* ignora */
  }
  try {
    if (estado.ytMusic) estado.ytMusic.destruir();
  } catch {
    /* ignora */
  }
  try {
    if (estado.sync) estado.sync.parar();
  } catch {
    /* ignora */
  }
  try {
    if (estado.whatsapp) estado.whatsapp.parar();
  } catch {
    /* ignora */
  }
  try {
    if (estado.next) await estado.next.parar();
  } catch {
    /* ignora */
  }
  try {
    if (estado.apiDados) await estado.apiDados.fechar();
  } catch {
    /* ignora */
  }
  try {
    if (estado.banco) estado.banco.fechar();
    if (estado.filhos) estado.filhos.despedir();
  } catch {
    /* ignora */
  }
  log.info('encerrado');
}

// -------------------------------------------------------------------- eventos
app.on('second-instance', () => {
  if (estado.encerrando) {
    estado.reabrir = true;
    return;
  }
  if (estado.janela) {
    if (estado.janela.isMinimized()) estado.janela.restore();
    estado.janela.focus();
  }
});

// Vale para a janela principal e para qualquer janela filha (impressão).
// A janela do YouTube Music aplica a própria lista de domínios permitidos.
app.on('web-contents-created', (_evento, conteudo) => {
  if (estado.ytMusic?.ehConteudo(conteudo)) return;
  protegerConteudo(conteudo);
});

app.whenReady().then(() => {
  if (!INSTANCIA_UNICA) return;
  iniciarTudo().catch((err) => {
    log.erro('inicialização falhou', err);
    const discoCheio = err?.code === 'SQLITE_FULL' || err?.code === 'ENOSPC';
    dialog.showErrorBox('Ortus', discoCheio
      ? 'O disco deste computador está cheio. Libere espaço e abra o Ortus de novo.'
      : `Não foi possível iniciar.\n\n${err instanceof Error ? err.message : err}`);
    app.quit();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', (evento) => {
  if (estado.encerrando) return;
  evento.preventDefault();
  void encerrarTudo('before-quit').finally(() => {
    estado.encerrando = true;
    if (estado.reabrir) app.relaunch();
    app.exit(0);
  });
});

process.on('uncaughtException', (err) => log.erro('uncaughtException', err));
process.on('unhandledRejection', (err) => log.erro('unhandledRejection', err));

module.exports = { obterConfig };
