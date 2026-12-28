import { NextResponse } from 'next/server';
import { lerPublicoDesktop } from '@/lib/arquivosDesktop';
import { desktopAtivo } from '@/lib/local/ponte';

export const runtime = 'nodejs';

const SEGURANCA = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-site',
};

/**
 * Logo da clínica e foto do profissional, no aplicativo: do disco, e o que não
 * está nele o programa busca no site uma vez. No site este endereço é da API
 * (api/src/arquivos), e aqui a resposta é 404.
 */
export async function GET(req: Request, { params }: { params: Promise<{ caminho: string[] }> }) {
  const caminho = (await params).caminho.map(decodificar).join('/');
  const versao = new URL(req.url).searchParams.get('v');
  const arquivo = desktopAtivo() ? await lerPublicoDesktop(caminho, versao).catch(() => null) : null;
  if (!arquivo) return NextResponse.json({ erro: 'Não encontrado.' }, { status: 404, headers: { ...SEGURANCA, 'Cache-Control': 'no-store' } });
  return new NextResponse(Buffer.from(arquivo.bytes), {
    headers: { ...SEGURANCA, 'Content-Type': arquivo.contentType, 'Cache-Control': 'private, max-age=3600' },
  });
}

/** Endereço mal escrito não é de arquivo nenhum: segue como veio, e a conferência do caminho recusa. */
function decodificar(parte: string): string {
  try {
    return decodeURIComponent(parte);
  } catch {
    return parte;
  }
}
