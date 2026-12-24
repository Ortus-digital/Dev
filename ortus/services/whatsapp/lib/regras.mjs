/**
 * Regras puras do WhatsApp: telefone, fuso, chave de envio, nova tentativa e
 * o que fazer quando a conexão cai. Sem banco, sem rede e sem relógio próprio:
 * quem chama passa a hora.
 */

// ---------------------------------------------------------------------
// Relógio da clínica
// ---------------------------------------------------------------------

export const FUSO_PADRAO = 'America/Sao_Paulo';

/** O fuso informado, se existir; senão o de Brasília. */
export function fusoValido(fuso) {
  if (typeof fuso !== 'string' || !fuso.trim()) return FUSO_PADRAO;
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: fuso.trim() });
    return fuso.trim();
  } catch {
    return FUSO_PADRAO;
  }
}

/** Data e hora de um instante, vistas no relógio da clínica. */
export function noFuso(instante, fuso) {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: fuso,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(instante).map((p) => [p.type, p.value]),
  );
  return {
    dia: `${partes.year}-${partes.month}-${partes.day}`,
    ano: Number(partes.year),
    mes: partes.month,
    diaMes: partes.day,
    hm: `${partes.hour}:${partes.minute}`,
  };
}

/** Instante em que o dia de hoje começou no relógio da clínica. */
export function inicioDoDia(instante, fuso) {
  const alvo = noFuso(instante, fuso).dia;
  let ms = Date.parse(`${alvo}T00:00:00Z`);
  // Duas voltas acertam a diferença do fuso, inclusive na virada do horário de verão.
  for (let i = 0; i < 2; i += 1) {
    const visto = noFuso(new Date(ms), fuso);
    ms += Date.parse(`${alvo}T00:00:00Z`) - Date.parse(`${visto.dia}T${visto.hm}:00Z`);
  }
  return new Date(ms);
}

/** Horário de envio das automáticas. Fim antes do começo quer dizer que a janela passa da meia-noite. */
export function dentroDaJanela(hm, janela) {
  const inicio = janela?.inicio || '08:00';
  const fim = janela?.fim || '20:00';
  return inicio < fim ? hm >= inicio && hm < fim : hm >= inicio || hm < fim;
}

// ---------------------------------------------------------------------
// Telefone e texto
// ---------------------------------------------------------------------

/**
 * Número para o WhatsApp, só com dígitos. Quem decide se falta o 55 é o tamanho:
 * 10 ou 11 dígitos é número daqui com DDD, mesmo quando o DDD é 55 (oeste
 * gaúcho). Com + ou 00 na frente vale o código do país que foi escrito.
 * A mesma regra está em lib/whatsappTelefone.ts (o serviço não importa .ts).
 */
export function digitosTelefone(telefone) {
  const texto = String(telefone || '').trim();
  let digitos = texto.replace(/\D/g, '');
  let comPais = texto.startsWith('+');
  if (digitos.startsWith('00')) {
    digitos = digitos.slice(2);
    comPais = true;
  }
  // Zero do interurbano, com ou sem o número da operadora: (011) e 0 15 11.
  if (digitos.startsWith('0') && (digitos.length === 13 || digitos.length === 14)) digitos = digitos.slice(3);
  else if (digitos.startsWith('0') && (digitos.length === 11 || digitos.length === 12)) digitos = digitos.slice(1);
  const curto = digitos.length === 10 || digitos.length === 11;
  // "+55 99999-1234" tem o tamanho de um número com DDD: é o DDD 55 escrito com o sinal.
  if (curto && (!comPais || digitos.startsWith('55'))) digitos = `55${digitos}`;
  if (digitos.startsWith('0') || digitos.length < (comPais ? 8 : 12) || digitos.length > 15) return null;
  return digitos;
}

/** A coluna do banco aceita 20 caracteres; telefone maior que isso é anotado só com os números. */
export function telefoneParaGuardar(telefone) {
  const texto = String(telefone || '').trim();
  if (texto.length <= 20) return texto;
  return digitosTelefone(texto) || texto.slice(0, 20);
}

const ROTULOS = {
  'nome do paciente': 'paciente_nome',
  'nome da clínica': 'clinica_nome',
  'telefone da clínica': 'clinica_telefone',
  'data da consulta': 'data_consulta',
  'hora da consulta': 'hora_consulta',
};

