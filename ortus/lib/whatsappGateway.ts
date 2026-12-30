import { registrarFalha, type ContextoFalha } from '@/lib/registro';

/**
 * Ponte entre o Ortus e o serviço do WhatsApp (services/whatsapp/server.mjs).
 * Quem usa: a API do site (api/src/whatsapp e o vigia) e o servidor do
 * aplicativo de computador (app/api/whatsapp).
 *
 * O whatsapp-web.js abre um navegador e guarda a sessão em disco: é um processo
 * à parte, que fica ligado. Por isso o modo é explícito:
 *
 *   aplicativo    o Ortus de computador sobe o serviço e entrega endereço e
 *                 segredo a este servidor (ORTUS_DESKTOP=1).
 *   servidor      processo sempre ligado (na VM, ortus-whatsapp.service),
 *                 informado por WHATSAPP_GATEWAY_URL e WHATSAPP_GATEWAY_SECRET.
 *   filho         a API sobe o serviço como processo filho
 *                 (api/src/whatsapp/processo.ts). Vale em desenvolvimento; em
 *                 produção só com WHATSAPP_GATEWAY_AUTOSTART=1.
 *   indisponivel  nenhum dos três. A rota diz isso e a tela explica, em vez de
 *                 oferecer um Conectar que nunca funcionaria.
 *
 * Regra de saída: stack, caminho de arquivo, saída de processo e nome de
 * variável nunca saem daqui para o navegador. O detalhe vai para o registro de
 * falhas e quem chama recebe uma frase fixa.
 */

const emProducao = () => process.env.NODE_ENV === 'production';
const urlInformada = () => (process.env.WHATSAPP_GATEWAY_URL || '').trim();
/** Cada ambiente tem a própria API (e a própria porta): o gateway filho não pode dividir a 3920 com outro. */
const portaDoGateway = () => {
  const propria = Number(process.env.WHATSAPP_GATEWAY_PORT || 0);
  if (Number.isInteger(propria) && propria > 0) return propria;
  const daApi = Number(process.env.API_PORT || 0);
  return Number.isInteger(daApi) && daApi > 0 ? daApi + 1000 : 3920;
};
const urlBase = () => (urlInformada() || `http://127.0.0.1:${portaDoGateway()}`).replace(/\/$/, '');

export type ModoWhatsapp = 'aplicativo' | 'servidor' | 'agente' | 'indisponivel';
type ModoInterno = ModoWhatsapp | 'filho';

export type MotivoFalha =
  | 'nao_configurado'
  | 'nao_instalado'
  | 'abrindo'
  | 'parou'
  | 'recusou'
  | 'demorou'
  | 'servico'
  | 'sem_agente';

/** As únicas frases que este arquivo devolve quando o serviço não atende. */
export const AVISOS_WHATSAPP = {
  nao_configurado: 'O WhatsApp não está configurado neste servidor.',
  nao_instalado: 'O serviço do WhatsApp não está instalado neste servidor.',
  abrindo: 'O WhatsApp ainda está abrindo. Tente de novo em alguns segundos.',
  parou: 'O serviço do WhatsApp parou. Avise o suporte.',
  parou_no_aplicativo: 'O WhatsApp deste computador parou. Feche o Ortus e abra de novo.',
  recusou: 'O serviço do WhatsApp recusou este servidor. Avise o suporte.',
  demorou: 'O WhatsApp demorou para responder. Tente de novo.',
  servico: 'O WhatsApp não conseguiu concluir agora. Tente de novo.',
  sem_agente: 'O auxiliar do WhatsApp não está conectado neste computador.',
} as const;

/**
 * Frases que o serviço escreve para a tela (erroHttp e estado da sessão em
 * services/whatsapp/server.mjs). Qualquer outro texto vindo de lá é detalhe
 * técnico: fica no registro e a tela recebe um aviso fixo. Vale também para um
 * serviço de versão antiga, que ainda devolvia a mensagem crua do navegador.
 */
const FRASES_DO_SERVICO = new Set([
  'O WhatsApp atualizou a tela. Tente enviar de novo.',
  'WhatsApp desconectado.',
  'Mídia não encontrada.',
  'A mídia não está mais disponível no celular.',
  'Conversa inválida.',
  'Mensagem inválida.',
  'Mensagem não encontrada.',
  'Este número não tem WhatsApp.',
  'A mensagem passa de 4000 caracteres.',
  'Escreva uma mensagem.',
  'Arquivo inválido.',
  'Arquivo grande demais.',
  'Mensagem grande demais.',
  'Não foi possível autenticar. Gere o QR de novo.',
  'A sessão foi encerrada no celular.',
  'O WhatsApp desconectou.',
  'O WhatsApp desconectou. O Ortus está tentando reconectar.',
  'O WhatsApp desconectou e não voltou sozinho. Conecte de novo.',
  'O WhatsApp pediu para conectar de novo.',
  'O WhatsApp desta clínica foi aberto em outro lugar. Conecte de novo para usar por aqui.',
  'O WhatsApp bloqueou este número. Veja o motivo no celular da clínica.',
  'O WhatsApp pede uma versão mais nova do Ortus. Avise o suporte.',
  'O envio foi interrompido. Confira na conversa se a mensagem chegou.',
  'Não foi possível gerar o QR. Tente de novo.',
  'Não foi possível abrir o WhatsApp. Tente de novo; se continuar, avise o suporte.',
  'Não foi possível abrir o WhatsApp. O Ortus vai tentar de novo sozinho.',
  'Clínica não encontrada.',
  'Este servidor chegou ao limite de clínicas com o WhatsApp ligado. Avise o suporte.',
  'O WhatsApp demorou para responder. Tente de novo.',
]);

