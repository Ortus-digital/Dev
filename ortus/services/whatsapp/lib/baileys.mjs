import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

/**
 * Motor Baileys para o WhatsApp do Ortus: o mesmo WhatsApp Web, mas por
 * WebSocket (sem navegador/Chromium). É o motor usado no site e no aplicativo
 * quando WHATSAPP_ENGINE=baileys; o whatsapp-web.js continua como alternativa
 * (WHATSAPP_ENGINE=webjs) e nos testes com as peças de mentira.
 *
 * Expõe o mesmo contrato mínimo do Client do whatsapp-web.js usado por
 * server.mjs, para o resto do gateway não saber qual motor está por baixo.
 */

const ROTULOS = {
  image: 'Foto', video: 'Vídeo', audio: 'Áudio', ptt: 'Áudio', document: 'Documento',
  sticker: 'Figurinha', location: 'Localização', vcard: 'Contato', call_log: 'Ligação',
};

function normalizarJid(id) {
  const texto = String(id || '');
  if (!texto) return null;
  return texto.replace(/:\d+@/, '@').replace(/@s\.whatsapp\.net$/, '@c.us');
}

function jidParaEnvio(jid) {
  const texto = normalizarJid(jid) || '';
  if (texto.endsWith('@c.us')) return texto.replace(/@c\.us$/, '@s.whatsapp.net');
  if (texto.includes('@')) return texto;
  const digitos = texto.replace(/\D/g, '');
  return digitos ? `${digitos}@s.whatsapp.net` : '';
}

function numeroDoJid(id) {
  const texto = String(id || '');
  if (!/@(c\.us|s\.whatsapp\.net)$/.test(texto)) return '';
  return texto.split('@')[0].split(':')[0].replace(/\D/g, '');
}

function jidEhGrupo(id) {
  return String(id || '').endsWith('@g.us');
}

function jidEhLid(id) {
  return String(id || '').endsWith('@lid');
}

function segundosDe(valor) {
  if (valor == null) return 0;
  if (typeof valor === 'number') return valor;
  if (typeof valor === 'bigint') return Number(valor);
  if (typeof valor === 'string' && /^\d+$/.test(valor)) return Number(valor);
  if (typeof valor.toNumber === 'function') return valor.toNumber();
  if (typeof valor.low === 'number') return Number(valor.low);
  return Number(valor) || 0;
}

function unwrap(message) {
  let atual = message;
  for (let i = 0; i < 6 && atual; i += 1) {
    const interno = atual.ephemeralMessage?.message
      || atual.viewOnceMessage?.message
      || atual.viewOnceMessageV2?.message
      || atual.viewOnceMessageV2Extension?.message
      || atual.documentWithCaptionMessage?.message
      || atual.editedMessage?.message
      || atual.deviceSentMessage?.message;
    if (!interno) break;
    atual = interno;
  }
  return atual || {};
}

function tipoDoConteudo(message, getContentType) {
  const conteudo = unwrap(message);
  let chave = '';
  try { chave = getContentType(conteudo) || ''; } catch { /* versão sem getContentType */ }
  if (!chave) chave = Object.keys(conteudo).find((k) => k.endsWith('Message')) || (conteudo.conversation != null ? 'conversation' : '');
  const mapa = {
    conversation: 'chat', extendedTextMessage: 'chat', imageMessage: 'image', videoMessage: 'video',
    audioMessage: conteudo.audioMessage?.ptt ? 'ptt' : 'audio', documentMessage: 'document',
    stickerMessage: 'sticker', locationMessage: 'location', liveLocationMessage: 'location',
    contactMessage: 'vcard', contactsArrayMessage: 'vcard', protocolMessage: 'revoked',
  };
  return { chave, tipo: mapa[chave] || (ROTULOS[chave] ? chave : 'chat'), conteudo };
}

function textoDoConteudo(message, getContentType) {
  const conteudo = unwrap(message);
  const { chave } = tipoDoConteudo(message, getContentType);
  const c = conteudo[chave] || {};
  const texto = conteudo.conversation
    || c.text
    || c.caption
    || c.selectedDisplayText
    || c.title
    || (chave === 'locationMessage' || chave === 'liveLocationMessage' ? 'Localização' : '')
    || (chave === 'contactMessage' || chave === 'contactsArrayMessage' ? 'Contato' : '');
  return typeof texto === 'string' ? texto : '';
}

