import type { Response } from 'express';

/**
 * O que se cobra: uma compra pela página ou uma fatura. A `referencia` vai na
 * cobrança e volta no pagamento, e é por ela que `pagamento_aplicar` acha a
 * linha.
 */
export type Cobrado = { tabela: 'assinatura_pedidos' | 'faturas'; id: string | number; referencia: string };
export const aCompra = (id: string): Cobrado => ({ tabela: 'assinatura_pedidos', id, referencia: `pedido_${id.replace(/-/g, '')}` });
export const aFatura = (id: number): Cobrado => ({ tabela: 'faturas', id, referencia: `fatura_${id}` });

/** Depois de tantas tentativas a conta de uma compra paga não nasce mais sozinha: o dono resolve no painel. */
export const MAX_TENTATIVAS_CONTA = 8;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O número de uma linha, vindo do endereço ou do corpo. `null` = não é um. */
export function lerNumero(valor: unknown): number | null {
  const numero = Number(valor);
  return Number.isSafeInteger(numero) && numero > 0 ? numero : null;
}

export function mascararEmail(email: string): string {
  const [usuario, dominio] = email.split('@');
  return usuario && dominio ? `${usuario.slice(0, 1)}***@${dominio}` : '***';
}

/**
 * O status e o corpo que o serviço decidiu. Fatura já paga, provedor fora do
 * ar e e-mail que não saiu são respostas esperadas destas rotas, não erros, e
 * o painel ainda anota na auditoria com qual delas a ação terminou.
 */
export type Resposta = { status: number; corpo: Record<string, unknown> };

export const resposta = (status: number, corpo: Resposta['corpo']): Resposta => ({ status, corpo });

export function responder(res: Response, { status, corpo }: Resposta): Record<string, unknown> {
  res.status(status);
  return corpo;
}

/**
 * Cartão em análise no provedor, para dentro de um SELECT. `referencia` é a
 * coluna ou o parâmetro com a referência da compra ou da fatura.
 *
 * De cada pagamento vale o último estado que o provedor informou. O que a
 * compra ou a fatura guarda é só a tentativa mais recente, que pode ser outra.
 * E vale por 3 dias: a rotina relê todo dia, e análise que ninguém confirma há
 * mais tempo ficou para trás (trocou a conta do Mercado Pago, por exemplo).
 */
export const emAnalise = (referencia: string): string => `EXISTS (
         SELECT 1 FROM pagamento_eventos e
          WHERE e.referencia = ${referencia} AND e.estado_provedor IN ('in_process', 'authorized')
            AND e.atualizado_em > now() - interval '3 days'
            AND NOT EXISTS (SELECT 1 FROM pagamento_eventos depois
                             WHERE depois.provedor = e.provedor AND depois.pagamento_ref = e.pagamento_ref
                               AND (depois.atualizado_em, depois.id) > (e.atualizado_em, e.id)))`;

/** Pagamento aprovado que espera o dono conferir, para dentro de um SELECT. `de` diz de qual compra ou fatura (o evento é `e`). */
export const emConferencia = (de: string): string => `EXISTS (
         SELECT 1 FROM pagamento_eventos e
          WHERE ${de} AND e.estado = 'aprovado' AND e.resultado = 'revisar' AND e.resolvido_em IS NULL)`;
