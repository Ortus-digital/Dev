import type { ModuleName } from '@/lib/types/permissions';
import { buildModuleAccessMap } from '@/lib/modules';

export const COOKIE_AUTH = 'ortus_auth';
export const COOKIE_MODULES = 'ortus_modules';
const MAX_AGE = 60 * 60 * 24 * 7;

/** Nenhum módulo precisa de um valor próprio: vazio se confunde com "ainda não se sabe". */
const NENHUM = '-';

function setCookie(name: string, value: string, maxAge = MAX_AGE) {
  if (typeof document === 'undefined') return;
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}; SameSite=Lax`;
}

function deleteCookie(name: string) {
  if (typeof document === 'undefined') return;
  document.cookie = `${name}=; path=/; max-age=0; SameSite=Lax`;
}

/** `*` quando todos estão ligados: um módulo novo não tranca o administrador até a próxima leitura. */
export function encodeModulesCookie(access: Record<ModuleName, boolean> | 'all'): string {
  if (access === 'all') return '*';
  const modulos = Object.entries(access);
  const liberados = modulos.filter(([, liberado]) => liberado).map(([modulo]) => modulo);
  if (liberados.length === modulos.length) return '*';
  return liberados.length > 0 ? liberados.join(',') : NENHUM;
}

/**
 * null = o cookie não existe (acabou de entrar) ou não dá para ler: ninguém sabe
 * a permissão, e quem decide é a tela com o banco. Conjunto vazio = nenhum módulo.
 */
export function decodeModulesCookie(value: string | undefined): Set<string> | 'all' | null {
  if (value === undefined) return null;
  let texto: string;
  try {
    texto = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (texto === '*') return 'all';
  if (texto === '' || texto === NENHUM) return new Set();
  return new Set(texto.split(',').filter(Boolean));
}

export function setAuthMarkerCookie() {
  setCookie(COOKIE_AUTH, '1');
}

export function syncModuleAccessCookie(access: Record<ModuleName, boolean> | 'all') {
  setAuthMarkerCookie();
  setCookie(COOKIE_MODULES, encodeModulesCookie(access));
}

/** Volta para "não se sabe": a unidade ou a pessoa mudou e o que estava guardado é de antes. */
export function esquecerModulos() {
  deleteCookie(COOKIE_MODULES);
}

export function clearAuthCookies() {
  deleteCookie(COOKIE_AUTH);
  deleteCookie(COOKIE_MODULES);
}

/** Mapa de módulos de um valor do cookie. null = não se sabe. */
export function mapaDoCookie(value: string | undefined): Record<ModuleName, boolean> | null {
  const lido = decodeModulesCookie(value);
  if (lido === null) return null;
  const mapa = buildModuleAccessMap(lido === 'all');
  if (lido !== 'all') for (const modulo of Object.keys(mapa) as ModuleName[]) mapa[modulo] = lido.has(modulo);
  return mapa;
}

/** O que o navegador lembrava das permissões, para o menu nascer certo. null = nada lembrado. */
export function lerModulosDoCookie(): Record<ModuleName, boolean> | null {
  if (typeof document === 'undefined') return null;
  const par = document.cookie.split(';').find((c) => c.trim().startsWith(`${COOKIE_MODULES}=`));
  return mapaDoCookie(par?.trim().slice(COOKIE_MODULES.length + 1));
}
