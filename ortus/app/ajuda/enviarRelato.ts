import { api } from '@/lib/api';
import type { PedidoRelato, RespostaRelato } from '@/lib/relatos';

export type ResultadoEnvio = { ok: true } | { ok: false; erro: string };

const FALHOU = 'Não foi possível enviar o relato. Tente de novo em instantes.';

/**
 * Envia o relato para a fila do suporte (POST /api/relatos).
 * Nunca lança: devolve o texto que a tela mostra quando não deu certo.
 * A resposta também diz se o e-mail interno saiu; isso não interessa a quem relata e fica de fora.
 */
export async function enviarRelato(pedido: PedidoRelato): Promise<ResultadoEnvio> {
  const { data, error } = await api.post<RespostaRelato>('/relatos', pedido);
  if (data?.ok) return { ok: true };
  if (error?.status === 401) return { ok: false, erro: 'Sua sessão expirou. Entre de novo e envie o relato.' };
  if (error?.code === 'rede') return { ok: false, erro: 'Não foi possível falar com o servidor. Confira a internet e tente de novo.' };
  // 400 e 429 chegam com o motivo exato (campo que faltou, minutos de espera): vale o texto da rota.
  return { ok: false, erro: error && error.status < 500 && error.code !== 'sem_resposta' ? error.message : FALHOU };
}