/** Devolve o texto só quando ele é uma das frases escritas para a tela. */
export function fraseDoServico(texto: unknown): string | null {
  return typeof texto === 'string' && FRASES_DO_SERVICO.has(texto) ? texto : null;
}

function enderecoLocal() {
  try {
    const host = new URL(urlBase()).hostname;
    return host === '127.0.0.1' || host === 'localhost';
  } catch {
    return false;
  }
}

function modoInterno(): ModoInterno {
  const segredoNoAmbiente = Boolean(process.env.WHATSAPP_GATEWAY_SECRET);
  // No aplicativo quem sobe o serviço é o Electron, que informa as duas variáveis.
  if (process.env.ORTUS_DESKTOP === '1') {
    return urlInformada() && segredoNoAmbiente ? 'aplicativo' : 'indisponivel';
  }
  // No site o WhatsApp roda no auxiliar local da clínica; nenhum gateway sobe no servidor.
  if (daApi.chamarAgente) return 'agente';
  const servicoExterno = Boolean(urlInformada() && segredoNoAmbiente);
  if (daApi.garantirServico && enderecoLocal()) {
    // Sem um serviço externo configurado, a própria API sobe o gateway (inclusive
    // em produção): é o que faz o QR aparecer sem depender de systemd/arquivo de ambiente.
    if (!servicoExterno || !emProducao() || process.env.WHATSAPP_GATEWAY_AUTOSTART === '1') return 'filho';
  }
  return servicoExterno ? 'servidor' : 'indisponivel';
}

let avisouSemServico = false;

/** Onde o WhatsApp roda, do ponto de vista de quem usa a tela. */
export function modoWhatsapp(): ModoWhatsapp {
  const modo = modoInterno();
  if (modo === 'indisponivel' && !avisouSemServico) {
    avisouSemServico = true;
    console.warn(
      'WhatsApp indisponível neste servidor: informe WHATSAPP_GATEWAY_URL e WHATSAPP_GATEWAY_SECRET de um processo sempre ligado, '
      + 'ou esconda a aba com NEXT_PUBLIC_WHATSAPP_ATIVO=0.',
    );
  }
  return modo === 'filho' ? 'servidor' : modo;
}

type DaApi = {
  /** O registro de falhas que o painel do dono mostra. Sem ele, a falha sai só no stderr. */
  registrar?: (contexto: ContextoFalha, erro: unknown) => Promise<void>;
  /** Sobe o serviço nesta máquina, no modo `filho`. */
  garantirServico?: (porta: number) => Promise<MotivoFalha | null>;
  /** Manda o comando pelo túnel até o auxiliar da clínica. `null` = auxiliar offline. */
  chamarAgente?: (
    clinicaId: string,
    caminho: string,
    init?: { method?: string; body?: unknown; tempoLimiteMs?: number },
  ) => Promise<{ status: number; dados: unknown } | null>;
};
let daApi: DaApi = {};

/** O que só a API do site tem. O aplicativo de computador usa este arquivo sem nada disto. */
export function ligarGatewayNaApi(partes: DaApi): void {
  daApi = partes;
}

const ultimoRegistro = new Map<string, number>();

/** A tela consulta o estado a cada poucos segundos: a mesma falha entra no registro uma vez a cada dez minutos. */
export function anotarFalhaDoGateway(chave: string, detalhe: string): void {
  const agora = Date.now();
  if (agora - (ultimoRegistro.get(chave) ?? 0) < 600_000) return;
  ultimoRegistro.set(chave, agora);
  void (daApi.registrar ?? registrarFalha)({ origem: 'whatsapp/gateway', extra: { motivo: chave } }, new Error(detalhe));
}

let semRespostaDesde = 0;

export type RespostaGateway =
  | { ok: true; status: number; dados: unknown }
  | { ok: false; status: number; dados: { erro: string }; motivo: MotivoFalha };

function falha(status: number, motivo: MotivoFalha, erro: string = AVISOS_WHATSAPP[motivo]): RespostaGateway {
  return { ok: false, status, dados: { erro }, motivo };
}

