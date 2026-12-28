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
// Nuvem: as mesmas tabelas, vistas pelo serviço (com SQL, por um `pg` de mentira) e pelo aplicativo
// (pela porta de dados da API)
// ---------------------------------------------------------------------

const comparar = (a, b) => {
  if (typeof a === 'number' || typeof b === 'number') return Number(a) - Number(b);
  const [x, y] = [Date.parse(a), Date.parse(b)];
  // Data é comparada como instante: no banco `…Z` e `…+00:00` são a mesma hora.
  if (Number.isFinite(x) && Number.isFinite(y) && /^\d{4}-/.test(String(a))) return x - y;
  return String(a) < String(b) ? -1 : Number(String(a) !== String(b));
};

/** Separa por vírgula, sem entrar em parênteses. */
const partes = (texto) => texto.split(/, (?![^(]*\))/);

/** O valor de uma expressão numa linha. `a` é a linha da tabela, `p` a do paciente ligado, `nova` a que o INSERT tentou incluir. */
function valorDe(expressao, valores, { a, p, nova } = {}) {
  let m;
  if ((m = /^\$(\d+)$/.exec(expressao))) return valores[m[1] - 1];
  if ((m = /^'(.*)'$/.exec(expressao))) return m[1];
  if (/^\d+$/.test(expressao)) return Number(expressao);
  if ((m = /^EXCLUDED\.(\w+)$/.exec(expressao))) return nova[m[1]];
  if ((m = /^coalesce\((.+), (.+)\)$/.exec(expressao))) return valorDe(m[1], valores, { a, p, nova }) ?? valorDe(m[2], valores, { a, p, nova });
  if ((m = /^split_part\((\w+), ':', (\d)\)$/.exec(expressao))) return String(a[m[1]]).split(':')[m[2] - 1] ?? '';
  if ((m = /^to_char\((\w+), 'MM-DD'\)$/.exec(expressao))) return a[m[1]] == null ? null : String(a[m[1]]).slice(5, 10);
  if ((m = /^(?:([ap])\.)?([a-z_]+)$/.exec(expressao))) return m[1] === 'p' ? p?.[m[2]] : a[m[2]];
  throw new Error(`o banco de mentira não entende: ${expressao}`);
}

function passa(condicao, valores, linha) {
  const de = (expressao) => valorDe(expressao, valores, linha);
  let m;
  if ((m = /^(.+) IS NOT NULL$/.exec(condicao))) return de(m[1]) != null;
  if ((m = /^(.+) = ANY \((.+)\)$/.exec(condicao))) return de(m[1]) != null && de(m[2]).map(String).includes(String(de(m[1])));
  if ((m = /^(.+) IN \((.+)\)$/.exec(condicao))) return partes(m[2]).map(de).includes(de(m[1]));
  if (!(m = /^(.+?) (<>|<=|>=|=|<|>) (.+)$/.exec(condicao))) throw new Error(`o banco de mentira não entende: ${condicao}`);
  const [um, outro] = [de(m[1]), de(m[3])];
  if (um == null || outro == null) return false; // como no SQL
  switch (m[2]) {
    case '=': return String(um) === String(outro);
    case '<>': return String(um) !== String(outro);
    case '<': return comparar(um, outro) < 0;
    case '<=': return comparar(um, outro) <= 0;
    case '>': return comparar(um, outro) > 0;
    default: return comparar(um, outro) >= 0;
  }
}

/** Colunas de número: o texto que o serviço manda ('20') vira 20 ao gravar, como no banco. */
const NUMEROS = new Set(['clinica_id', 'agendamento_id']);
/** O que cada tabela não deixa repetir. */
const UNICAS = { whatsapp_envios: ['clinica_id', 'chave'], lembretes_agenda: ['agendamento_id', 'canal'] };

