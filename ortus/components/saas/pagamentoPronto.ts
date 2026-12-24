import { chamarApi } from '@/lib/apiAutenticada';

/** O Mercado Pago está pronto para cobrar? null = não deu para saber, e aí ninguém é avisado à toa. */
export async function pagamentoPronto(): Promise<boolean | null> {
  const r = await chamarApi<{ mercadopago?: { pronto?: boolean } }>('/api/super-admin/integracoes');
  return r.ok && typeof r.dados.mercadopago?.pronto === 'boolean' ? r.dados.mercadopago.pronto : null;
}

export const SEM_PAGAMENTO_PRONTO = 'O Mercado Pago ainda não está pronto em Integrações: a fatura é criada, mas o e-mail para a clínica só sai quando ele estiver.';