function formatarCitacao(conteudo, { getContentType, nomeDe, euJids }) {
  const contexto = conteudo?.contextInfo;
  if (!contexto || !contexto.quotedMessage) return null;
  const citado = contexto.quotedMessage;
  const { tipo } = tipoDoConteudo(citado, getContentType);
  const texto = textoDoConteudo(citado, getContentType) || ROTULOS[tipo] || '';
  const participante = normalizarJid(contexto.participant || '');
  const deMim = Boolean(participante && euJids.has(participante));
  const autor = participante ? nomeDe(participante) : null;
  return { texto: texto.slice(0, 1000), tipo, deMim, autor };
}

function loggerSilencioso() {
  const nulo = () => {};
  const logger = { level: 'silent', trace: nulo, debug: nulo, info: nulo, warn: nulo, error: nulo, fatal: nulo, child: () => logger };
  return logger;
}

export class ClienteBaileys extends EventEmitter {
  constructor({ clinicaId, pasta }) {
    super();
    this.clinicaId = String(clinicaId);
    this.pasta = pasta;
    this.baileys = true;
    this.lib = null;
    this.sock = null;
    this.logger = loggerSilencioso();
    this.info = { wid: { user: null }, pushname: null };
    this.status = 'CLOSE';
    this.manual = false;
    this.ouvintes = false;
    this.pupBrowser = { process: () => null, pages: async () => [] };
    this.chats = new Map();
    this.contatos = new Map();
    this.pnPorLid = new Map();
    this.lidPorPn = new Map();
    this.mensagensPorChat = new Map();
    this.porId = new Map();
    this.rawPorId = new Map();
    this.chavePorId = new Map();
    this.euJids = new Set();
    this.pupPage = {
      isClosed: () => this.status === 'CLOSE',
      evaluate: async () => true,
    };
  }

  nomeDe(jidOuId) {
    const id = normalizarJid(jidOuId) || String(jidOuId || '');
    const contato = this.contatos.get(id)
      || this.contatos.get(id.replace(/@c\.us$/, '@s.whatsapp.net'))
      || this.contatos.get(String(jidOuId || ''));
    const nome = contato?.name || contato?.notify || contato?.verifiedName || contato?.username;
    if (nome) return String(nome).trim().slice(0, 120);
    const chat = this.chats.get(id);
    if (chat?.name) return String(chat.name).trim().slice(0, 120);
    const telefone = numeroDoJid(id);
    return telefone || '';
  }

  /** Prefere o número (@c.us) quando o WhatsApp manda também o alternate; senão fica o @lid. */
  chatIdDaChave(key) {
    const bruto = normalizarJid(key?.remoteJid || '') || '';
    if (jidEhGrupo(bruto)) return bruto;
    const alterno = normalizarJid(key?.remoteJidAlt || '') || '';
    const comNumero = [bruto, alterno].find((id) => id && numeroDoJid(id));
    if (comNumero) return this.resolverChatId(comNumero);
    return this.resolverChatId(bruto);
  }

  resolverChatId(id) {
    const normal = normalizarJid(id) || '';
    if (jidEhLid(normal) && this.pnPorLid.has(normal)) return this.pnPorLid.get(normal);
    return normal;
  }

  registrarMapeamento(lid, pn) {
    const l = normalizarJid(lid);
    const p = normalizarJid(pn);
    if (!l || !p || !jidEhLid(l) || jidEhLid(p)) return;
    this.pnPorLid.set(l, p);
    this.lidPorPn.set(p, l);
    // Move o que já estava guardado no chat @lid para o número.
    if (this.chats.has(l) && !this.chats.has(p)) this.chats.set(p, this.chats.get(l));
    if (this.mensagensPorChat.has(l) && !this.mensagensPorChat.has(p)) {
      this.mensagensPorChat.set(p, this.mensagensPorChat.get(l));
      this.mensagensPorChat.delete(l);
    }
  }