export function criarNuvem({ url = 'https://nuvem.teste', agora = () => Date.now() } = {}) {
  let proximo = 1;
  const nuvem = { url, fora: false, recusar: null, recusarSql: null, aceita: new Map() };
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

  const igualA = (tabela, linha) => (UNICAS[tabela] ? nuvem.tabelas[tabela].find((l) => UNICAS[tabela].every((c) => String(l[c]) === String(linha[c]))) : null);
  const gravar = (linha, dados) => Object.assign(linha, dados, { updated_at: carimbo() });

  /** O bastante de SQL para services/whatsapp/lib/repositorioNuvem.mjs. O que não é daqui é erro, e não lista vazia. */
  function executar(sql, valores) {
    const texto = sql.replace(/\s+/g, ' ').trim();
    if (texto === 'SELECT 1') return [{}];
    if (texto === 'SELECT clinica_aceita_escrita($1) AS aceita') return [{ aceita: nuvem.aceita.get(String(valores[0])) ?? true }];

    let m = /^SELECT (.+?) FROM (\w+)(?: a LEFT JOIN (pacientes) p ON p\.id = a\.paciente_id)? WHERE (.+?)(?: ORDER BY (.+?))?(?: LIMIT (\d+))?$/.exec(texto);
    if (m) {
      const [, campos, tabela, ligada, onde, ordem, limite] = m;
      const condicoes = onde.split(' AND ');
      let achadas = nuvem.tabelas[tabela].map((a) => ({ a, p: ligada ? nuvem.tabelas[ligada].find((x) => x.id === a.paciente_id) : null }))
        .filter((linha) => condicoes.every((c) => passa(c, valores, linha)));
      if (campos === 'count(*) AS total') return [{ total: achadas.length }];
      for (const coluna of (ordem ? partes(ordem) : []).reverse()) achadas.sort((x, y) => comparar(valorDe(coluna, valores, x), valorDe(coluna, valores, y)));
      if (limite) achadas = achadas.slice(0, Number(limite));
      return achadas.map((linha) => Object.fromEntries(partes(campos).map((campo) => {
        const [expressao, apelido = expressao.replace(/^\w\./, '')] = campo.split(' AS ');
        return [apelido, valorDe(expressao, valores, linha)];
      })));
    }

    m = /^UPDATE (\w+) SET (.+) WHERE (.+)$/.exec(texto);
    if (m) {
      const [, tabela, mudancas, onde] = m;
      const mudam = nuvem.tabelas[tabela].filter((a) => onde.split(' AND ').every((c) => passa(c, valores, { a })));
      for (const a of mudam) gravar(a, Object.fromEntries(partes(mudancas).map((x) => x.split(' = ')).map(([coluna, valor]) => [coluna, valorDe(valor, valores, { a })])));
      return mudam;
    }

    m = /^INSERT INTO (\w+) \((.+?)\) VALUES \((.+?)\) ON CONFLICT \((.+?)\) DO (?:NOTHING|UPDATE SET (.+?))(?: RETURNING id)?$/.exec(texto);
    if (m) {
      const [, tabela, colunas, itens, chaves, mudancas] = m;
      if (chaves !== UNICAS[tabela]?.join(', ')) throw new Error(`${tabela} não tem chave única em (${chaves})`);
      const nova = Object.fromEntries(partes(colunas).map((coluna, i) => {
        const valor = valorDe(partes(itens)[i], valores);
        return [coluna, NUMEROS.has(coluna) ? Number(valor) : valor];
      }));
      const antiga = igualA(tabela, nova);
      if (!antiga) return [nuvem.por(tabela, nova)];
      if (!mudancas) return [];
      return [gravar(antiga, Object.fromEntries(partes(mudancas).map((x) => x.split(' = ')).map(([coluna, valor]) => [coluna, valorDe(valor, valores, { a: antiga, nova })])))];
    }
    throw new Error(`o banco de mentira não entende: ${texto}`);
  }

  /** O que a biblioteca `pg` faria. */
  nuvem.query = async (sql, valores = []) => {
    await null;
    if (nuvem.fora) throw new Error('Connection terminated unexpectedly');
    if (nuvem.recusarSql?.(sql.replace(/\s+/g, ' ').trim())) throw new Error('recusado');
    const linhas = executar(sql, valores);
    return { rows: linhas.map((l) => ({ ...l })), rowCount: linhas.length };
  };

  /** A porta de dados da API (POST /api/dados), do jeito que o aplicativo a usa (desktop/lib/nuvem.cjs). */
  nuvem.fetch = async (entrada, { body } = {}) => {
    if (String(entrada) !== `${nuvem.url}/api/dados`) throw new Error(`pedido fora da nuvem de teste: ${entrada}`);
    if (nuvem.fora) throw new TypeError('fetch failed');
    const recusa = nuvem.recusar?.();
    if (recusa) return Response.json({ message: 'recusado', ...recusa.corpo }, { status: recusa.status });
    const { tabela, op, dados, filtros = [], ignorarRepetidos } = JSON.parse(body);
    if (op === 'upsert' && ignorarRepetidos) return Response.json({ dados: igualA(tabela, dados) ? [] : [nuvem.por(tabela, dados)] });
    const linhas = nuvem.tabelas[tabela].filter((l) => filtros.every(({ col, op: como, valor }) => {
      if (como !== 'eq') throw new Error(`filtro que a nuvem de mentira não conhece: ${como}`);
      return String(l[col]) === String(valor);
    }));
    if (op === 'update') for (const l of linhas) gravar(l, dados);
    else if (op !== 'select') throw new Error(`operação que a nuvem de mentira não conhece: ${op}`);
    return Response.json({ dados: linhas });
  };

  nuvem.endereco = `postgresql://teste/${bancos.length}`;
  bancos.push(nuvem);
  return nuvem;
}

/** Cada nuvem é um banco: o serviço acha a dele pelo endereço da conexão. */
const bancos = [];

class PoolFalso extends EventEmitter {
  constructor({ connectionString }) {
    super();
    const nuvem = bancos.find((b) => b.endereco === connectionString);
    this.query = nuvem.query;
  }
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

