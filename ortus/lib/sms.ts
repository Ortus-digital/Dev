/** SMS pelo aparelho de quem está usando. O lembrete automático sai pela API (api/src/lembretes/sms.ts). */
import { NO_APLICATIVO } from '@/lib/local/renovacao';
import { numeroParaSms } from '@/lib/telefoneSms';

/** Abre o app de SMS do aparelho. false quando não abriu: o aplicativo de computador não abre links de SMS. */
export function abrirSmsCliente(telefone: string | null | undefined, mensagem: string): boolean {
  const numero = numeroParaSms(telefone);
  if (!numero || NO_APLICATIVO) return false;
  if (typeof window !== 'undefined') window.open(`sms:${numero}?body=${encodeURIComponent(mensagem)}`, '_blank');
  return true;
}
