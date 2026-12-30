'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const PORTA_CONTROLE = 3923;
const MAX_WORKERS = 4;

function portaLivre() {
  return new Promise((resolve, reject) => {
    const servidor = net.createServer();
    servidor.unref();
    servidor.on('error', reject);
    servidor.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
      const { port } = servidor.address();
      servidor.close(() => resolve(port));
    });
  });
}

function esperarHttp(url, timeoutMs = 25_000) {
  const inicio = Date.now();
  return new Promise((resolve, reject) => {
    const tentar = async () => {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
        if (r.ok) return resolve(true);
      } catch { /* ainda subindo */ }
      if (Date.now() - inicio > timeoutMs) return reject(new Error(`Sem resposta em ${url}`));
      setTimeout(tentar, 300);
    };
    void tentar();
  });
}

function lerConfig(arquivo) {
  try { return JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch { return null; }
}

function gravarConfig(arquivo, config) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  fs.writeFileSync(arquivo, JSON.stringify(config, null, 2), { mode: 0o600 });
}

/**
 * Núcleo do auxiliar (sem Electron): guarda a configuração local, sobe o
 * gateway Baileys na porta livre e faz o túnel de comandos/consultas com o Ortus.
 */
function criarAgente({ dados, gatewayScript, versao = '0.1.0', portaControle = PORTA_CONTROLE, log = () => {} }) {
  const arquivoConfig = path.join(dados, 'config.json');
  const pastaSessao = path.join(dados, 'wwebjs');
  const estado = {
    config: lerConfig(arquivoConfig),
    filho: null,
    portaGateway: 0,
    relayAtivo: false,
    geracaoRelay: 0,
    servidorControle: null,
    erro: '',
    pareando: null,
    iniciando: null,
  };

  function status() {
    return {
      ok: true,
     versao,
      pareado: Boolean(estado.config?.token && estado.config?.servidor),
      servidor: estado.config?.servidor || '',
      clinicaId: estado.config?.clinicaId || '',
      clinicaNome: estado.config?.clinicaNome || null,
      gateway: Boolean(estado.filho && estado.filho.exitCode === null),
      erro: estado.erro || null,
    };
  }

  function pararGateway() {
    estado.relayAtivo = false;
    if (estado.filho) {
      const filho = estado.filho;
      estado.filho = null;
      try {
        if (process.platform === 'win32') spawn('taskkill', ['/pid', String(filho.pid), '/f', '/t'], { windowsHide: true });
        else filho.kill('SIGTERM');
      } catch { /* já saiu */ }
    }
  }

  function iniciarGateway() {
    const config = estado.config;
    if (!config?.token || !config?.servidor) return Promise.resolve(false);
    if (estado.iniciando) return estado.iniciando;
    if (estado.filho && estado.filho.exitCode === null) return Promise.resolve(true);
    if (!fs.existsSync(gatewayScript)) {
      estado.erro = 'O serviço do WhatsApp não foi encontrado na instalação do auxiliar.';
      log(estado.erro);
      return Promise.resolve(false);
    }
    estado.iniciando = portaLivre().then((porta) => {
      estado.portaGateway = porta;
      const segredo = config.segredo || crypto.randomBytes(32).toString('hex');
      if (config.segredo !== segredo) {
        config.segredo = segredo;
        gravarConfig(arquivoConfig, config);
      }
      fs.mkdirSync(pastaSessao, { recursive: true });
      const env = {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        NODE_ENV: 'production',
        WHATSAPP_ENGINE: 'baileys',
        WHATSAPP_REPOSITORIO: 'api',
        WHATSAPP_GATEWAY_HOST: '127.0.0.1',
        WHATSAPP_GATEWAY_PORT: String(porta),
        WHATSAPP_GATEWAY_SECRET: segredo,
        WHATSAPP_DATA_DIR: pastaSessao,
        WHATSAPP_MAX_SESSOES: '5',
        WHATSAPP_CLINICA_UNICA: String(config.clinicaId || ''),
        ORTUS_AGENTE_URL: config.servidor,
        ORTUS_AGENTE_TOKEN: config.token,
        ORTUS_AGENTE_CLINICA: String(config.clinicaId || ''),
        ORTUS_LOCAL_DB: '',
      };
      delete env.PORT;
      delete env.HOSTNAME;
      delete env.DATABASE_URL;
      const filho = spawn(process.execPath, [gatewayScript], {
        cwd: path.dirname(gatewayScript),
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      estado.filho = filho;
      filho.stdout?.on('data', (d) => log(`gateway: ${String(d).trimEnd()}`));
      filho.stderr?.on('data', (d) => log(`gateway: ${String(d).trimEnd()}`));
      filho.on('exit', (codigo) => {
        if (estado.filho === filho) estado.filho = null;
        if (!estado.relayAtivo) return;
        log(`gateway saiu (${codigo}); religando em 2s`);
        setTimeout(() => { if (estado.relayAtivo) void garantirGateway().catch(() => {}); }, 2000);
      });
      return esperarHttp(`http://127.0.0.1:${porta}/saude`).then(() => true).catch((err) => {
        estado.erro = 'O WhatsApp ainda está abrindo. Tente de novo em alguns segundos.';
        log(`gateway não subiu: ${err.message}`);
        return false;
      });
    }).finally(() => { estado.iniciando = null; });
    return estado.iniciando;
  }

  async function garantirGateway() {
    if (estado.filho && estado.filho.exitCode === null && estado.portaGateway) {
      try {
        const r = await fetch(`http://127.0.0.1:${estado.portaGateway}/saude`, { signal: AbortSignal.timeout(1000) });
        if (r.ok) return true;
      } catch { /* caiu */ }
    }
    return iniciarGateway();
  }

  async function encaminhar(comando) {
    const porta = estado.portaGateway;
    const segredo = estado.config?.segredo || '';
    if (!porta || !segredo) return { status: 503, dados: { erro: 'O WhatsApp ainda está abrindo. Tente de novo em alguns segundos.' } };
    try {
      const r = await fetch(`http://127.0.0.1:${porta}${comando.path}`, {
        method: comando.method || 'GET',
        headers: { 'content-type': 'application/json', 'x-ortus-whatsapp-secret': segredo },
        body: comando.body === undefined || comando.body === null || comando.method === 'GET' ? undefined : JSON.stringify(comando.body),
        signal: AbortSignal.timeout(90_000),
      });
      const texto = await r.text();
      let dados;
      try { dados = texto ? JSON.parse(texto) : {}; } catch { dados = { erro: 'Resposta inválida do WhatsApp.' }; }
      return { status: r.status, dados };
    } catch (err) {
      log(`comando falhou: ${err instanceof Error ? err.message : err}`);
      return { status: 503, dados: { erro: 'O WhatsApp ainda está abrindo. Tente de novo em alguns segundos.' } };
    }
  }

  function iniciarRelay() {
    if (estado.relayAtivo) return;
    const config = estado.config;
    if (!config?.token || !config?.servidor) return;
    estado.relayAtivo = true;
    const geracao = (estado.geracaoRelay += 1);
    for (let i = 0; i < MAX_WORKERS; i += 1) {
      const laco = async () => {
        while (estado.relayAtivo && estado.geracaoRelay === geracao) {
          let comando = null;
          try {
            const r = await fetch(`${config.servidor}/api/agente/whatsapp/comandos`, {
              headers: { 'x-ortus-agente-token': config.token },
              signal: AbortSignal.timeout(35_000),
            });
            if (r.status === 401) {
              estado.erro = 'O auxiliar precisa ser pareado novamente.';
              await new Promise((resolve) => setTimeout(resolve, 3000));
              continue;
            }
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            if (estado.erro) estado.erro = '';
            const corpo = await r.json();
            comando = corpo?.comando || null;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            continue;
          }
          if (!comando) continue;
          await garantirGateway();
          const resposta = await encaminhar(comando);
          try {
            await fetch(`${config.servidor}/api/agente/whatsapp/resposta`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-ortus-agente-token': config.token },
              body: JSON.stringify({ id: comando.id, status: resposta.status, dados: resposta.dados }),
              signal: AbortSignal.timeout(10_000),
            });
          } catch {
            log('resposta do comando não chegou ao Ortus');
          }
        }
      };
      void laco();
    }
  }

  async function parear({ codigo, servidor }) {
    const texto = String(codigo || '').trim();
    const base = String(servidor || '').trim().replace(/\/$/, '');
    if (!texto) throw new Error('Código do auxiliar vazio.');
    if (!/^https?:\/\//i.test(base)) throw new Error('Endereço do Ortus inválido.');
    if (!estado.pareando) {
      estado.pareando = (async () => {
        const r = await fetch(`${base}/api/agente/whatsapp/parear`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ codigo: texto, nome: require('node:os').hostname() }),
          signal: AbortSignal.timeout(15_000),
        });
        const corpo = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(corpo?.erro || 'Não foi possível parear o auxiliar.');
        const anterior = estado.config;
        const novo = {
          servidor: base,
          token: corpo.token,
          clinicaId: String(corpo.clinicaId || ''),
          clinicaNome: corpo.clinicaNome || null,
          segredo: anterior?.segredo || crypto.randomBytes(32).toString('hex'),
        };
        const mudou = !anterior || anterior.token !== novo.token || anterior.servidor !== novo.servidor || anterior.clinicaId !== novo.clinicaId;
        estado.config = novo;
        gravarConfig(arquivoConfig, novo);
        estado.erro = '';
        if (mudou) {
          estado.relayAtivo = false;
          estado.geracaoRelay += 1;
          pararGateway();
          await new Promise((resolve) => setTimeout(resolve, 200));
          iniciarRelay();
          void garantirGateway();
        }
        return status();
      })().finally(() => { estado.pareando = null; });
    }
    return estado.pareando;
  }

  function iniciarRelaySeConfigurado() {
    if (!estado.config?.token || !estado.config?.servidor) return;
    iniciarRelay();
    void garantirGateway();
  }

  function iniciarControle() {
    const servidor = http.createServer((req, res) => {
      const cabecalhos = {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
        'access-control-allow-headers': 'Content-Type, Access-Control-Request-Private-Network',
        'access-control-allow-private-network': 'true',
      };
      const responder = (code, dados) => {
        res.writeHead(code, cabecalhos);
        res.end(JSON.stringify(dados));
      };
      if (req.method === 'OPTIONS') return responder(204, {});
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && (url.pathname === '/status' || url.pathname === '/saude')) return responder(200, status());
      if (req.method === 'POST' && url.pathname === '/parear') {
        let texto = '';
        req.on('data', (parte) => { texto += parte; if (texto.length > 8192) req.destroy(); });
        req.on('end', () => {
          let corpo = {};
          try { corpo = JSON.parse(texto || '{}'); } catch { return responder(400, { ok: false, erro: 'JSON inválido.' }); }
          parear({ codigo: corpo.codigo, servidor: corpo.servidor })
            .then((s) => responder(200, s))
            .catch((err) => {
              estado.erro = err instanceof Error ? err.message : 'Falha ao parear.';
              responder(400, { ok: false, erro: estado.erro });
            });
        });
        return;
      }
      responder(404, { ok: false, erro: 'Rota não encontrada.' });
    });
    return new Promise((resolve, reject) => {
      servidor.once('error', reject);
      servidor.listen(portaControle, '127.0.0.1', () => {
        estado.servidorControle = servidor;
        resolve(true);
      });
    });
  }

  async function iniciar() {
    await iniciarControle();
    iniciarRelaySeConfigurado();
    return status();
  }

  async function parar() {
    estado.relayAtivo = false;
    pararGateway();
    if (estado.servidorControle) {
      await new Promise((resolve) => estado.servidorControle.close(() => resolve()));
      estado.servidorControle = null;
    }
  }

  return { iniciar, parar, status, parear, pararGateway, garantirGateway };
}

module.exports = { criarAgente };
