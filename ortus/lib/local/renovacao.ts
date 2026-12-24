/**
 * O login da janela, no aplicativo de computador.
 *
 * Cada renovação do Supabase gasta o token anterior. A janela e a sincronização
 * usam a mesma sessão: se cada uma renovasse a sua, uma deixaria a outra com
 * token vencido e a conta sairia sozinha. No aplicativo quem renova é o programa
 * (desktop/lib/login.cjs), e a janela pergunta a ele.
 *
 * Este arquivo não importa o cliente do Supabase nem a camada local: é usado por
 * `lib/supabase.ts`, de onde os dois dependem.
 */

/** Estas telas foram montadas para o aplicativo? O valor entra no lugar da variável na hora do build. */
export const NO_APLICATIVO = process.env.NEXT_PUBLIC_ORTUS_APLICATIVO === '1';

const RENOVAR = /\/auth\/v1\/token\?(?:[^#]*&)?grant_type=refresh_token(?:&|$)/;

/** No aplicativo, desvia a renovação do login para o programa. Nos outros pedidos, e no site, devolve `null`. */
export function renovacaoNoAplicativo(entrada: RequestInfo | URL, opcoes?: RequestInit): Promise<Response> | null {
  if (!NO_APLICATIVO || typeof window === 'undefined') return null;
  const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
  if (!RENOVAR.test(url)) return null;
  return fetch('/api/local/sessao/renovar', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    cache: 'no-store',
    signal: opcoes?.signal,
  });
}
