import 'server-only';
import { mercadoPago } from '@/lib/pagamentos/mercadopago';
import type { ProvedorPagamento } from '@/lib/pagamentos/tipos';
import { pendenciaDoEmail } from '@/lib/email';
import { origemParaEmail } from '@/lib/origemApp';

export type { EstadoPagamento, PagamentoLido, ProvedorPagamento } from '@/lib/pagamentos/tipos';

/**
 * Provedor de pagamento em uso. Hoje só existe o Mercado Pago; a escolha fica
 * em PAGAMENTO_PROVEDOR para trocar sem mexer em quem chama.
 */
export function provedorDePagamento(): ProvedorPagamento | null {
  const nome = (process.env.PAGAMENTO_PROVEDOR || 'mercadopago').trim().toLowerCase();
  if (nome === 'mercadopago') return mercadoPago;
  return null;
}

/**
 * O que falta para cobrar pela internet (mensalidade de quem já é cliente). null = pronto.
 * Lança quando a credencial não pôde ser lida no banco: não saber não é o mesmo que faltar.
 */
export async function pendenciaDoPagamento(): Promise<string | null> {
  const provedor = provedorDePagamento();
  if (!provedor) return 'PAGAMENTO_PROVEDOR desconhecido (use mercadopago).';
  const falta = await provedor.pendencia();
  if (falta) return falta;
  if (!origemParaEmail()) return 'NEXT_PUBLIC_APP_URL não configurada (o provedor precisa do endereço público para o retorno e o webhook).';
  return null;
}

/**
 * O que falta para vender para quem ainda não é cliente. Além do pagamento,
 * precisa do e-mail: é por ele que a pessoa recebe o link para criar a senha.
 * Enquanto houver pendência, a página pública não oferece assinatura.
 */
export async function pendenciaDaVenda(): Promise<string | null> {
  const semEmail = pendenciaDoEmail();
  return semEmail ? `${semEmail} (quem compra recebe o acesso por e-mail).` : pendenciaDoPagamento();
}

export async function vendaDisponivel(): Promise<boolean> {
  return (await pendenciaDaVenda()) === null;
}