  registrarContato(contato) {
    if (!contato?.id && !contato?.phoneNumber && !contato?.lid) return;
    const id = normalizarJid(contato.id || '');
    const pn = normalizarJid(contato.phoneNumber || (id && !jidEhLid(id) ? id : '')) || '';
    const lid = normalizarJid(contato.lid || (jidEhLid(id) ? id : '')) || '';
    if (lid && pn) this.registrarMapeamento(lid, pn);
    const chave = id || pn || lid;
    if (!chave) return;
    const nome = String(contato.name || contato.verifiedName || contato.notify || contato.username || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!nome) return;
    const anterior = this.contatos.get(chave) || {};
    this.contatos.set(chave, { ...anterior, ...contato, id: chave, name: nome });
    for (const outra of [pn, lid]) {
      if (!outra || outra === chave) continue;
      const atual = this.contatos.get(outra) || {};
      if (!atual.name) this.contatos.set(outra, { ...atual, id: outra, name: nome });
    }
    if (lid && !jidEhLid(chave) && !this.contatos.get(lid)) this.contatos.set(lid, { id: lid, name: nome });
  }

  registrarChat(chat) {
    if (!chat?.id) return;
    const id = this.resolverChatId(chat.id);
    if (!id || id === 'status@broadcast' || id === '0@s.whatsapp.net') return;
    const anterior = this.chats.get(id) || {};
    const nome = String(chat.name || chat.subject || anterior.name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const unread = chat.unreadCount != null ? Number(chat.unreadCount) : anterior.unreadCount;
    const quando = chat.conversationTimestamp != null ? segundosDe(chat.conversationTimestamp) : anterior.conversationTimestamp;
    this.chats.set(id, {
      ...anterior,
      ...chat,
      id,
      name: nome || anterior.name,
      unreadCount: Number.isFinite(unread) ? unread : (anterior.unreadCount || 0),
      conversationTimestamp: quando || anterior.conversationTimestamp || 0,
    });
  }

  normalizar(raw, { paraLista = true } = {}) {
    if (!raw?.key?.remoteJid || !raw.key.id) return null;
    const key = raw.key;
    const chatId = this.chatIdDaChave(key);
    if (!chatId || chatId === 'status@broadcast') return null;
    const message = raw.message || {};
    const getContentType = this.lib?.getContentType;
    const { chave, tipo, conteudo } = tipoDoConteudo(message, getContentType);
    const c = conteudo[chave] || {};
    const fromMe = Boolean(key.fromMe);
    const segundos = segundosDe(raw.messageTimestamp);
    const em = segundos > 1e12 ? segundos : (segundos || Math.floor(Date.now() / 1000)) * 1000;
    const apagada = tipo === 'revoked';
    const corpo = apagada ? '' : textoDoConteudo(message, getContentType);
    const temMidia = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'].includes(chave) || Boolean(c.directPath);
    const mimetype = typeof c.mimetype === 'string' ? c.mimetype : null;
    const arquivo = typeof c.fileName === 'string' ? c.fileName : null;
    const id = `${fromMe ? 'true' : 'false'}_${chatId}_${key.id}`;
    const status = Number.isFinite(Number(raw.status)) ? Number(raw.status) : null;
    const ack = fromMe ? (status == null ? 1 : status === 0 ? 0 : status === 1 ? 1 : status === 2 ? 2 : status >= 3 ? 3 : 1) : null;
    const participante = normalizarJid(key.participant || '');
    const autor = !fromMe && (jidEhGrupo(chatId) || participante)
      ? (this.nomeDe(participante) || raw.pushName || null)
      : null;
    const citacao = formatarCitacao(c, { getContentType, nomeDe: (j) => this.nomeDe(j), euJids: this.euJids });
    const notifyName = raw.pushName || this.nomeDe(chatId) || null;
    const item = {
      id,
      chatId,
      deMim: fromMe,
      texto: corpo,
      tipo,
      temMidia,
      arquivo,
      em,
      ack,
      autor,
      citacao,
      apagada,
      // Campos no formato que descreverMensagem (server.mjs) entende.
      fromMe,
      body: corpo,
      caption: corpo,
      type: tipo,
      timestamp: Math.floor(em / 1000),
      hasMedia: temMidia,
      directPath: c.directPath || null,
      mimetype,
      filename: arquivo,
      notifyName: (jidEhGrupo(chatId) ? (raw.pushName || null) : notifyName),
      _raw: raw,
    };
    return item;
  }

  guardarNormalizada(item) {
    if (!item || this.porId.has(item.id)) return;
    this.porId.set(item.id, item);
    if (item._raw) {
      this.rawPorId.set(item.id, item._raw);
      if (item._raw.key?.id) this.chavePorId.set(String(item._raw.key.id), item._raw);
    }
    const lista = this.mensagensPorChat.get(item.chatId) || [];
    lista.push(item);
    lista.sort((a, b) => a.em - b.em);
    if (lista.length > 300) {
      const removidas = lista.splice(0, lista.length - 300);
      for (const velha of removidas) {
        this.porId.delete(velha.id);
        this.rawPorId.delete(velha.id);
      }
    }
    this.mensagensPorChat.set(item.chatId, lista);
    if (!this.chats.has(item.chatId)) this.registrarChat({ id: item.chatId });
  }

  processarMensagem(raw, { contarNaoLida = false } = {}) {
    if (!raw?.key?.remoteJid || !raw.key.id) return null;
    if (raw.message?.protocolMessage) return null;
    if (raw.message?.reactionMessage) return null;
    const item = this.normalizar(raw);
    if (!item) return null;
    const jaTinha = this.porId.has(item.id);
    this.guardarNormalizada(item);
    const chatKey = item.chatId;
    if (!jaTinha) {
      const chat = this.chats.get(chatKey) || { id: chatKey };
      chat.conversationTimestamp = Math.max(Number(chat.conversationTimestamp || 0), Math.floor(item.em / 1000));
      if (contarNaoLida && !item.deMim) chat.unreadCount = Number(chat.unreadCount || 0) + 1;
      this.chats.set(chatKey, chat);
      if (item._raw?.pushName) {
        const contatoAtual = this.contatos.get(chatKey) || { id: chatKey };
        if (!contatoAtual.name) this.contatos.set(chatKey, { ...contatoAtual, name: String(item._raw.pushName).slice(0, 120) });
      }
    }
    return item;
  }

  async initialize() {
    const self = this;
    const lib = await import('baileys');
    this.lib = lib;
    const makeWASocket = lib.makeWASocket ?? lib.default;
    const { useMultiFileAuthState: abrirAutenticacao, fetchLatestBaileysVersion, DisconnectReason, Browsers } = lib;
    const { state, saveCreds } = await abrirAutenticacao(this.pasta);
    let version;
    try { version = (await fetchLatestBaileysVersion()).version; } catch { version = undefined; }
    this.status = 'OPENING';
    const sock = makeWASocket({
      auth: state,
      version,
      logger: this.logger,
      printQRInTerminal: false,
      browser: Browsers?.ubuntu?.('Chrome') ?? ['Ortus', 'Chrome', '1.0.0'],
      syncFullHistory: true,
      markOnlineOnConnect: false,
      connectTimeoutMs: 30_000,
      retryRequestDelayMs: 500,
      getMessage: async (key) => {
        const achada = this.chavePorId.get(String(key?.id || ''));
        return achada?.message;
      },
    });
    this.sock = sock;
    let resolvido = false;
    let fechado = false;

    const aoAtualizar = async (update) => {
      if (this.manual || fechado) return;
      if (update.qr) {
        this.emit('loading_screen');
        this.emit('qr', update.qr);
        if (!resolvido) { resolvido = true; this.emit('_iniciado'); }
      }
      if (update.connection === 'connecting') this.emit('loading_screen');
      if (update.connection === 'open') {
        this.status = 'CONNECTED';
        const id = String(sock.user?.id || '');
        const numero = id.split(':')[0].split('@')[0].replace(/\D/g, '');
        this.info = { wid: { user: numero || null }, pushname: sock.user?.name || numero || null };
        this.euJids = new Set([normalizarJid(id), normalizarJid(sock.user?.lid || '')].filter(Boolean));
        this.emit('authenticated');
        this.emit('ready');
        if (!resolvido) { resolvido = true; this.emit('_iniciado'); }
      }
      if (update.connection === 'close') {
        this.status = 'CLOSE';
        const codigo = update.lastDisconnect?.error?.output?.statusCode;
        const motivos = {
          401: 'LOGOUT', 403: 'LOGOUT', 440: 'CONFLICT', 515: 'TIMEOUT', 500: 'TIMEOUT', 428: 'TIMEOUT', 408: 'TIMEOUT',
        };
        const motivo = motivos[Number(codigo)] || (codigo === DisconnectReason?.loggedOut ? 'LOGOUT' : 'TIMEOUT');
        if (motivo === 'LOGOUT' || codigo === DisconnectReason?.loggedOut) {
          try { rmSync(this.pasta, { recursive: true, force: true }); } catch { /* sessão já apagada */ }
        }
        if (!resolvido) { resolvido = true; this.emit('_erroInicio', new Error(`WhatsApp fechou conexão (${codigo || 'sem código'})`)); }
        this.emit('disconnected', motivo);
      }
    };

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (update) => { void aoAtualizar(update); });

    sock.ev.on('messaging-history.set', (evento) => {
      for (const m of evento.lidPnMappings || []) this.registrarMapeamento(m.lid, m.pn);
      for (const contato of evento.contacts || []) this.registrarContato(contato);
      for (const chat of evento.chats || []) this.registrarChat(chat);
      for (const msg of evento.messages || []) this.processarMensagem(msg);
    });
    sock.ev.on('chats.upsert', (chats) => { for (const chat of chats || []) this.registrarChat(chat); });
    sock.ev.on('chats.update', (chats) => { for (const chat of chats || []) this.registrarChat(chat); });
    sock.ev.on('contacts.upsert', (contatos) => { for (const contato of contatos || []) this.registrarContato(contato); });
    sock.ev.on('contacts.update', (contatos) => { for (const contato of contatos || []) if (contato?.name || contato?.notify || contato?.phoneNumber || contato?.lid) this.registrarContato(contato); });
    sock.ev.on('lid-mapping.update', (mapa) => { if (mapa?.lid || mapa?.pn) this.registrarMapeamento(mapa.lid, mapa.pn); });
    sock.ev.on('groups.upsert', (grupos) => { for (const g of grupos || []) if (g?.id) this.registrarChat({ id: g.id, name: g.subject, subject: g.subject }); });
    sock.ev.on('groups.update', (grupos) => { for (const g of grupos || []) if (g?.id) this.registrarChat({ id: g.id, name: g.subject, subject: g.subject }); });

    sock.ev.on('messages.upsert', (evento) => {
      if (this.manual) return;
      for (const msg of evento.messages || []) {
        const item = this.processarMensagem(msg, { contarNaoLida: evento.type === 'notify' });
        if (!item) continue;
        // O próprio sendMessage já guardou a mensagem enviada daqui; ainda assim avisa o server como o wwebjs faria.
        if (item.deMim) this.emit('message_create', item);
        else this.emit('message', item);
      }
    });
    sock.ev.on('messages.update', (atualizacoes) => {
      for (const atualizacao of atualizacoes || []) {
        const key = atualizacao?.key;
        if (!key?.id || !key.remoteJid) continue;
        const chatId = this.chatIdDaChave(key);
        const id = `${key.fromMe ? 'true' : 'false'}_${chatId}_${key.id}`;
        const item = this.porId.get(id);
        const status = Number(atualizacao?.update?.status);
        if (item && Number.isFinite(status)) {
          item.ack = status === 0 ? 0 : status === 1 ? 1 : status === 2 ? 2 : 3;
          this.emit('message', item);
        }
      }
    });
    sock.ev.on('messages.delete', (evento) => {
      const chaves = evento?.keys || (evento?.jid ? [...(self.mensagensPorChat.get(self.resolverChatId(evento.jid)) || [])].map((m) => m._raw?.key).filter(Boolean) : []);
      for (const key of chaves || []) {
        if (!key?.id) continue;
        const chatId = this.chatIdDaChave(key);
        const id = `${key.fromMe ? 'true' : 'false'}_${chatId}_${key.id}`;
        this.porId.delete(id);
        this.rawPorId.delete(id);
        const lista = this.mensagensPorChat.get(chatId);
        if (lista) this.mensagensPorChat.set(chatId, lista.filter((m) => m.id !== id));
      }
    });

    return new Promise((resolve, reject) => {
      const aoIniciar = () => { limpar(); resolve(); };
      const aoErro = (err) => { limpar(); reject(err); };
      const limpar = () => {
        self.off('_iniciado', aoIniciar);
        self.off('_erroInicio', aoErro);
      };
      self.on('_iniciado', aoIniciar);
      self.on('_erroInicio', aoErro);
    });
  }

