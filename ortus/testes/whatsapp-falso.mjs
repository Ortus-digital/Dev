// Peças de mentira para os testes do WhatsApp: a biblioteca (que não é instalada com o projeto), a nuvem
// e o servidor HTTP. O serviço (services/whatsapp/server.mjs) roda com o código de verdade, sem abrir
// porta, navegador nem internet.
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---------------------------------------------------------------------
// Nuvem: o pedaço do PostgREST que o serviço usa
// ---------------------------------------------------------------------

const comparar = (a, b) => {
  if (typeof a === 'number' || typeof b === 'number') return Number(a) - Number(b);
  const [x, y] = [Date.parse(a), Date.parse(b)];
  // Data é comparada como instante: no banco `…Z` e `…+00:00` são a mesma hora.
  if (Number.isFinite(x) && Number.isFinite(y) && /^\d{4}-/.test(String(a))) return x - y;
  return String(a) < String(b) ? -1 : Number(String(a) !== String(b));
};

const itens = (lista) => lista.slice(1, -1).match(/"[^"]*"|[^,]+/g)?.map((v) => v.replace(/^"|"$/g, '')) || [];

function passa(linha, coluna, regra) {
  // or=(coluna.regra,coluna.regra): basta uma.
  if (coluna === 'or') return regra.slice(1, -1).split(',').some((uma) => passa(linha, uma.slice(0, uma.indexOf('.')), uma.slice(uma.indexOf('.') + 1)));
  const [, op, alvo] = /^(not\.is|eq|neq|gte|gt|lte|lt|in|like)\.(.*)$/s.exec(regra);
  const valor = linha[coluna];
  if (op === 'not.is') return valor != null;
  if (valor == null) return false;
  switch (op) {
    case 'eq': return String(valor) === alvo;
    case 'neq': return String(valor) !== alvo;
    case 'in': return itens(alvo).includes(String(valor));
    case 'like': return alvo.endsWith('*') ? String(valor).startsWith(alvo.slice(0, -1)) : String(valor) === alvo;
    case 'gte': return comparar(valor, alvo) >= 0;
    case 'gt': return comparar(valor, alvo) > 0;
    case 'lte': return comparar(valor, alvo) <= 0;
    default: return comparar(valor, alvo) < 0;
  }
}

const COMANDOS = new Set(['select', 'order', 'limit', 'offset', 'on_conflict']);
/** O que cada tabela não deixa repetir. */
const UNICAS = { whatsapp_envios: ['clinica_id', 'chave'], lembretes_agenda: ['agendamento_id', 'canal'] };

