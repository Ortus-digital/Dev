/**
 * Repositório local (SQLite do desktop), via API de dados do Electron.
 *
 * As conversas e o agendador leem e gravam no banco da própria clínica, sem
 * internet. A exceção é a reserva de cada envio, que o processo principal faz
 * no site com o login de quem está no computador: é ela que impede dois
 * computadores de mandarem a mesma mensagem (desktop/lib/reservaWhatsapp.cjs).
 *
 * O contrato está em repositorio.mjs e é igual ao de repositorioNuvem.mjs.
 */

import {
  dbLocalConfigurado, localConsultar, localContar, localGravar, localOutroComputador, localReservarAgendada, localReservarEnvio, localSaude,
  localSincronizar,
} from './dbLocal.mjs';
import { FRASE_INTERROMPIDO, TIPOS_DE_HORARIO, desdeAPrimeira, digitosTelefone, marcaVale } from './regras.mjs';

const PAGINA = 1000;
/** Defesa contra laço sem fim, não um limite de uso: passar daqui é erro, nunca lista cortada em silêncio. */
const MAXIMO_DE_PAGINAS = 200;
const LIMITE_HISTORICO = 1000;
const CACHE_PACIENTES_MS = 60_000;

/** Tipos do whatsapp-web.js em que `hasMedia` é verdadeiro. */
const TIPOS_MIDIA = new Set(['image', 'video', 'audio', 'ptt', 'document', 'sticker']);

/** @type {Map<number, { em: number, mapa: Map<string, { id: string, nome: string }> }>} */
const cachePacientes = new Map();

/** clinica_id nas tabelas locais é INTEGER; ids de clínica são numéricos. */
function idClinica(clinicaId) {
  const numero = Number(String(clinicaId ?? '').trim());
  return Number.isFinite(numero) && numero > 0 ? Math.trunc(numero) : null;
}

function texto(valor) {
  return typeof valor === 'string' ? valor.trim() : '';
}