  async attachEventListeners() { this.ouvintes = true; }

  async destroy() {
    this.manual = true;
    this.status = 'CLOSE';
    try {
      this.sock?.ev?.removeAllListeners?.();
      this.sock?.end?.(undefined);
    } catch { /* já fechou */ }
    this.sock = null;
  }

  async logout() {
    this.manual = true;
    try { await this.sock?.logout?.(); } catch { /* sessão já caiu */ }
    try {
      this.sock?.ev?.removeAllListeners?.();
      this.sock?.end?.(undefined);
    } catch { /* já fechou */ }
    this.sock = null;
    this.status = 'CLOSE';
  }

  async getState() {
    return this.status;
  }

  async getNumberId(digitos) {
    const numero = String(digitos || '').replace(/\D/g, '');
    if (!numero || !this.sock) return null;
    const resposta = await this.sock.onWhatsApp(numero);
    const achado = (resposta || []).find((item) => item.exists !== false) || null;
    const jid = achado?.jid ? normalizarJid(achado.jid) : null;
    return jid ? { _serialized: jid } : null;
  }

  async getContactLidAndPhone(ids) {
    return (ids || []).map((id) => {
      const normal = normalizarJid(id) || '';
      const pn = jidEhLid(normal) ? (this.pnPorLid.get(normal) || null) : normal;
      const lid = jidEhLid(normal) ? normal : (this.lidPorPn.get(normal) || null);
      return { lid: lid || undefined, pn: pn || undefined };
    });
  }

