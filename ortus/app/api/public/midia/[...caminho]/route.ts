import { NextResponse } from 'next/server';
import { lerArquivoPublico } from '@/lib/armazenamentoServidor';
import { lerPublicoDesktop } from '@/lib/arquivosDesktop';
import { desktopAtivo } from '@/lib/local/ponte';

export const runtime = 'nodejs';

type RouteParams = { params: Promise<{ caminho: string[] }> };

const SEGURANCA = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-site',
};

export async function GET(req: Request, ctx: RouteParams) {
  const { caminho: partes } = await ctx.params;
  let caminho = '';
  try {
    caminho = partes.map((parte) => decodeURIComponent(parte)).join('/');
  } catch {
    return NextResponse.json({ erro: 'Não encontrado.' }, { status: 404, headers: { ...SEGURANCA, 'Cache-Control': 'public, s-maxage=600' } });
  }
  if (desktopAtivo()) return lerNoAplicativo(caminho, new URL(req.url).searchParams.get('v'));
  return lerNaNuvem(caminho);
}

/** Do disco. O que não está nele o programa busca no site uma vez. */
async function lerNoAplicativo(caminho: string, versao: string | null) {
  const arquivo = await lerPublicoDesktop(caminho, versao).catch(() => null);
  if (!arquivo) return NextResponse.json({ erro: 'Não encontrado.' }, { status: 404, headers: { ...SEGURANCA, 'Cache-Control': 'no-store' } });
  return new NextResponse(Buffer.from(arquivo.bytes), {
    headers: { ...SEGURANCA, 'Content-Type': arquivo.contentType, 'Cache-Control': 'private, max-age=3600' },
  });
}

async function lerNaNuvem(caminho: string) {
  const arquivo = await lerArquivoPublico(caminho);
  if ('erro' in arquivo) {
    return NextResponse.json({ erro: arquivo.erro }, {
      status: arquivo.status,
      // Falha interna é passageira: não fica guardada na CDN.
      headers: { ...SEGURANCA, 'Cache-Control': arquivo.status >= 500 ? 'no-store' : 'public, s-maxage=600' },
    });
  }
  return new NextResponse(Buffer.from(arquivo.bytes), {
    headers: {
      ...SEGURANCA,
      'Content-Type': arquivo.contentType,
      'Cache-Control': 'public, max-age=86400, s-maxage=2592000',
    },
  });
}