/** JSON de configuração: a API já devolve objeto, mas dado sincronizado pode vir string. */
function comoObjeto(valor) {
  if (valor && typeof valor === 'object') return valor;
  if (typeof valor === 'string' && valor.trim()) {
    try {
      const convertido = JSON.parse(valor);
      return convertido && typeof convertido === 'object' ? convertido : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** DDD + últimos 8 dígitos (mesma regra de lib/whatsappTelefone.ts). */
function chaveTelefone(telefone) {
  // Campo com dois telefones não vira número para mandar, mas ainda serve para comparar.
  const digitos = digitosTelefone(telefone)?.replace(/^55/, '') ?? String(telefone || '').replace(/\D/g, '');
  if (digitos.length < 10) return null;
  return `${digitos.slice(0, 2)}${digitos.slice(-8)}`;
}

function telefoneDoChat(chatId) {
  const textoChat = String(chatId || '');
  if (!/@(c\.us|s\.whatsapp\.net)$/.test(textoChat)) return null;
  const digitos = textoChat.split('@')[0].replace(/\D/g, '');
  return digitos || null;
}

function usuarioDoChat(chatId) {
  const textoChat = String(chatId || '');
  return textoChat.split('@')[0] || textoChat;
}

function telefoneLegivel(telefone) {
  let digitos = String(telefone || '').replace(/\D/g, '');
  if (digitos.length >= 12 && digitos.startsWith('55')) digitos = digitos.slice(2);
  if (digitos.length === 11) return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 7)}-${digitos.slice(7)}`;
  if (digitos.length === 10) return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 6)}-${digitos.slice(6)}`;
  return String(telefone || '');
}

function ehMidia(tipo) {
  return TIPOS_MIDIA.has(String(tipo || ''));
}

function nomeArquivo(caminho) {
  const partes = String(caminho || '').split(/[\\/]/);
  return partes[partes.length - 1] || null;
}

/** Linha de whatsapp_mensagens → formato que a tela app/whatsapp/ espera. */
function mensagemDaApi(linha) {
  return {
    id: linha.wwebjs_id || String(linha.id),
    chatId: linha.chat_id,
    deMim: !!linha.de_mim,
    texto: linha.texto || '',
    tipo: linha.tipo || 'chat',
    temMidia: Boolean(linha.midia_tipo) || ehMidia(linha.tipo),
    arquivo: linha.midia_caminho ? nomeArquivo(linha.midia_caminho) : null,
    em: Date.parse(linha.em || '') || 0,
    ack: typeof linha.ack === 'number' ? linha.ack : null,
    citacao: (linha.citacao_texto || linha.citacao_autor || linha.citacao_de_mim)
      ? { texto: linha.citacao_texto || '', autor: linha.citacao_autor || null, deMim: !!linha.citacao_de_mim }
      : null,
    apagada: !!linha.apagada,
  };
}

/** Todas as linhas, página por página. A ordem precisa terminar na chave, para nada repetir nem faltar. */
async function consultarTudo(tabela, filtros, ordem) {
  const linhas = [];
  for (let pagina = 0; pagina < MAXIMO_DE_PAGINAS; pagina += 1) {
    const lidas = await localConsultar(tabela, { filtros, ordem, limite: PAGINA, offset: pagina * PAGINA });
    linhas.push(...lidas);
    if (lidas.length < PAGINA) return linhas;
  }
  throw new Error(`leitura sem fim em ${tabela}`);
}

/** Mapa telefone → paciente (id/nome) para casar conversa e agendamento. */
async function mapaPacientes(clinica) {
  const guardado = cachePacientes.get(clinica);
  if (guardado && Date.now() - guardado.em < CACHE_PACIENTES_MS) return guardado.mapa;

  const mapa = new Map();
  const linhas = await consultarTudo(
    'pacientes',
    [
      { col: 'clinica_id', op: 'eq', valor: clinica },
      { col: 'telefone', op: 'notnull' },
    ],
    [{ col: 'id', asc: true }],
  );
  for (const paciente of linhas) {
    const chave = chaveTelefone(paciente.telefone);
    if (chave && !mapa.has(chave)) mapa.set(chave, { id: paciente.id, nome: paciente.nome });
  }
  cachePacientes.set(clinica, { em: Date.now(), mapa });
  return mapa;
}

async function mapaPacientesPorIds(ids) {
  const mapa = new Map();
  const unicos = [...new Set((ids || []).filter(Boolean).map(String))];
  for (let i = 0; i < unicos.length; i += 500) {
    const pedaco = unicos.slice(i, i + 500);
    // Sem filtro de clínica: o agendamento já é da clínica certa e o espelho
    // local pode ter o paciente vinculado a outra unidade da mesma rede.
    const linhas = await localConsultar('pacientes', {
      filtros: [{ col: 'id', op: 'in', valor: pedaco }],
      ordem: [{ col: 'id', asc: true }],
      limite: pedaco.length,
    });
    for (const paciente of linhas) mapa.set(String(paciente.id), paciente);
  }
  return mapa;
}

/** Junta os agendamentos com o paciente (o SQLite não tem join HTTP). */
async function comPaciente(linhas) {
  const mapa = await mapaPacientesPorIds(linhas.map((linha) => linha.paciente_id));
  return linhas.map((linha) => ({ ...linha, paciente: mapa.get(String(linha.paciente_id)) || null }));
}

// ---------------------------------------------------------------------
// Mensagens
// ---------------------------------------------------------------------

/**
 * Grava/atualiza uma mensagem do WhatsApp. A verdade é o SQLite; o Map em
 * memória do server.mjs é só cache. O id local (uuid) é desconhecido aqui,
 * então procuramos por `wwebjs_id` + `clinica_id`: existe → update, não → insert.
 *
 * @param {string} clinicaId
 * @param {{ id: string, chatId: string, deMim: boolean, texto: string, tipo: string,
 *           temMidia: boolean, em: number, ack: number|null, contatoNome: string|null,
 *           contatoTelefone: string|null, midiaTipo: string|null }} mensagem
 */
async function salvarMensagem(clinicaId, mensagem) {
  if (!dbLocalConfigurado()) return null;
  const clinica = idClinica(clinicaId);
  if (clinica == null || !mensagem?.id || !mensagem.chatId) return null;

  const dados = {
    clinica_id: clinica,
    chat_id: mensagem.chatId,
    wwebjs_id: mensagem.id,
    texto: mensagem.texto ?? '',
    tipo: mensagem.tipo || 'chat',
    de_mim: !!mensagem.deMim,
    em: new Date(Number(mensagem.em) || Date.now()).toISOString(),
    ack: typeof mensagem.ack === 'number' ? mensagem.ack : null,
    contato_nome: mensagem.contatoNome || null,
    contato_telefone: mensagem.contatoTelefone || null,
    midia_tipo: mensagem.midiaTipo || null,
    citacao_texto: mensagem.citacao?.texto ?? null,
    citacao_autor: mensagem.citacao?.autor ?? null,
    citacao_de_mim: !!mensagem.citacao?.deMim,
    apagada: !!mensagem.apagada,
    // Mídia pesada fica em arquivo; o banco só guarda o caminho (ainda não usado).
    midia_caminho: null,
  };

  const existentes = await localConsultar('whatsapp_mensagens', {
    filtros: [
      { col: 'clinica_id', op: 'eq', valor: clinica },
      { col: 'wwebjs_id', op: 'eq', valor: mensagem.id },
    ],
    limite: 1,
  });

  const atual = existentes[0];
  if (atual) {
    // A mídia pesada fica em arquivo (fora deste processo): preserva o caminho
    // se algum outro ponto do sistema já o tiver gravado.
    dados.midia_caminho = atual.midia_caminho ?? null;
    // Reabrir uma conversa devolve as mesmas mensagens: não vale regravar (nem
    // criar entrada nova na fila de sincronização) o que não mudou.
    const mudou = ['chat_id', 'texto', 'tipo', 'de_mim', 'em', 'ack', 'contato_nome', 'contato_telefone', 'midia_tipo',
      'citacao_texto', 'citacao_autor', 'citacao_de_mim', 'apagada']
      .some((coluna) => (atual[coluna] ?? null) !== (dados[coluna] ?? null));
    if (!mudou) return atual;
    return localGravar({ tabela: 'whatsapp_mensagens', op: 'update', id: atual.id, dados });
  }
  return localGravar({ tabela: 'whatsapp_mensagens', op: 'insert', dados });
}

/** Apaga uma mensagem só deste computador (o "apagar para mim"). */
async function apagarMensagem(clinicaId, mensagemId) {
  if (!dbLocalConfigurado()) return;
  const clinica = idClinica(clinicaId);
  if (clinica == null || !mensagemId) return;
  const existentes = await localConsultar('whatsapp_mensagens', {
    filtros: [
      { col: 'clinica_id', op: 'eq', valor: clinica },
      { col: 'wwebjs_id', op: 'eq', valor: mensagemId },
    ],
    limite: 1,
  });
  const atual = existentes[0];
  if (atual) await localGravar({ tabela: 'whatsapp_mensagens', op: 'delete', id: atual.id });
}

async function listarMensagens(clinicaId, chatId, limite = 120) {
  if (!dbLocalConfigurado()) return [];
  const clinica = idClinica(clinicaId);
  if (clinica == null || !chatId) return [];

  const linhas = await localConsultar('whatsapp_mensagens', {
    filtros: [
      { col: 'clinica_id', op: 'eq', valor: clinica },
      { col: 'chat_id', op: 'eq', valor: chatId },
    ],
    ordem: [{ col: 'em', asc: false }],
    limite: Math.max(1, Math.min(Number(limite) || 120, LIMITE_HISTORICO)),
  });
  return linhas.reverse().map(mensagemDaApi);
}

async function listarConversas(clinicaId) {
  if (!dbLocalConfigurado()) return [];
  const clinica = idClinica(clinicaId);
  if (clinica == null) return [];

  const linhas = await localConsultar('whatsapp_mensagens', {
    filtros: [{ col: 'clinica_id', op: 'eq', valor: clinica }],
    ordem: [{ col: 'em', asc: false }],
    limite: LIMITE_HISTORICO,
  });

  // A primeira ocorrência de cada chat_id já é a última mensagem (ordem desc).
  const porChat = new Map();
  for (const linha of linhas) {
    if (!linha.chat_id) continue;
    const em = Date.parse(linha.em || '') || 0;
    const atual = porChat.get(linha.chat_id);
    if (!atual) {
      porChat.set(linha.chat_id, { ultima: linha, em, nome: texto(linha.contato_nome), telefone: texto(linha.contato_telefone) });
      continue;
    }
    if (!atual.nome) atual.nome = texto(linha.contato_nome);
    if (!atual.telefone) atual.telefone = texto(linha.contato_telefone);
    if (em > atual.em) {
      atual.ultima = linha;
      atual.em = em;
    }
  }
  if (!porChat.size) return [];

  const pacientes = await mapaPacientes(clinica);
  const conversas = [];
  for (const [chatId, dados] of porChat) {
    const telefone = dados.telefone || telefoneDoChat(chatId);
    const paciente = telefone ? pacientes.get(chaveTelefone(telefone) || '') || null : null;
    conversas.push({
      id: chatId,
      nome: dados.nome || (telefone ? telefoneLegivel(telefone) : usuarioDoChat(chatId)),
      telefone,
      grupo: String(chatId).endsWith('@g.us'),
      ultima: dados.ultima.texto || (ehMidia(dados.ultima.tipo) ? 'Mídia' : ''),
      ultimaDeMim: !!dados.ultima.de_mim,
      em: dados.em,
      naoLidas: 0,
      paciente: paciente ? { id: paciente.id, nome: paciente.nome } : null,
    });
  }
  return conversas.sort((a, b) => b.em - a.em);
}

// ---------------------------------------------------------------------
// Agendador
// ---------------------------------------------------------------------

/** A clínica existe neste computador? null = sem banco local configurado. */
async function clinicaExiste(clinicaId) {
  if (!dbLocalConfigurado()) return null;
  const id = idClinica(clinicaId);
  if (id == null) return false;
  const procurar = (tabela, col) => localConsultar(tabela, { filtros: [{ col, op: 'eq', valor: id }], limite: 1 });
  if ((await procurar('clinicas', 'id')).length) return true;
  // A referência `clinicas` desce no pull; até lá, um vínculo nesta máquina também prova a clínica.
  return (await procurar('profissionais_clinicas', 'clinica_id')).length > 0;
}

/**
 * Nome, telefone e fuso da clínica, do cadastro. Enquanto ele não desceu para
 * este computador, vale o que a clínica preencheu em Configurações
 * (`configuracoes_clinica`, chave `preferencias`). Sem nenhum dos dois, o
 * server cai no nome do perfil do WhatsApp.
 */
async function clinica(clinicaId) {
  if (!dbLocalConfigurado()) return {};
  const id = idClinica(clinicaId);
  if (id == null) return {};
  const [cadastro] = await localConsultar('clinicas', { filtros: [{ col: 'id', op: 'eq', valor: id }], limite: 1 });
  const dados = {
    nome: texto(cadastro?.nome),
    telefone: texto(cadastro?.telefone),
    fuso_horario: texto(cadastro?.fuso_horario),
  };
  if (dados.nome && dados.telefone) return dados;
  const linhas = await localConsultar('configuracoes_clinica', {
    filtros: [
      { col: 'clinica_id', op: 'eq', valor: id },
      { col: 'chave', op: 'eq', valor: 'preferencias' },
    ],
    limite: 1,
  });
  const prefs = comoObjeto(linhas[0]?.valor) || {};
  return {
    ...dados,
    nome: dados.nome || texto(prefs.nome_clinica),
    telefone: dados.telefone || texto(prefs.telefone) || texto(prefs.telefone_clinica),
  };
}

async function configAutomacoes(clinicaId) {
  if (!dbLocalConfigurado()) return null;
  const id = idClinica(clinicaId);
  if (id == null) return null;
  const linhas = await localConsultar('configuracoes_clinica', {
    filtros: [
      { col: 'clinica_id', op: 'eq', valor: id },
      { col: 'chave', op: 'eq', valor: 'whatsapp_automacoes' },
    ],
    limite: 1,
  });
  return comoObjeto(linhas[0]?.valor);
}

/** Clínica das consultas do agendador, ou null quando não há o que ler. */
function clinicaDaLeitura(clinicaId) {
  return dbLocalConfigurado() ? idClinica(clinicaId) : null;
}

const daClinica = (clinica) => ({ col: 'clinica_id', op: 'eq', valor: clinica });

async function agendadasPendentes(clinicaId, agoraISO) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return [];
  return consultarTudo(
    'whatsapp_agendadas',
    [daClinica(clinica), { col: 'status', op: 'eq', valor: 'pendente' }, { col: 'enviar_em', op: 'lte', valor: agoraISO }],
    [{ col: 'enviar_em', asc: true }, { col: 'id', asc: true }],
  );
}

