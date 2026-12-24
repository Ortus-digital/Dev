/**
 * O que só o site consegue fazer.
 *
 * Criar conta, mandar e-mail e gerar link para o paciente pedem a chave do
 * servidor, e ela não vem no aplicativo. O servidor local repassa o pedido ao
 * site publicado com o login de quem está usando: quem confere a permissão é o
 * site, com as mesmas regras do navegador.
 *
 * O endereço do site vem do instalador (desktop/config.json), nunca do pedido.
 */

const SO_NO_SITE = [
  '/api/anamnese/',
  '/api/admin/',
  '/api/convites/',
  '/api/relatos',
  '/api/suporte/',
  '/api/super-admin/',
  '/api/assinatura/',
  '/api/public/recuperar-senha',
  '/api/public/assinatura/',
];
const TEMPO_LIMITE_MS = 30_000;
const CORPO_MAXIMO = 2 * 1024 * 1024;

export function soNoSite(pathname: string): boolean {
  return SO_NO_SITE.some((rota) => (rota.endsWith('/') ? pathname.startsWith(rota) : pathname === rota || pathname.startsWith(`${rota}/`)));
}

/** Endereço do site publicado, sem barra no fim. '' = instalador sem o endereço. */
export function enderecoDoSite(): string {
  try {
    const url = new URL(process.env.ORTUS_SITE_URL || '');
    const teste = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    return url.protocol === 'https:' || teste ? url.origin : '';
  } catch {
    return '';
  }
}

/** Algumas telas leem `error`, outras `erro`: a frase vai nos dois. */
function recado(status: number, frase: string): Response {
  return Response.json({ erro: frase, error: frase }, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** `prazoMs`: quanto a tela pode esperar. Sem ele, o de um pedido que a pessoa fez e está acompanhando. */
export async function repassarAoSite(request: Request, prazoMs = TEMPO_LIMITE_MS): Promise<Response> {
  const site = enderecoDoSite();
  if (!site) return recado(503, 'Este instalador não tem o endereço do site do Ortus. Peça o instalador novo ao suporte.');
  const origem = new URL(request.url);
  const destino = new URL(`${origem.pathname}${origem.search}`, site);
  if (destino.origin !== site) return recado(400, 'Endereço inválido.');

  // Só o que o site precisa. Cookie, Origin e a prova de janela ficam no computador.
  const cabecalhos = new Headers({ Accept: 'application/json', Cookie: 'ortus_auth=1' });
  for (const nome of ['authorization', 'content-type']) {
    const valor = request.headers.get(nome);
    if (valor) cabecalhos.set(nome, valor);
  }
  const semCorpo = request.method === 'GET' || request.method === 'HEAD';
  const corpo = semCorpo ? undefined : await request.arrayBuffer();
  if (corpo && corpo.byteLength > CORPO_MAXIMO) return recado(413, 'Pedido grande demais.');

  let resposta: Response;
  try {
    resposta = await fetch(destino, {
      method: request.method, headers: cabecalhos, body: corpo, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(prazoMs),
    });
  } catch {
    return recado(503, 'Isto precisa de internet. Confira a conexão e tente de novo.');
  }
  // Redirecionamento e página HTML não são resposta de rota: é defeito de lá, e a tela não saberia ler.
  if (!(resposta.headers.get('content-type') || '').includes('application/json')) {
    return recado(502, 'O site do Ortus não respondeu como esperado. Tente de novo em instantes.');
  }
  return new Response(resposta.body, { status: resposta.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
