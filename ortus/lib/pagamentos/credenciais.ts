import 'server-only';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { decifrar } from '@/lib/cifra';

/**
 * Credenciais do Mercado Pago.
 *
 * A equipe da Ortus cola o Access Token e o segredo do webhook em
 * Painel SaaS → Integrações (tabela `plataforma_integracoes`, chave
 * `mercadopago`, os dois segredos juntos e cifrados em ORTUS_CHAVE_CIFRA).
 * Quando a linha está ligada, ela tem prioridade; sem ela, valem as
 * variáveis de ambiente MERCADOPAGO_ACCESS_TOKEN e MERCADOPAGO_WEBHOOK_SECRET
 * (compatibilidade com quem já configurou o servidor).
 */

export type SegredosMercadoPago = {
  accessToken: string;
  webhookSecret: string;
};

export type CredenciaisMercadoPago = SegredosMercadoPago & { origem: 'painel' | 'ambiente' };

/** Lê o JSON cifrado guardado na linha `mercadopago`. null = vazio ou ilegível. */
export function lerSegredosMercadoPago(cifrado: string | null | undefined): SegredosMercadoPago | null {
  if (!cifrado) return null;
  try {
    const bruto = JSON.parse(decifrar(String(cifrado))) as { access_token?: unknown; webhook_secret?: unknown };
    return {
      accessToken: typeof bruto.access_token === 'string' ? bruto.access_token.trim() : '',
      webhookSecret: typeof bruto.webhook_secret === 'string' ? bruto.webhook_secret.trim() : '',
    };
  } catch {
    return null;
  }
}

/** Credenciais em uso agora: as do painel (linha ativa) ou, se não houver, as do ambiente. */
export async function credenciaisMercadoPagoEmUso(): Promise<CredenciaisMercadoPago | null> {
  try {
    const admin = createSupabaseAdmin();
    const { data } = await admin
      .from('plataforma_integracoes')
      .select('ativo, segredo_cifrado')
      .eq('chave', 'mercadopago')
      .maybeSingle();
    if (data?.ativo && data.segredo_cifrado) {
      const lidas = lerSegredosMercadoPago(String(data.segredo_cifrado));
      if (lidas && (lidas.accessToken || lidas.webhookSecret)) return { ...lidas, origem: 'painel' };
    }
  } catch {
    /* banco indisponível ou sem chave de cifra: cai nas variáveis de ambiente */
  }
  const accessToken = (process.env.MERCADOPAGO_ACCESS_TOKEN || '').trim();
  const webhookSecret = (process.env.MERCADOPAGO_WEBHOOK_SECRET || '').trim();
  if (accessToken || webhookSecret) return { accessToken, webhookSecret, origem: 'ambiente' };
  return null;
}
