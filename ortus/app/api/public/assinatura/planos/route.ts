import { NextResponse } from 'next/server';
import { listarPlanosPublicos } from '@/lib/assinaturasServidor';
import { vendaDisponivel } from '@/lib/pagamentos';
import { ERRO_INTERNO, registrarFalha } from '@/lib/registro';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET — planos à venda e se a assinatura pela internet está disponível.
 *
 * `disponivel: false` quando falta configurar o provedor de pagamento, o
 * e-mail (quem compra recebe o acesso por ele) ou o catálogo: a página pública deixa de oferecer "Assinar" e mostra o contato.
 * Não diz o que falta — isso é assunto do painel, não de visitante.
 * 503 quando o catálogo ou a credencial não puderam ser lidos: a página oferece "Tentar de novo".
 */
export async function GET() {
  const semCache = { headers: { 'cache-control': 'no-store' } };
  try {
    const planos = await listarPlanosPublicos(createSupabaseAdmin());
    return NextResponse.json({ disponivel: planos.length > 0 && await vendaDisponivel(), planos }, semCache);
  } catch (erro) {
    await registrarFalha({ origem: 'api/public/assinatura/planos' }, erro);
    return NextResponse.json({ error: ERRO_INTERNO }, { status: 503, ...semCache });
  }
}
