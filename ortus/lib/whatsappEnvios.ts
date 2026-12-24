/**
 * O que a tela mostra de um envio do WhatsApp. Puro, sem banco.
 *
 * O serviço (services/whatsapp) refaz sozinho a mensagem que falhou, até três
 * vezes. Cada tentativa de uma automática é uma linha em `whatsapp_envios`, com
 * a chave terminada em `#2` e `#3`; a tela junta as três numa só. Na agendada, o
 * número da tentativa fica no próprio `erro`.
 */

export type EnvioGravado = {
  id: number;
  chave: string;
  tipo: string;
  paciente_id: string | null;
  nome: string | null;
  telefone: string | null;
  texto: string | null;
  status: 'enviando' | 'enviada' | 'falha';
  erro: string | null;
  created_at: string;
  updated_at: string | null;
};

/** `refazendo`: falhou, e o Ortus ainda vai tentar de novo sozinho. */
export type SituacaoDoEnvio = 'enviando' | 'enviada' | 'refazendo' | 'falha';
export type Envio = EnvioGravado & { situacao: SituacaoDoEnvio; motivo: string | null; tentativas: number };

const INTERROMPIDO = 'O envio foi interrompido. Confira na conversa se a mensagem chegou.';
/** Falhas que não adianta, ou não se deve, repetir. As mesmas de services/whatsapp/lib/regras.mjs. */
export const FALHAS_DEFINITIVAS: ReadonlySet<string> = new Set([
  'Este número não tem WhatsApp.', 'Conversa inválida.', 'Telefone inválido.', INTERROMPIDO,
]);
/** Motivos de falha que o serviço grava em `whatsapp_envios` e `whatsapp_agendadas`. */
const MOTIVOS: ReadonlySet<string> = new Set([
  ...FALHAS_DEFINITIVAS, 'WhatsApp desconectado.', 'O WhatsApp atualizou a tela. Tente enviar de novo.', 'Não foi possível enviar.',
]);
const MAXIMO_DE_TENTATIVAS = 3;
const HORA = 3_600_000;
/** A terceira tentativa sai 1 h 10 depois da primeira. Passado este tempo sem outra, o Ortus não vai mais tentar. */
const DESISTIU_MS = 3 * HORA;

/**
 * Motivo de falha de um envio, do jeito que pode ir para a tela. Versões antigas
 * do serviço gravavam a mensagem crua do navegador: o que não é um dos motivos
 * conhecidos vira o aviso fixo.
 */
export function erroDeEnvio(texto: string | null | undefined): string | null {
  const limpo = String(texto || '').trim();
  if (!limpo) return null;
  const tentativa = /^Tentativa (\d) de (\d): /.exec(limpo);
  if (tentativa) return `Ainda não saiu (tentativa ${tentativa[1]} de ${tentativa[2]}). O Ortus tenta de novo sozinho.`;
  return MOTIVOS.has(limpo) ? limpo : 'Não foi possível enviar.';
}

/** Ficou "Enviando" porque o programa fechou no meio, e nenhum computador voltou para dizer. */
export function envioInterrompido(linha: { status: string; updated_at: string | null; created_at?: string }, agora = Date.now()): boolean {
  const desde = Date.parse(linha.updated_at || linha.created_at || '');
  return linha.status === 'enviando' && Number.isFinite(desde) && agora - desde > HORA;
}

function separar(chave: string): { base: string; numero: number } {
  const partes = /^(.*)#(\d+)$/.exec(chave);
  return partes ? { base: partes[1], numero: Number(partes[2]) } : { base: chave, numero: 1 };
}

function situacao(ultima: EnvioGravado, numero: number, agora: number): { situacao: SituacaoDoEnvio; motivo: string | null } {
  if (envioInterrompido(ultima, agora)) return { situacao: 'falha', motivo: INTERROMPIDO };
  if (ultima.status !== 'falha') return { situacao: ultima.status, motivo: null };
  const motivo = erroDeEnvio(ultima.erro) || 'Não foi possível enviar.';
  const desde = Date.parse(ultima.updated_at || ultima.created_at);
  const volta = numero < MAXIMO_DE_TENTATIVAS && !FALHAS_DEFINITIVAS.has(motivo) && agora - desde < DESISTIU_MS;
  return { situacao: volta ? 'refazendo' : 'falha', motivo };
}

/** Uma linha por mensagem, com a situação da última tentativa. Da mais nova para a mais antiga. */
export function juntarTentativas(linhas: EnvioGravado[], agora = Date.now()): Envio[] {
  const mensagens = new Map<string, { numero: number; linha: EnvioGravado }>();
  for (const linha of linhas) {
    const { base, numero } = separar(String(linha.chave || linha.id));
    const atual = mensagens.get(base);
    if (!atual || numero > atual.numero) mensagens.set(base, { numero, linha });
  }
  return [...mensagens.values()]
    .map(({ numero, linha }) => ({ ...linha, ...situacao(linha, numero, agora), tentativas: numero }))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}
