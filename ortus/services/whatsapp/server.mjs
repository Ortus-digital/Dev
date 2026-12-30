import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createHash, timingSafeEqual } from 'node:crypto';
import fs, { accessSync, chmodSync, closeSync, constants as fsConstants, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, rmSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { criarAgendador } from './lib/agendador.mjs';
import { FRASE_INTERROMPIDO, QUEDA_DO_NAVEGADOR, digitosTelefone } from './lib/regras.mjs';
import { criarReligacao } from './lib/religacao.mjs';
import { criarRepositorio } from './lib/repositorio.mjs';
import { ClienteBaileys } from './lib/baileys.mjs';

const require = createRequire(import.meta.url);
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const QRCode = require('qrcode');

const RAIZ = path.dirname(fileURLToPath(import.meta.url));

carregarEnvLocal();

// SQLite da clínica (aplicativo de computador) ou o Postgres do Ortus (servidor).
// Escolhido por ORTUS_LOCAL_DB, que o Electron injeta no processo filho.
const repositorio = criarRepositorio();
const AGENDADOR_ATIVO = repositorio.agendadorAtivo;

const PASTA_SESSAO = process.env.WHATSAPP_DATA_DIR || path.join(RAIZ, '.wwebjs_auth');
const SEGREDO = process.env.WHATSAPP_GATEWAY_SECRET || '';
// O serviço escuta só nesta máquina. Sair do loopback pede duas variáveis de
// propósito (WHATSAPP_GATEWAY_HOST e WHATSAPP_GATEWAY_EXPOSE=1): fora dele, o
// segredo é a única barreira entre a rede e as conversas da clínica.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const HOST_PEDIDO = (process.env.WHATSAPP_GATEWAY_HOST || '').trim();
const EXPOSTO = process.env.WHATSAPP_GATEWAY_EXPOSE === '1' && Boolean(HOST_PEDIDO) && !LOOPBACK.has(HOST_PEDIDO);
const HOST = EXPOSTO || LOOPBACK.has(HOST_PEDIDO) ? HOST_PEDIDO : '127.0.0.1';
// PORT é a porta que Railway, Render e afins entregam ao contêiner. Só vale no
// modo exposto: numa VM, PORT costuma ser a porta do site.
const PORTA = Number(process.env.WHATSAPP_GATEWAY_PORT || (EXPOSTO ? process.env.PORT : '') || 3920);
// O sandbox do editor aponta o cache do Puppeteer para um Chrome incompleto.
if ((process.env.PUPPETEER_CACHE_DIR || '').includes('cursor-sandbox-cache')) {
  delete process.env.PUPPETEER_CACHE_DIR;
}
const CANDIDATOS_CHROME = [
  process.env.PUPPETEER_EXECUTABLE_PATH,
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/opt/google/chrome/chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter(Boolean);
/**
 * O wrapper do chromium-browser do Ubuntu chama o snap, que não abre dentro do
 * serviço (sem $HOME gravável nem systemd --user). Só vale executável de verdade
 * (ELF, PE, Mach-O) ou script que não seja do snap.
 */
function chromeValido(caminho) {
  if (!caminho || String(caminho).includes('cursor-sandbox-cache') || !existsSync(caminho)) return false;
  if (/^\/snap\/|chromium-browser/.test(String(caminho))) return false;
  let fd;
  try {
    fd = openSync(caminho, 'r');
    const inicio = Buffer.alloc(2048);
    const lidos = readSync(fd, inicio, 0, inicio.length, 0);
    const b = inicio.subarray(0, lidos);
    if (lidos >= 4 && ((b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46)
      || (b[0] === 0x4d && b[1] === 0x5a)
      || (b[0] === 0xfe && b[1] === 0xed && b[2] === 0xfa && (b[3] === 0xce || b[3] === 0xcf))
      || (b[0] === 0xcf && b[1] === 0xfa && b[2] === 0xed && b[3] === 0xfe)
      || (b[0] === 0xca && b[1] === 0xfe && b[2] === 0xba && b[3] === 0xbe))) {
      // Em Linux, confere também a arquitetura do ELF: um Chrome x64 num servidor arm64 não executa.
      if (b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46 && lidos >= 20 && process.platform === 'linux') {
        const maquina = b.readUInt16LE(18);
        const esperada = process.arch === 'arm64' ? 183 : process.arch === 'x64' ? 62 : null;
        if (esperada && maquina !== esperada) return false;
      }
      return true;
    }
    const texto = b.toString('utf8');
    return texto.startsWith('#!') && !/snap/i.test(texto);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* já fechou */ } }
  }
}
function acharChrome() {
  for (const caminho of CANDIDATOS_CHROME) if (chromeValido(caminho)) return caminho;
  try {
    const doPuppeteer = require('puppeteer').executablePath();
    if (chromeValido(doPuppeteer)) return doPuppeteer;
  } catch { /* o puppeteer ainda não tem navegador baixado */ }
  return undefined;
}
let CHROME = acharChrome();
let chromeTentativaEm = 0;

/** Onde guardar o Chrome baixado: na pasta persistente da clínica/ambiente, ou no temporário se não houver outra. */
function pastaDoNavegador() {
  const candidatas = [
    process.env.WHATSAPP_BROWSER_DIR,
    process.env.PUPPETEER_CACHE_DIR,
    process.env.ORTUS_ARQUIVOS_PASTA ? path.join(process.env.ORTUS_ARQUIVOS_PASTA, '.whatsapp', 'chromium') : '',
    path.join(RAIZ, '.chromium'),
    path.join(os.tmpdir(), 'ortus-whatsapp-chromium'),
  ].filter(Boolean);
  for (const pasta of candidatas) {
    try {
      mkdirSync(pasta, { recursive: true });
      accessSync(pasta, fsConstants.W_OK);
      return pasta;
    } catch { /* tenta a próxima */ }
  }
  return null;
}

/** Bibliotecas que o Chrome pede no Linux e o pacote Ubuntu que as traz (t64 é o nome novo do 24.04). */
const BIBLIOTECAS_DO_CHROME = {
  'libnss3.so': ['libnss3'], 'libnssutil3.so': ['libnss3'], 'libsmime3.so': ['libnss3'],
  'libnspr4.so': ['libnspr4'], 'libplc4.so': ['libnspr4'], 'libplds4.so': ['libnspr4'],
  'libatk-1.0.so.0': ['libatk1.0-0t64', 'libatk1.0-0'],
  'libatk-bridge-2.0.so.0': ['libatk-bridge2.0-0t64', 'libatk-bridge2.0-0'],
  'libatspi.so.0': ['libatspi2.0-0t64', 'libatspi2.0-0'],
  'libcups.so.2': ['libcups2t64', 'libcups2'],
  'libdrm.so.2': ['libdrm2'],
  'libxkbcommon.so.0': ['libxkbcommon0'],
  'libXcomposite.so.1': ['libxcomposite1'], 'libXdamage.so.1': ['libxdamage1'],
  'libXfixes.so.3': ['libxfixes3'], 'libXrandr.so.2': ['libxrandr2'],
  'libgbm.so.1': ['libgbm1'], 'libxshmfence.so.1': ['libxshmfence1'],
  'libpango-1.0.so.0': ['libpango-1.0-0'], 'libpangocairo-1.0.so.0': ['libpango-1.0-0'],
  'libcairo.so.2': ['libcairo2'], 'libasound.so.2': ['libasound2t64', 'libasound2'],
  'libX11.so.6': ['libx11-6'], 'libX11-xcb.so.1': ['libx11-xcb1'], 'libxcb.so.1': ['libxcb1'],
  'libxcb-dri3.so.0': ['libxcb-dri3-0'], 'libdbus-1.so.3': ['libdbus-1-3'],
  'libexpat.so.1': ['libexpat1'], 'libffi.so.8': ['libffi8'],
  'libglib-2.0.so.0': ['libglib2.0-0t64', 'libglib2.0-0'],
  'libpng16.so.16': ['libpng16-16t64', 'libpng16-16'],
  'libfreetype.so.6': ['libfreetype6'], 'libfontconfig.so.1': ['libfontconfig1'],
  'libpixman-1.so.0': ['libpixman-1-0'], 'libselinux.so.1': ['libselinux1'],
  'libpcre2-8.so.0': ['libpcre2-8-0'], 'libudev.so.1': ['libudev1'],
  'libsystemd.so.0': ['libsystemd0'], 'libgcrypt.so.20': ['libgcrypt20'],
  'liblz4.so.1': ['liblz4-1'], 'liblzma.so.5': ['liblzma5'], 'libzstd.so.1': ['libzstd1'],
  'libcap.so.2': ['libcap2'], 'libgcc_s.so.1': ['libgcc-s1'], 'libstdc++.so.6': ['libstdc++6'],
  'libuuid.so.1': ['libuuid1'], 'libXss.so.1': ['libxss1'], 'libXext.so.6': ['libxext6'],
  'libXi.so.6': ['libxi6'], 'libXtst.so.6': ['libxtst6'], 'libXrender.so.1': ['libxrender1'],
  'libxcb-shm.so.0': ['libxcb-shm0'], 'libxcb-render.so.0': ['libxcb-render0'],
  'libxcb-xfixes.so.0': ['libxcb-xfixes0'], 'libGL.so.1': ['libgl1'], 'libEGL.so.1': ['libegl1'],
  'libgpg-error.so.0': ['libgpg-error0'], 'libcap-ng.so.0': ['libcap-ng0'],
  'libltdl.so.7': ['libltdl7'], 'libbsd.so.0': ['libbsd0'], 'libmd.so.0': ['libmd0'],
};

/** O `dpkg-deb -x` guarda em `usr/lib/<arquitetura>`: todas essas pastas entram no LD_LIBRARY_PATH. */
function pastasDeBibliotecas(libs) {
  const pastas = [libs];
  for (const base of ['usr/lib', 'lib']) {
    const pasta = path.join(libs, base);
    try {
      for (const nome of readdirSync(pasta)) {
        const sub = path.join(pasta, nome);
        try { if (statSync(sub).isDirectory()) pastas.push(sub); } catch { /* some */ }
      }
    } catch { /* ainda não existe */ }
  }
  return pastas;
}

function ambienteComBibliotecas(libs) {
  const caminhos = [...pastasDeBibliotecas(libs), process.env.LD_LIBRARY_PATH].filter(Boolean);
  return { ...process.env, LD_LIBRARY_PATH: caminhos.join(':') };
}

