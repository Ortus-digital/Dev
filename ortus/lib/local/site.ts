/**
 * Quem atende cada rota no aplicativo de computador.
 *
 * O Next daqui só tem as rotas do que mora neste computador: o banco local, os
 * arquivos no disco, o WhatsApp e o som. O resto de `/api` é repassado à API do
 * site com o login de quem está usando: quem confere a permissão é ela, com as
 * mesmas regras do navegador.
 *
 * O endereço do site vem do instalador (desktop/config.json), nunca do pedido.
 */

const SO_DAQUI = ['/api/local', '/api/whatsapp', '/api/musica', '/api/armazenamento', '/api/public/midia'];
const PRAZO_MS = 30_000;
/** Cópia de segurança: a API lê ou grava a clínica inteira antes de responder. O Nginx do site desiste em 75 s. */
const DEMORADA = /^\/api\/backup(\/|$)/;
const PRAZO_DA_DEMORADA_MS = 80_000;
/**
 * Internet que aceita a conexão e não responde: quem já esperou, esperou; os próximos não esperam de novo. A janela só
 * tem seis conexões com este servidor, e o banco local precisa delas.
 */
const ESPERA_LONGA_MS = 5_000;
const PAUSA_SEM_RESPOSTA_MS = 30_000;
let semRespostaAte = 0;
/** O mesmo teto da API (api/src/main.ts). */
const CORPO_MAXIMO = 6 * 1024 * 1024;

export function soNoSite(pathname: string): boolean {
  return pathname.startsWith('/api/') && !SO_DAQUI.some((rota) => pathname === rota || pathname.startsWith(`${rota}/`));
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

/** A frase nos três nomes que as telas leem, como a API faz. */
function recado(status: number, frase: string, code?: string): Response {
  return Response.json({ error: frase, erro: frase, message: frase, code }, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** `prazoMs`: quanto a tela pode esperar. Sem ele, o de um pedido que a pessoa fez e está acompanhando. */
export async function repassarAoSite(request: Request, prazoMs?: number): Promise<Response> {
  const site = enderecoDoSite();
  if (!site) return recado(503, 'Este instalador não tem o endereço do site do Ortus. Peça o instalador novo ao suporte.');
  const { pathname, search } = new URL(request.url);
  const destino = new URL(`${pathname}${search}`, site);
  if (destino.origin !== site) return recado(400, 'Endereço inválido.');

  const semInternet = () => recado(503, 'Isto precisa de internet. Confira a conexão e tente de novo.', 'rede');
  if (Date.now() < semRespostaAte) return semInternet();

  // Só o que a API precisa. Cookie, Origin e a prova de janela ficam no computador.
  const cabecalhos = new Headers({ Accept: 'application/json' });
  for (const nome of ['authorization', 'content-type']) {
    const valor = request.headers.get(nome);
    if (valor) cabecalhos.set(nome, valor);
  }
  const semCorpo = request.method === 'GET' || request.method === 'HEAD';
  const corpo = semCorpo ? undefined : await request.arrayBuffer();
  if (corpo && corpo.byteLength > CORPO_MAXIMO) return recado(413, 'Pedido grande demais.');

  const demorada = DEMORADA.test(pathname);
  const comecou = Date.now();
  let resposta: Response;
  try {
    resposta = await fetch(destino, {
      method: request.method, headers: cabecalhos, body: corpo, redirect: 'manual', cache: 'no-store',
      signal: AbortSignal.timeout(prazoMs ?? (demorada ? PRAZO_DA_DEMORADA_MS : PRAZO_MS)),
    });
  } catch {
    if (!demorada && Date.now() - comecou > ESPERA_LONGA_MS) semRespostaAte = Date.now() + PAUSA_SEM_RESPOSTA_MS;
    return semInternet();
  }

  const { status, headers } = resposta;
  const semCache = { 'Cache-Control': 'no-store' };
  if (status === 204 || (resposta.ok && headers.get('content-length') === '0')) return new Response(null, { status, headers: semCache });
  // Redirecionamento e página HTML não são resposta da API: é a rede no caminho, ou defeito de lá, e a tela não saberia ler.
  if (!(headers.get('content-type') || '').includes('application/json')) {
    void resposta.body?.cancel();
    return recado(502, 'O site do Ortus não respondeu como esperado. Tente de novo em instantes.');
  }
  return new Response(resposta.body, { status, headers: { ...semCache, 'Content-Type': 'application/json; charset=utf-8' } });
}
