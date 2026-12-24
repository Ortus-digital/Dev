import { NextResponse } from 'next/server';
import { arquivosNaFila, desistirDoArquivo, tentarArquivo } from '@/lib/local/ponte';
import { exigirSessaoLocal, falhaLocal } from '@/lib/local/rota';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Documentos, fotos e logo que esperam a internet para ir ao site. */
export async function GET(req: Request) {
  const sessao = await exigirSessaoLocal(req);
  if ('resposta' in sessao) return sessao.resposta;

  try {
    return NextResponse.json({ dados: await arquivosNaFila() });
  } catch (err) {
    return falhaLocal('api/local/arquivos', err);
  }
}

/** `tentar` recomeça o que parou (um arquivo, ou todos); `desistir` tira da lista o que não vai mais. */
export async function POST(req: Request) {
  const sessao = await exigirSessaoLocal(req, { json: true });
  if ('resposta' in sessao) return sessao.resposta;

  const corpo = (await req.json().catch(() => ({}))) as { acao?: string; caminho?: string };
  try {
    if (corpo.acao === 'tentar') await tentarArquivo(corpo.caminho);
    else if (corpo.acao === 'desistir' && corpo.caminho) await desistirDoArquivo(corpo.caminho);
    else return NextResponse.json({ erro: 'Ação inválida.' }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return falhaLocal('api/local/arquivos', err);
  }
}