function bibliotecasFaltando(chrome, ambiente) {
  let saida = '';
  try {
    saida = execFileSync('/usr/bin/ldd', [chrome], { encoding: 'utf8', env: ambiente, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    saida = String(err?.stdout || '');
  }
  return [...new Set([...saida.matchAll(/^\s*(\S+)\s*=>\s*not found/mg)].map((m) => m[1]))];
}

/**
 * Em servidor Linux sem as bibliotecas gráficas do Chrome, baixa os pacotes que
 * faltam do apt e extrai ao lado do navegador (sem root). Se o apt não existir
 * ou falhar, fica como está e o erro de abertura aparece na tela.
 */
function prepararBibliotecasDoChrome(chrome) {
  if (process.platform !== 'linux' || !chrome) return;
  const pasta = pastaDoNavegador();
  if (!pasta) return;
  const libs = path.join(pasta, 'libs');
  const vistos = new Set();
  let mexeu = false;
  for (let rodada = 0; rodada < 4; rodada += 1) {
    const faltam = bibliotecasFaltando(chrome, ambienteComBibliotecas(libs));
    if (!faltam.length) break;
    let baixou = false;
    for (const soname of faltam) {
      const pacotes = BIBLIOTECAS_DO_CHROME[soname] || [];
      for (const pacote of pacotes) {
        if (vistos.has(pacote)) continue;
        vistos.add(pacote);
        let temp = '';
        try {
          temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-deb-'));
          mkdirSync(temp, { recursive: true });
          try { chmodSync(temp, 0o777); } catch { /* o _apt precisa entrar e baixar */ }
          execFileSync('/usr/bin/apt-get', ['download', pacote], { cwd: temp, env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' }, stdio: 'ignore', timeout: 60_000 });
          const deb = readdirSync(temp).find((nome) => nome.endsWith('.deb'));
          if (!deb) throw new Error('pacote não baixou');
          mkdirSync(libs, { recursive: true });
          execFileSync('/usr/bin/dpkg-deb', ['-x', path.join(temp, deb), libs], { stdio: 'ignore', timeout: 60_000 });
          baixou = true;
          mexeu = true;
          console.log(`Biblioteca do navegador instalada: ${soname} (${pacote}).`);
          break;
        } catch {
          /* tenta o próximo nome de pacote */
        } finally {
          if (temp) { try { rmSync(temp, { recursive: true, force: true }); } catch { /* temporário */ } }
        }
      }
    }
    if (!baixou) break;
  }
  if (mexeu || existsSync(path.join(libs, 'usr'))) Object.assign(process.env, ambienteComBibliotecas(libs));
}

function procurarChromeNaPasta(pasta, profundidade = 0) {
  if (!pasta || profundidade > 6) return null;
  let entradas = [];
  try { entradas = readdirSync(pasta, { withFileTypes: true }); } catch { return null; }
  for (const entrada of entradas) {
    if (entrada.isFile() && (entrada.name === 'chrome' || entrada.name === 'chrome.exe' || entrada.name === 'Google Chrome for Testing')) {
      const caminho = path.join(pasta, entrada.name);
      if (chromeValido(caminho)) return caminho;
    }
  }
  for (const entrada of entradas) {
    if (!entrada.isDirectory()) continue;
    const achado = procurarChromeNaPasta(path.join(pasta, entrada.name), profundidade + 1);
    if (achado) return achado;
  }
  return null;
}

/**
 * O @puppeteer/browsers 2.13 baixa o zip linux64 (x64) mesmo em Linux arm64.
 * No arm64 baixamos o pacote certo (linux-arm64) e extraímos no mesmo cache.
 */
async function baixarChromeArm64(pasta, buildId) {
  const url = `https://storage.googleapis.com/chrome-for-testing-public/${buildId}/linux-arm64/chrome-linux-arm64.zip`;
  const arquivo = path.join(pasta, `chrome-linux-arm64-${buildId}.zip`);
  const destino = path.join(pasta, 'chrome', `linux_arm-${buildId}`);
  if (existsSync(destino)) {
    const achado = procurarChromeNaPasta(destino);
    if (achado) return achado;
  }
  mkdirSync(destino, { recursive: true });
  console.log('Baixando Chrome for Testing arm64...');
  const resposta = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!resposta.ok || !resposta.body) throw new Error(`download do Chrome arm64 respondeu HTTP ${resposta.status}`);
  await pipeline(Readable.fromWeb(resposta.body), createWriteStream(arquivo));
  const { default: extractZip } = await import('extract-zip');
  await extractZip(arquivo, { dir: destino });
  try { rmSync(arquivo, { force: true }); } catch { /* fica no cache */ }
  const achado = procurarChromeNaPasta(destino);
  if (!chromeValido(achado)) throw new Error('o pacote do Chrome arm64 não trouxe o executável');
  return achado;
}

/** Sem Chrome/Chromium no sistema, baixa o Chrome for Testing uma vez e usa esse. */
async function garantirChrome() {
  if (chromeValido(CHROME)) {
    prepararBibliotecasDoChrome(CHROME);
    return CHROME;
  }
  const pasta = pastaDoNavegador();
  // Já baixado em outra execução (ou em outra publicação): reaproveita antes de baixar de novo.
  if (pasta) {
    const noCache = procurarChromeNaPasta(path.join(pasta, 'chrome'));
    if (noCache) {
      CHROME = noCache;
      prepararBibliotecasDoChrome(CHROME);
      return CHROME;
    }
  }
  // Tentativa recente que não deu certo espera um pouco antes de repetir (a internet pode ter oscilado).
  if (chromeTentativaEm && Date.now() - chromeTentativaEm < 60_000) return CHROME;
  chromeTentativaEm = Date.now();
  if (!pasta) return CHROME;
  try {
    const { Browser, detectBrowserPlatform, install, resolveBuildId } = require('@puppeteer/browsers');
    const plataforma = detectBrowserPlatform();
    const buildId = await resolveBuildId(Browser.CHROME, plataforma, 'stable');
    if (process.platform === 'linux' && process.arch === 'arm64') {
      const achado = await baixarChromeArm64(pasta, buildId);
      if (chromeValido(achado)) {
        CHROME = achado;
        console.log('Navegador do WhatsApp baixado (Chrome for Testing arm64).');
      }
    } else {
      const instalado = await install({ browser: Browser.CHROME, buildId, cacheDir: pasta });
      if (chromeValido(instalado.executablePath)) {
        CHROME = instalado.executablePath;
        console.log('Navegador do WhatsApp baixado (Chrome for Testing).');
      }
    }
  } catch (err) {
    console.warn('Navegador do WhatsApp não baixado:', paraLog(err));
  }
  prepararBibliotecasDoChrome(CHROME);
  return CHROME;
}

const ARGS_CHROME_BASE = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-software-rasterizer', '--disable-extensions', '--disable-background-networking'];

/** Testa o navegador por conta própria: diz qual conjunto de flags abre uma página em branco. */
async function diagnosticarNavegador() {
  const inicio = Date.now();
  const chrome = await garantirChrome();
  const resultado = {
    ok: false,
    arch: `${process.platform}-${process.arch}`,
    chrome: chrome || null,
    libs: process.env.LD_LIBRARY_PATH || null,
    faltam: [],
    ldd: '',
    tentativas: [],
    ms: 0,
  };
  if (!chrome) return { ...resultado, erro: 'nenhum Chrome/Chromium encontrado ou baixado', ms: Date.now() - inicio };
  try {
    const ldd = execFileSync('/usr/bin/ldd', [chrome], { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    resultado.ldd = ldd.trim().slice(0, 1500);
    resultado.faltam = bibliotecasFaltando(chrome, process.env);
  } catch (err) {
    resultado.ldd = `${String(err?.stdout || '')}${String(err?.stderr || '')}`.trim().slice(0, 1500);
    resultado.faltam = bibliotecasFaltando(chrome, process.env);
  }
  try {
    const puppeteer = require('puppeteer');
    const combinacoes = [
      ['base', ARGS_CHROME_BASE],
      ['single-process', [...ARGS_CHROME_BASE, '--single-process']],
    ];
    for (const [nome, args] of combinacoes) {
      try {
        const navegador = await comLimite(puppeteer.launch({ executablePath: chrome, headless: true, args }), 45_000);
        const versao = await navegador.version();
        await navegador.close().catch(() => {});
        resultado.tentativas.push({ nome, ok: true, versao });
        resultado.ok = true;
        break;
      } catch (err) {
        resultado.tentativas.push({ nome, ok: false, erro: paraLog(err) });
      }
    }
  } catch (err) {
    resultado.erro = paraLog(err);
  }
  resultado.ms = Date.now() - inicio;
  return resultado;
}

const CORPO_MAXIMO = 64_000;
const CORPO_MAXIMO_MIDIA = 20_000_000;
// Cada sessão é um Chromium aberto. O teto protege a máquina, e com ela o
// WhatsApp das outras clínicas, de pedidos em excesso.
const MAX_SESSOES = limiteDeSessoes();

if (!SEGREDO) {
  console.error('Defina WHATSAPP_GATEWAY_SECRET (no .env.local ou nas variáveis do servidor) antes de subir o WhatsApp.');
  process.exit(1);
}
if (!AGENDADOR_ATIVO) {
  if (repositorio.modalidade === 'local') {
    console.warn('ORTUS_LOCAL_DB=1 sem ORTUS_DB_URL e ORTUS_DB_SEGREDO: mensagens automáticas e agendadas ficam desligadas.');
  } else {
    console.warn('Sem DATABASE_URL: mensagens automáticas e agendadas ficam desligadas.');
  }
}

/** @type {Map<string, any>} */
const sessoes = new Map();
const religacao = criarReligacao();
/** Clínicas que estão saindo da conta agora: quem conectar em seguida espera a pasta da sessão ser apagada. */
const saindo = new Map();

function carregarEnvLocal() {
  const arquivo = path.resolve(RAIZ, '../../.env.local');
  if (!existsSync(arquivo)) return;
  for (const linha of readFileSync(arquivo, 'utf8').split(/\r?\n/)) {
    const texto = linha.trim();
    if (!texto || texto.startsWith('#')) continue;
    const igual = texto.indexOf('=');
    if (igual <= 0) continue;
    const chave = texto.slice(0, igual).trim();
    if (!/^[A-Z0-9_]+$/.test(chave) || process.env[chave]) continue;
    let valor = texto.slice(igual + 1).trim();
    if ((valor.startsWith('"') && valor.endsWith('"')) || (valor.startsWith("'") && valor.endsWith("'"))) {
      valor = valor.slice(1, -1);
    }
    process.env[chave] = valor;
  }
}

// `publica` marca a frase escrita para a tela. Erro de biblioteca (navegador,
// banco) nunca sai do processo: fica no log e a resposta leva um aviso fixo.
// Frase nova para a tela entra também em FRASES_DO_SERVICO, em
// lib/whatsappGateway.ts; fora daquela lista o site mostra um aviso genérico.
function erroHttp(status, mensagem) {
  return Object.assign(new Error(mensagem), { status, publica: true });
}

function espera(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** O navegador pode travar sem responder nem falhar. Passado o prazo, quem espera segue em frente. */
function comLimite(promessa, ms) {
  let relogio;
  const prazo = new Promise((_, reject) => {
    relogio = setTimeout(() => reject(Object.assign(new Error(`sem resposta em ${ms / 1000} s`), { demorou: true })), ms);
  });
  return Promise.race([promessa, prazo]).finally(() => clearTimeout(relogio));
}

/**
 * Chave da sessão: só o id canônico da clínica passa. '012' e '12' são a mesma
 * linha no banco, mas seriam duas sessões aqui, cada uma com o próprio
 * navegador. Até 12 dígitos o Number é exato.
 */
function chaveDaClinica(id) {
  const texto = String(id ?? '');
  return /^[1-9]\d{0,11}$/.test(texto) ? String(Number(texto)) : null;
}

function limiteDeSessoes() {
  const valor = Number(process.env.WHATSAPP_MAX_SESSOES);
  return Number.isInteger(valor) && valor > 0 ? valor : 20;
}

const RESUMO_DO_SEGREDO = createHash('sha256').update(SEGREDO).digest();

// Compara os resumos, que têm sempre o mesmo tamanho: nem o comprimento do
// segredo aparece no tempo de resposta.
function segredoOk(recebido) {
  const resumo = createHash('sha256').update(String(recebido || '')).digest();
  return timingSafeEqual(resumo, RESUMO_DO_SEGREDO);
}

function chatValido(id) {
  return /^[\d-]+@(c\.us|g\.us|lid|s\.whatsapp\.net)$/.test(String(id || ''));
}

function mensagemValida(id) {
  return /^[\w@.:-]{6,200}$/.test(String(id || ''));
}

/** Telefone do contato a partir do id do chat (`5511...@c.us`). */
function telefoneDoChat(chatId) {
  const texto = String(chatId || '');
  if (!/@(c\.us|s\.whatsapp\.net)$/.test(texto)) return null;
  const digitos = texto.split('@')[0].replace(/\D/g, '');
  return digitos || null;
}

/** Nome do contato que o WhatsApp Web traz no payload da mensagem. */
function nomeDoContato(msg) {
  if (!msg) return null;
  const candidatos = [msg._data?.notifyName, msg.notifyName, msg._data?.senderName, msg.contact?.name, msg.contact?.pushname];
  for (const valor of candidatos) {
    if (typeof valor === 'string' && valor.trim()) return valor.trim().slice(0, 120);
  }
  return null;
}

function valorId(valor) {
  if (!valor) return null;
  if (typeof valor === 'string') return valor;
  return typeof valor._serialized === 'string' ? valor._serialized : null;
}

function normalizarChatId(id) {
  const texto = valorId(id) || '';
  return texto.endsWith('@s.whatsapp.net') ? texto.replace('@s.whatsapp.net', '@c.us') : texto;
}

// ---------------------------------------------------------------------
// Sessões
// ---------------------------------------------------------------------

/** Quanto esperar por uma abertura sem sinal de vida, e pelo download das conversas depois do QR lido. */
const TEMPO_PARA_ABRIR_MS = 3 * 60_000;
const TEMPO_PARA_BAIXAR_MS = 10 * 60_000;
/** QR sem ninguém na tela: o código se renova sem parar, com um navegador aberto à toa. */
const QR_SEM_NINGUEM_MS = 5 * 60_000;

/** O que a tela diz quando só uma pessoa resolve. Motivo fora da lista: a conexão não voltou depois de algumas tentativas. */
const FRASE_DA_QUEDA = {
  LOGOUT: 'A sessão foi encerrada no celular.',
  UNPAIRED: 'A sessão foi encerrada no celular.',
  UNPAIRED_IDLE: 'A sessão foi encerrada no celular.',
  CONFLICT: 'O WhatsApp desta clínica foi aberto em outro lugar. Conecte de novo para usar por aqui.',
  TOS_BLOCK: 'O WhatsApp bloqueou este número. Veja o motivo no celular da clínica.',
  SMB_TOS_BLOCK: 'O WhatsApp bloqueou este número. Veja o motivo no celular da clínica.',
  DEPRECATED_VERSION: 'O WhatsApp pede uma versão mais nova do Ortus. Avise o suporte.',
};
const FRASE_NAO_VOLTOU = 'O WhatsApp desconectou e não voltou sozinho. Conecte de novo.';
const FRASE_PEDIU_DE_NOVO = 'O WhatsApp pediu para conectar de novo.';

/** @param {any} [anterior] sessão que esta substitui: se a conta é a mesma, as conversas da tela continuam. */
function criarSessao(clinicaId, anterior) {
  return {
    clinicaId,
    status: 'iniciando',
    qr: null,
    numero: null,
    nome: null,
    erro: null,
    vistos: anterior?.vistos || new Set(),
    mensagens: anterior?.mensagens || new Map(),
    conversas: anterior?.conversas || [],
    conversasEm: 0,
    lids: anterior?.lids || new Map(),
    // Memória do agendador: sobrevive à troca de sessão.
    diario: anterior?.diario || {},
    pausa: anterior?.pausa || null,
    outro: anterior?.outro || false,
    outroEm: 0,
    client: null,
    // Ligada a um celular, confirmado neste processo.
    pareada: anterior?.pareada || false,
    // Se cair, volta sozinha. Na primeira conexão não: há uma pessoa na tela.
    insiste: anterior?.insiste || false,
    autenticou: false,
    caida: false,
    fechando: false,
    avisoDoQr: null,
    sinalEm: Date.now(),
    qrDesde: 0,
    vistaEm: Date.now(),
    semResposta: 0,
    // Fila de gravação no banco: mantém a ordem e não perde mensagem quando o
    // WhatsApp entrega várias de uma vez.
    gravacao: anterior?.gravacao || Promise.resolve(),
  };
}

/** Evento de sessão que já foi trocada, ou que está sendo fechada, não muda mais nada. */
const ehAtual = (sessao) => sessoes.get(sessao.clinicaId) === sessao && !sessao.fechando;

function marcarConectado(sessao, numero, nome) {
  if (sessao.status === 'conectado' || !ehAtual(sessao)) return;
  sessao.status = 'conectado';
  sessao.qr = null;
  sessao.erro = null;
  sessao.pareada = true;
  sessao.insiste = true;
  sessao.caida = false;
  sessao.semResposta = 0;
  if (numero) sessao.numero = numero;
  if (nome) sessao.nome = nome;
  religacao.conectou(sessao.clinicaId);
  console.log(`[${sessao.clinicaId}] conectado (número com final ${String(sessao.numero || '').slice(-4) || 'desconhecido'})`);
}

/** A conexão caiu, ou nem chegou a abrir. Diz na tela o que vai acontecer. */
function marcarQueda(sessao, motivo) {
  // A mesma queda chega por mais de um caminho (o aviso, a abertura que falhou, a conferência): conta uma vez.
  if (!ehAtual(sessao) || sessao.caida) return;
  const { clinicaId } = sessao;
  const abrindo = sessao.status === 'iniciando' && motivo === QUEDA_DO_NAVEGADOR;
  sessao.caida = true;
  sessao.sinalEm = Date.now();
  sessao.qr = null;
  sessao.numero = null;
  if (!sessao.insiste) {
    sessao.status = 'falha';
    sessao.erro = 'Não foi possível abrir o WhatsApp. Tente de novo; se continuar, avise o suporte.';
    return;
  }
  sessao.status = 'desconectado';
  if (religacao.caiu(clinicaId, motivo)) {
    sessao.erro = abrindo
      ? 'Não foi possível abrir o WhatsApp. O Ortus vai tentar de novo sozinho.'
      : 'O WhatsApp desconectou. O Ortus está tentando reconectar.';
  } else {
    sessao.erro = FRASE_DA_QUEDA[String(motivo || '').toUpperCase()] || FRASE_NAO_VOLTOU;
  }
  console.warn(`[${clinicaId}] desconectado (${String(motivo || 'sem motivo').slice(0, 40)}): ${religacao.esperando(clinicaId) ? 'vai religar sozinho' : 'espera uma pessoa'}`);
}

/**
 * Abre o navegador da sessão. Espera o anterior fechar: dois na mesma pasta
 * brigam pelo perfil, e o segundo não abre.
 */
async function abrirNavegador(sessao, anterior) {
  const { clinicaId } = sessao;
  await fecharNavegador(anterior);
  await saindo.get(clinicaId);
  if (!ehAtual(sessao)) return; // desconectaram no meio do caminho

  const usarBaileys = String(process.env.WHATSAPP_ENGINE || '').toLowerCase() === 'baileys';
  let client;
  if (usarBaileys) {
    client = new ClienteBaileys({ clinicaId, pasta: path.join(PASTA_SESSAO, `session-${clinicaId}`) });
  } else {
    await comLimite(garantirChrome(), 4 * 60_000).catch(() => CHROME);
    if (!ehAtual(sessao)) return;
    sessao.sinalEm = Date.now();
    client = new Client({
      authStrategy: new LocalAuth({ clientId: clinicaId, dataPath: PASTA_SESSAO }),
      puppeteer: {
        headless: true,
        executablePath: CHROME,
        args: ARGS_CHROME_BASE,
      },
    });
  }
  sessao.client = client;
  sessao.sinalEm = Date.now();

  client.on('qr', async (qr) => {
    if (!ehAtual(sessao)) return;
    // O WhatsApp quer um celular: insistir não resolve.
    religacao.esquecer(clinicaId);
    if (sessao.insiste) {
      // Estava ligado e não está mais: a tela conta o motivo junto do código.
      sessao.avisoDoQr = sessao.pareada ? FRASE_DA_QUEDA.LOGOUT : FRASE_PEDIU_DE_NOVO;
      esquecerConta(sessao);
    }
    if (sessao.status !== 'qr') sessao.qrDesde = Date.now();
    sessao.status = 'qr';
    sessao.erro = sessao.avisoDoQr;
    sessao.caida = false;
    sessao.sinalEm = Date.now();
    try {
      sessao.qr = await QRCode.toDataURL(qr, { margin: 1, width: 280 });
    } catch (err) {
      sessao.erro = 'Não foi possível gerar o QR. Tente de novo.';
      console.error(`[${clinicaId}] QR não gerado: ${paraLog(err)}`);
    }
  });

  client.on('loading_screen', () => { sessao.sinalEm = Date.now(); });

  client.on('authenticated', () => {
    if (!ehAtual(sessao)) return;
    sessao.qr = null;
    sessao.erro = null;
    sessao.autenticou = true;
    sessao.pareada = true;
    sessao.insiste = true;
    sessao.caida = false;
    sessao.sinalEm = Date.now();
    if (sessao.status === 'conectado') return;
    sessao.status = 'iniciando';
    vigiarAbertura(sessao);
  });

  client.on('ready', () => {
    void garantirOuvintes(sessao);
    marcarConectado(sessao, client.info?.wid?.user || null, client.info?.pushname || null);
  });

  client.on('auth_failure', () => {
    if (!ehAtual(sessao)) return;
    religacao.esquecer(clinicaId);
    sessao.status = 'falha';
    sessao.qr = null;
    sessao.erro = 'Não foi possível autenticar. Gere o QR de novo.';
  });

  client.on('disconnected', (motivo) => {
    marcarQueda(sessao, motivo);
  });

  client.on('message', (msg) => {
    guardarMensagem(sessao, msg);
    sessao.conversasEm = 0;
  });
  client.on('message_create', (msg) => {
    if (msg.fromMe) {
      guardarMensagem(sessao, msg);
      sessao.conversasEm = 0;
    }
  });

  observarNovas(sessao);
  vigiarAbertura(sessao);
  console.log(`[${clinicaId}] abrindo navegador`);
  try {
    await client.initialize();
  } catch (err) {
    // A mensagem do navegador traz caminho da máquina e nome de processo: fica só no log.
    console.error(`[${clinicaId}] navegador não abriu: ${paraLog(err)}`);
    if (sessao.status === 'conectado') return;
    marcarQueda(sessao, QUEDA_DO_NAVEGADOR);
    await fecharNavegador(sessao);
  }
}

/** Outra conta pode entrar no lugar desta: a conversa de uma não aparece na outra. */
function esquecerConta(sessao) {
  sessao.pareada = false;
  sessao.insiste = false;
  sessao.nome = null;
  sessao.numero = null;
  sessao.vistos = new Set();
  sessao.mensagens = new Map();
  sessao.conversas = [];
  sessao.lids = new Map();
}

/** O WhatsApp às vezes termina a sincronização sem o evento ready. */
function vigiarAbertura(sessao) {
  clearInterval(sessao.vigia);
  if (sessao.client?.baileys) return;
  sessao.vigia = setInterval(async () => {
    if (sessao.status === 'conectado') {
      clearInterval(sessao.vigia);
      return;
    }
    if (sessao.status !== 'iniciando') return;
    try {
      const pagina = sessao.client?.pupPage;
      if (!pagina) return;
      const info = await pagina.evaluate(() => {
        const Socket = window.require?.('WAWebSocketModel')?.Socket;
        if (!Socket?.hasSynced || typeof window.WWebJS === 'undefined') return null;
        const me = window.require('WAWebUserPrefsMeUser');
        const pn = me.getMaybeMePnUser?.() || me.getMaybeMeLidUser?.();
        return { numero: pn?.user || null };
      });
      if (!info || sessao.status !== 'iniciando') return;
      await garantirOuvintes(sessao);
      marcarConectado(sessao, info.numero, null);
    } catch {
      // A página ainda está abrindo.
    }
  }, 2000);
}

/** Fecha o navegador e para os relógios da sessão, sem sair da conta: a pasta dela fica no disco. */
async function fecharNavegador(sessao) {
  if (!sessao) return;
  sessao.fechando = true;
  clearInterval(sessao.vigia);
  clearInterval(sessao.observador);
  const { client } = sessao;
  if (!client?.pupBrowser) return;
  const processo = client.pupBrowser.process?.() || null;
  try {
    await comLimite(client.destroy(), 15_000);
  } catch (err) {
    console.warn(`[${sessao.clinicaId}] navegador não fechou por bem: ${paraLog(err)}`);
  }
  // Travado, ele continuaria segurando a pasta da sessão, e a próxima abertura falharia.
  if (processo && processo.exitCode === null && processo.signalCode === null) {
    try { processo.kill('SIGKILL'); } catch { /* já tinha fechado */ }
    await espera(500);
  }
}

async function garantirOuvintes(sessao) {
  if (sessao.client?.baileys) return;
  if (!sessao.client?.attachEventListeners) return;
  if (!sessao.ouvintes) {
    sessao.ouvintes = true;
    try {
      await sessao.client.attachEventListeners();
    } catch {
      sessao.ouvintes = false;
    }
  }
  await instalarHook(sessao);
}

function textoErro(err) {
  return err instanceof Error ? err.message : String(err);
}

/** Erro para o log: uma linha, sem número de telefone (o id da conversa é o telefone do paciente). */
function paraLog(err) {
  return textoErro(err).replace(/\s+/g, ' ').replace(/\d{8,}/g, '[número]').slice(0, 400);
}

function erroDePagina(err) {
  return /detached Frame|Execution context was destroyed|Session closed|Target closed|Protocol error|Cannot find context|main frame too early/i.test(textoErro(err));
}

/** O que pode sair do processo (resposta HTTP ou coluna `erro` do banco): frase nossa ou o aviso padrão. */
function fraseParaTela(err, padrao) {
  if (err && typeof err === 'object' && err.publica === true && typeof err.message === 'string') return err.message;
  if (erroDePagina(err)) return 'O WhatsApp atualizou a tela. Tente enviar de novo.';
  return padrao;
}

async function paginaViva(page) {
  if (!page || page.isClosed?.()) return false;
  for (let i = 0; i < 2; i++) {
    try {
      await page.evaluate(() => true);
      return true;
    } catch (err) {
      if (!erroDePagina(err) || i === 1) return false;
      await espera(300);
    }
  }
  return false;
}

async function religarPaginaAgora(sessao, forcar) {
  if (sessao.client?.baileys) return sessao.client.status === 'CONNECTED';
  if (!forcar && sessao.religarEm && Date.now() - sessao.religarEm < 4000) return false;
  sessao.religarEm = Date.now();
  const client = sessao.client;
  const browser = client?.pupBrowser;
  if (!browser) return false;
  let pages = [];
  try {
    pages = await browser.pages();
  } catch {
    return false;
  }
  const pagina = pages.find((p) => !p.isClosed() && /web\.whatsapp\.com/.test(p.url() || ''));
  if (!pagina) return false;
  client.pupPage = pagina;
  sessao.hook = false;
  sessao.ouvintes = false;
  try {
    const pronta = await pagina.evaluate(() => typeof window.WWebJS !== 'undefined' && typeof window.WWebJS.getChat === 'function');
    if (!pronta) await client.inject();
  } catch (err) {
    console.error(`[${sessao.clinicaId}] página:`, paraLog(err));
    return false;
  }
  await garantirOuvintes(sessao);
  console.log(`[${sessao.clinicaId}] página do WhatsApp recuperada`);
  return true;
}

function religarPagina(sessao, forcar) {
  if (!sessao.religando) {
    sessao.religando = religarPaginaAgora(sessao, forcar).finally(() => {
      sessao.religando = null;
    });
  }
  return sessao.religando;
}

async function garantirPagina(sessao) {
  if (await paginaViva(sessao.client?.pupPage)) return;
  const ok = await religarPagina(sessao, true);
  if (!ok) throw erroHttp(503, 'O WhatsApp atualizou a tela. Tente enviar de novo.');
}

async function lerNaPagina(sessao, fn) {
  try {
    await garantirPagina(sessao);
    return await fn();
  } catch (err) {
    if (!erroDePagina(err)) throw err;
    sessao.hook = false;
    if (!(await religarPagina(sessao, true))) throw err;
    return await fn();
  }
}

async function instalarHook(sessao) {
  if (!sessao.client?.pupPage || sessao.client.baileys) return;
  if (sessao.hook) {
    const segue = await sessao.client.pupPage.evaluate(() => !!window.__ortusHook).catch(() => false);
    if (segue) return;
    sessao.hook = false;
  }
  const instalado = await sessao.client.pupPage.evaluate(() => {
    if (window.__ortusHook) return true;
    if (typeof window.WWebJS === 'undefined' || typeof window.require !== 'function') return false;
    let Msg;
    try {
      Msg = window.require('WAWebCollections').Msg;
    } catch {
      return false;
    }
    if (!Msg?.on) return false;
    window.__ortusHook = true;
    window.__ortusFila = [];
    const serial = (valor) => {
      if (!valor) return null;
      if (typeof valor === 'string') return valor;
      return typeof valor._serialized === 'string' ? valor._serialized : null;
    };
    const enxugar = (msg) => {
      if (!msg || !msg.id || msg.isNotification) return null;
      const remote = serial(msg.id.remote);
      if (!remote || remote === 'status@broadcast') return null;
      const deMim = !!msg.id.fromMe;
      const bruto = typeof msg.id.id === 'string' ? msg.id.id : '';
      const ident = typeof msg.id._serialized === 'string' && msg.id._serialized
        ? msg.id._serialized
        : (bruto ? `${deMim ? 'true' : 'false'}_${remote}_${bruto}` : null);
      if (!ident) return null;
      const tipo = msg.type || 'chat';
      const corpo = (typeof msg.body === 'string' && msg.body) || (typeof msg.caption === 'string' && msg.caption) || '';
      const q = msg.quotedMsg || msg._data?.quotedMsg || null;
      return {
        id: { fromMe: deMim, remote, id: bruto || null, _serialized: ident },
        fromMe: deMim,
        from: serial(msg.from),
        to: serial(msg.to),
        chatId: remote,
        body: corpo,
        type: tipo,
        timestamp: msg.t || 0,
        ack: typeof msg.ack === 'number' ? msg.ack : null,
        hasMedia: ['image', 'video', 'audio', 'ptt', 'document', 'sticker'].includes(tipo) || !!msg.directPath,
        mimetype: typeof msg.mimetype === 'string' ? msg.mimetype : null,
        filename: typeof msg.filename === 'string' ? msg.filename : null,
        notifyName: typeof msg.notifyName === 'string' ? msg.notifyName : null,
        apagada: tipo === 'revoked' || !!msg.apagada,
        citacao: q ? {
          texto: (typeof q.body === 'string' && q.body) || (typeof q.caption === 'string' && q.caption) || '',
          tipo: q.type || 'chat',
          deMim: !!q.fromMe,
          autor: typeof q.notifyName === 'string' && q.notifyName.trim()
            ? q.notifyName.trim().slice(0, 120)
            : (typeof q.author === 'string' ? q.author.slice(0, 120) : null),
        } : null,
      };
    };
    const guardar = (msg) => {
      if (!msg || msg.isNotification) return;
      const recente = msg.isNewMsg || (msg.t && Date.now() / 1000 - msg.t < 120);
      if (!recente) return;
      const modelo = enxugar(msg);
      if (!modelo?.id) return;
      window.__ortusFila.push(modelo);
      if (window.__ortusFila.length > 300) window.__ortusFila.splice(0, window.__ortusFila.length - 300);
    };
    Msg.on('add', guardar);
    Msg.on('change:ack', (msg) => {
      if (!msg || msg.isNotification) return;
      const modelo = enxugar(msg);
      if (modelo?.id) window.__ortusFila.push(modelo);
    });
    return true;
  }).catch(() => false);
  if (instalado) sessao.hook = true;
}

function observarNovas(sessao) {
  clearInterval(sessao.observador);
  if (sessao.client?.baileys) return;
  sessao.observador = setInterval(() => {
    void drenarNovas(sessao);
  }, 1000);
}

async function drenarNovas(sessao) {
  if (sessao.client?.baileys || sessao.status !== 'conectado' || !sessao.client?.pupPage || sessao.drenando) return;
  sessao.drenando = true;
  try {
    if (!(await paginaViva(sessao.client.pupPage))) {
      await religarPagina(sessao, false);
      return;
    }
    await instalarHook(sessao);
    const novas = await sessao.client.pupPage.evaluate(() => {
      const fila = Array.isArray(window.__ortusFila) ? window.__ortusFila.splice(0) : [];
      return fila;
    });
    if (novas?.length) {
      for (const msg of novas) guardarMensagem(sessao, msg);
    }
  } catch (err) {
    if (erroDePagina(err)) {
      sessao.hook = false;
      await religarPagina(sessao, false);
    }
  } finally {
    sessao.drenando = false;
  }
}

function guardarMensagem(sessao, msg) {
  const dados = descreverMensagem(msg);
  if (!dados) return;
  if (!String(dados.id).startsWith('local-')) {
    for (const listaSalva of sessao.mensagens.values()) {
      const eco = listaSalva.findIndex((item) => String(item.id).startsWith('local-') && item.deMim === dados.deMim && item.texto === dados.texto && Math.abs(item.em - dados.em) < 60000);
      if (eco >= 0) {
        sessao.vistos.delete(listaSalva[eco].id);
        listaSalva.splice(eco, 1);
      }
    }
  }
  const lista = sessao.mensagens.get(dados.chatId) || [];
  if (sessao.vistos.has(dados.id)) {
    let noLugarCerto = false;
    for (const [chave, listaSalva] of sessao.mensagens) {
      const indice = listaSalva.findIndex((item) => item.id === dados.id);
      if (indice < 0) continue;
      const item = listaSalva[indice];
      if (typeof dados.ack === 'number' && (item.ack ?? -1) < dados.ack) item.ack = dados.ack;
      if (!item.autor && dados.contatoNome) item.autor = dados.contatoNome;
      if (dados.citacao) item.citacao = dados.citacao;
      if (dados.apagada) {
        item.apagada = true;
        item.texto = '';
        item.temMidia = false;
        item.arquivo = null;
      }
      if (chave === dados.chatId) {
        item.deMim = dados.deMim;
        noLugarCerto = true;
        continue;
      }
      listaSalva.splice(indice, 1);
      item.chatId = dados.chatId;
      item.deMim = dados.deMim;
      if (!lista.some((outro) => outro.id === dados.id)) lista.push(item);
    }
    if (noLugarCerto || lista.some((item) => item.id === dados.id)) {
      lista.sort((a, b) => a.em - b.em);
      sessao.mensagens.set(dados.chatId, lista);
      if (dados.apagada || dados.citacao) persistirMensagem(sessao, dados);
      return;
    }
  }
  sessao.vistos.add(dados.id);
  lista.push({
    id: dados.id,
    chatId: dados.chatId,
    deMim: dados.deMim,
    texto: dados.texto,
    tipo: dados.tipo,
    temMidia: dados.temMidia,
    arquivo: dados.arquivo,
    em: dados.em,
    ack: dados.ack,
    autor: dados.contatoNome || null,
    citacao: dados.citacao || null,
    apagada: !!dados.apagada,
  });
  lista.sort((a, b) => a.em - b.em);
  if (lista.length > 120) lista.splice(0, lista.length - 120);
  sessao.mensagens.set(dados.chatId, lista);
  espelharMensagem(sessao, dados);
  // O Map acima é só o cache da tela; a verdade (quando há banco local) é o SQLite.
  if (!String(dados.id).startsWith('local-')) persistirMensagem(sessao, dados);
}

function espelharMensagem(sessao, dados) {
  const relacionados = idsRelacionados(sessao, dados.chatId).filter((id) => id !== dados.chatId);
  for (const id of relacionados) {
    const lista = sessao.mensagens.get(id) || [];
    if (lista.some((item) => item.id === dados.id)) continue;
    lista.push({ ...dados, chatId: id, autor: dados.contatoNome || null });
    lista.sort((a, b) => a.em - b.em);
    if (lista.length > 120) lista.splice(0, lista.length - 120);
    sessao.mensagens.set(id, lista);
  }
}

function idsRelacionados(sessao, chatId) {
  const ids = new Set([chatId].filter(Boolean));
  const direto = sessao.lids?.get(chatId);
  if (direto) ids.add(direto);
  if (sessao.lids) {
    for (const [lid, pn] of sessao.lids) {
      if (pn === chatId) ids.add(lid);
    }
  }
  return [...ids];
}

/**
 * Normaliza a mensagem do whatsapp-web.js para o que a tela usa e para as
 * colunas de `whatsapp_mensagens`.
 */
function idDaMensagem(msg) {
  if (!msg) return null;
  const idObj = msg.id && typeof msg.id === 'object' ? msg.id : null;
  if (typeof idObj?._serialized === 'string') return idObj._serialized;
  if (typeof msg.id === 'string') return msg.id;
  const remote = typeof idObj?.remote === 'string' ? idObj.remote : idObj?.remote?._serialized;
  if (remote && idObj?.id) return `${idObj.fromMe ? 'true' : 'false'}_${remote}_${idObj.id}`;
  return null;
}

function lerCitacao(msg) {
  const bruta = msg?.citacao || msg?.quotedMsg || msg?._data?.quotedMsg || null;
  if (!bruta) return null;
  if (bruta.citacao && typeof bruta.citacao === 'object') return bruta.citacao;
  if (typeof bruta.texto === 'string' && !('body' in bruta) && !('caption' in bruta)) {
    return { texto: bruta.texto.slice(0, 1000), tipo: bruta.tipo || 'chat', deMim: !!bruta.deMim, autor: bruta.autor || null };
  }
  const tipo = bruta.type || 'chat';
  const rotulo = { image: 'Foto', video: 'Vídeo', audio: 'Áudio', ptt: 'Áudio', document: 'Documento', sticker: 'Figurinha', location: 'Localização', vcard: 'Contato' }[tipo] || '';
  const texto = (typeof bruta.body === 'string' && bruta.body) || (typeof bruta.caption === 'string' && bruta.caption) || rotulo;
  const autor = typeof bruta.notifyName === 'string' && bruta.notifyName.trim()
    ? bruta.notifyName.trim().slice(0, 120)
    : (typeof bruta.autor === 'string' && bruta.autor ? bruta.autor.slice(0, 120) : null);
  return { texto: String(texto || '').slice(0, 1000), tipo, deMim: !!bruta.deMim || !!bruta.fromMe, autor };
}

function descreverMensagem(msg) {
  if (!msg) return null;
  const idObj = msg.id && typeof msg.id === 'object' ? msg.id : null;
  const id = idDaMensagem(msg);
  if (!id) return null;
  const deMim = !!(msg.fromMe ?? idObj?.fromMe);
  const remoto = normalizarChatId(typeof msg.chatId === 'string' ? msg.chatId : (typeof idObj?.remote === 'string' ? idObj.remote : idObj?.remote?._serialized));
  const chatId = chatValido(remoto) ? remoto : normalizarChatId(valorId(deMim ? msg.to : msg.from));
  if (!chatId || chatId === 'status@broadcast') return null;
  const segundos = Number(msg.timestamp || msg.t || 0);
  const em = segundos > 1e12 ? segundos : (segundos || Math.floor(Date.now() / 1000)) * 1000;
  const mimetype = typeof msg._data?.mimetype === 'string' ? msg._data.mimetype : (typeof msg.mimetype === 'string' ? msg.mimetype : null);
  const tipo = msg.type || 'chat';
  const apagada = !!msg.apagada || tipo === 'revoked';
  return {
    id,
    chatId,
    deMim,
    texto: msg.body || msg.caption || '',
    tipo,
    temMidia: !apagada && !!(msg.hasMedia || msg.directPath),
    arquivo: apagada ? null : (msg._data?.filename || msg.filename || null),
    em,
    ack: typeof msg.ack === 'number' ? msg.ack : null,
    contatoNome: (typeof msg.notifyName === 'string' && msg.notifyName.trim()) ? msg.notifyName.trim().slice(0, 120) : nomeDoContato(msg),
    contatoTelefone: telefoneDoChat(chatId),
    midiaTipo: mimetype,
    citacao: lerCitacao(msg),
    apagada,
  };
}

function persistirMensagem(sessao, dados) {
  sessao.gravacao = sessao.gravacao
    .then(() => repositorio.salvarMensagem(sessao.clinicaId, dados))
    .catch((err) => {
      console.error(`[${sessao.clinicaId}] mensagem não gravada:`, paraLog(err));
    });
}

function resumo(sessao) {
  return {
    status: sessao?.status || 'desconectado',
    qr: sessao?.status === 'qr' ? sessao.qr : null,
    numero: sessao?.numero || null,
    nome: sessao?.nome || null,
    erro: sessao?.erro || null,
    agendador: AGENDADOR_ATIVO,
    // Caiu e volta sozinho: a tela não pede o QR.
    religando: Boolean(sessao) && sessao.status !== 'conectado' && religacao.esperando(sessao.clinicaId),
    // Por que as automáticas e agendadas estão paradas, quando estão.
    pausa: sessao?.pausa || null,
    // Outro computador também manda mensagens desta clínica.
    outro: Boolean(sessao?.outro),
  };
}

function iniciar(clinicaId, { restaurada = false } = {}) {
  const atual = sessoes.get(clinicaId);
  if (atual && (atual.status === 'conectado' || atual.status === 'qr' || atual.status === 'iniciando')) {
    return resumo(atual);
  }
  const sessao = criarSessao(clinicaId, atual);
  if (restaurada) sessao.insiste = true;
  sessoes.set(clinicaId, sessao);
  abrirNavegador(sessao, atual).catch((err) => {
    console.error(`[${clinicaId}] sessão não aberta: ${paraLog(err)}`);
    marcarQueda(sessao, QUEDA_DO_NAVEGADOR);
  });
  return resumo(sessao);
}

/**
 * Pedido de conexão vindo do site. Clínica que o banco não conhece não ganha
 * navegador, e nenhuma clínica nova passa do teto de sessões.
 */
async function abrirSessao(clinicaId) {
  if (!sessoes.has(clinicaId) && (await repositorio.clinicaExiste(clinicaId)) === false) {
    throw erroHttp(404, 'Clínica não encontrada.');
  }
  // Conferido depois da consulta ao banco: dois pedidos ao mesmo tempo não passam juntos do teto.
  if (!sessoes.has(clinicaId) && sessoes.size >= MAX_SESSOES) {
    console.warn(`[${clinicaId}] sessão recusada: ${sessoes.size} de ${MAX_SESSOES} em uso (WHATSAPP_MAX_SESSOES)`);
    throw erroHttp(503, 'Este servidor chegou ao limite de clínicas com o WhatsApp ligado. Avise o suporte.');
  }
  // A pessoa assumiu: se não abrir agora, a espera entre as tentativas recomeça do início.
  religacao.esquecer(clinicaId);
  return iniciar(clinicaId);
}

/** A pessoa desconectou na tela: sai da conta e apaga a sessão do disco. É o único lugar em que o serviço sai da conta. */
async function encerrar(clinicaId) {
  const sessao = sessoes.get(clinicaId);
  sessoes.delete(clinicaId);
  religacao.esquecer(clinicaId);
  const saida = sairDaConta(clinicaId, sessao, saindo.get(clinicaId));
  saindo.set(clinicaId, saida);
  await saida;
  if (saindo.get(clinicaId) === saida) saindo.delete(clinicaId);
  return resumo(undefined);
}

async function sairDaConta(clinicaId, sessao, saidaAnterior) {
  await saidaAnterior;
  if (sessao?.client) {
    try { await comLimite(sessao.client.logout(), 20_000); } catch { /* sessão já caída */ }
  }
  await fecharNavegador(sessao);
  // Sem internet o celular não fica sabendo, mas a clínica pediu para sair: a sessão não pode voltar na próxima abertura.
  await rm(path.join(PASTA_SESSAO, `session-${clinicaId}`), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
    .catch((err) => console.warn(`[${clinicaId}] pasta da sessão não apagada: ${paraLog(err)}`));
}

/** Uma volta por minuto em cada sessão: solta a que travou e fecha navegador que ficou aberto à toa. */
async function conferirSessao(sessao) {
  if (sessao.fechando) return;
  const agora = Date.now();
  if (sessao.status === 'iniciando') {
    if (agora - sessao.sinalEm < (sessao.autenticou ? TEMPO_PARA_BAIXAR_MS : TEMPO_PARA_ABRIR_MS)) return;
    console.warn(`[${sessao.clinicaId}] abertura sem resposta`);
    marcarQueda(sessao, QUEDA_DO_NAVEGADOR);
    await fecharNavegador(sessao);
    return;
  }
  if (sessao.status === 'qr') {
    if (agora - sessao.qrDesde < QR_SEM_NINGUEM_MS || agora - sessao.vistaEm < 60_000) return;
    sessao.status = 'desconectado';
    sessao.qr = null;
    await fecharNavegador(sessao);
    return;
  }
  if (sessao.status !== 'conectado') {
    // Caída e à espera: o navegador antigo já teve tempo de mostrar o código novo, se fosse o caso.
    if (agora - sessao.sinalEm > QR_SEM_NINGUEM_MS) await fecharNavegador(sessao);
    return;
  }
  const viva = await comLimite(paginaViva(sessao.client?.pupPage), 10_000).catch(() => false)
    || await comLimite(religarPagina(sessao, true), 30_000).catch(() => false);
  if (sessao.status !== 'conectado' || !ehAtual(sessao)) return;
  sessao.semResposta = viva ? 0 : sessao.semResposta + 1;
  // Duas voltas seguidas: uma só pode ser a página recarregando.
  if (sessao.semResposta < 2) return;
  marcarQueda(sessao, QUEDA_DO_NAVEGADOR);
  await fecharNavegador(sessao);
}

let conferindoSessoes = false;

async function religarCaidas() {
  if (conferindoSessoes) return;
  conferindoSessoes = true;
  try {
    await Promise.all([...sessoes.values()].map((sessao) => conferirSessao(sessao).catch((err) => {
      console.error(`[${sessao.clinicaId}] conferência da sessão: ${paraLog(err)}`);
    })));
    for (const clinicaId of religacao.naHora()) {
      if (!sessoes.has(clinicaId)) religacao.esquecer(clinicaId);
      else iniciar(clinicaId);
    }
  } finally {
    conferindoSessoes = false;
  }
}

async function restaurarSessoesSalvas() {
  if (!existsSync(PASTA_SESSAO)) return;
  for (const entrada of readdirSync(PASTA_SESSAO, { withFileTypes: true })) {
    if (!entrada.isDirectory() || !entrada.name.startsWith('session-')) continue;
    const nome = entrada.name.slice('session-'.length);
    const clinicaId = chaveDaClinica(nome);
    // `session-012` nasceu de um id fora do padrão e pode estar pareada com
    // outro celular: não abre navegador. Quem cuida do servidor apaga a pasta.
    if (clinicaId !== nome) {
      console.warn(`[${entrada.name}] pasta ignorada: o nome não é o id de uma clínica`);
      continue;
    }
    const unica = String(process.env.WHATSAPP_CLINICA_UNICA || '').trim();
    if (unica && clinicaId !== chaveDaClinica(unica)) continue;
    let existe = null;
    try {
      existe = await repositorio.clinicaExiste(clinicaId);
    } catch (err) {
      // Banco fora do ar na partida: restaura assim mesmo, para uma falha de rede não desconectar a clínica.
      console.warn(`[${clinicaId}] clínica não conferida no banco: ${paraLog(err)}`);
    }
    if (existe === false) {
      console.warn(`[${clinicaId}] sessão salva ignorada: a clínica não existe no banco`);
      continue;
    }
    // Depois da consulta: um pedido do site pode ter aberto sessões enquanto o banco respondia.
    if (sessoes.has(clinicaId)) continue;
    if (sessoes.size >= MAX_SESSOES) {
      console.warn(`[${clinicaId}] sessão salva não restaurada: limite de ${MAX_SESSOES} sessões (WHATSAPP_MAX_SESSOES)`);
      continue;
    }
    console.log(`[${clinicaId}] restaurando sessão salva`);
    iniciar(clinicaId, { restaurada: true });
  }
}

// ---------------------------------------------------------------------
// Conversas
// ---------------------------------------------------------------------

function exigirConectado(sessao) {
  if (!sessao || sessao.status !== 'conectado') throw erroHttp(409, 'WhatsApp desconectado.');
}

async function lerConversas(client) {
  if (client.baileys) return client.listarConversas();
  return client.pupPage.evaluate(async () => {
    const serial = (valor) => {
      if (!valor) return null;
      if (typeof valor === 'string') return valor;
      return typeof valor._serialized === 'string' ? valor._serialized : null;
    };
    const rotulo = {
      image: 'Foto', video: 'Vídeo', audio: 'Áudio', ptt: 'Áudio', document: 'Documento',
      sticker: 'Figurinha', location: 'Localização', vcard: 'Contato', call_log: 'Ligação',
    };
    const lista = window.require('WAWebCollections').Chat.getModelsArray();
    const saida = [];
    for (const chat of lista) {
      const id = serial(chat?.id);
      if (!id || id === 'status@broadcast') continue;
      const msgs = chat.msgs?.getModelsArray?.() || [];
      const ultima = [...msgs].reverse().find((m) => m && m.id && !m.isNotification) || null;
      const tipo = ultima?.type || '';
      const texto = (typeof ultima?.body === 'string' && ultima.body)
        || (typeof ultima?.caption === 'string' && ultima.caption)
        || rotulo[tipo]
        || '';
      const servidor = chat.id?.server || id.split('@')[1];
      saida.push({
        id,
        nome: chat.formattedTitle || chat.name || chat.id?.user || id.split('@')[0],
        telefone: servidor === 'c.us' ? chat.id.user : null,
        grupo: servidor === 'g.us' || !!chat.groupMetadata,
        ultima: texto,
        ultimaDeMim: !!ultima?.id?.fromMe,
        em: (chat.t || ultima?.t || 0) * 1000,
        naoLidas: chat.unreadCount || 0,
      });
    }
    saida.sort((a, b) => b.em - a.em);
    return saida.slice(0, 80);
  });
}

async function telefoneDoLid(sessao, lid) {
  const guardado = sessao.lids?.get(lid);
  if (guardado) return guardado;
  try {
    const pares = await sessao.client.getContactLidAndPhone([lid]);
    const pn = normalizarChatId(pares?.[0]?.pn);
    if (pn.endsWith('@c.us')) {
      sessao.lids?.set(lid, pn);
      return pn;
    }
  } catch {
    // O contato ainda não tem o telefone resolvido.
  }
  return null;
}

async function completarTelefones(sessao, conversas) {
  const faltam = conversas.filter((c) => String(c.id).endsWith('@lid') && !c.telefone && !sessao.lids.has(c.id));
  if (faltam.length) {
    try {
      const pares = await sessao.client.getContactLidAndPhone(faltam.map((c) => c.id));
      for (const par of pares || []) {
        const pn = normalizarChatId(par?.pn);
        if (par?.lid) sessao.lids.set(par.lid, pn.endsWith('@c.us') ? pn : '');
      }
    } catch {
      // A lista abre mesmo sem o telefone.
    }
  }
  return conversas.map((c) => {
    if (c.telefone || !String(c.id).endsWith('@lid')) return c;
    const pn = sessao.lids.get(c.id);
    const fone = pn ? telefoneDoChat(pn) : null;
    return fone ? { ...c, telefone: fone } : c;
  });
}

async function listarConversas(clinicaId, sessao) {
  // Sem WhatsApp conectado a lista vem do SQLite (histórico local da clínica).
  if (!sessao || sessao.status !== 'conectado') return repositorio.listarConversas(clinicaId);
  const agora = Date.now();
  if (agora - sessao.conversasEm < 6000 && sessao.conversas.length) return sessao.conversas;
  try {
    const lidas = await lerNaPagina(sessao, () => lerConversas(sessao.client));
    sessao.conversas = await completarTelefones(sessao, lidas);
    sessao.conversasEm = agora;
    return sessao.conversas;
  } catch (err) {
    const doBanco = await repositorio.listarConversas(clinicaId);
    if (doBanco.length) return doBanco;
    if (sessao.conversas.length) return sessao.conversas;
    throw err;
  }
}

async function buscarMensagens(client, chatId) {
  if (client.baileys) return client.buscarMensagens(chatId);
  return client.pupPage.evaluate(async (id) => {
    const serial = (valor) => {
      if (!valor) return null;
      if (typeof valor === 'string') return valor;
      return typeof valor._serialized === 'string' ? valor._serialized : null;
    };
    const enxugar = (msg) => {
      if (!msg || !msg.id || msg.isNotification) return null;
      const remote = serial(msg.id.remote);
      if (!remote || remote === 'status@broadcast') return null;
      const deMim = !!msg.id.fromMe;
      const bruto = typeof msg.id.id === 'string' ? msg.id.id : '';
      const ident = typeof msg.id._serialized === 'string' && msg.id._serialized
        ? msg.id._serialized
        : (bruto ? `${deMim ? 'true' : 'false'}_${remote}_${bruto}` : null);
      if (!ident) return null;
      const tipo = msg.type || 'chat';
      const corpo = (typeof msg.body === 'string' && msg.body) || (typeof msg.caption === 'string' && msg.caption) || '';
      const q = msg.quotedMsg || msg._data?.quotedMsg || null;
      return {
        id: { fromMe: deMim, remote, id: bruto || null, _serialized: ident },
        fromMe: deMim,
        from: serial(msg.from),
        to: serial(msg.to),
        chatId: remote,
        body: corpo,
        type: tipo,
        timestamp: msg.t || 0,
        ack: typeof msg.ack === 'number' ? msg.ack : null,
        hasMedia: ['image', 'video', 'audio', 'ptt', 'document', 'sticker'].includes(tipo) || !!msg.directPath,
        mimetype: typeof msg.mimetype === 'string' ? msg.mimetype : null,
        filename: typeof msg.filename === 'string' ? msg.filename : null,
        notifyName: typeof msg.notifyName === 'string' ? msg.notifyName : null,
        apagada: tipo === 'revoked' || !!msg.apagada,
        citacao: q ? {
          texto: (typeof q.body === 'string' && q.body) || (typeof q.caption === 'string' && q.caption) || '',
          tipo: q.type || 'chat',
          deMim: !!q.fromMe,
          autor: typeof q.notifyName === 'string' && q.notifyName.trim()
            ? q.notifyName.trim().slice(0, 120)
            : (typeof q.author === 'string' ? q.author.slice(0, 120) : null),
        } : null,
      };
    };
    const filtro = (m) => m && m.id && !m.isNotification;
    const chat = await window.WWebJS.getChat(id, { getAsModel: false });
    let msgs = chat?.msgs?.getModelsArray ? chat.msgs.getModelsArray().filter(filtro) : [];
    if (chat && msgs.length < 80) {
      try {
        const anteriores = await window.require('WAWebChatLoadMessages').loadEarlierMsgs({ chat });
        if (anteriores?.length) msgs = [...anteriores.filter(filtro), ...msgs];
      } catch {
        // Fica com as mensagens que já estão abertas.
      }
    }
    try {
      const todas = window.require('WAWebCollections').Msg.getModelsArray();
      for (const m of todas) {
        if (!filtro(m)) continue;
        if (serial(m.id?.remote) === id) msgs.push(m);
      }
    } catch {
      // A coleção geral ainda não está pronta.
    }
    const vistos = new Set();
    const unicos = [];
    for (const m of msgs) {
      const remote = serial(m.id?.remote);
      const bruto = typeof m.id?.id === 'string' ? m.id.id : '';
      const chave = remote && bruto ? `${m.id.fromMe ? '1' : '0'}_${remote}_${bruto}` : '';
      if (!chave || vistos.has(chave)) continue;
      vistos.add(chave);
      unicos.push(m);
    }
    unicos.sort((a, b) => (a.t || 0) - (b.t || 0));
    const saida = [];
    for (const m of unicos.slice(-80)) {
      const item = enxugar(m);
      if (item && (item.chatId === id || item.from === id || item.to === id)) saida.push(item);
    }
    return saida;
  }, chatId);
}

function juntarMensagens(sessao, ...ids) {
  const vistos = new Set();
  const juntas = [];
  for (const id of ids) {
    for (const msg of sessao.mensagens.get(id) || []) {
      if (!msg?.id || vistos.has(msg.id)) continue;
      vistos.add(msg.id);
      juntas.push(msg);
    }
  }
  juntas.sort((a, b) => a.em - b.em);
  return juntas;
}

async function listarMensagens(clinicaId, sessao, chatId, marcarLida) {
  if (!sessao || sessao.status !== 'conectado') {
    return repositorio.listarMensagens(clinicaId, chatId, 120);
  }
  const destino = await destinoEnvio(sessao, chatId, '').catch(() => chatId);
  const ids = [...new Set([...idsRelacionados(sessao, chatId), ...idsRelacionados(sessao, destino)])];
  for (const id of ids) {
    try {
      const msgs = await lerNaPagina(sessao, () => buscarMensagens(sessao.client, id));
      for (const msg of msgs) guardarMensagem(sessao, msg);
      if (marcarLida) await sessao.client.sendSeen(id).catch(() => {});
    } catch (err) {
      console.error(`[${clinicaId}] histórico:`, paraLog(err));
    }
  }
  if (marcarLida) {
    const item = sessao.conversas.find((c) => ids.includes(c.id));
    if (item) item.naoLidas = 0;
  }
  const lista = juntarMensagens(sessao, ...ids);
  if (lista.length) {
    for (const id of ids) sessao.mensagens.set(id, lista);
    return lista;
  }
  return repositorio.listarMensagens(clinicaId, chatId, 120);
}

async function baixarMidia(sessao, mensagemId) {
  exigirConectado(sessao);
  const msg = await sessao.client.getMessageById(mensagemId);
  if (!msg || !msg.hasMedia) throw erroHttp(404, 'Mídia não encontrada.');
  const midia = await msg.downloadMedia();
  if (!midia) throw erroHttp(410, 'A mídia não está mais disponível no celular.');
  return { mimetype: midia.mimetype, data: midia.data, nome: midia.filename || null };
}

async function destinoEnvio(sessao, chatId, telefone) {
  const id = normalizarChatId(chatId);
  if (id.endsWith('@c.us') || id.endsWith('@g.us')) return id;
  if (id.endsWith('@lid')) {
    const pn = await telefoneDoLid(sessao, id);
    if (pn) return pn;
    const digitos = digitosTelefone(telefone);
    if (digitos) return `${digitos}@c.us`;
    return id;
  }
  const digitos = digitosTelefone(telefone);
  if (!digitos) throw erroHttp(400, 'Conversa inválida.');
  const wid = await sessao.client.getNumberId(digitos);
  if (!wid?._serialized) {
    // Sem falar com o servidor do WhatsApp, todo número parece não existir.
    if (!(await comSinal(sessao))) throw erroHttp(409, 'WhatsApp desconectado.');
    throw erroHttp(404, 'Este número não tem WhatsApp.');
  }
  const serial = normalizarChatId(wid._serialized);
  if (!serial.endsWith('@lid')) return serial;
  const pn = await telefoneDoLid(sessao, serial);
  if (pn) {
    sessao.lids?.set(serial, pn);
    return pn;
  }
  return `${digitos}@c.us`;
}

/** Estados em que o WhatsApp Web está aberto, mas não fala com o servidor dele (internet caiu, por exemplo). */
const SEM_SINAL = new Set(['TIMEOUT', 'OPENING', 'UNLAUNCHED', 'PAIRING', 'PROXYBLOCK', 'UNPAIRED', 'UNPAIRED_IDLE']);

/** Sem resposta clara vale sim: quem decide é o próprio envio. */
async function comSinal(sessao) {
  const estado = await comLimite(Promise.resolve(sessao.client?.getState?.()), 5_000).catch(() => null);
  return !SEM_SINAL.has(String(estado || '').toUpperCase());
}

async function resolverChat(sessao, telefone) {
  exigirConectado(sessao);
  return destinoEnvio(sessao, '', telefone);
}

async function confirmarEnvio(client, destino, conteudo, opcoes) {
  try {
    return await client.sendMessage(destino, conteudo, { sendSeen: false, ...opcoes }) || null;
  } catch (err) {
    const textoErro = err instanceof Error ? err.message : String(err);
    // O WhatsApp já entregou a mensagem e só falhou ao devolver o identificador.
    if (/reading ['"]id['"]/.test(textoErro)) return null;
    throw err;
  }
}

function textoJaNaConversa(lista, corpo, haMs = 20_000) {
  const agora = Date.now();
  // O WhatsApp pode ajeitar espaços e quebras de linha do que recebe.
  const limpo = (texto) => String(texto || '').replace(/\s+/g, ' ').trim();
  return lista.some((item) => item.deMim && agora - item.em < haMs && limpo(item.texto) === limpo(corpo));
}

/** Relê a conversa pelos dois endereços do contato (o número e o id interno do WhatsApp) e devolve os dois. */
async function relerConversa(sessao, chatId) {
  await garantirPagina(sessao);
  const ids = new Set(idsRelacionados(sessao, chatId));
  if (!chatId.endsWith('@g.us')) {
    for (const par of await sessao.client.getContactLidAndPhone([chatId]) || []) {
      for (const id of [par?.lid, par?.pn]) if (id) ids.add(normalizarChatId(id));
    }
  }
  for (const id of ids) {
    for (const item of await buscarMensagens(sessao.client, id)) guardarMensagem(sessao, item);
  }
  return [...ids];
}

/**
 * O envio deu erro no meio: a mensagem está na conversa? Lança quando não dá
 * para saber, e aí quem chama não pode mandar de novo.
 */
async function estaNaConversa(sessao, chatId, texto, haMs) {
  let ids;
  try {
    sessao.hook = false;
    ids = await comLimite(relerConversa(sessao, chatId), 60_000);
  } catch (err) {
    console.error(`[${sessao.clinicaId}] conversa não conferida: ${paraLog(err)}`);
    throw erroHttp(503, FRASE_INTERROMPIDO);
  }
  return textoJaNaConversa(juntarMensagens(sessao, ...ids), texto, haMs);
}

async function enviar(sessao, { chatId, telefone, texto, arquivo, citacao, voz }) {
  exigirConectado(sessao);
  await garantirPagina(sessao);
  const origem = chatValido(chatId) ? chatId : '';
  const destino = await destinoEnvio(sessao, origem, telefone);
  const corpo = String(texto || '').trim();
  if (corpo.length > 4000) throw erroHttp(400, 'A mensagem passa de 4000 caracteres.');
  if (citacao != null && citacao !== '' && !mensagemValida(citacao)) throw erroHttp(400, 'Mensagem inválida.');
  const responder = typeof citacao === 'string' && citacao ? { quotedMessageId: citacao } : {};
  const comoVoz = voz === true ? { sendAudioAsVoice: true } : {};

  const mandar = () => {
    if (arquivo && typeof arquivo === 'object') {
      const { mimetype, data, nome } = arquivo;
      if (typeof mimetype !== 'string' || typeof data !== 'string' || !data) throw erroHttp(400, 'Arquivo inválido.');
      const midia = new MessageMedia(mimetype, data, typeof nome === 'string' ? nome.slice(0, 120) : undefined);
      return confirmarEnvio(sessao.client, destino, midia, { ...(corpo ? { caption: corpo } : {}), ...responder, ...comoVoz });
    }
    if (!corpo) throw erroHttp(400, 'Escreva uma mensagem.');
    return confirmarEnvio(sessao.client, destino, corpo, { ...responder, ...comoVoz });
  };

  let msg;
  const inicio = Date.now();
  try {
    msg = await mandar();
  } catch (err) {
    if (!erroDePagina(err)) throw err;
    // Só manda de novo o que se sabe que não foi. Anexo sem legenda não dá para procurar: a pessoa confere.
    if (!corpo) throw erroHttp(503, FRASE_INTERROMPIDO);
    if (!(await estaNaConversa(sessao, destino, corpo, Date.now() - inicio + 20_000))) msg = await mandar();
  }
  if (msg) guardarMensagem(sessao, msg);
  if (!msg) await espera(800);
  const ids = [...new Set([origem, destino].filter(Boolean))];
  for (const id of ids) {
    try {
      const recentes = await buscarMensagens(sessao.client, id);
      for (const item of recentes) guardarMensagem(sessao, item);
    } catch {
      // A conversa aberta ainda mostra o que já estava em cache.
    }
  }
  const lista = juntarMensagens(sessao, ...idsRelacionados(sessao, origem || destino), ...idsRelacionados(sessao, destino));
  if (!msg && corpo && !textoJaNaConversa(lista, corpo)) {
    guardarMensagem(sessao, {
      id: `local-${Date.now()}`,
      fromMe: true,
      to: origem || destino,
      body: corpo,
      timestamp: Math.floor(Date.now() / 1000),
      type: 'chat',
      ack: 0,
    });
  }
  sessao.conversasEm = 0;
  return { ok: true, chatId: origem || destino };
}

async function apagar(sessao, { chatId, msg, paraTodos }) {
  exigirConectado(sessao);
  await garantirPagina(sessao);
  const id = typeof msg === 'string' ? msg : '';
  if (!mensagemValida(id)) throw erroHttp(400, 'Mensagem inválida.');
  let alvo = null;
  try {
    alvo = await sessao.client.getMessageById(id);
  } catch {
    alvo = null;
  }
  if (!alvo) throw erroHttp(404, 'Mensagem não encontrada.');
  const todos = paraTodos === true;
  await alvo.delete(todos);
  const procurado = chatValido(chatId) ? chatId : '';
  const existente = [...sessao.mensagens.values()].flat().find((item) => item.id === id);
  const conversa = procurado || existente?.chatId || normalizarChatId(valorId(alvo.to || alvo.from || ''));
  if (todos) {
    for (const [chave, lista] of sessao.mensagens) {
      const achado = lista.find((item) => item.id === id);
      if (!achado) continue;
      Object.assign(achado, { texto: '', tipo: 'chat', temMidia: false, arquivo: null, apagada: true, citacao: null });
      sessao.mensagens.set(chave, lista);
    }
    if (chatValido(conversa)) {
      guardarMensagem(sessao, {
        id,
        chatId: conversa,
        fromMe: existente?.deMim ?? !!alvo.fromMe,
        body: '',
        type: 'revoked',
        timestamp: Math.floor((existente?.em || Date.now()) / 1000),
        ack: existente?.ack ?? null,
        apagada: true,
      });
    }
  } else {
    for (const [chave, lista] of sessao.mensagens) {
      if (lista.some((item) => item.id === id)) sessao.mensagens.set(chave, lista.filter((item) => item.id !== id));
    }
    await repositorio.apagarMensagem(sessao.clinicaId, id).catch((err) => {
      console.error(`[${sessao.clinicaId}] mensagem não apagada do histórico:`, paraLog(err));
    });
  }
  sessao.conversasEm = 0;
  return { ok: true };
}

// ---------------------------------------------------------------------
// Agendador (as regras estão em lib/agendador.mjs)
// ---------------------------------------------------------------------

/** Texto igual ao que acabou de sair só pode ser ele mesmo; a folga cobre a diferença entre os relógios. */
const MESMA_MENSAGEM_MS = 10 * 60_000;

/**
 * Manda uma mensagem automática ou agendada. Quando lança, a mensagem não saiu
 * e pode ser refeita, a não ser que a frase seja a de envio interrompido: aí
 * não deu para saber, e ninguém repete.
 */
async function enviarAutomatico(sessao, telefone, texto) {
  // Intervalo entre envios automáticos para o número não ser marcado como spam.
  await espera(4000 + Math.random() * 5000);
  const chatId = await comLimite(garantirPagina(sessao).then(() => resolverChat(sessao, telefone)), 60_000);
  let msg = null;
  try {
    msg = await comLimite(confirmarEnvio(sessao.client, chatId, texto, {}), 90_000);
  } catch (err) {
    console.error(`[${sessao.clinicaId}] envio sem confirmação: ${paraLog(err)}`);
    if (!(await estaNaConversa(sessao, chatId, texto, MESMA_MENSAGEM_MS))) {
      // Passou do prazo sem responder: ainda pode sair a qualquer momento, mesmo não estando na conversa.
      if (err?.demorou) throw erroHttp(503, FRASE_INTERROMPIDO);
      throw err;
    }
  }
  if (msg) guardarMensagem(sessao, msg);
  sessao.conversasEm = 0;
}

const agendador = criarAgendador({
  repositorio,
  enviar: (c, telefone, texto) => enviarAutomatico(c.sessao, telefone, texto),
  // A frase aparece no Histórico da tela: só entra nela o que foi escrito para pessoas.
  fraseDaFalha: (err) => fraseParaTela(err, 'Não foi possível enviar.'),
  registrar: (clinicaId, etapa, err) => console.error(`[${clinicaId}] ${etapa}: ${paraLog(err)}`),
});

const OUTRO_COMPUTADOR_A_CADA_MS = 10 * 60_000;
let agendadorRodando = false;

async function rodarAgendador() {
  if (!AGENDADOR_ATIVO || agendadorRodando) return;
  agendadorRodando = true;
  try {
    for (const [clinicaId, sessao] of [...sessoes]) {
      if (!/^\d+$/.test(clinicaId)) continue;
      try {
        if (sessao.status !== 'conectado') {
          await agendador.soltarPresas(clinicaId);
          continue;
        }
        // Sem internet o envio falharia três vezes e a mensagem se perderia: espera o WhatsApp voltar a responder.
        const ligado = async () => sessao.status === 'conectado' && ehAtual(sessao) && comSinal(sessao);
        const pausa = await ligado()
          ? (await agendador.processarClinica(clinicaId, {
            sessao, ligado, reserva: { nome: sessao.nome, telefone: sessao.numero }, memoria: sessao.diario,
          })).espera
          : 'sem_sinal';
        if (pausa !== sessao.pausa) console.log(`[${clinicaId}] automáticas e agendadas: ${pausa ? `esperando (${pausa})` : 'em dia'}`);
        sessao.pausa = pausa;
        if (Date.now() - sessao.outroEm > OUTRO_COMPUTADOR_A_CADA_MS) {
          sessao.outroEm = Date.now();
          sessao.outro = await repositorio.outroComputador(clinicaId);
        }
      } catch (err) {
        console.error(`[${clinicaId}] agendador:`, paraLog(err));
      }
    }
  } finally {
    agendadorRodando = false;
  }
}

// ---------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------

function lerCorpo(req, limite) {
  return new Promise((resolve, reject) => {
    const partes = [];
    let tamanho = 0;
    req.on('data', (pedaco) => {
      tamanho += pedaco.length;
      if (tamanho > limite) {
        reject(erroHttp(413, 'Arquivo grande demais.'));
        req.destroy();
        return;
      }
      partes.push(pedaco);
    });
    req.on('end', () => {
      if (!partes.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(partes).toString('utf8')));
      } catch {
        reject(erroHttp(400, 'JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

function responder(res, status, dados) {
  const corpo = JSON.stringify(dados);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(corpo),
  });
  res.end(corpo);
}

let ultimoErroHttp = { linha: '', em: 0 };

/** A tela repete a mesma consulta a cada poucos segundos: a mesma linha entra no log uma vez por minuto. */
function registrarErroHttp(linha) {
  const agora = Date.now();
  if (linha === ultimoErroHttp.linha && agora - ultimoErroHttp.em < 60_000) return;
  ultimoErroHttp = { linha, em: agora };
  console.error(linha);
}

const servidor = createServer(async (req, res) => {
  try {
    // A base só serve para separar caminho e consulta; o endereço de escuta pode ser IPv6.
    const url = new URL(req.url || '/', 'http://localhost');
    // Única rota sem segredo: diz só que o processo está de pé. Nada de sessão,
    // telefone, conversa ou QR passa por aqui.
    if (req.method === 'GET' && url.pathname === '/saude') {
      responder(res, 200, { ok: true });
      return;
    }
    if (!segredoOk(req.headers['x-ortus-whatsapp-secret'])) {
      responder(res, 401, { erro: 'Segredo inválido.' });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/diagnostico') {
      return responder(res, 200, await diagnosticarNavegador());
    }
    const partes = url.pathname.split('/').filter(Boolean);
    const clinicaId = partes[0] === 'sessoes' ? chaveDaClinica(partes[1]) : null;
    if (!clinicaId) {
      responder(res, 404, { erro: 'Rota não encontrada.' });
      return;
    }
    const acao = partes[2] || '';
    const sessao = sessoes.get(clinicaId);

    if (req.method === 'POST' && acao === 'iniciar') return responder(res, 200, await abrirSessao(clinicaId));
    if (req.method === 'GET' && !acao) {
      if (sessao) sessao.vistaEm = Date.now();
      return responder(res, 200, resumo(sessao));
    }
    if (req.method === 'DELETE' && !acao) return responder(res, 200, await encerrar(clinicaId));

    if (req.method === 'GET' && acao === 'conversas') {
      return responder(res, 200, await listarConversas(clinicaId, sessao));
    }
    if (req.method === 'GET' && acao === 'mensagens') {
      const chatId = url.searchParams.get('chat') || '';
      if (!chatValido(chatId)) throw erroHttp(400, 'Conversa inválida.');
      return responder(res, 200, await listarMensagens(clinicaId, sessao, chatId, url.searchParams.get('lida') === '1'));
    }
    if (req.method === 'GET' && acao === 'midia') {
      const mensagemId = url.searchParams.get('msg') || '';
      if (!mensagemValida(mensagemId)) throw erroHttp(400, 'Mensagem inválida.');
      return responder(res, 200, await baixarMidia(sessao, mensagemId));
    }
    if (req.method === 'GET' && acao === 'resolver') {
      return responder(res, 200, { chatId: await resolverChat(sessao, url.searchParams.get('telefone') || '') });
    }
    if (req.method === 'POST' && acao === 'enviar') {
      const corpo = await lerCorpo(req, CORPO_MAXIMO_MIDIA);
      if (!corpo.arquivo && JSON.stringify(corpo).length > CORPO_MAXIMO) throw erroHttp(413, 'Mensagem grande demais.');
      return responder(res, 200, await enviar(sessao, corpo));
    }
    if (req.method === 'POST' && acao === 'excluir') {
      const corpo = await lerCorpo(req, CORPO_MAXIMO);
      return responder(res, 200, await apagar(sessao, corpo));
    }

    responder(res, 404, { erro: 'Rota não encontrada.' });
  } catch (err) {
    const informado = err && typeof err === 'object' && 'status' in err ? Number(err.status) : 500;
    const status = Number.isInteger(informado) && informado >= 400 && informado <= 599 ? informado : 500;
    const publica = Boolean(err && typeof err === 'object' && err.publica === true);
    // O caminho vai para o log sem a consulta: nela viajam telefone e id de conversa.
    if (!publica && !erroDePagina(err)) {
      registrarErroHttp(`${req.method} ${String(req.url || '').split('?')[0]}: ${paraLog(err)}`);
    }
    responder(res, status, { erro: fraseParaTela(err, 'Falha no WhatsApp.') });
  }
});

servidor.listen(PORTA, HOST, () => {
  console.log(`WhatsApp Ortus em http://${HOST.includes(':') ? `[${HOST}]` : HOST}:${PORTA}`);
  if (EXPOSTO) {
    console.warn(`ATENÇÃO: o serviço do WhatsApp escuta em ${HOST}, fora de 127.0.0.1 (WHATSAPP_GATEWAY_EXPOSE=1). Só o segredo protege as conversas: publique esta porta apenas em rede interna ou atrás de TLS.`);
    if (SEGREDO.length < 32) {
      console.warn('ATENÇÃO: o segredo tem menos de 32 caracteres. Fora de 127.0.0.1, gere um maior (openssl rand -hex 32).');
    }
  } else if (HOST_PEDIDO && HOST_PEDIDO !== HOST) {
    console.warn(`WHATSAPP_GATEWAY_HOST=${HOST_PEDIDO} foi ignorado: o serviço escuta só em 127.0.0.1. Para sair do loopback, defina também WHATSAPP_GATEWAY_EXPOSE=1.`);
  }
  if (!EXPOSTO && process.env.PORT && !process.env.WHATSAPP_GATEWAY_PORT) {
    console.warn('PORT foi ignorado: fora do modo exposto a porta vem de WHATSAPP_GATEWAY_PORT (padrão 3920).');
  }
  if (AGENDADOR_ATIVO) {
    void repositorio.verificar().catch((err) => {
      console.warn(`Banco ${repositorio.modalidade === 'local' ? 'local' : 'do servidor'} indisponível:`, paraLog(err));
    });
  }
  void restaurarSessoesSalvas().catch((err) => {
    console.error('Sessões salvas não restauradas:', paraLog(err));
  });
  setInterval(() => {
    void religarCaidas();
    void rodarAgendador();
  }, 60_000);
});

// A biblioteca do WhatsApp deixa promessas soltas que falham quando um navegador fecha (no Windows, até ao
// apagar a pasta da sessão). Uma clínica que desconecta não pode derrubar o serviço das outras.
process.on('unhandledRejection', (err) => {
  console.error('falha fora de hora:', paraLog(err));
});
