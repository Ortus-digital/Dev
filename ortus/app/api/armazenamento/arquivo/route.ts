import { NextResponse } from 'next/server';
import { exigirProfissional, lerArquivoPrivado } from '@/lib/armazenamentoServidor';
import { gravarPrivadoDesktop, lerPrivadoDesktop } from '@/lib/arquivosDesktop';
import { desktopAtivo } from '@/lib/local/ponte';

export const runtime = 'nodejs';

export async function PUT(req: Request) {
  if (!desktopAtivo()) return NextResponse.json({ erro: 'Recurso do aplicativo desktop.' }, { status: 404 });
  return gravarPrivadoDesktop(req);
}

export async function GET(req: Request) {
  // No aplicativo o arquivo sai do disco; o que não está nele o programa busca no site.
  if (desktopAtivo()) return lerPrivadoDesktop(req);
  const quem = await exigirProfissional(req);
  if ('negado' in quem) return quem.negado;
  const caminho = new URL(req.url).searchParams.get('caminho') || '';
  const arquivo = await lerArquivoPrivado(quem, caminho);
  if ('erro' in arquivo) return NextResponse.json({ erro: arquivo.erro }, { status: arquivo.status });
  // Em pedaços: a hospedagem limita o tamanho de uma resposta entregue inteira, e um documento tem até 10 MB.
  return new NextResponse(new Blob([Buffer.from(arquivo.bytes)]).stream(), {
    headers: {
      'Content-Type': arquivo.contentType,
      'Content-Length': String(arquivo.bytes.byteLength),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
