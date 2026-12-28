/**
 * Pedidos à API do Ortus (pasta `api/`), com o login de quem está usando.
 *
 *   const { data, error } = await api.post<Rede>('/painel/redes', { nome });
 *   if (error) return showAlert(fraseDeErro(error, 'Não foi possível salvar.'));
 *
 * Nunca lança: o que deu errado vem em `error`, com a mensagem, o código e o
 * status. Nome, CPF ou telefone de paciente vai no corpo, nunca no endereço.
 */
import { login } from '@/lib/login';
import type { Pedido, Resposta as RespostaDeDados } from '@/lib/dados/pedido';

export class ErroDaApi extends Error {
  readonly status: number;

  readonly code?: string;

  readonly hint?: string | null;

  constructor(message: string, status: number, code?: string, hint?: string | null) {
    super(message);
    this.name = 'ErroDaApi';
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

export type Resposta<T> = { data: T; error: null } | { data: null; error: ErroDaApi };
type Metodo = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Opcoes = { sinal?: AbortSignal };

async function mandar(metodo: Metodo, caminho: string, corpo: unknown, passe: string | undefined, sinal?: AbortSignal): Promise<Response> {
  return fetch(`/api${caminho}`, {
    method: metodo,
    headers: {
      ...(corpo === undefined ? {} : { 'content-type': 'application/json' }),
      ...(passe ? { Authorization: `Bearer ${passe}` } : {}),
    },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    cache: 'no-store',
    signal: sinal,
  });
}

async function pedir<T>(metodo: Metodo, caminho: string, corpo?: unknown, { sinal }: Opcoes = {}): Promise<Resposta<T>> {
  try {
    const { sessao, erro } = await login.sessao();
    if (erro) return { data: null, error: new ErroDaApi('Failed to fetch', 0, 'rede') };
    let resposta = await mandar(metodo, caminho, corpo, sessao?.access_token, sinal);
    let texto = await resposta.text();
    // O passe pode ter perdido a validade no servidor antes da hora: troca uma vez e repete. Outro 401 (a conta de música
    // desconectada) é resposta da rota, e não do login.
    if (resposta.status === 401 && sessao && texto.includes('"sem_login"')) {
      const nova = await login.renovar();
      if (nova && nova.access_token !== sessao.access_token) {
        resposta = await mandar(metodo, caminho, corpo, nova.access_token, sinal);
        texto = await resposta.text();
      }
    }
    // Gravação recusada porque a assinatura está em modo de consulta: a faixa da casca confere.
    if (resposta.status === 402 && typeof window !== 'undefined') window.dispatchEvent(new Event('ortus:assinatura'));
    let dados: unknown = null;
    try {
      dados = texto ? JSON.parse(texto) : null;
    } catch {
      // Página de bloqueio da rede ou do servidor fora do ar, às vezes com "ok".
      return { data: null, error: new ErroDaApi('A resposta não é do Ortus.', resposta.ok ? 502 : resposta.status, 'sem_resposta') };
    }
    if (resposta.ok) return { data: dados as T, error: null };
    const { message, erro: frase, error, code, hint } = (dados || {}) as { message?: string; erro?: string; error?: string; code?: string; hint?: string };
    return { data: null, error: new ErroDaApi(message || frase || error || `Erro ${resposta.status}`, resposta.status, code, hint) };
  } catch (falha) {
    // "Failed to fetch", ou o próprio pedido cancelado: quem mostra a frase é fraseDeErro.
    return { data: null, error: new ErroDaApi(falha instanceof Error ? falha.message : 'Failed to fetch', 0, 'rede') };
  }
}

export const api = {
  get: <T>(caminho: string, opcoes?: Opcoes) => pedir<T>('GET', caminho, undefined, opcoes),
  post: <T = null>(caminho: string, corpo: unknown = {}, opcoes?: Opcoes) => pedir<T>('POST', caminho, corpo, opcoes),
  put: <T = null>(caminho: string, corpo: unknown = {}, opcoes?: Opcoes) => pedir<T>('PUT', caminho, corpo, opcoes),
  patch: <T = null>(caminho: string, corpo: unknown = {}, opcoes?: Opcoes) => pedir<T>('PATCH', caminho, corpo, opcoes),
  apagar: <T = null>(caminho: string, opcoes?: Opcoes) => pedir<T>('DELETE', caminho, undefined, opcoes),
  /** A porta de dados. As telas usam `dados.from(...)`, de lib/local/consulta.ts, que serve também ao aplicativo sem internet. */
  dados: (pedido: Pedido) => pedir<RespostaDeDados>('POST', '/dados', pedido),
};