export function criarNuvem({ url = 'https://nuvem.teste', agora = () => Date.now() } = {}) {
  let proximo = 1;
  const nuvem = { url, fora: false, pedidos: [], recusar: null, aceita: new Map() };
  nuvem.tabelas = {
    clinicas: [], configuracoes_clinica: [], pacientes: [], agendamentos: [], whatsapp_envios: [], whatsapp_agendadas: [], lembretes_agenda: [],
  };
  const carimbo = () => new Date(agora()).toISOString().replace('Z', '+00:00');

  nuvem.por = (tabela, linha) => {
    const nova = { id: proximo++, created_at: carimbo(), updated_at: carimbo(), ...linha };
    nuvem.tabelas[tabela].push(nova);
    return nova;
  };

  /** Alguém mudou a consulta. Trocar o horário apaga a marca de lembrete, como o gatilho do banco faz. */
  nuvem.mudar = (ag, dados) => {
    if (dados.data_hora && Date.parse(dados.data_hora) !== Date.parse(ag.data_hora)) {
      nuvem.tabelas.lembretes_agenda = nuvem.tabelas.lembretes_agenda.filter((l) => String(l.agendamento_id) !== String(ag.id));
    }
    return Object.assign(ag, dados, { updated_at: carimbo() });
  };

  function tratar(metodo, caminho, busca, corpo, preferencia) {
    if (caminho === 'rpc/clinica_aceita_escrita') return { status: 200, dados: nuvem.aceita.get(String(corpo.p_clinica)) ?? true };
    const tabela = nuvem.tabelas[caminho];
    const filtros = [...busca].filter(([k]) => !COMANDOS.has(k));
    let linhas = tabela.filter((l) => filtros.every(([coluna, regra]) => passa(l, coluna, regra)));

    if (metodo === 'POST') {
      const chaves = UNICAS[caminho] || [];
      const igual = chaves.length ? tabela.find((l) => chaves.every((c) => String(l[c]) === String(corpo[c]))) : null;
      if (igual && /ignore-duplicates/.test(preferencia)) return { status: 200, dados: [] };
      if (igual) {
        Object.assign(igual, corpo, { updated_at: carimbo() });
        return { status: 200, dados: [igual] };
      }
      return { status: 201, dados: [nuvem.por(caminho, corpo)] };
    }
    if (metodo === 'PATCH') {
      for (const l of linhas) Object.assign(l, corpo, { updated_at: carimbo() });
      return { status: 200, dados: linhas.map((l) => ({ ...l })) };
    }
    const total = linhas.length;
    for (const parte of (busca.get('order') || '').split(',').filter(Boolean).reverse()) {
      const [coluna, sentido] = parte.split('.');
      linhas = [...linhas].sort((a, b) => comparar(a[coluna], b[coluna]) * (sentido === 'desc' ? -1 : 1));
    }
    const inicio = Number(busca.get('offset') || 0);
    linhas = linhas.slice(inicio, inicio + Math.min(Number(busca.get('limit') || 1000), 1000));
    const comPaciente = /pacientes\(/.test(busca.get('select') || '');
    // Como no banco: só vem o que foi pedido.
    const pedidas = (busca.get('select') || '*').replace(/\w+\([^)]*\)/g, '').split(',').filter(Boolean);
    const so = (l) => (pedidas.includes('*') ? { ...l } : Object.fromEntries(pedidas.map((c) => [c, l[c]])));
    return {
      status: 200,
      total,
      dados: linhas.map((l) => (comPaciente ? { ...so(l), pacientes: nuvem.tabelas.pacientes.find((p) => p.id === l.paciente_id) || null } : so(l))),
    };
  }

  nuvem.fetch = async (entrada, { method = 'GET', body, headers = {} } = {}) => {
    const u = new URL(String(entrada));
    if (u.origin !== nuvem.url) throw new Error(`pedido fora da nuvem de teste: ${u.origin}`);
    const caminho = u.pathname.replace('/rest/v1/', '');
    nuvem.pedidos.push(`${method} ${caminho}${decodeURIComponent(u.search)}`);
    if (nuvem.fora) throw new TypeError('fetch failed');
    const recusa = nuvem.recusar?.(method, caminho);
    if (recusa) return new Response(JSON.stringify(recusa.corpo || {}), { status: recusa.status });
    const cabecalhos = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const r = tratar(method, caminho, u.searchParams, body ? JSON.parse(body) : null, cabecalhos.prefer || '');
    return new Response(JSON.stringify(r.dados), { status: r.status, headers: { 'content-range': `0-0/${r.total ?? '*'}` } });
  };
  return nuvem;
}

// ---------------------------------------------------------------------
// Biblioteca do WhatsApp
// ---------------------------------------------------------------------

/** Tudo o que o teste controla: como abre, o que cada número responde e o que está nas conversas. */
export const zap = {
  clientes: [],
  aoAbrir: null,
  /** Número → o que acontece ao mandar para ele. */
  aoMandar: null,
  semWhatsapp: new Set(),
  enviadas: [],
  conversa: new Map(),
};

class ClienteFalso extends EventEmitter {
  constructor(opcoes) {
    super();
    this.clinicaId = opcoes.authStrategy.clientId;
    this.estado = 'CONNECTED';
    this.saiuDaConta = false;
    this.fechado = false;
    this.paginaMorta = false;
    this.pupBrowser = null;
    this.pupPage = null;
    zap.clientes.push(this);
  }

  async initialize() {
    const processo = { exitCode: null, signalCode: null, kill: () => { processo.signalCode = 'SIGKILL'; } };
    this.processo = processo;
    const cliente = this;
    this.pupBrowser = { process: () => processo, pages: async () => { if (cliente.paginaMorta) throw new Error('Target closed'); return []; } };
    this.pupPage = {
      isClosed: () => cliente.fechado,
      evaluate: async (fn, ...args) => {
        if (cliente.paginaMorta || cliente.fechado) throw new Error('Protocol error: Session closed.');
        const codigo = String(fn);
        // Leitura da conversa: a única função que recebe um argumento.
        if (args.length) return (zap.conversa.get(args[0]) || []).map((m) => ({ ...m }));
        if (codigo.includes('hasSynced')) return null;
        if (codigo.includes('__ortusFila')) return codigo.includes('splice(0)') ? [] : true;
        return true;
      },
    };
    this.info = { wid: { user: `55119000${this.clinicaId}` }, pushname: `Clínica ${this.clinicaId}` };
    await zap.aoAbrir?.(this);
  }

  /** Sessão que já estava ligada a um celular. */
  conectar() {
    this.emit('authenticated');
    this.emit('ready');
  }

  async destroy() {
    if (this.travado) await new Promise(() => {});
    this.fechado = true;
    if (this.processo) this.processo.exitCode = 0;
  }

