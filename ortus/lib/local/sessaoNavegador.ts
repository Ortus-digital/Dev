import { ErroDeLogin, login, type Sessao } from '@/lib/login';
import { salvarSessaoCache, type SessaoCache } from '@/lib/local/cliente';

export type SessaoRestaurada = {
  access_token: string;
  refresh_token: string;
  expires_at?: number | null;
  user: { id: string; email?: string | null };
};

export type EntradaDesktop = {
  user: { id: string; email?: string | null };
  session: {
    access_token: string;
    refresh_token?: string;
    expires_at?: number;
    user: { id: string; email?: string | null };
  };
  online: boolean;
};

/** A internet (ou o servidor) falhou: não é recusa de senha nem de acesso. */
export function falhaDeRede(err: unknown): boolean {
  if (err instanceof ErroDeLogin) return err.rede;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /failed to fetch|networkerror|network request|load failed|econn|enotfound|timeout/i.test(msg);
}

export function gravarSessaoNoNavegador(sessao: SessaoRestaurada): void {
  login.usar({
    access_token: sessao.access_token,
    refresh_token: sessao.refresh_token,
    // Vencida continua vencida: a tela pede a troca, e no aplicativo quem responde é o programa.
    expires_at: Number(sessao.expires_at || 0),
    user: { id: sessao.user.id, email: sessao.user.email ?? null },
  });
}

/** Põe no navegador o login que o programa guarda, em dia, quando o da tela venceu ou não existe. */
export async function prepararSessaoLocal(): Promise<boolean> {
  const { sessao } = await login.sessao();
  if (sessao && sessao.expires_at > Date.now() / 1000 + 180) return true;
  try {
    const resposta = await fetch('/api/local/sessao/restaurar', { cache: 'no-store' });
    if (!resposta.ok) return false;
    const dados = (await resposta.json()) as SessaoRestaurada;
    if (!dados?.access_token || !dados.refresh_token || !dados.user?.id) return false;
    gravarSessaoNoNavegador(dados);
    return true;
  } catch {
    return false;
  }
}

async function entrarOffline(email: string, senha: string): Promise<EntradaDesktop> {
  const resposta = await fetch('/api/local/entrar', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, senha }),
  });
  const dados = (await resposta.json().catch(() => ({}))) as SessaoRestaurada & { erro?: string };
  if (!resposta.ok) {
    throw new Error(dados.erro || 'Acesso negado. Verifique e-mail e senha.');
  }
  if (!dados.access_token || !dados.refresh_token || !dados.user?.id) {
    throw new Error('O primeiro acesso neste computador precisa de internet.');
  }
  gravarSessaoNoNavegador(dados);
  const { sessao } = await login.sessao();
  if (!sessao) throw new Error(dados.erro || 'Não foi possível abrir a sessão salva neste computador.');
  return { user: sessao.user, session: sessao, online: false };
}

/** O login de quem acabou de entrar com a senha, para o programa guardar. */
function cacheDe(session: EntradaDesktop['session'], userId: string): SessaoCache {
  return {
    entrou: true,
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at,
    user: { id: userId, email: session.user.email ?? null },
  };
}

/**
 * No desktop, tenta a nuvem e, se ela não responder, entra com a sessão que
 * ficou neste computador no último acesso online.
 */
export async function entrarNoDesktop(email: string, senha: string): Promise<EntradaDesktop> {
  const pedido = login.entrar(email, senha).then(
    (sessao) => ({ sessao, erro: null as unknown }),
    (erro: unknown) => ({ sessao: null as Sessao | null, erro }),
  );
  const ate = (ms: number) => Promise.race([pedido, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
  const comInternet = async (sessao: Sessao): Promise<EntradaDesktop> => {
    await salvarSessaoCache(cacheDe(sessao, sessao.user.id), senha);
    return { user: sessao.user, session: sessao, online: true };
  };

  const cedo = await ate(6000);
  if (cedo?.sessao) return comInternet(cedo.sessao);
  if (cedo && !falhaDeRede(cedo.erro)) throw cedo.erro;

  try {
    const local = await entrarOffline(email, senha);
    void pedido.then(async ({ sessao }) => { if (sessao) await salvarSessaoCache(cacheDe(sessao, sessao.user.id), senha); }).catch(() => {});
    return local;
  } catch (offlineErr) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw offlineErr;
    const final = cedo ?? await ate(8000);
    if (final?.sessao) return comInternet(final.sessao);
    if (final && !falhaDeRede(final.erro)) throw final.erro;
    throw offlineErr;
  }
}
