import { NextResponse } from 'next/server';
import { renovarSessaoLocal } from '@/lib/local/ponte';
import { exigirJanelaLocal } from '@/lib/local/rota';
import { registrarFalha } from '@/lib/registro';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A janela pede aqui a renovação do login, no lugar do Supabase
 * (lib/local/renovacao.ts). A resposta tem o mesmo formato da de lá.
 *
 * Leva os tokens: só a janela do aplicativo chega aqui.
 */
export async function POST(req: Request) {
  const fora = exigirJanelaLocal(req, { json: true });
  if (fora) return fora;

  try {
    const { status, corpo } = await renovarSessaoLocal();
    return NextResponse.json(corpo, { status, headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    await registrarFalha({ origem: 'api/local/sessao/renovar' }, err);
    // 503 é o que o cliente do Supabase entende como "tente de novo". Outro erro sairia da conta.
    return NextResponse.json({ msg: 'O programa não respondeu.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
