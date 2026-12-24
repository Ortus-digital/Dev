/** Cache leve + evento para foto/nome do profissional (sidebar sem refetch completo). */

export const PROFILE_SESSION_KEY = 'ortus:profile:v1';
export const PROFILE_PATCH_EVENT = 'ortus:profile-patch';

/**
 * O que as telas leem do próprio cadastro em `profissionais`. Sempre por nome, nunca `*`: as colunas pessoais (CPF,
 * telefone, endereço, e-mail) não interessam à casca nem precisam ficar guardadas no computador.
 */
export const COLUNAS_DO_PERFIL =
  'id, user_id, nome, cargo, foto_url, nivel_acesso, ativo, is_super_admin, precisa_trocar_senha, conselho, cro, created_at, updated_at';

export type ProfileSessionSnapshot = {
  foto_url?: string | null;
  nome?: string;
  cargo?: string;
  nivel_acesso?: string;
  is_super_admin?: boolean;
  /** false depois que a pessoa definiu a senha no primeiro acesso. */
  precisa_trocar_senha?: boolean;
};

function readRaw(): ProfileSessionSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PROFILE_SESSION_KEY) || localStorage.getItem(PROFILE_SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as ProfileSessionSnapshot;
  } catch {
    return null;
  }
}

export function readProfileSession(): ProfileSessionSnapshot | null {
  return readRaw();
}

export function writeProfileSession(patch: ProfileSessionSnapshot) {
  if (typeof window === 'undefined') return;
  const prev = readRaw() || {};
  const next = JSON.stringify({ ...prev, ...patch });
  try {
    sessionStorage.setItem(PROFILE_SESSION_KEY, next);
    localStorage.setItem(PROFILE_SESSION_KEY, next);
  } catch {
    /* quota */
  }
}

export function clearProfileSession() {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(PROFILE_SESSION_KEY);
    localStorage.removeItem(PROFILE_SESSION_KEY);
  } catch {
    /* ignore */
  }
}

export function patchProfileSession(patch: ProfileSessionSnapshot) {
  writeProfileSession(patch);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PROFILE_PATCH_EVENT, { detail: patch }));
  }
}