/** Troca {{paciente_nome}} e 【nome do paciente】 pelo valor. Valor vazio leva junto o espaço de antes: "Olá!", não "Olá !". */
export function aplicarVariaveis(texto, valores) {
  const trocar = (inteiro, espaco, chave) => {
    const valor = chave ? valores[chave] : undefined;
    if (valor === undefined || valor === null) return inteiro;
    return valor === '' ? '' : `${espaco}${valor}`;
  };
  return String(texto || '')
    .replace(/([ \t]*)\{\{\s*([a-z_]+)\s*\}\}/gi, (inteiro, espaco, chave) => trocar(inteiro, espaco, chave.toLowerCase()))
    .replace(/([ \t]*)【\s*([^】]+?)\s*】/g, (inteiro, espaco, rotulo) => trocar(inteiro, espaco, ROTULOS[rotulo.toLowerCase()]));
}

export function primeiroNome(nome) {
  return String(nome || '').trim().split(/\s+/)[0] || '';
}

// ---------------------------------------------------------------------
// Consultas
// ---------------------------------------------------------------------

/** Débito lançado como linha de agenda não é consulta: o paciente não esteve lá. */
export function ehConsulta(ag) {
  return ag.tipo_registro !== 'debito_manual' && ag.observacoes !== 'Débito manual';
}

/** Dia e hora da consulta, em UTC, do jeito que entram na chave do envio. */
const horarioDe = (ag) => new Date(ag.data_hora).toISOString().replace(/\D/g, '').slice(0, 12);

/** A mensagem vale para aquela data e hora: é pela chave que se sabe o que o paciente leu. */
export const chaveConfirmacao = (ag) => `confirmacao:${ag.id}:${horarioDe(ag)}`;
export const chaveLembrete = (ag) => `lembrete:${ag.id}:${horarioDe(ag)}`;

/**
 * A marca de lembrete que não diz de qual horário é (a de `lembretes_agenda` e a
 * chave antiga, sem a data) só vale se foi feita na véspera desta consulta.
 */
export function marcaVale(feitaEm, dataHora, horas) {
  const feita = Date.parse(feitaEm || '');
  return Number.isFinite(feita) && feita >= Date.parse(dataHora) - horas * 3600_000;
}

// ---------------------------------------------------------------------
// Nova tentativa
// ---------------------------------------------------------------------

/** O programa fechou, ou a página caiu, no meio do envio: não dá para saber se chegou, então não se repete. */
export const FRASE_INTERROMPIDO = 'O envio foi interrompido. Confira na conversa se a mensagem chegou.';
export const FRASE_TELEFONE = 'Telefone inválido.';

/** Falha que não adianta, ou não se deve, repetir. */
const DEFINITIVAS = new Set(['Este número não tem WhatsApp.', 'Conversa inválida.', FRASE_TELEFONE, FRASE_INTERROMPIDO]);
export const MAXIMO_DE_TENTATIVAS = 3;
/** Espera depois da 1ª e da 2ª falha. */
const ESPERA_MS = [0, 10 * 60_000, 60 * 60_000];

export const falhaDefinitiva = (frase) => DEFINITIVAS.has(String(frase || ''));

/** `lembrete:9:202612241300#2` → ['lembrete:9:202612241300', 2] */
export function separarChave(chave) {
  const partes = /^(.*)#(\d+)$/.exec(String(chave));
  return partes ? [partes[1], Number(partes[2])] : [String(chave), 1];
}

/**
 * O que fazer com uma mensagem, pelo que já existe dela no histórico. Cada
 * tentativa é uma linha, com a própria chave (`…`, `…#2`, `…#3`): a chave única
 * é o que impede dois computadores de mandarem a mesma.
 *
 * Devolve `{ chave }` para mandar agora, `{ espera: true }` quando a nova
 * tentativa ainda não chegou na hora, ou null: já foi, está indo ou desistiu.
 */
export function proximaTentativa(base, linhas, agoraMs) {
  let ultima = null;
  for (const linha of linhas || []) {
    const [, numero] = separarChave(linha.chave);
    if (linha.status !== 'falha') return null; // enviada, ou alguém está enviando
    if (!ultima || numero > ultima.numero) ultima = { numero, linha };
  }
  if (!ultima) return { chave: base };
  if (ultima.numero >= MAXIMO_DE_TENTATIVAS || falhaDefinitiva(ultima.linha.erro)) return null;
  const quando = Date.parse(ultima.linha.updated_at || ultima.linha.created_at || '') || 0;
  if (agoraMs - quando < ESPERA_MS[ultima.numero]) return { espera: true };
  return { chave: `${base}#${ultima.numero + 1}` };
}

// ---------------------------------------------------------------------
// O que o paciente já sabe da consulta
//
// A última mensagem que ele recebeu tem de dizer o horário certo. Quem diz qual
// horário ela trazia é a chave do envio.
// ---------------------------------------------------------------------

