import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  COOKIE_ATIVA,
  biscoitosSaida,
  comecarConexao,
  concluirConexao,
  guardarPendencia,
  guardarRefreshPendente,
  lerEstado,
  listarPlaylists,
  nomeRefresh,
  recolherRefresh,
  tokenMusica,
  verifierDaPendencia,
  type Biscoito,
  type ProvedorMusica,
} from '@/lib/musicaServidor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function provedorDe(valor: string): ProvedorMusica | null {
  return valor === 'spotify' || valor === 'youtube' ? valor : null;
}

function aplicar(resposta: NextResponse, lista: Biscoito[]) {
  // O aplicativo fala com o próprio servidor em http://127.0.0.1. Cookie Secure
  // nesse endereço o Chromium não guarda, e a conta se perde na volta.
  const seguro = process.env.ORTUS_DESKTOP === '1' ? false : process.env.NODE_ENV === 'production';
  for (const biscoito of lista) {
    resposta.cookies.set(biscoito.nome, biscoito.valor, {
      httpOnly: true,
      secure: seguro,
      sameSite: 'lax',
      path: '/',
      maxAge: biscoito.maxAge,
    });
  }
  return resposta;
}

function paginaNoNavegador(titulo: string, texto: string) {
  const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Ortus</title><body style="margin:0;background:#f3f4f1;color:#171717;font-family:sans-serif"><main style="max-width:28rem;margin:4rem auto;padding:0 1.5rem"><h1 style="font-size:1.25rem">${titulo}</h1><p>${texto}</p></main></body></html>`;
  return new NextResponse(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function painel(origem: string, busca: string, biscoitos: Biscoito[] = []) {
  return aplicar(NextResponse.redirect(new URL(`/dashboard?${busca}`, origem)), biscoitos);
}

function origemDaRequisicao(req: Request) {
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (!host) return new URL(req.url).origin;
  const local = host.startsWith('localhost') || host.startsWith('127.0.0.1') || host.startsWith('[::1]');
  const proto = req.headers.get('x-forwarded-proto') || (local ? 'http' : 'https');
  return `${proto}://${host}`;
}

function cookieDoPedido(req: Request, nome: string) {
  const bruto = req.headers.get('cookie') || '';
  for (const parte of bruto.split(';')) {
    const corte = parte.indexOf('=');
    if (corte === -1) continue;
    if (parte.slice(0, corte).trim() !== nome) continue;
    const valor = parte.slice(corte + 1).trim();
    try {
      return decodeURIComponent(valor);
    } catch {
      return valor;
    }
  }
  return undefined;
}

function anotarFalha(provedor: string, motivo: string, detalhe: string) {
  console.error('[musica]', provedor, motivo, detalhe);
}