  async logout() { this.saiuDaConta = true; }
  async attachEventListeners() {}
  async getState() { return this.estado; }
  async getNumberId(digitos) { return zap.semWhatsapp.has(digitos) ? null : { _serialized: `${digitos}@c.us` }; }
  async getContactLidAndPhone(ids) { return ids.map((id) => ({ pn: id, lid: `lid-${id.split('@')[0]}@lid` })); }

  /** `conteudo` é o texto, ou o arquivo com a legenda nas opções. */
  async sendMessage(destino, conteudo, opcoes = {}) {
    const numero = destino.split('@')[0];
    const anexo = typeof conteudo === 'string' ? null : conteudo.filename;
    const texto = typeof conteudo === 'string' ? conteudo : opcoes.caption || '';
    const agora = Math.floor(Date.now() / 1000);
    const guardar = () => {
      zap.enviadas.push({ clinica: this.clinicaId, numero, texto, ...(anexo ? { anexo } : {}) });
      const id = `lid-${numero}@lid`;
      const mensagem = { id: `true_${id}_${zap.enviadas.length}`, chatId: id, fromMe: true, from: 'eu', to: id, body: texto, type: anexo ? 'document' : 'chat', hasMedia: Boolean(anexo), timestamp: agora, ack: 1 };
      zap.conversa.set(id, [...(zap.conversa.get(id) || []), mensagem]);
      return mensagem;
    };
    const roteiro = zap.aoMandar?.(numero, texto);
    if (roteiro) return roteiro({ guardar, cliente: this });
    return guardar();
  }
}

// ---------------------------------------------------------------------
// O serviço de verdade, sobre as peças acima
// ---------------------------------------------------------------------

const PECAS = {
  'whatsapp-web.js': `const f = globalThis.__zapFalso; module.exports = { Client: f.Cliente, LocalAuth: class { constructor(o) { this.clientId = o.clientId; } }, MessageMedia: class { constructor(mimetype, data, filename) { Object.assign(this, { mimetype, data, filename }); } } };`,
  qrcode: `module.exports = { toDataURL: async (texto) => 'data:image/png;base64,' + texto };`,
};

function trocarPecas() {
  registerHooks({
    resolve(pedido, contexto, seguir) {
      if (PECAS[pedido]) return { url: `peca:${pedido}`, format: 'commonjs', shortCircuit: true };
      if (pedido === 'node:http' && contexto.parentURL?.endsWith('/services/whatsapp/server.mjs')) return { url: 'peca:http', format: 'module', shortCircuit: true };
      return seguir(pedido, contexto);
    },
    load(url, contexto, seguir) {
      if (url === 'peca:http') return { format: 'module', source: 'export const createServer = (tratar) => globalThis.__zapFalso.servidor(tratar);', shortCircuit: true };
      if (url.startsWith('peca:')) return { format: 'commonjs', source: PECAS[url.slice(5)], shortCircuit: true };
      return seguir(url, contexto);
    },
  });
}

/** Sobe o serviço uma vez por processo de teste. Devolve o que o site faria: `pedir(metodo, caminho, corpo)`. */
export async function ligarServico(nuvem, { sessoesSalvas = [] } = {}) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-zap-'));
  for (const id of sessoesSalvas) fs.mkdirSync(path.join(pasta, `session-${id}`));
  const segredo = 'segredo-de-teste';
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: nuvem.url,
    SUPABASE_SERVICE_ROLE_KEY: 'chave-de-teste',
    WHATSAPP_GATEWAY_SECRET: segredo,
    WHATSAPP_GATEWAY_HOST: '127.0.0.1',
    WHATSAPP_GATEWAY_PORT: '3920',
    WHATSAPP_GATEWAY_EXPOSE: '0',
    WHATSAPP_DATA_DIR: pasta,
    WHATSAPP_MAX_SESSOES: '50',
    ORTUS_LOCAL_DB: '',
  });
  let tratar = null;
  globalThis.__zapFalso = {
    Cliente: ClienteFalso,
    servidor: (funcao) => {
      tratar = funcao;
      return { listen: (_porta, _host, pronto) => pronto() };
    },
  };
  globalThis.fetch = nuvem.fetch;
  trocarPecas();
  await import('../services/whatsapp/server.mjs');

  async function pedir(metodo, caminho, corpo) {
    const req = Object.assign(Readable.from(corpo ? [Buffer.from(JSON.stringify(corpo))] : []), {
      method: metodo, url: caminho, headers: { 'x-ortus-whatsapp-secret': segredo },
    });
    return new Promise((resolve) => {
      let status = 0;
      void tratar(req, { writeHead: (s) => { status = s; }, end: (texto) => resolve({ status, dados: JSON.parse(texto) }) });
    });
  }
  return { pedir, pasta, apagar: () => fs.rmSync(pasta, { recursive: true, force: true }) };
}