/** As mensagens que dizem o dia e a hora da consulta. */
export const TIPOS_DE_HORARIO = ['confirmacao', 'mudanca', 'lembrete'];

/** Fim da mensagem que corrige outra: sem isto o paciente ficaria com dois horários na mão, ou acharia que são duas consultas. */
export const FRASE_MUDOU = 'Sua consulta mudou de horário: vale este, não o da mensagem anterior.';

const usaCampo = (modelo, campo) => aplicarVariaveis(modelo, { [campo]: '' }) !== String(modelo || '');

/** O modelo traz o dia ou a hora? */
export function dizOHorario(modelo) {
  return usaCampo(modelo, 'data_consulta') || usaCampo(modelo, 'hora_consulta');
}

/** A que corrige, quando o modelo da confirmação não serve. */
const TEXTO_DA_MUDANCA = 'Olá {{paciente_nome}}! Sua consulta na {{clinica_nome}} agora é dia {{data_consulta}} às {{hora_consulta}}.';

/**
 * O texto da mensagem que corrige: o da confirmação, se ele diz o dia E a hora. O do lembrete nunca serve: foi escrito
 * para a véspera, e "amanhã às 10:00" mandaria no dia errado quem passou para a semana que vem.
 */
export function modeloDaMudanca(confirmacao) {
  const serve = confirmacao?.ativo && usaCampo(confirmacao.texto, 'data_consulta') && usaCampo(confirmacao.texto, 'hora_consulta');
  return `${serve ? confirmacao.texto : TEXTO_DA_MUDANCA}\n\n${FRASE_MUDOU}`;
}

/** Antes disto não há mensagem destas consultas: é de quando a mais antiga foi marcada, com um dia de folga para relógio atrasado. */
export function desdeAPrimeira(consultas) {
  const marcadas = consultas.map((ag) => Date.parse(ag.created_at || '') || 0);
  return new Date(Math.max(Math.min(...marcadas) - 24 * 3600_000, 0)).toISOString();
}

/** `mudanca:9:202612241300:2#3` → { tipo: 'mudanca', horario: '202612241300', volta: 2 }. Chave antiga não tem horário: null. */
function lerChave(chave) {
  const [tipo, , horario = null, volta] = separarChave(chave)[0].split(':');
  return { tipo, horario, volta: Number(volta) || 1 };
}

// A consulta pode trocar de paciente: alguém desistiu, e outro ficou com o horário.
const pacienteDe = (ag) => ag.paciente_id ?? ag.paciente?.id ?? '';
const deOutraPessoa = (linha, ag) => Boolean(linha.paciente_id && pacienteDe(ag)) && String(linha.paciente_id) !== String(pacienteDe(ag));

/** As mensagens que foram para o paciente de agora. Quem entrou no lugar de outro ainda não soube de nada. */
export const doPaciente = (linhas, ag) => (linhas || []).filter((linha) => !deOutraPessoa(linha, ag));

/** A chave para o paciente de agora. A que já saiu para quem estava no lugar dele não serve de novo: vale a volta seguinte. */
export function chaveDoPaciente(base, linhas, ag) {
  const usadas = new Set((linhas || []).filter((linha) => deOutraPessoa(linha, ag)).map((linha) => separarChave(linha.chave)[0]));
  const semVolta = base.split(':').slice(0, 3).join(':');
  let chave = base;
  for (let { volta } = lerChave(base); usadas.has(chave); chave = `${semVolta}:${volta += 1}`);
  return chave;
}

/** A marca de lembrete foi feita para quem estava no lugar dele? */
export function marcaDeOutraPessoa(feitaEm, ag, linhas) {
  const ultima = ultimaMensagem((linhas || []).filter((linha) => deOutraPessoa(linha, ag)));
  return Boolean(ultima) && feitaEm < ultima.fim + SOSSEGO_MS;
}

/** Como o dia e a hora saem no texto: também com letra colada ("14:00h") e no itálico do WhatsApp ("_14:00_"). */
const FORMA = { data_consulta: /(?<!\d)\d\d\/\d\d(?!\d)/, hora_consulta: /(?<!\d)\d\d:\d\d(?!\d)/ };
const diziaOHorario = (linha) => !linha.texto || [...Object.values(FORMA), /(?<!\p{L})(amanh[ãa]|hoje)(?!\p{L})/iu].some((forma) => forma.test(linha.texto));

