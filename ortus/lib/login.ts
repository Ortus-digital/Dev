/**
 * O login deste navegador.
 *
 * Quem entra recebe um passe, que vai em cada pedido e vale uma hora, e uma
 * chave que troca o passe vencido por outro. Os dois ficam no localStorage; a
 * troca acontece sozinha e uma vez só, mesmo com várias abas abertas, porque
 * cada chave vale uma vez.
 *
 * No aplicativo quem troca é o programa (desktop/lib/login.cjs): a janela e a
 * sincronização usam o mesmo login, e uma deixaria a outra com chave gasta.
 */
import { NO_APLICATIVO } from '@/lib/local/renovacao';

export type Sessao = {
  access_token: string;
  refresh_token: string;
  /** Em segundos, no relógio deste aparelho. */
  expires_at: number;
  user: { id: string; email?: string | null };
};

/**
 * `inicio` ao abrir a página, já logado ou não; `voltou` quando a pessoa volta
 * para a aba; `renovou` a cada troca do passe.
 */
export type EventoDeLogin = 'inicio' | 'entrou' | 'voltou' | 'renovou' | 'saiu';
type Ouvinte = (evento: EventoDeLogin, sessao: Sessao | null) => void;

export const CHAVE_SESSAO = 'ortus_sessao';
/** Faltando isto para vencer, troca antes: o pedido que sai agora ainda tem de chegar valendo. */
const FOLGA_S = 90;
const CONFERIR_A_CADA_MS = 30_000;
const PRAZO_MS = 15_000;

/** O login recusou, ou não respondeu (`rede`). `code` é fixo; a frase é para a pessoa. */
export class ErroDeLogin extends Error {
  readonly code: string;

  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'ErroDeLogin';
    this.code = code;
    this.status = status;
  }

  get rede(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

const agora = () => Math.floor(Date.now() / 1000);

function ler(): Sessao | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const lida = JSON.parse(localStorage.getItem(CHAVE_SESSAO) || 'null') as Sessao | null;
    return lida?.access_token && lida.refresh_token && lida.user?.id ? lida : null;
  } catch {
    return null;
  }
}

function gravar(sessao: Sessao | null): void {
  try {
    if (sessao) localStorage.setItem(CHAVE_SESSAO, JSON.stringify(sessao));
    else localStorage.removeItem(CHAVE_SESSAO);
  } catch {
    /* armazenamento bloqueado pelo navegador: o login vale até fechar a página */
  }
}

type RespostaDeLogin = {
  access_token?: string; refresh_token?: string; expires_in?: number; user?: { id: string; email?: string | null };
  message?: string; erro?: string; code?: string;
};

async function pedir(caminho: string, corpo: unknown, passe?: string): Promise<RespostaDeLogin> {
  let resposta: Response;
  try {
    resposta = await fetch(caminho, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(passe ? { Authorization: `Bearer ${passe}` } : {}) },
      body: JSON.stringify(corpo ?? {}),
      cache: 'no-store',
      signal: AbortSignal.timeout(PRAZO_MS),
    });
  } catch {
    throw new ErroDeLogin('Sem conexão com o servidor. Confira a internet e tente de novo.', 'rede', 0);
  }
  const dados = (await resposta.json().catch(() => ({}))) as RespostaDeLogin;
  if (resposta.ok) return dados;
  // Página de bloqueio da rede ou servidor fora: sem o nosso código, não é uma recusa do login.
  const status = dados.code || resposta.status === 429 ? resposta.status : 503;
  throw new ErroDeLogin(dados.message || dados.erro || 'O login não respondeu. Tente de novo em instantes.', dados.code || 'sem_resposta', status);
}

/** O relógio que conta é o deste aparelho, certo ou errado: por isso vale a duração, e não a hora que o servidor disse. */
function sessaoDe(dados: RespostaDeLogin): Sessao {
  if (!dados.access_token || !dados.refresh_token || !dados.user?.id) throw new ErroDeLogin('O login não respondeu como esperado.', 'sem_resposta', 503);
  return {
    access_token: dados.access_token,
    refresh_token: dados.refresh_token,
    expires_at: agora() + Number(dados.expires_in || 3600),
    user: { id: dados.user.id, email: dados.user.email ?? null },
  };
}

const ouvintes = new Set<Ouvinte>();
const avisar = (evento: EventoDeLogin, sessao: Sessao | null) => {
  for (const ouvinte of [...ouvintes]) ouvinte(evento, sessao);
};

function guardar(sessao: Sessao | null, evento: EventoDeLogin): void {
  gravar(sessao);
  avisar(evento, sessao);
}

/** Uma troca por vez, contando as outras abas. */
function sozinho<T>(fn: () => Promise<T>): Promise<T> {
  return typeof navigator !== 'undefined' && navigator.locks ? (navigator.locks.request('ortus-login', fn) as Promise<T>) : fn();
}

let trocando: Promise<Sessao | null> | null = null;

/** @throws ErroDeLogin quando não deu para falar com o servidor. `null` = o acesso terminou. */
function trocar({ forcar = false } = {}): Promise<Sessao | null> {
  const antes = ler();
  trocando ??= sozinho(async () => {
    const atual = ler();
    if (!atual) return null;
    // Outra aba trocou enquanto esta esperava a vez.
    if (atual.refresh_token !== antes?.refresh_token || (!forcar && atual.expires_at > agora() + FOLGA_S)) return atual;
    try {
      const nova = sessaoDe(await pedir(NO_APLICATIVO ? '/api/local/sessao/renovar' : '/api/login/renovar', { refresh_token: atual.refresh_token }));
      // Enquanto a resposta vinha, a pessoa pode ter saído ou entrado com outra conta.
      if (ler()?.refresh_token !== atual.refresh_token) return ler();
      guardar(nova, 'renovou');
      return nova;
    } catch (erro) {
      if (erro instanceof ErroDeLogin && !erro.rede && erro.status !== 429) {
        if (ler()?.refresh_token === atual.refresh_token) guardar(null, 'saiu');
        return null;
      }
      throw erro;
    }
  }).finally(() => { trocando = null; });
  return trocando;
}

