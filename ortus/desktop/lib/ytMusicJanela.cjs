'use strict';

/**
 * YouTube Music dentro do Ortus Desktop.
 *
 * Uma janela do próprio aplicativo, em sessão separada (`persist:ortus-ytmusic`),
 * sem Node nem acesso ao servidor local. Ela só aparece para entrar na conta do
 * Google (uma vez) ou quando a pessoa pede o vídeo; no resto do tempo toca oculta
 * e o player do painel manda play, pausa, volume e troca de faixa.
 *
 * O Google recusa login de janela embutida ("este navegador pode não ser
 * seguro"). Esta sessão se apresenta como o Google Chrome da mesma versão do
 * motor, de forma coerente no cabeçalho e na página (`ytMusicPreload.cjs`).
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ID_VALIDO = /^[a-zA-Z0-9_-]{11}$/;
// Sessões anteriores ficaram marcadas pelo Google como app inseguro.
const PARTICAO = 'persist:ortus-ytmusic-3';
const PARTICOES_ANTIGAS = ['ortus-ytmusic', 'ortus-ytmusic-2'];
const URL_CONTA = 'https://accounts.google.com/ServiceLogin?service=youtube&continue='
  + encodeURIComponent('https://music.youtube.com/')
  + '&hl=pt-BR';

const VERSAO_CHROME = String(process.versions.chrome || '156.0.0.0');
const MAJOR_CHROME = VERSAO_CHROME.split('.')[0];
const SISTEMA_AGENTE = process.platform === 'win32'
  ? 'Windows NT 10.0; Win64; x64'
  : 'Macintosh; Intel Mac OS X 10_15_7';
const AGENTE = `Mozilla/5.0 (${SISTEMA_AGENTE}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${MAJOR_CHROME}.0.0.0 Safari/537.36`;
const SEC_CH_UA = `"Google Chrome";v="${MAJOR_CHROME}", "Chromium";v="${MAJOR_CHROME}", "Not:A-Brand";v="8"`;
const SEC_CH_UA_COMPLETO = `"Google Chrome";v="${VERSAO_CHROME}", "Chromium";v="${VERSAO_CHROME}", "Not:A-Brand";v="8.0.0.0"`;

const COOKIES_DE_CONTA = new Set(['SAPISID', '__Secure-3PAPISID', 'LOGIN_INFO']);

const JS_BASE = `
function acharVideo() {
  var vistos = [];
  var fila = [document];
  while (fila.length) {
    var no = fila.pop();
    if (!no || vistos.indexOf(no) !== -1) continue;
    vistos.push(no);
    if (no.querySelector) {
      var video = no.querySelector('video');
      if (video) return video;
      var els = no.querySelectorAll('*');
      for (var i = 0; i < els.length; i++) if (els[i].shadowRoot) fila.push(els[i].shadowRoot);
    }
  }
  return null;
}
function temAnuncio() {
  return Boolean(document.querySelector('.ad-showing, .ytp-ad-player-overlay, .ytp-ad-text, .ytp-ad-preview-container'));
}
function ajustarVolume(v, fracao) {
  var player = document.querySelector('#movie_player');
  var porcento = Math.round(fracao * 100);
  if (player && typeof player.setVolume === 'function') {
    if (porcento === 0) { if (typeof player.mute === 'function') player.mute(); }
    else {
      if (typeof player.unMute === 'function') player.unMute();
      if (typeof player.getVolume !== 'function' || player.getVolume() !== porcento) player.setVolume(porcento);
    }
  }
  if (v) {
    v.muted = porcento === 0;
    if (Math.abs(v.volume - fracao) > 0.01) v.volume = fracao;
  }
}
function clicarPlay() {
  var btn = document.querySelector('#play-pause-button, ytmusic-player-bar .play-pause-button, .play-pause-button');
  if (btn && btn instanceof HTMLElement) btn.click();
}
`;

const HOSTS_PERMITIDOS = new Set([
  'music.youtube.com',
  'www.youtube.com',
  'youtube.com',
  'm.youtube.com',
  'accounts.google.com',
  'accounts.youtube.com',
  'consent.youtube.com',
  'consent.google.com',
  'myaccount.google.com',
]);

// O login passa por domínios regionais (google.com.br, youtube.com.br…) para gravar a sessão.
const DOMINIO_GOOGLE = /(^|\.)(google|youtube|gstatic|googleusercontent|googleapis|ytimg|ggpht)\.(com|[a-z]{2})(\.[a-z]{2})?$/;

function hostPermitido(urlBruta) {
  try {
    const url = new URL(String(urlBruta || ''));
    if (url.protocol !== 'https:') return false;
    return HOSTS_PERMITIDOS.has(url.hostname) || DOMINIO_GOOGLE.test(url.hostname);
  } catch {
    return false;
  }
}

/** Cabeçalhos e agente coerentes com o Google Chrome, para o login do Google aceitar a janela. */
function configurarSessao(sessao) {
  sessao.setUserAgent(AGENTE, 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7');
  sessao.webRequest.onBeforeSendHeaders((detalhes, continuar) => {
    const cabecalhos = { ...detalhes.requestHeaders };
    for (const nome of Object.keys(cabecalhos)) {
      const minusculo = nome.toLowerCase();
      if (minusculo === 'sec-ch-ua') cabecalhos[nome] = SEC_CH_UA;
      else if (minusculo === 'sec-ch-ua-full-version-list') cabecalhos[nome] = SEC_CH_UA_COMPLETO;
    }
    continuar({ requestHeaders: cabecalhos });
  });
  sessao.setPermissionRequestHandler((_conteudo, permissao, decidir) => {
    decidir(permissao === 'fullscreen' || permissao === 'media');
  });
}

const PRELOAD = path.join(__dirname, 'ytMusicPreload.cjs');

function comLimite(promessa, ms, valorNoLimite) {
  let relogio;
  const limite = new Promise((resolver) => {
    relogio = setTimeout(() => resolver(valorNoLimite), ms);
  });
  return Promise.race([promessa, limite]).finally(() => clearTimeout(relogio));
}

/** Endereço sem parâmetros, para o log não guardar códigos de login. */
function resumirUrl(url) {
  try {
    const endereco = new URL(String(url || ''));
    return `${endereco.protocol}//${endereco.hostname}${endereco.pathname}`;
  } catch {
    return '(endereço inválido)';
  }
}

function criarJanelaYtMusic({ BrowserWindow, log, janelaPrincipal, pastaDados }) {
  if (pastaDados) {
    for (const antiga of PARTICOES_ANTIGAS) {
      fs.rm(path.join(pastaDados, 'Partitions', antiga), { recursive: true, force: true }, () => undefined);
    }
  }

  let janela = null;
  let limpouRecusa = false;
  let criando = false;
  let encerrando = false;
  let sessaoPronta = false;
  let volumeDesejado = 0.8;
  let videoAtual = '';
  let pediuLogin = false;
  let queroVideo = false;
  let geracao = 0;
  let sequencia = Promise.resolve();

  function ehConteudo(conteudo) {
    if (criando) return true;
    return Boolean(janela && !janela.isDestroyed() && janela.webContents === conteudo);
  }

  function viva() {
    return Boolean(janela && !janela.isDestroyed());
  }

  function emSerie(fn) {
    const execucao = sequencia.then(fn, fn);
    sequencia = execucao.then(() => undefined, () => undefined);
    return execucao;
  }

  function mostrar() {
    if (!viva()) return;
    const principal = typeof janelaPrincipal === 'function' ? janelaPrincipal() : null;
    if (principal && !principal.isDestroyed()) {
      janela.setParentWindow(principal);
      const area = principal.getBounds();
      const largura = Math.min(980, Math.max(720, area.width - 80));
      const altura = Math.min(720, Math.max(560, area.height - 80));
      janela.setBounds({
        x: Math.round(area.x + (area.width - largura) / 2),
        y: Math.round(area.y + (area.height - altura) / 2),
        width: largura,
        height: altura,
      });
    }
    if (janela.isMinimized()) janela.restore();
    janela.show();
    janela.focus();
  }

  function esconder() {
    if (!viva()) return;
    janela.hide();
    janela.setParentWindow(null);
  }

  async function garantirJanela() {
    if (viva()) return janela;

    criando = true;
    try {
      janela = new BrowserWindow({
        width: 980,
        height: 720,
        show: false,
        title: 'YouTube Music — Ortus',
        autoHideMenuBar: true,
        backgroundColor: '#0f0f0f',
        minimizable: false,
        fullscreenable: false,
        // Windows: sem botão próprio na barra de tarefas; ela pertence ao Ortus.
        skipTaskbar: true,
        webPreferences: {
          partition: PARTICAO,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webviewTag: false,
          backgroundThrottling: false,
          autoplayPolicy: 'no-user-gesture-required',
          spellcheck: false,
          preload: PRELOAD,
        },
      });
    } finally {
      criando = false;
    }

    janela.removeMenu();
    const conteudo = janela.webContents;
    if (!sessaoPronta) {
      configurarSessao(conteudo.session);
      sessaoPronta = true;
    }
    conteudo.setUserAgent(AGENTE);
    conteudo.setAudioMuted(false);

    const filtrarNavegacao = (evento, url) => {
      if (ehRetornoMusica(url)) {
        evento.preventDefault();
        void receberRetorno(url);
        return;
      }
      if (hostPermitido(url)) return;
      // Durante o login o Google pode passar por outros endereços seguros; tudo fica nesta janela.
      if (pediuLogin && /^https:/i.test(String(url || ''))) return;
      evento.preventDefault();
      log?.aviso?.(`ytmusic: navegação bloqueada para ${resumirUrl(url)}`);
    };
    // Com música tocando, o YouTube Music pede confirmação para sair da página;
    // na janela oculta ninguém responde e a troca de faixa seria cancelada.
    conteudo.on('will-prevent-unload', (evento) => evento.preventDefault());
    conteudo.on('will-navigate', filtrarNavegacao);
    conteudo.on('will-redirect', filtrarNavegacao);
    conteudo.on('did-navigate', (_evento, url) => {
      if (pediuLogin) log?.info?.(`ytmusic: login em ${resumirUrl(url)}`);
      void depoisDeNavegar();
    });
    conteudo.on('did-navigate-in-page', () => { void depoisDeNavegar(); });
    conteudo.setWindowOpenHandler(({ url }) => {
      if (hostPermitido(url) || (pediuLogin && /^https:/i.test(String(url || '')))) void conteudo.loadURL(url);
      return { action: 'deny' };
    });

    janela.on('close', (evento) => {
      if (encerrando) return;
      evento.preventDefault();
      pediuLogin = false;
      queroVideo = false;
      esconder();
    });
    janela.on('closed', () => {
      janela = null;
    });

    return janela;
  }

  async function rodar(codigo) {
    if (!viva()) return null;
    try {
      return await comLimite(janela.webContents.executeJavaScript(codigo, true), 4000, null);
    } catch {
      return null;
    }
  }

  async function carregar(url) {
    if (!viva()) return;
    await comLimite(janela.loadURL(url).catch(() => undefined), 12000, undefined);
  }

  async function logado() {
    if (!viva()) return false;
    try {
      const lista = await janela.webContents.session.cookies.get({ url: 'https://www.youtube.com' });
      return lista.some((cookie) => COOKIES_DE_CONTA.has(cookie.name));
    } catch {
      return false;
    }
  }

  function urlAtual() {
    return viva() ? String(janela.webContents.getURL() || '') : '';
  }

  /** Lida a cada meio segundo; reaplica o volume do Ortus, que o YouTube Music troca ao carregar cada faixa. */
  async function lerPagina() {
    const vol = Math.max(0, Math.min(1, Number(volumeDesejado)));
    return rodar(`(() => {
      ${JS_BASE}
      const v = acharVideo();
      if (location.hostname === 'music.youtube.com') ajustarVolume(v, ${vol});
      const dur = v && Number.isFinite(v.duration) ? v.duration : 0;
      const pos = v && Number.isFinite(v.currentTime) ? v.currentTime : 0;
      const anuncio = temAnuncio();
      const params = new URLSearchParams(location.search);
      const terminou = Boolean(v && !anuncio && (v.ended || (dur > 8 && pos > 2 && pos >= dur - 0.6 && v.paused)));
      const meta = navigator.mediaSession && navigator.mediaSession.metadata;
      const barra = document.querySelector('ytmusic-player-bar');
      const texto = (seletor) => {
        const el = barra && barra.querySelector(seletor);
        return el ? String(el.textContent || '').trim() : '';
      };
      const capas = meta && meta.artwork ? Array.from(meta.artwork) : [];
      const capa = capas.length ? capas[capas.length - 1].src : '';
      return {
        anuncio,
        tocando: Boolean(v && !v.paused && !v.ended && !anuncio),
        posicao: pos,
        duracao: anuncio ? 0 : dur,
        terminou,
        videoId: location.hostname === 'music.youtube.com' ? (params.get('v') || '') : '',
        titulo: (meta && meta.title) || texto('.title'),
        artista: (meta && meta.artist) || texto('.byline').split('•')[0].trim(),
        capa,
      };
    })()`);
  }

  async function aplicarAudio() {
    const vol = Math.max(0, Math.min(1, Number(volumeDesejado)));
    await rodar(`(() => {
      ${JS_BASE}
      const tentar = (vezes) => {
        const v = acharVideo();
        if (v) {
          ajustarVolume(v, ${vol});
          if (v.paused) v.play().catch(() => clicarPlay());
          return;
        }
        if (vezes > 0) setTimeout(() => tentar(vezes - 1), 300);
      };
      tentar(30);
    })()`);
  }

  async function abrirLogin(destino = URL_CONTA) {
    const win = await garantirJanela();
    pediuLogin = true;
    mostrar();
    const atual = urlAtual();
    if (!win || (destino === URL_CONTA && (atual.includes('accounts.google.com') || atual.includes('accounts.youtube.com')))) return;
    log?.info?.('ytmusic: abrindo login do Google na janela do Ortus');
    await carregar(destino);
  }

  function ehRetornoMusica(url) {
    try {
      const endereco = new URL(String(url || ''));
      if (endereco.protocol !== 'http:') return false;
      if (endereco.hostname !== '127.0.0.1' && endereco.hostname !== 'localhost') return false;
      return endereco.pathname === '/api/musica/youtube/retorno' || endereco.pathname === '/api/musica/spotify/retorno';
    } catch {
      return false;
    }
  }

  /** A volta da autorização vai ao servidor local pelo processo principal; a página do Google não fala com ele. */
  async function receberRetorno(url) {
    await new Promise((resolver) => {
      const pedido = http.get(url, (res) => {
        res.resume();
        res.on('end', resolver);
      });
      pedido.on('error', resolver);
      pedido.setTimeout(15000, () => {
        pedido.destroy();
        resolver();
      });
    });
    log?.info?.('ytmusic: autorização do YouTube recebida');
    await carregar(URL_CONTA);
  }

  /** Só o pedido mais recente vale: trocar de faixa várias vezes não enfileira carregamentos. */
  async function carregarFaixa(videoId, radio = false) {
    const minha = ++geracao;
    await garantirJanela();
    if (minha !== geracao) return;
    // RDAMVM<id> é a rádio da música no YouTube Music: a fila segue músicas parecidas.
    const lista = radio ? `&list=RDAMVM${encodeURIComponent(videoId)}` : '';
    await carregar(`https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}${lista}`);
    for (let i = 0; i < 30; i += 1) {
      if (minha !== geracao) return;
      const info = await lerPagina();
      if (info?.videoId === videoId && Number(info.duracao) > 0) break;
      await new Promise((resolver) => setTimeout(resolver, 300));
    }
    if (minha !== geracao) return;
    await aplicarAudio();
  }

  async function depoisDeNavegar() {
    if (!pediuLogin || !viva()) return;
    let host = '';
    let caminho = '';
    try {
      const endereco = new URL(urlAtual());
      host = endereco.hostname;
      caminho = endereco.pathname;
    } catch {
      return;
    }
    if (host === 'accounts.google.com' && caminho.includes('/signin/rejected') && !limpouRecusa) {
      limpouRecusa = true;
      log?.aviso?.('ytmusic: Google recusou a janela; limpando a sessão e tentando de novo');
      await janela.webContents.session.clearStorageData().catch(() => undefined);
      await carregar(URL_CONTA);
      return;
    }
    if (host !== 'music.youtube.com') return;
    if (!(await logado())) return;
    pediuLogin = false;
    log?.info?.('ytmusic: conta do Google pronta na janela do som');
    if (!queroVideo) esconder();
    if (videoAtual) await carregarFaixa(videoAtual);
  }

  async function estado() {
    if (!viva()) {
      return { aberto: false, visivel: false, tocando: false, posicao: 0, duracao: 0, terminou: false, videoId: videoAtual };
    }
    if (pediuLogin) {
      return { aberto: true, visivel: queroVideo, tocando: false, posicao: 0, duracao: 0, terminou: false, entrar: true, videoId: videoAtual };
    }
    const dados = await lerPagina();
    return {
      aberto: true,
      visivel: queroVideo,
      tocando: Boolean(dados?.tocando),
      posicao: Number(dados?.posicao || 0),
      duracao: Number(dados?.duracao || 0),
      terminou: Boolean(dados?.terminou),
      anuncio: Boolean(dados?.anuncio),
      entrar: false,
      videoId: String(dados?.videoId || videoAtual || ''),
      titulo: String(dados?.titulo || ''),
      artista: String(dados?.artista || ''),
      capa: /^https:\/\//.test(String(dados?.capa || '')) ? String(dados.capa) : '',
    };
  }

  async function executar(acao, dados = {}) {
    if (acao === 'tocar') {
      const videoId = String(dados.videoId || '').trim();
      if (!ID_VALIDO.test(videoId)) {
        throw Object.assign(new Error('Identificador de vídeo inválido.'), { status: 400 });
      }
      if (typeof dados.volume === 'number' && Number.isFinite(dados.volume)) {
        volumeDesejado = Math.max(0, Math.min(1, dados.volume / 100));
      }
      videoAtual = videoId;
      await garantirJanela();
      if (!(await logado())) {
        await emSerie(() => abrirLogin());
        return { ok: false, login: true, videoId };
      }
      if (pediuLogin) {
        pediuLogin = false;
        if (!queroVideo) esconder();
      }
      const radio = dados.radio === true;
      log?.info?.(`ytmusic: tocar ${videoId}${radio ? ' (rádio)' : ''}`);
      void carregarFaixa(videoId, radio).catch((err) => log?.aviso?.('ytmusic: falha ao carregar a faixa', err));
      return { ok: true, videoId };
    }

    if (acao === 'entrar') {
      const url = String(dados.url || '');
      const destino = url && hostPermitido(url) ? url : URL_CONTA;
      return emSerie(async () => {
        await abrirLogin(destino);
        return { ok: true };
      });
    }

    if (acao === 'pausar') {
      await rodar(`(() => { ${JS_BASE} const v = acharVideo(); if (v && !v.paused) v.pause(); })()`);
      return { ok: true };
    }

    if (acao === 'retomar') {
      await rodar(`(() => { ${JS_BASE} const v = acharVideo(); if (v && v.paused) v.play().catch(() => clicarPlay()); })()`);
      return { ok: true };
    }

    if (acao === 'alternar') {
      const tocando = await rodar(`(() => {
        ${JS_BASE}
        const v = acharVideo();
        if (!v) return null;
        if (v.paused) { v.play().catch(() => clicarPlay()); return true; }
        v.pause();
        return false;
      })()`);
      if (tocando === null || tocando === undefined) return { ok: true, tocando: false, vazio: true };
      return { ok: true, tocando: Boolean(tocando) };
    }

    if (acao === 'proxima' || acao === 'anterior') {
      geracao += 1;
      const seletor = acao === 'proxima' ? '.next-button' : '.previous-button';
      const metodo = acao === 'proxima' ? 'nextVideo' : 'previousVideo';
      const ok = await rodar(`(() => {
        const botao = document.querySelector('ytmusic-player-bar ${seletor}');
        if (botao instanceof HTMLElement) { botao.click(); return true; }
        const player = document.querySelector('#movie_player');
        if (player && typeof player.${metodo} === 'function') { player.${metodo}(); return true; }
        return false;
      })()`);
      return { ok: Boolean(ok) };
    }

    if (acao === 'buscar') {
      const segundos = Math.max(0, Number(dados.segundos || 0));
      await rodar(`(() => { ${JS_BASE} const v = acharVideo(); if (v) v.currentTime = ${segundos}; })()`);
      return { ok: true };
    }

    if (acao === 'volume') {
      const valor = Math.max(0, Math.min(100, Number(dados.valor ?? 80)));
      volumeDesejado = valor / 100;
      await rodar(`(() => { ${JS_BASE} ajustarVolume(acharVideo(), ${volumeDesejado}); })()`);
      return { ok: true };
    }

    if (acao === 'mostrar') {
      queroVideo = Boolean(dados.visivel);
      if (queroVideo) {
        await garantirJanela();
        if (!urlAtual() || urlAtual() === 'about:blank') {
          const url = videoAtual
            ? `https://music.youtube.com/watch?v=${encodeURIComponent(videoAtual)}`
            : 'https://music.youtube.com/';
          await carregar(url);
        }
        mostrar();
      } else if (!pediuLogin) {
        esconder();
      }
      return { ok: true, visivel: queroVideo };
    }

    if (acao === 'fechar') {
      await rodar(`(() => { ${JS_BASE} const v = acharVideo(); if (v) v.pause(); })()`);
      queroVideo = false;
      if (!pediuLogin) esconder();
      videoAtual = '';
      geracao += 1;
      return { ok: true };
    }

    throw Object.assign(new Error('Ação desconhecida.'), { status: 400 });
  }

  function destruir() {
    encerrando = true;
    if (viva()) janela.destroy();
    janela = null;
  }

  return { ehConteudo, estado, executar, destruir };
}

module.exports = {
  criarJanelaYtMusic,
  configurarSessao,
  hostPermitido,
  PRELOAD,
  ID_VALIDO,
  PARTICAO,
  URL_CONTA,
};
