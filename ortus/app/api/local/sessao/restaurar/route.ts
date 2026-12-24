import { NextResponse } from 'next/server';
import { renovarSessaoLocal } from '@/lib/local/ponte';
import { exigirJanelaLocal, falhaLocal } from '@/lib/local/rota';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Devolve o login deste computador, em dia, para a tela reabrir sem chamar o
 * Supabase. Sem internet vem o que está guardado, com validade curta.
 *
 * A resposta leva o token de acesso e o de renovação: sem a prova de janela,
 * qualquer página aberta no navegador da máquina poderia pedi-los.
 */
export async function GET(req: Request) {
  const fora = exigirJanelaLocal(req);
  if (fora) return fora;

  try {
    const { status, corpo } = await renovarSessaoLocal();
    if (status !== 200) return NextResponse.json({ autenticado: false }, { status: 401 });
    const { access_token, refresh_token, expires_at, user } = corpo as {
      access_token: string; refresh_token: string; expires_at: number; user: { id: string; email?: string | null };
    };
    return NextResponse.json({ access_token, refresh_token, expires_at, user: { id: user.id, email: user.email ?? null } });
  } catch (err) {
    return falhaLocal('api/local/sessao/restaurar', err);
  }
}
