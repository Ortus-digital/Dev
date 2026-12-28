import { MOTIVO_CONTA_NAO_CRIADA, MOTIVO_REVISAR } from '@/lib/saas';
import { emailValido } from '../email/email';

/**
 * O que os alertas têm de regra pura: as chaves, as frases e a lista fixa de
 * quem recebe. Quem grava e manda o e-mail é o AlertasService.
 *
 * Chaves: rotina:<nome> · config:<item> · aviso:<item> · falhas · whatsapp ·
 *         copia_banco · disco · pagamento:<nº no provedor> · compra:<pedido> ·
 *         acesso:<pedido> · cobranca_emails
 */

export const SEM_DESTINATARIO = 'Sem destinatário para o alerta: defina ALERTA_EMAILS ou um dono da plataforma com e-mail de acesso.';

/** Assunto de cobrança abre a aba Assinaturas do painel; o resto, a Operação. */
export function ehDeCobranca(chave: string): boolean {
  return /^(pagamento:|compra:|acesso:|cobranca_emails$)/.test(chave);
}

// As frases são as mesmas para quem percebe na hora e para o vigia.
export function fraseDoPagamentoAConferir(ref: string, motivo: string | null): string {
  return `Pagamento nº ${ref} precisa de conferência: ${(MOTIVO_REVISAR[motivo || ''] || motivo || 'motivo não informado')}. Confira no Mercado Pago e marque como resolvido no painel.`;
}
export function fraseDaCompraSemConta(motivo: string | null): string {
  return `Uma compra foi paga e a conta não foi criada: ${MOTIVO_CONTA_NAO_CRIADA[motivo || ''] || motivo || 'motivo não informado'}. O Ortus tenta de novo sozinho; no painel dá para criar na hora.`;
}
export function fraseDoAcessoQueNaoSaiu(erro: string | null): string {
  return `Uma conta paga foi criada, mas o link de acesso não saiu por e-mail: ${erro || 'motivo não informado'} No painel dá para mandar de novo.`;
}

export function semRepetir(emails: string[]): string[] {
  return Array.from(new Map(emails.map((email) => [email.toLowerCase(), email])).values());
}

/** ALERTA_EMAILS, separados por vírgula. Vale também com o banco fora do ar. */
export function emailsFixos(): string[] {
  return semRepetir((process.env.ALERTA_EMAILS || '').split(',').map((email) => email.trim()).filter(emailValido));
}
