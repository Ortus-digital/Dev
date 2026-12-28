import { NextResponse } from 'next/server';
import { recusarForaDaJanela } from '@/lib/local/janela';
import { desktopAtivo } from '@/lib/local/ponte';

/**
 * Diz se isto é o aplicativo. O programa pergunta ao abrir, para saber se o
 * servidor local reconheceu a janela (desktop/main.cjs). Dentro do aplicativo
 * só responde a ela, como todas as rotas locais.
 */
export async function GET(req: Request) {
  if (desktopAtivo()) {
    const fora = recusarForaDaJanela(req);
    if (fora) return fora;
  }
  return NextResponse.json({
    desktop: desktopAtivo(),
    versao: process.env.ORTUS_VERSAO || '',
    whatsapp: Boolean(process.env.WHATSAPP_GATEWAY_SECRET),
  });
}
