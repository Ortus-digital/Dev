import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { moduleForPath } from '@/lib/permissionPresets';
import { COOKIE_AUTH, COOKIE_MODULES, decodeModulesCookie } from '@/lib/authCookies';
import { ehPaginaPublica, ehRotaDeExperimento, ehTelaSemCasca } from '@/lib/rotasPublicas';
import { recusarForaDaJanela } from '@/lib/local/janela';
import { repassarAoSite, soNoSite } from '@/lib/local/site';
import { hostLocalValido } from '@/desktop/lib/origemLocal.cjs';

/** Onde a API escuta (pasta `api/`). Na VM o Nginx manda `/api/` direto para ela, sem passar por aqui. */
const API = (process.env.ORTUS_API_URL || 'http://127.0.0.1:3510').replace(/\/$/, '');

const PUBLIC_PREFIXES = [
  '/_next',
  '/assets',
  // Espelho estático da landing (HTML, JS, fontes e vídeo). Sem isso o
  // guard manda o iframe para o login e as animações não carregam.
  '/carnilove',
  // Site institucional: imagens, fontes e o modelo 3D do hero.
  '/landing',
  '/favicon',
  '/icon',
  '/apple-icon',
];

/** Extensões de arquivo estático que nunca precisam de sessão (imagens e ícones). */
const EXTENSAO_ESTATICA = /\.(svg|png|jpg|jpeg|gif|webp|ico|avif|webmanifest|txt|xml)$/i;

function isPublicPath(pathname: string): boolean {
  if (ehPaginaPublica(pathname) || ehTelaSemCasca(pathname)) return true;
  if (PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))) return true;
  if (EXTENSAO_ESTATICA.test(pathname)) return true;
  return false;
}

export function proxy(request: NextRequest): Response | Promise<Response> {
  const { pathname } = request.nextUrl;

  // No aplicativo desktop o servidor local só atende a janela do Ortus (segredo por execução, Host e Origin locais):
  // outro programa da máquina, site aberto no navegador e DNS rebinding recebem 403 em qualquer rota.
  // A volta do Spotify e do YouTube abre no navegador do sistema, que não tem o segredo da janela.
  // Essa rota continua presa ao Host 127.0.0.1 da porta desta execução.
  if (process.env.ORTUS_DESKTOP === '1') {
    if (pathname === '/api/musica/spotify/retorno' || pathname === '/api/musica/youtube/retorno') {
      if (!hostLocalValido(request.headers.get('host'), process.env.ORTUS_LOCAL_PORTA)) {
        return NextResponse.json(
          { erro: 'Este endereço só atende a janela do aplicativo Ortus.' },
          { status: 403, headers: { 'Cache-Control': 'no-store' } },
        );
      }
    } else {
      const fora = recusarForaDaJanela(request);
      if (fora) return fora;
      // O aplicativo só tem as rotas do computador; as outras quem atende é a API do site, com o login da pessoa.
      if (soNoSite(pathname)) return repassarAoSite(request);
    }
    if (pathname.startsWith('/api/')) return NextResponse.next();
  } else if (pathname.startsWith('/api/')) {
    // Quem confere o login de cada rota é a própria API.
    return NextResponse.rewrite(new URL(`${pathname}${request.nextUrl.search}`, API));
  }

  if (process.env.NODE_ENV === 'production' && ehRotaDeExperimento(pathname)) {
    return new NextResponse('Não encontrado.', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  const authed = request.cookies.get(COOKIE_AUTH)?.value === '1';
  if (!authed) {
    const loginUrl = new URL('/login', request.url);
    if (pathname !== '/login') {
      // Com a busca: o link do convite (?id=…&chave=…) precisa chegar inteiro depois do login.
      loginUrl.searchParams.set('redirect', `${pathname}${request.nextUrl.search}`);
    }
    return NextResponse.redirect(loginUrl);
  }

  // O dashboard é para onde o "acesso negado" manda: se ele próprio exigisse
  // módulo, quem não tem "Inteligência" (o padrão de recepção e de dentista)
  // ficava num laço de redirecionamento e não abria o sistema.
  const ehDashboard = pathname === '/dashboard' || pathname.startsWith('/dashboard/');
  const modulo = ehDashboard ? null : moduleForPath(pathname);
  if (modulo) {
    const modules = decodeModulesCookie(request.cookies.get(COOKIE_MODULES)?.value);
    // null = acabou de entrar e ninguém sabe ainda: a tela confere com o banco.
    if (modules !== null && modules !== 'all' && !modules.has(modulo)) {
      const volta = new URL('/dashboard?acesso=negado', request.url);
      // O cookie guarda o acesso da última vez. Com a tela pedida, o Início confere no banco e, se já liberaram, leva até ela.
      volta.searchParams.set('tela', `${pathname}${request.nextUrl.search}`);
      return NextResponse.redirect(volta);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