async function reservarAgendada(clinicaId, id) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null || id == null) return false;
  return localReservarAgendada(clinica, id);
}

async function concluirAgendada(id, { status, erro }) {
  if (!dbLocalConfigurado() || id == null) return;
  const dados = { status, erro: erro ? String(erro).slice(0, 500) : null };
  if (status === 'enviada') dados.enviada_em = new Date().toISOString();
  await localGravar({ tabela: 'whatsapp_agendadas', op: 'update', id, dados });
}

const enviosDesde = (clinica, tipos, desdeISO) => [
  daClinica(clinica), { col: 'tipo', op: 'in', valor: [].concat(tipos) }, { col: 'created_at', op: 'gte', valor: desdeISO },
];
const DA_MAIS_ANTIGA = [{ col: 'created_at', asc: true }, { col: 'id', asc: true }];

async function enviosDoTipo(clinicaId, tipos, desdeISO) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return [];
  return consultarTudo('whatsapp_envios', enviosDesde(clinica, tipos, desdeISO), DA_MAIS_ANTIGA);
}

/** As mensagens de cada uma destas consultas que dizem o horário: na chave ou, nas da versão 0.1.0, só no texto. */
async function enviosDasConsultas(clinicaId, consultas) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return [];
  const linhas = [];
  for (let i = 0; i < consultas.length; i += 40) {
    const bloco = consultas.slice(i, i + 40);
    const chaves = bloco.flatMap((ag) => TIPOS_DE_HORARIO.map((tipo) => ({ col: 'chave', op: 'like', valor: `${tipo}:${ag.id}:%` })));
    chaves.push({ col: 'chave', op: 'in', valor: bloco.flatMap((ag) => TIPOS_DE_HORARIO.map((tipo) => `${tipo}:${ag.id}`)) });
    linhas.push(...await consultarTudo(
      'whatsapp_envios', [daClinica(clinica), { col: 'created_at', op: 'gte', valor: desdeAPrimeira(bloco) }, { op: 'or', valor: chaves }], DA_MAIS_ANTIGA,
    ));
  }
  return linhas;
}

