/** Envio de SMS via Twilio (servidor) ou link sms: (cliente). */
import { NO_APLICATIVO } from '@/lib/local/renovacao';

/**
 * `recusado`  o Twilio não aceita este número ou este texto: insistir dá no mesmo.
 * `incerto`   ele não respondeu a tempo e pode ter mandado: cada SMS é pago, então não se repete sozinho.
 */
export type ResultadoSms = { ok: boolean; metodo: 'twilio' | 'cliente' | 'nenhum'; erro?: string; recusado?: boolean; incerto?: boolean };

const TEMPO_LIMITE_MS = 10_000;

/** Só os dígitos, sem o zero de discagem na frente ("011 9…"). */
const digitosDe = (telefone: string | null | undefined) => (telefone || '').replace(/\D/g, '').replace(/^0+/, '');

function normalizarTelefoneBr(telefone: string): string {
  const digits = digitosDe(telefone);
  if (digits.startsWith('55') && digits.length >= 12) return `+${digits}`;
  if (digits.length >= 10) return `+55${digits}`;
  return '';
}

/** Celular brasileiro: DDD e nove dígitos começando em 9. Fixo não recebe SMS. */
export function recebeSms(telefone: string | null | undefined): boolean {
  return /^(?:55)?\d{2}9\d{8}$/.test(digitosDe(telefone));
}

/** Abre app de SMS no dispositivo (fallback sem gateway). false quando não abriu: o aplicativo de computador não abre links de SMS. */
export function abrirSmsCliente(telefone: string | null | undefined, mensagem: string): boolean {
  const e164 = normalizarTelefoneBr(telefone || '');
  if (!e164 || NO_APLICATIVO) return false;
  const numero = e164.replace('+', '');
  if (typeof window !== 'undefined') {
    window.open(`sms:+${numero}?body=${encodeURIComponent(mensagem)}`, '_blank');
  }
  return true;
}

/** Número remetente. O nome oficial é TWILIO_FROM; TWILIO_FROM_NUMBER é aceito por compatibilidade. */
function remetenteTwilio(): string {
  return (process.env.TWILIO_FROM || process.env.TWILIO_FROM_NUMBER || '').trim();
}

/** Envia SMS via API Twilio (server-side). Requer TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN e TWILIO_FROM. */
export async function enviarSmsTwilio(telefone: string, mensagem: string): Promise<ResultadoSms> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = remetenteTwilio();

  if (!sid || !token || !from) {
    return { ok: false, metodo: 'nenhum', erro: 'Twilio não configurado' };
  }

  const to = normalizarTelefoneBr(telefone);
  if (!to) return { ok: false, metodo: 'nenhum', erro: 'Telefone inválido', recusado: true };

  const body = new URLSearchParams({ To: to, From: from, Body: mensagem });
  const auth = Buffer.from(`${sid}:${token}`).toString('base64');

  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    if (!res.ok) {
      // O corpo do erro repete o número de destino: fica só o código e a mensagem.
      const dados = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
      const motivo = (dados.message || '').replace(/\+?\d[\d\s().-]{7,}\d/g, '[telefone]').slice(0, 160);
      return {
        ok: false,
        metodo: 'twilio',
        erro: `O Twilio recusou o envio (${res.status}${dados.code ? `, código ${dados.code}` : ''})${motivo ? `: ${motivo}` : ''}`,
        ...(res.status === 400 ? { recusado: true } : {}),
      };
    }
    return { ok: true, metodo: 'twilio' };
  } catch (erro) {
    if (erro instanceof Error && erro.name === 'TimeoutError') {
      return { ok: false, metodo: 'twilio', erro: 'O Twilio não respondeu a tempo: não dá para saber se o SMS saiu.', incerto: true };
    }
    return { ok: false, metodo: 'twilio', erro: 'Falha de rede ao falar com o Twilio.' };
  }
}

export function smsTwilioConfigurado(): boolean {
  return !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && remetenteTwilio());
}