export const login = {
  /**
   * Quem está logado, com o passe em dia. Sem `sessao`: ninguém entrou, ou, com
   * `erro`, há login mas a internet falhou na hora de trocar o passe vencido.
   */
  async sessao(): Promise<{ sessao: Sessao | null; erro: ErroDeLogin | null }> {
    const atual = ler();
    if (!atual || atual.expires_at > agora() + FOLGA_S) return { sessao: atual, erro: null };
    try {
      return { sessao: await trocar(), erro: null };
    } catch (erro) {
      // Ainda vale por alguns segundos: melhor seguir com ele do que parar a tela.
      if (atual.expires_at > agora() + 5) return { sessao: atual, erro: null };
      return { sessao: null, erro: erro as ErroDeLogin };
    }
  },

  async entrar(email: string, senha: string): Promise<Sessao> {
    const sessao = sessaoDe(await pedir('/api/login/entrar', { email: email.trim(), senha }));
    guardar(sessao, 'entrou');
    return sessao;
  },

  /** O link do e-mail vale por uma senha, uma vez. */
  async entrarPeloLink(token: string): Promise<Sessao> {
    const sessao = sessaoDe(await pedir('/api/login/link', { token }));
    guardar(sessao, 'entrou');
    return sessao;
  },

  /** O login que o programa do computador já tinha. */
  usar(sessao: Sessao): void {
    gravar(sessao);
  },

  /** Troca o passe já, mesmo valendo. Falha de rede deixa tudo como está. */
  async renovar(): Promise<Sessao | null> {
    return trocar({ forcar: true }).catch(() => ler());
  },

  /** A conta existe e o acesso vale, perguntado ao servidor agora. @throws ErroDeLogin */
  async conferir(): Promise<boolean> {
    const { sessao, erro } = await login.sessao();
    if (erro) throw erro;
    if (!sessao) return false;
    let resposta: Response;
    try {
      resposta = await fetch('/api/login/eu', { headers: { Authorization: `Bearer ${sessao.access_token}` }, cache: 'no-store', signal: AbortSignal.timeout(PRAZO_MS) });
    } catch {
      throw new ErroDeLogin('Sem conexão com o servidor.', 'rede', 0);
    }
    if (resposta.status >= 500) throw new ErroDeLogin('O servidor não respondeu.', 'sem_resposta', resposta.status);
    return resposta.ok;
  },

  /** @throws ErroDeLogin com `code` `same_password` ou `weak_password` quando a senha não serve. */
  async trocarSenha(senha: string): Promise<void> {
    const { sessao, erro } = await login.sessao();
    if (erro) throw erro;
    if (!sessao) throw new ErroDeLogin('Sua sessão terminou.', 'sem_login', 401);
    await pedir('/api/login/senha', { senha }, sessao.access_token);
  },

  /** Sai deste aparelho. Sem internet sai do mesmo jeito: o login daqui some, e o servidor esquece a sessão parada. */
  async sair(): Promise<void> {
    const atual = ler();
    if (!atual) return;
    guardar(null, 'saiu');
    await pedir('/api/login/sair', { refresh_token: atual.refresh_token }, atual.access_token).catch(() => undefined);
  },

  /** Avisa a cada mudança, e uma vez agora com a situação do momento. Devolve como parar de ouvir. */
  aoMudar(ouvinte: Ouvinte): () => void {
    ouvintes.add(ouvinte);
    void login.sessao().then(({ sessao }) => { if (ouvintes.has(ouvinte)) ouvinte('inicio', sessao); });
    return () => { ouvintes.delete(ouvinte); };
  },
};

if (typeof window !== 'undefined') {
  // Outra aba entrou, saiu ou trocou o passe.
  window.addEventListener('storage', ({ key, oldValue }) => {
    if (key !== CHAVE_SESSAO && key !== null) return;
    const nova = ler();
    let antes: string | undefined;
    try { antes = (JSON.parse(oldValue || 'null') as Sessao | null)?.user?.id; } catch { /* era lixo */ }
    if (!nova) avisar('saiu', null);
    else avisar(nova.user.id === antes ? 'renovou' : 'entrou', nova);
  });
  const conferir = () => {
    const atual = ler();
    if (atual && document.visibilityState === 'visible' && atual.expires_at <= agora() + FOLGA_S) void trocar().catch(() => undefined);
  };
  setInterval(conferir, CONFERIR_A_CADA_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    conferir();
    const atual = ler();
    if (atual) avisar('voltou', atual);
  });
  // O programa renovou o login sozinho, ou ele acabou: a janela pergunta e passa a usar o mesmo.
  if (NO_APLICATIVO) window.addEventListener('ortus:login-renovado', () => { void login.renovar(); });
  // Login guardado pela versão anterior do sistema: não serve mais para nada.
  try {
    for (const chave of Object.keys(localStorage)) if (/^sb-.+-auth-token$/.test(chave)) localStorage.removeItem(chave);
  } catch { /* armazenamento bloqueado */ }
}