/** O serviço não respondeu: conexão recusada, endereço que não resolve ou tempo esgotado. */
function semResposta(modo: ModoInterno, erro: unknown): RespostaGateway {
  const nome = erro instanceof Error ? erro.name : '';
  if (nome === 'TimeoutError' || nome === 'AbortError') {
    anotarFalhaDoGateway('demorou', 'O serviço do WhatsApp não respondeu dentro do tempo limite.');
    return falha(504, 'demorou');
  }
  const causa = erro instanceof Error && erro.cause && typeof erro.cause === 'object'
    ? (erro.cause as { code?: unknown }).code
    : null;
  anotarFalhaDoGateway(
    `sem_resposta:${modo}`,
    `Serviço do WhatsApp sem resposta (modo ${modo}, ${typeof causa === 'string' ? causa : 'falha de rede'}).`
    + (modo === 'servidor' && emProducao() ? ' Em produção a API não sobe o serviço: confira o processo que deveria estar ligado.' : ''),
  );
  const agora = Date.now();
  if (!semRespostaDesde) semRespostaDesde = agora;
  // Um reinício leva alguns segundos; no aplicativo o serviço sobe junto com o programa.
  const tolerancia = modo === 'aplicativo' ? 90_000 : 20_000;
  if (agora - semRespostaDesde < tolerancia) return falha(503, 'abrindo');
  return falha(503, 'parou', modo === 'aplicativo' ? AVISOS_WHATSAPP.parou_no_aplicativo : AVISOS_WHATSAPP.parou);
}

/**
 * Chama o serviço do WhatsApp. Quando ele não atende, `dados.erro` é sempre uma
 * frase fixa (AVISOS_WHATSAPP) ou uma das frases que o próprio serviço escreve
 * para a tela; o texto técnico fica no registro de falhas.
 */
function interpretarResposta(status: number, dados: unknown, caminho: string): RespostaGateway {
  if (status >= 200 && status < 300) return { ok: true, status, dados: dados ?? {} };
  const texto = dados && typeof dados === 'object' ? (dados as { erro?: unknown }).erro : null;
  const frase = fraseDoServico(texto);
  if (frase) return falha(status, 'servico', frase);
  if (status === 401 || status === 403) {
    anotarFalhaDoGateway('recusou', `O serviço do WhatsApp recusou o segredo deste servidor (HTTP ${status}).`);
    return falha(502, 'recusou');
  }
  // O caminho vai sem a consulta: nela viajam telefone e id de conversa.
  const rota = caminho.split('?')[0];
  anotarFalhaDoGateway(
    `servico:${status}:${rota.split('/')[3] || 'estado'}`,
    `O serviço do WhatsApp respondeu HTTP ${status} em ${rota}: ${typeof texto === 'string' ? texto : 'sem texto'}`,
  );
  return falha(status >= 500 ? 502 : status, 'servico');
}

export async function chamarWhatsappGateway(
  caminho: string,
  init?: { method?: string; body?: unknown; tempoLimiteMs?: number },
): Promise<RespostaGateway> {
  const modo = modoInterno();
  if (modo === 'indisponivel') return falha(503, 'nao_configurado');
  if (modo === 'agente') {
    const clinicaId = /^\/sessoes\/([1-9]\d{0,11})(?:\/|$)/.exec(caminho)?.[1];
    if (!clinicaId) return falha(503, 'sem_agente');
    let bruta: { status: number; dados: unknown } | null = null;
    try {
      bruta = await daApi.chamarAgente!(clinicaId, caminho, init);
    } catch (erro) {
      anotarFalhaDoGateway('agente', `O túnel do auxiliar falhou: ${erro instanceof Error ? erro.message : 'erro desconhecido'}`);
      return falha(503, 'sem_agente');
    }
    if (!bruta) return falha(503, 'sem_agente');
    semRespostaDesde = 0;
    return interpretarResposta(bruta.status, bruta.dados, caminho);
  }
  if (modo === 'filho') {
    const impedimento = await daApi.garantirServico!(portaDoGateway());
    if (impedimento) return falha(503, impedimento);
  }
  const segredo = process.env.WHATSAPP_GATEWAY_SECRET;
  if (!segredo) return falha(503, 'nao_configurado');

  let resposta: Response;
  try {
    resposta = await fetch(`${urlBase()}${caminho}`, {
      method: init?.method || 'GET',
      headers: {
        'content-type': 'application/json',
        'x-ortus-whatsapp-secret': segredo,
      },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      cache: 'no-store',
      signal: init?.tempoLimiteMs ? AbortSignal.timeout(init.tempoLimiteMs) : undefined,
    });
  } catch (erro) {
    return semResposta(modo, erro);
  }
  semRespostaDesde = 0;
  const dados: unknown = await resposta.json().catch(() => null);
  return interpretarResposta(resposta.status, dados, caminho);
}
