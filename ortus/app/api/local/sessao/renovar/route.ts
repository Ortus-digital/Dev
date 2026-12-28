import { NextResponse } from 'next/server';
import { renovarSessaoLocal } from '@/lib/local/ponte';
import { exigirJanelaLocal } from '@/lib/local/rota';
import { registrarFalha } from '@/lib/registro';

/**
 * A janela renova o login aqui, e não na API (lib/login.ts): a chave vale uma
 * vez, e a sincronização usa a mesma. A resposta é igual à de
 * `/api/login/renovar`.
 *
 * Leva o passe e a chave: só a janela do aplicativo chega aqui.
 */
export async function POST(req: Request) {
  const fora = exigirJanelaLocal(req, { json: true });
  if (fora) return fora;

  try {
    const { status, corpo } = await renovarSessaoLocal();
    return NextResponse.json(corpo, { status, headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    await registrarFalha({ origem: 'api/local/sessao/renovar' }, err);
    // 503 quer dizer "tente de novo". Com 4xx a janela entenderia que o acesso acabou e sairia da conta.
    return NextResponse.json({ message: 'O programa não respondeu.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