  async sendSeen(chatId) {
    if (!this.sock) return;
    const id = this.resolverChatId(chatId);
    const lista = this.mensagensPorChat.get(id) || [];
    const ultima = [...lista].reverse().find((m) => m._raw?.key);
    if (ultima?._raw?.key) {
      try { await this.sock.readMessages([ultima._raw.key]); } catch { /* só marca visualmente */ }
    }
    const chat = this.chats.get(id);
    if (chat) { chat.unreadCount = 0; this.chats.set(id, chat); }
  }

  async sendMessage(destino, conteudo, opcoes = {}) {
    if (!this.sock) throw new Error('WhatsApp desconectado.');
    const jid = jidParaEnvio(destino);
    if (!jid) throw new Error('Conversa inválida.');
    const citada = opcoes.quotedMessageId ? this.rawPorId.get(String(opcoes.quotedMessageId)) : null;
    const opcoesBaileys = { ...(citada ? { quoted: citada } : {}) };
    let mensagem;
    if (typeof conteudo === 'string') {
      mensagem = { text: conteudo };
    } else if (conteudo && typeof conteudo === 'object') {
      const mimetype = String(conteudo.mimetype || 'application/octet-stream');
      const base64 = String(conteudo.data || '');
      const nome = conteudo.filename || conteudo.nome || undefined;
      const buffer = Buffer.from(base64, 'base64');
      const legenda = opcoes.caption ? String(opcoes.caption) : '';
      if (/^image\//i.test(mimetype)) mensagem = { image: buffer, mimetype, ...(legenda ? { caption: legenda } : {}) };
      else if (/^video\//i.test(mimetype)) mensagem = { video: buffer, mimetype, ...(legenda ? { caption: legenda } : {}) };
      else if (/^audio\//i.test(mimetype)) mensagem = { audio: buffer, mimetype, ptt: opcoes.sendAudioAsVoice === true };
      else mensagem = { document: buffer, mimetype, fileName: nome || 'arquivo', ...(legenda ? { caption: legenda } : {}) };
    } else {
      throw new Error('Mensagem inválida.');
    }
    const enviada = await this.sock.sendMessage(jid, mensagem, opcoesBaileys);
    if (!enviada) return null;
    const item = this.processarMensagem(enviada);
    if (item) this.emit('message_create', item);
    return item ? { ...item, id: item.id } : enviada;
  }

  async getMessageById(id) {
    const item = this.porId.get(String(id || ''));
    if (!item) return null;
    const raw = this.rawPorId.get(item.id);
    const self = this;
    return {
      ...item,
      get hasMedia() { return item.temMidia; },
      async downloadMedia() {
        if (!raw) throw new Error('Mídia não encontrada.');
        const buffer = await self.lib.downloadMediaMessage(raw, 'buffer', {}, { logger: self.logger, reuploadRequest: self.sock?.updateMediaMessage });
        return {
          mimetype: item.mimetype || 'application/octet-stream',
          data: Buffer.from(buffer).toString('base64'),
          filename: item.arquivo || null,
          nome: item.arquivo || null,
        };
      },
      async delete(paraTodos) {
        const jid = jidParaEnvio(item.chatId);
        if (paraTodos) {
          if (raw?.key) await self.sock.sendMessage(jid, { delete: raw.key });
          item.apagada = true;
          item.texto = '';
          item.body = '';
          item.tipo = 'chat';
          item.type = 'chat';
          item.temMidia = false;
          item.hasMedia = false;
          item.arquivo = null;
          item.citacao = null;
        } else {
          self.porId.delete(item.id);
          self.rawPorId.delete(item.id);
          const lista = self.mensagensPorChat.get(item.chatId) || [];
          self.mensagensPorChat.set(item.chatId, lista.filter((m) => m.id !== item.id));
        }
        return true;
      },
    };
  }

  async listarConversas() {
    const ids = new Set([...this.chats.keys(), ...this.mensagensPorChat.keys()]);
    const saida = [];
    for (const idBruto of ids) {
      const id = this.resolverChatId(idBruto);
      if (!id || id === 'status@broadcast') continue;
      const chat = this.chats.get(id) || this.chats.get(idBruto) || {};
      const lista = this.mensagensPorChat.get(id) || this.mensagensPorChat.get(idBruto) || [];
      const ultima = lista.length ? lista[lista.length - 1] : null;
      const em = ultima?.em || segundosDe(chat.conversationTimestamp) * 1000;
      if (!em && !lista.length) continue;
      const grupo = jidEhGrupo(id);
      const telefone = numeroDoJid(id) || (jidEhLid(id) ? numeroDoJid(this.pnPorLid.get(id) || '') : '') || null;
      const nome = chat.name || chat.subject || this.nomeDe(id) || telefone || id.split('@')[0];
      const texto = ultima ? (ultima.texto || ROTULOS[ultima.tipo] || '') : '';
      saida.push({
        id,
        nome: String(nome).slice(0, 120),
        telefone,
        grupo,
        ultima: texto,
        ultimaDeMim: Boolean(ultima?.deMim),
        em,
        naoLidas: Number(chat.unreadCount || 0),
      });
    }
    const porId = new Map();
    for (const conversa of saida) {
      const atual = porId.get(conversa.id);
      if (!atual || conversa.em > atual.em) porId.set(conversa.id, conversa);
      else if (!atual.nome && conversa.nome) atual.nome = conversa.nome;
    }
    return [...porId.values()].sort((a, b) => b.em - a.em).slice(0, 80);
  }

  buscarMensagens(chatId) {
    const id = this.resolverChatId(chatId);
    const lista = this.mensagensPorChat.get(id) || this.mensagensPorChat.get(chatId) || [];
    return lista.slice(-120).map((item) => ({ ...item, _raw: undefined }));
  }
}
