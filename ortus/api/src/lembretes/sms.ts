import { numeroParaSms } from '@/lib/telefoneSms';

/** SMS pelo Twilio. Variáveis: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN e TWILIO_FROM (o número remetente). */

/**
 * `recusado`  o Twilio não aceita este número ou este texto: insistir dá no mesmo.
 * `incerto`   ele não respondeu e pode ter mandado: cada SMS é pago, então não se repete sozinho.
 */
export type ResultadoSms = { ok: true } | { ok: false; erro: string; recusado?: boolean; incerto?: boolean };

const TEMPO_LIMITE_MS = 10_000;
/** O pedido chegou a sair e a ligação caiu antes da resposta. */
const CAIU_NO_CAMINHO = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/** TWILIO_FROM_NUMBER é o nome antigo, ainda aceito. */
const remetente = () => (process.env.TWILIO_FROM || process.env.TWILIO_FROM_NUMBER || '').trim();

export function smsTwilioConfigurado(): boolean {
  return Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && remetente());
}

export async function enviarSmsTwilio(telefone: string, mensagem: string): Promise<ResultadoSms> {
  if (!smsTwilioConfigurado()) return { ok: false, erro: 'Twilio não configurado.' };
  const para = numeroParaSms(telefone);
  if (!para) return { ok: false, erro: 'Telefone inválido.', recusado: true };
  const conta = process.env.TWILIO_ACCOUNT_SID;
  try {
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${conta}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${conta}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')}` },
      body: new URLSearchParams({ To: para, From: remetente(), Body: mensagem }),
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    if (r.ok) return { ok: true };
    // O corpo do erro repete o número de destino: fica só o código e a mensagem.
    const dados = (await r.json().catch(() => ({}))) as { code?: number; message?: string };
    const motivo = (dados.message || '').replace(/\+?\d[\d\s().-]{7,}\d/g, '[telefone]').slice(0, 160);
    return {
      ok: false,
      erro: `O Twilio recusou o envio (${r.status}${dados.code ? `, código ${dados.code}` : ''})${motivo ? `: ${motivo}` : ''}`,
      ...(r.status === 400 ? { recusado: true } : {}),
    };
  } catch (erro) {
    const { name, cause } = erro as Error & { cause?: { code?: string } };
    if (name === 'TimeoutError' || CAIU_NO_CAMINHO.has(cause?.code ?? '')) {
      return { ok: false, erro: 'O Twilio não respondeu: não dá para saber se o SMS saiu.', incerto: true };
    }
    return { ok: false, erro: 'Falha de rede ao falar com o Twilio.' };
  }
}
