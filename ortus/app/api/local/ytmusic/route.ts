import { NextResponse } from 'next/server';
import { recusarForaDaJanela } from '@/lib/local/janela';
import { comandoYtMusicLocal, desktopAtivo, estadoYtMusicLocal, type AcaoYtMusic } from '@/lib/local/ponte';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ACOES = new Set<string>([
  'tocar', 'pausar', 'retomar', 'alternar', 'buscar', 'volume', 'mostrar', 'fechar', 'entrar', 'proxima', 'anterior',
] satisfies AcaoYtMusic[]);

export async function GET(req: Request) {
  if (!desktopAtivo()) {
    return NextResponse.json({ erro: 'Disponível apenas no aplicativo desktop.' }, { status: 404 });
  }
  const fora = recusarForaDaJanela(req);
  if (fora) return fora;

  try {
    return NextResponse.json(await estadoYtMusicLocal());
  } catch (err) {
    const status = err && typeof err === 'object' && 'status' in err ? Number((err as { status?: number }).status) : 500;
    return NextResponse.json({ erro: err instanceof Error ? err.message : 'Falha ao consultar o YouTube Music.' }, { status });
  }
}

export async function POST(req: Request) {
  if (!desktopAtivo()) {
    return NextResponse.json({ erro: 'Disponível apenas no aplicativo desktop.' }, { status: 404 });
  }
  const fora = recusarForaDaJanela(req);
  if (fora) return fora;

  const corpo = await req.json().catch(() => null) as Record<string, unknown> | null;
  const acao = typeof corpo?.acao === 'string' ? corpo.acao : '';
  if (!ACOES.has(acao)) {
    return NextResponse.json({ erro: 'Ação inválida.' }, { status: 400 });
  }

  try {
    const { acao: _ignorar, ...dados } = corpo || {};
    void _ignorar;
    const resultado = await comandoYtMusicLocal(
      acao as AcaoYtMusic,
      dados,
    );
    return NextResponse.json(resultado);
  } catch (err) {
    const status = err && typeof err === 'object' && 'status' in err ? Number((err as { status?: number }).status) : 500;
    return NextResponse.json({ erro: err instanceof Error ? err.message : 'Falha ao controlar o YouTube Music.' }, { status });
  }
}