/**
 * As mensagens que deixaram um horário na mão do paciente, com o horário que diziam.
 * Quem só leu "até breve" não tem o que corrigir.
 *
 * Mensagem de versão até a 0.1.0 não tem o horário na chave: quem diz é o texto
 * que saiu. Traz o dia e a hora que o mesmo modelo escreveria agora? Então é o
 * horário de agora; senão, é outro. Modelo que não diz o horário não resolve, e
 * campo que o texto não tinha não conta: o modelo pode ter ganho o dia depois.
 *
 * `modelos` = { confirmacao: { texto }, lembrete: { texto } }; `agora` = { data_consulta, hora_consulta } desta consulta.
 */
export function comHorarioDoTexto(linhas, ag, modelos, agora) {
  return (linhas || []).filter(diziaOHorario).map((linha) => {
    const { tipo, horario } = lerChave(linha.chave);
    if (horario || !linha.texto) return linha;
    const campos = Object.keys(agora).filter((campo) => usaCampo(modelos?.[tipo]?.texto, campo) && FORMA[campo].test(linha.texto));
    if (!campos.length) return linha;
    return { ...linha, horario: campos.every((campo) => linha.texto.includes(agora[campo])) ? horarioDe(ag) : 'outro' };
  });
}

/** A última mensagem desta consulta que está, ou pode estar, com o paciente: a que falhou não conta; a interrompida conta. */
export function ultimaMensagem(linhas) {
  let ultima = null;
  for (const linha of linhas || []) {
    if (linha.status === 'falha' && linha.erro !== FRASE_INTERROMPIDO) continue;
    const em = Date.parse(linha.created_at || '') || 0;
    const lida = lerChave(linha.chave);
    if (!ultima || em >= ultima.em) ultima = { ...lida, horario: lida.horario ?? linha.horario ?? null, em, fim: Date.parse(linha.updated_at || '') || em };
  }
  return ultima;
}

/** Quem está remarcando costuma mexer mais de uma vez, e os computadores da clínica levam alguns segundos para se acertar. */
const SOSSEGO_MS = 2 * 60_000;
const haPouco = (quando, agoraMs) => agoraMs >= quando && agoraMs - quando < SOSSEGO_MS;

/**
 * A última mensagem avisou de uma mudança que a consulta daqui não mostra? Então
 * quem está atrasado é este computador: só avisa de mudança quem já a conhece. Um
 * lembrete com outro horário é o contrário: quem mandou é que não sabia dela.
 */
export function copiaAtrasada(ag, ultima) {
  if (ultima?.tipo !== 'mudanca' || ultima.horario === horarioDe(ag)) return false;
  return (Date.parse(ag.updated_at || '') || ultima.em) < ultima.em;
}

/**
 * A consulta mudou de horário depois de uma mensagem?
 *
 * null = não há o que corrigir. `{ espera: true }` = ainda pode mudar. `{ base }` =
 * a chave da mensagem que corrige, com a volta quando o horário já foi e voltou:
 * 10h, 15h e 10h de novo são mensagens diferentes.
 */
export function avisoDeMudanca(ag, linhas, agoraMs) {
  const ultima = ultimaMensagem(linhas);
  const horario = horarioDe(ag);
  if (!ultima?.horario || ultima.horario === horario) return null;
  const mudouEm = Date.parse(ag.updated_at || '') || ultima.em;
  // Já houve mensagem deste horário numa ida anterior? Conta o que é de antes da última mensagem e, se ela falhou por
  // um problema que passa, o que é de antes da última mudança.
  const volta = 1 + Math.max(0, ...linhas.map((linha) => {
    const { tipo, horario: dela, volta: numero } = lerChave(linha.chave);
    const em = Date.parse(linha.created_at || '') || 0;
    const passou = em <= ultima.em || (em < mudouEm && !falhaDefinitiva(linha.erro));
    return tipo === 'mudanca' && dela === horario && passou ? numero : 0;
  }));
  if (copiaAtrasada(ag, ultima)) {
    // Atraso se resolve em segundos. Depois de uma hora é desacordo (a nuvem recusou a mudança, ou a última saiu de um
    // computador sem internet que ainda não sabia dela): corrige, e uma vez só depois de cada mudança, para dois
    // computadores não ficarem se corrigindo. A que já tinha dito este horário antes da mudança não conta.
    const corrigiu = linhas.some((linha) => {
      const { tipo, horario: dela } = lerChave(linha.chave);
      const em = Date.parse(linha.created_at || '') || 0;
      return tipo === 'mudanca' && dela === horario && em >= mudouEm && em <= ultima.em;
    });
    if (corrigiu) return null;
    if (agoraMs - ultima.em < 3600_000) return { espera: true };
  }
  if (haPouco(mudouEm, agoraMs) || haPouco(ultima.em, agoraMs)) return { espera: true };
  return { base: `mudanca:${ag.id}:${horario}${volta > 1 ? `:${volta}` : ''}` };
}