async function contarEnvios(clinicaId, tipo, desdeISO) {
  const clinica = clinicaDaLeitura(clinicaId);
  return clinica == null ? 0 : localContar('whatsapp_envios', enviosDesde(clinica, tipo, desdeISO));
}

async function reservarEnvio(clinicaId, chave, dados) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null || !chave) return null;
  return localReservarEnvio(clinica, chave, dados);
}

async function concluirEnvio(id, erro) {
  if (!dbLocalConfigurado() || id == null) return;
  await localGravar({
    tabela: 'whatsapp_envios',
    op: 'update',
    id,
    dados: {
      status: erro ? 'falha' : 'enviada',
      erro: erro ? String(erro).slice(0, 500) : null,
    },
  });
}

/** Envio reservado há muito tempo e nunca concluído: o programa fechou no meio. */
async function soltarPresas(clinicaId, antesISO) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return;
  for (const tabela of ['whatsapp_envios', 'whatsapp_agendadas']) {
    const presas = await localConsultar(tabela, {
      filtros: [daClinica(clinica), { col: 'status', op: 'eq', valor: 'enviando' }, { col: 'updated_at', op: 'lt', valor: antesISO }],
      limite: 200,
    });
    for (const linha of presas) {
      await localGravar({ tabela, op: 'update', id: linha.id, dados: { status: 'falha', erro: FRASE_INTERROMPIDO } });
    }
  }
}

