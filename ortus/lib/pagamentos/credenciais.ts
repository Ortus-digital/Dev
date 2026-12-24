import 'server-only';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { decifrar } from '@/lib/cifra';
import { bancoDesatualizado } from '@/lib/fraseDeErro';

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

/**
 * Credenciais em uso agora: as do painel (linha ativa) ou, se não houver, as do ambiente.
 *
 * Lança quando o banco não responde: não conseguir ler é diferente de não ter credencial. Quem tomasse uma
 * coisa pela outra daria prazo a todas as redes em atraso, ou cobraria com a chave antiga do servidor.
 */
export async function credenciaisMercadoPagoEmUso(): Promise<CredenciaisMercadoPago | null> {
  const { data, error } = await createSupabaseAdmin()
    .from('plataforma_integracoes')
    .select('ativo, segredo_cifrado')
    .eq('chave', 'mercadopago')
    .maybeSingle();
  // Sem a tabela ninguém salvou nada no painel: valem as do ambiente.
  if (error && !bancoDesatualizado(error)) throw Object.assign(new Error(error.message), { code: error.code });
  if (data?.ativo && data.segredo_cifrado) {
    // Com a chave de cifra trocada nada abre, e valem as do ambiente; o vigia avisa os donos.
    const lidas = lerSegredosMercadoPago(String(data.segredo_cifrado));
    if (lidas && (lidas.accessToken || lidas.webhookSecret)) return { ...lidas, origem: 'painel' };
  }
  const accessToken = (process.env.MERCADOPAGO_ACCESS_TOKEN || '').trim();
  const webhookSecret = (process.env.MERCADOPAGO_WEBHOOK_SECRET || '').trim();
  if (accessToken || webhookSecret) return { accessToken, webhookSecret, origem: 'ambiente' };
  return null;
}