/**
 * O paciente já foi lembrado deste horário, ou soube dele há menos de `horas` (o
 * prazo do lembrete)? Com `semHorario`, o modelo não traz dia nem hora: outra
 * mensagem seria igual à que ele acabou de receber.
 */
export function jaSabeDoHorario(ag, ultima, horas, semHorario = false) {
  if (!ultima) return false;
  const este = !ultima.horario || ultima.horario === horarioDe(ag);
  if (!este && !semHorario) return false;
  if (este && ultima.horario && ultima.tipo === 'lembrete') return true;
  return ultima.em >= Date.parse(ag.data_hora) - horas * 3600_000;
}

/** Há menos de `horas`, uma mensagem deste horário voltou por culpa do número: o lembrete voltaria igual, e seria mais uma falha no histórico. */
export function numeroNaoRecebe(ag, linhas, horas) {
  return (linhas || []).some((linha) => linha.status === 'falha' && falhaDefinitiva(linha.erro) && lerChave(linha.chave).horario === horarioDe(ag)
    && Date.parse(linha.created_at || '') >= Date.parse(ag.data_hora) - horas * 3600_000);
}

/** A marca feita junto com uma mensagem vale para o horário dela, e não para o que a consulta ganhou enquanto a mensagem saía. */
export function marcaDeOutroHorario(feitaEm, ag, ultima) {
  return Boolean(ultima?.horario) && ultima.horario !== horarioDe(ag) && feitaEm < ultima.fim + SOSSEGO_MS;
}

/** Mensagem agendada: o número da tentativa fica na própria frase que a tela mostra. */
export function tentativaDaAgendada(item) {
  return Number(/^Tentativa (\d) de \d/.exec(item?.erro || '')?.[1] || 0);
}

export function agendadaPronta(item, agoraMs) {
  const feitas = tentativaDaAgendada(item);
  return feitas === 0 || agoraMs - (Date.parse(item.updated_at || '') || 0) >= (ESPERA_MS[feitas] ?? 0);
}

/** Como a agendada fica depois de uma falha: volta para a fila, ou desiste e aparece para a pessoa. */
export function depoisDaFalha(item, frase) {
  const feitas = tentativaDaAgendada(item) + 1;
  if (falhaDefinitiva(frase) || feitas >= MAXIMO_DE_TENTATIVAS) return { status: 'falha', erro: frase };
  return { status: 'pendente', erro: `Tentativa ${feitas} de ${MAXIMO_DE_TENTATIVAS}: ${frase}` };
}

// ---------------------------------------------------------------------
// Queda da conexão
//
// Os motivos são os textos que a biblioteca do WhatsApp entrega em
// `disconnected`. A lista pode ter ficado para trás: motivo fora dela é tratado
// com cuidado (poucas tentativas, nunca sai da conta) em lib/religacao.mjs.
// ---------------------------------------------------------------------

/** Nosso: o navegador não abriu, travou ou fechou sozinho. */
export const QUEDA_DO_NAVEGADOR = 'NAVEGADOR';

/** Saiu pelo celular, foi bloqueado, ou está aberto em outro lugar: só uma pessoa resolve. */
const PEDE_PESSOA = new Set(['LOGOUT', 'UNPAIRED', 'UNPAIRED_IDLE', 'CONFLICT', 'TOS_BLOCK', 'SMB_TOS_BLOCK', 'DEPRECATED_VERSION']);
/** Rede ou o próprio WhatsApp Web: passa. */
const PASSAGEIRA = new Set([QUEDA_DO_NAVEGADOR, 'TIMEOUT', 'OPENING', 'PAIRING', 'UNLAUNCHED', 'PROXYBLOCK', 'NAVIGATION']);

/** @returns {'pessoa' | 'passageira' | 'desconhecida'} */
export function tipoDeQueda(motivo) {
  const texto = String(motivo || '').trim().toUpperCase();
  if (PEDE_PESSOA.has(texto)) return 'pessoa';
  return PASSAGEIRA.has(texto) ? 'passageira' : 'desconhecida';
}

const ESPERAS_PARA_RELIGAR_MIN = [1, 2, 5, 10, 15, 30];

/** Quanto esperar antes de tentar de novo, em milissegundos: cada queda seguida espera mais. */
export function esperaParaReligar(falhas) {
  const posicao = Math.min(Math.max(falhas, 1), ESPERAS_PARA_RELIGAR_MIN.length) - 1;
  return ESPERAS_PARA_RELIGAR_MIN[posicao] * 60_000;
}