async function outroComputador(clinicaId) {
  const clinica = clinicaDaLeitura(clinicaId);
  return clinica == null ? false : localOutroComputador(clinica);
}

async function agendamentosParaConfirmacao(clinicaId, desdeISO, agoraISO) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return [];
  return comPaciente(await consultarTudo(
    'agendamentos',
    [
      daClinica(clinica),
      { col: 'status', op: 'eq', valor: 'agendado' },
      { col: 'created_at', op: 'gte', valor: desdeISO },
      { col: 'data_hora', op: 'gt', valor: agoraISO },
    ],
    [{ col: 'created_at', asc: true }, { col: 'id', asc: true }],
  ));
}

async function agendamentosParaLembrete(clinicaId, deISO, ateISO) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return [];
  return comPaciente(await consultarTudo(
    'agendamentos',
    [
      daClinica(clinica),
      { col: 'status', op: 'eq', valor: 'agendado' },
      { col: 'data_hora', op: 'gt', valor: deISO },
      { col: 'data_hora', op: 'lte', valor: ateISO },
    ],
    [{ col: 'data_hora', asc: true }, { col: 'id', asc: true }],
  ));
}

/** Consultas que alguém mudou desde então. Pode ter sido o valor: quem diz se foi o horário é o histórico de mensagens. */
async function agendamentosMudados(clinicaId, desdeISO, agoraISO) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return [];
  return consultarTudo(
    'agendamentos',
    [
      daClinica(clinica),
      { col: 'status', op: 'eq', valor: 'agendado' },
      { col: 'data_hora', op: 'gt', valor: agoraISO },
      { col: 'updated_at', op: 'gte', valor: desdeISO },
    ],
    [{ col: 'id', asc: true }],
  );
}