export async function GET(req: Request, ctx: { params: Promise<{ provedor: string; acao: string }> }) {
  const { provedor: bruto, acao } = await ctx.params;
  const provedor = provedorDe(bruto);
  if (!provedor) return NextResponse.json({ error: 'Não encontrado.' }, { status: 404 });
  const origem = origemDaRequisicao(req);
  const jar = await cookies();
  // O aplicativo atende uma pessoa só, na própria máquina. É lá que a volta chega sem os
  // cookies da janela e o servidor precisa lembrar o que começou; o site usa só os cookies.
  const noAplicativo = process.env.ORTUS_DESKTOP === '1';

  if (acao === 'iniciar') {
    const formato = new URL(req.url).searchParams.get('formato');
    // O Spotify e o Google só devolvem para o endereço cadastrado neles, que é o da porta 3000.
    const porta = process.env.ORTUS_LOCAL_PORTA;
    if (noAplicativo && porta && porta !== '3000') {
      const frase = 'Outro programa está usando a porta 3000 deste computador. Feche-o e abra o Ortus de novo para conectar a música.';
      if (formato === 'json') return NextResponse.json({ erro: 'porta-ocupada', mensagem: frase }, { status: 409 });
      return paginaNoNavegador('Não deu para conectar agora', frase);
    }
    const inicio = comecarConexao(provedor, origem);
    if (!inicio) {
      if (formato === 'json') return NextResponse.json({ erro: 'nao-configurado' }, { status: 400 });
      return painel(origem, `som=erro&motivo=${provedor}`);
    }
    if (noAplicativo) guardarPendencia(provedor, inicio.estado, inicio.verifier);
    if (formato === 'json') return aplicar(NextResponse.json({ url: inicio.url }), inicio.biscoitos);
    return aplicar(NextResponse.redirect(inicio.url), inicio.biscoitos);
  }

  if (acao === 'recolher' && noAplicativo) {
    const refresh = recolherRefresh(provedor);
    if (!refresh) return NextResponse.json({ ok: false });
    const conectado = {
      spotify: provedor === 'spotify' || Boolean(jar.get(nomeRefresh('spotify'))?.value),
      youtube: provedor === 'youtube' || Boolean(jar.get(nomeRefresh('youtube'))?.value),
    };
    const resposta = NextResponse.json(lerEstado({ ...conectado, ativa: provedor }));
    return aplicar(resposta, [
      { nome: nomeRefresh(provedor), valor: refresh, maxAge: 60 * 60 * 24 * 30 },
      { nome: COOKIE_ATIVA, valor: provedor, maxAge: 60 * 60 * 24 * 30 },
    ]);
  }

  if (acao === 'retorno') {
    const url = new URL(req.url);
    const erro = url.searchParams.get('error');
    const estado = url.searchParams.get('state') || '';
    const codigo = url.searchParams.get('code') || '';
    const nome = provedor === 'spotify' ? 'Spotify' : 'YouTube Music';
    if (erro || !codigo) {
      if (noAplicativo) return paginaNoNavegador('Conexão cancelada', 'Feche esta aba e tente de novo na janela do Ortus.');
      return painel(origem, 'som=erro&motivo=recusado');
    }
    const nomeEstado = `ortus_musica_${provedor}_state`;
    const nomePkce = `ortus_musica_${provedor}_pkce`;
    // No site, o state/PKCE vale pelo cookie deste navegador. A memória é só
    // para o aplicativo, cuja volta (navegador do sistema ou janela do YT
    // Music) não leva os cookies da janela do Ortus — usá-la no site deixava
    // outro navegador concluir um fluxo começado por quem chamou `/iniciar`.
    const verifierMemoria = noAplicativo ? verifierDaPendencia(provedor, estado) : undefined;
    const resultado = await concluirConexao(provedor, origem, estado, codigo, {
      estado: cookieDoPedido(req, nomeEstado) || jar.get(nomeEstado)?.value || (verifierMemoria ? estado : undefined),
      verifier: cookieDoPedido(req, nomePkce) || jar.get(nomePkce)?.value || verifierMemoria,
    });
    if (!('biscoitos' in resultado) || !resultado.biscoitos) {
      const motivo = 'motivo' in resultado ? resultado.motivo : 'token';
      const detalhe = 'detalhe' in resultado ? resultado.detalhe : motivo;
      anotarFalha(provedor, motivo, detalhe);
      if (noAplicativo) return paginaNoNavegador('Não foi possível conectar', 'Feche esta aba e tente de novo na janela do Ortus.');
      return painel(origem, `som=erro&motivo=${motivo}`);
    }
    const refresh = resultado.biscoitos.find((biscoito) => biscoito.nome === nomeRefresh(provedor) && biscoito.valor)?.valor;
    if (noAplicativo && refresh) {
      guardarRefreshPendente(provedor, estado, refresh);
      return aplicar(
        paginaNoNavegador(`${nome} conectado`, 'Pode voltar para a janela do Ortus. A conta já entra no som da clínica.'),
        resultado.biscoitos,
      );
    }
    return painel(origem, `som=ok&provedor=${provedor}`, resultado.biscoitos);
  }

  if (acao === 'token') {
    const acesso = await tokenMusica(provedor, jar.get(nomeRefresh(provedor))?.value);
    if (!acesso) return NextResponse.json({ error: 'Conta desconectada.' }, { status: 401 });
    const resposta = NextResponse.json({ token: acesso.token, expiraEm: acesso.expiraEm });
    if (acesso.refreshNovo) {
      aplicar(resposta, [{ nome: nomeRefresh(provedor), valor: acesso.refreshNovo, maxAge: 60 * 60 * 24 * 30 }]);
    }
    return resposta;
  }

  if (acao === 'playlists') {
    const acesso = await tokenMusica(provedor, jar.get(nomeRefresh(provedor))?.value);
    if (!acesso) return NextResponse.json({ error: 'Conta desconectada.' }, { status: 401 });
    const lista = await listarPlaylists(provedor, acesso.token);
    if (!lista) return NextResponse.json({ error: 'Não foi possível ler as playlists.' }, { status: 502 });
    const resposta = NextResponse.json({ playlists: lista });
    if (acesso.refreshNovo) {
      aplicar(resposta, [{ nome: nomeRefresh(provedor), valor: acesso.refreshNovo, maxAge: 60 * 60 * 24 * 30 }]);
    }
    return resposta;
  }

  if (acao === 'estado') {
    return NextResponse.json(lerEstado({
      spotify: Boolean(jar.get(nomeRefresh('spotify'))?.value),
      youtube: Boolean(jar.get(nomeRefresh('youtube'))?.value),
      ativa: jar.get(COOKIE_ATIVA)?.value,
    }));
  }

  return NextResponse.json({ error: 'Não encontrado.' }, { status: 404 });
}

export async function POST(_req: Request, ctx: { params: Promise<{ provedor: string; acao: string }> }) {
  const { provedor: bruto, acao } = await ctx.params;
  const provedor = provedorDe(bruto);
  if (!provedor || acao !== 'usar') return NextResponse.json({ error: 'Não encontrado.' }, { status: 404 });
  const jar = await cookies();
  if (!jar.get(nomeRefresh(provedor))?.value) {
    return NextResponse.json({ error: 'Conta desconectada.' }, { status: 401 });
  }
  const resposta = NextResponse.json({ ok: true });
  return aplicar(resposta, [{ nome: COOKIE_ATIVA, valor: provedor, maxAge: 60 * 60 * 24 * 30 }]);
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ provedor: string; acao: string }> }) {
  const { provedor: bruto, acao } = await ctx.params;
  const provedor = provedorDe(bruto);
  if (!provedor || acao !== 'sair') return NextResponse.json({ error: 'Não encontrado.' }, { status: 404 });
  const jar = await cookies();
  const resposta = NextResponse.json(lerEstado({
    spotify: provedor === 'spotify' ? false : Boolean(jar.get(nomeRefresh('spotify'))?.value),
    youtube: provedor === 'youtube' ? false : Boolean(jar.get(nomeRefresh('youtube'))?.value),
    ativa: jar.get(COOKIE_ATIVA)?.value === provedor ? undefined : jar.get(COOKIE_ATIVA)?.value,
  }));
  return aplicar(resposta, biscoitosSaida(provedor, jar.get(COOKIE_ATIVA)?.value));
}