  async getMessageById(id) {
    for (const [chatId, lista] of zap.conversa) {
      const achada = lista.find((m) => (typeof m.id === 'string' ? m.id === id : m.id?._serialized === id));
      if (!achada) continue;
      const cliente = this;
      const mensagem = {
        ...achada,
        from: chatId,
        to: chatId,
        client: cliente,
        async delete(paraTodos) {
          achada.deleted = paraTodos;
          if (!paraTodos) {
            zap.conversa.set(chatId, (zap.conversa.get(chatId) || []).filter((m) => m !== achada));
          } else {
            achada.type = 'revoked';
            achada.body = '';
          }
          cliente.apagadas = [...(cliente.apagadas || []), { id, paraTodos }];
        },
      };
      return mensagem;
    }
    return null;
  }

  /** `conteudo` é o texto, ou o arquivo com a legenda nas opções. */
  async sendMessage(destino, conteudo, opcoes = {}) {
    const numero = destino.split('@')[0];
    const anexo = typeof conteudo === 'string' ? null : conteudo.filename;
    const texto = typeof conteudo === 'string' ? conteudo : opcoes.caption || '';
    const agora = Math.floor(Date.now() / 1000);
    const guardar = () => {
      zap.enviadas.push({
        clinica: this.clinicaId, numero, texto,
        ...(anexo ? { anexo } : {}),
        ...(opcoes.quotedMessageId ? { citacao: opcoes.quotedMessageId } : {}),
        ...(opcoes.sendAudioAsVoice ? { voz: true } : {}),
      });
      const id = `lid-${numero}@lid`;
      const citada = opcoes.quotedMessageId
        ? [...zap.conversa.values()].flat().find((m) => m.id === opcoes.quotedMessageId)
        : null;
      const mensagem = {
        id: `true_${id}_${zap.enviadas.length}`, chatId: id, fromMe: true, from: 'eu', to: id, body: texto,
        type: anexo ? 'document' : 'chat', hasMedia: Boolean(anexo), timestamp: agora, ack: 1,
        ...(citada ? { quotedMsg: { body: citada.body, type: citada.type, fromMe: citada.fromMe } } : {}),
      };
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
  pg: 'module.exports = { Pool: globalThis.__pgFalso, types: {} };',
  'whatsapp-web.js': `const f = globalThis.__zapFalso; module.exports = { Client: f.Cliente, LocalAuth: class { constructor(o) { this.clientId = o.clientId; } }, MessageMedia: class { constructor(mimetype, data, filename) { Object.assign(this, { mimetype, data, filename }); } } };`,
  qrcode: `module.exports = { toDataURL: async (texto) => 'data:image/png;base64,' + texto };`,
};

globalThis.__pgFalso = PoolFalso;
registerHooks({
  resolve(pedido, contexto, seguir) {
    if (Object.hasOwn(PECAS, pedido)) return { url: `peca:${pedido}`, format: 'commonjs', shortCircuit: true };
    if (pedido === 'node:http' && contexto.parentURL?.endsWith('/services/whatsapp/server.mjs')) return { url: 'peca:http', format: 'module', shortCircuit: true };
    return seguir(pedido, contexto);
  },
  load(url, contexto, seguir) {
    if (url === 'peca:http') return { format: 'module', source: 'export const createServer = (tratar) => globalThis.__zapFalso.servidor(tratar);', shortCircuit: true };
    if (url.startsWith('peca:')) return { format: 'commonjs', source: PECAS[url.slice(5)], shortCircuit: true };
    return seguir(url, contexto);
  },
});

/** Sobe o serviço uma vez por processo de teste. Devolve o que o site faria: `pedir(metodo, caminho, corpo)`. */
export async function ligarServico(nuvem, { sessoesSalvas = [] } = {}) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-zap-'));
  for (const id of sessoesSalvas) fs.mkdirSync(path.join(pasta, `session-${id}`));
  const segredo = 'segredo-de-teste';
  Object.assign(process.env, {
    DATABASE_URL: nuvem.endereco,
    WHATSAPP_GATEWAY_SECRET: segredo,
    WHATSAPP_GATEWAY_URL: 'http://127.0.0.1:3920',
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
  // O site chama o serviço por HTTP (lib/whatsappGateway.ts): aqui o pedido cai direto nele, e em mais lugar nenhum.
  globalThis.fetch = async (endereco, { method, headers, body }) => {
    const { origin, pathname, search } = new URL(endereco);
    if (origin !== process.env.WHATSAPP_GATEWAY_URL) throw new Error(`pedido para fora do teste: ${endereco}`);
    const { status, dados } = await pedir(method, pathname + search, body && JSON.parse(body), headers['x-ortus-whatsapp-secret']);
    return Response.json(dados, { status });
  };
  await import('../services/whatsapp/server.mjs');

  async function pedir(metodo, caminho, corpo, comSegredo = segredo) {
    const req = Object.assign(Readable.from(corpo ? [Buffer.from(JSON.stringify(corpo))] : []), {
      method: metodo, url: caminho, headers: { 'x-ortus-whatsapp-secret': comSegredo },
    });
    return new Promise((resolve) => {
      let status = 0;
      void tratar(req, { writeHead: (s) => { status = s; }, end: (texto) => resolve({ status, dados: JSON.parse(texto) }) });
    });
  }
  return { pedir, pasta, apagar: () => fs.rmSync(pasta, { recursive: true, force: true }) };
}