async function agendamentosParaPosConsulta(clinicaId, deISO, ateISO) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return [];
  return comPaciente(await consultarTudo(
    'agendamentos',
    [
      daClinica(clinica),
      { col: 'status', op: 'in', valor: ['concluido', 'fiado'] },
      { col: 'data_hora', op: 'gte', valor: deISO },
      { col: 'data_hora', op: 'lte', valor: ateISO },
    ],
    [{ col: 'data_hora', asc: true }, { col: 'id', asc: true }],
  ));
}

async function agendamentosParaRetorno(clinicaId, inicioISO) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return [];
  return consultarTudo(
    'agendamentos',
    [
      daClinica(clinica),
      { col: 'status', op: 'in', valor: ['agendado', 'concluido', 'fiado'] },
      { col: 'data_hora', op: 'gte', valor: inicioISO },
      { col: 'paciente_id', op: 'notnull' },
    ],
    [{ col: 'id', asc: true }],
  );
}

/** A cópia deste computador pode ser de horas atrás (o notebook dormiu). Sem conseguir, vale o que está aqui, e a resposta é `false`. */
async function porEmDia() {
  if (!dbLocalConfigurado()) return true;
  const estado = await localSincronizar().catch(() => null);
  return estado?.agendaLida === true;
}

/** Como a consulta está neste instante: ela pode ter mudado depois que a rodada começou. */
async function agendamentoAgora(clinicaId, id) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return null;
  const [linha] = await localConsultar('agendamentos', { filtros: [{ col: 'id', op: 'eq', valor: id }, daClinica(clinica)], limite: 1 });
  return linha ? { status: linha.status, data_hora: linha.data_hora, paciente_id: linha.paciente_id, updated_at: linha.updated_at } : null;
}

/** Consultas que já tiveram lembrete, pelo serviço (chave antiga, sem a data) ou pela clínica (`lembretes_agenda`), e quando. */
async function lembretesEnviados(clinicaId, consultas, horasDaMarca) {
  const vistos = new Map();
  const anotar = (id, feitaEm, dataHora) => {
    if (marcaVale(feitaEm, dataHora, horasDaMarca)) vistos.set(id, Math.max(vistos.get(id) || 0, Date.parse(feitaEm)));
  };
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return vistos;
  for (let i = 0; i < consultas.length; i += 400) {
    const bloco = consultas.slice(i, i + 400);
    const quando = new Map(bloco.map((ag) => [String(ag.id), ag.data_hora]));
    const marcas = await localConsultar('lembretes_agenda', {
      filtros: [
        { col: 'agendamento_id', op: 'in', valor: bloco.map((ag) => ag.id) },
        { col: 'canal', op: 'in', valor: ['whatsapp', 'manual'] },
      ],
    });
    const antigas = await localConsultar('whatsapp_envios', {
      filtros: [
        daClinica(clinica),
        { col: 'chave', op: 'in', valor: bloco.map((ag) => `lembrete:${ag.id}`) },
        { col: 'status', op: 'neq', valor: 'falha' },
      ],
    });
    // Sem internet ninguém apaga a marca quando a consulta é remarcada: vale a hora em que ela foi feita.
    for (const m of marcas) anotar(String(m.agendamento_id), m.enviado_em, quando.get(String(m.agendamento_id)));
    for (const e of antigas) {
      const id = String(e.chave).slice('lembrete:'.length);
      anotar(id, e.created_at, quando.get(id));
    }
  }
  return vistos;
}

/** A marca que a Agenda também lê, uma por consulta e canal. */
async function marcarLembrete(clinicaId, agendamentoId) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return;
  const enviado_em = new Date().toISOString();
  const [atual] = await localConsultar('lembretes_agenda', {
    filtros: [{ col: 'agendamento_id', op: 'eq', valor: agendamentoId }, { col: 'canal', op: 'eq', valor: 'whatsapp' }], limite: 1,
  });
  await localGravar(atual
    ? { tabela: 'lembretes_agenda', op: 'update', id: atual.id, dados: { enviado_em } }
    : { tabela: 'lembretes_agenda', op: 'insert', dados: { agendamento_id: agendamentoId, clinica_id: clinica, canal: 'whatsapp', enviado_em } });
}

/** `dias` em MM-DD. */
async function aniversariantes(clinicaId, dias) {
  const clinica = clinicaDaLeitura(clinicaId);
  if (clinica == null) return [];
  const listas = await Promise.all(dias.map((dia) => consultarTudo(
    'pacientes',
    [daClinica(clinica), { col: 'data_nascimento', op: 'like', valor: `%-${dia}` }, { col: 'telefone', op: 'notnull' }],
    [{ col: 'id', asc: true }],
  )));
  return listas.flat();
}

async function pacientesPorIds(clinicaId, ids) {
  if (clinicaDaLeitura(clinicaId) == null || !ids?.length) return [];
  const mapa = await mapaPacientesPorIds(ids);
  return [...mapa.values()].filter((paciente) => paciente.telefone);
}

export function criarRepositorioLocal() {
  const configurado = dbLocalConfigurado();
  return {
    modalidade: 'local',
    configurado,
    agendadorAtivo: configurado,
    verificar: () => localSaude(),
    clinicaExiste,
    clinica,
    configAutomacoes,
    // O banco local não conhece a assinatura: no aplicativo de computador quem barra é a nuvem,
    // na reserva de cada envio e na sincronização. Aqui a clínica sempre "pode gravar".
    aceitaEscrita: async () => true,
    salvarMensagem,
    apagarMensagem,
    listarMensagens,
    listarConversas,
    agendadasPendentes,
    reservarAgendada,
    concluirAgendada,
    enviosDoTipo,
    enviosDasConsultas,
    contarEnvios,
    reservarEnvio,
    concluirEnvio,
    soltarPresas,
    outroComputador,
    agendamentosParaConfirmacao,
    agendamentosParaLembrete,
    agendamentosMudados,
    agendamentosParaPosConsulta,
    agendamentosParaRetorno,
    porEmDia,
    agendamentoAgora,
    lembretesEnviados,
    marcarLembrete,
    aniversariantes,
    pacientesPorIds,
  };
}
