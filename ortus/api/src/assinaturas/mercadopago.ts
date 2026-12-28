import { createHmac, timingSafeEqual } from 'node:crypto';
import type { EstadoPagamento } from '@/lib/assinaturas';

/**
 * Mercado Pago (Checkout Pro): o que é conta pura, sem rede nem banco. Quem
 * fala com ele é o PagamentoService.
 *
 * O Ortus nunca recebe número de cartão, CVV ou chave Pix: a pessoa paga na
 * página do Mercado Pago. Daqui só saem a cobrança (valor lido do banco) e a
 * leitura do estado do pagamento.
 */

export const PROVEDOR = 'mercadopago';

/** Estados do provedor em que o cartão ainda pode ser aprovado. Pix gerado e não pago não entra: a pessoa volta ao mesmo link. */
export const EM_ANALISE = ['in_process', 'authorized'];

export type PagamentoLido = {
  /** Identificador do pagamento no provedor. */
  id: string;
  /** Referência que o Ortus mandou na cobrança: `pedido_<32 hex>` ou `fatura_<id>`. */
  referencia: string | null;
  estado: EstadoPagamento;
  /** Estado e detalhe como o provedor escreveu (ficam na trilha). */
  estadoProvedor: string;
  detalhe: string | null;
  valorCentavos: number;
  moeda: string;
  /** Momento do estado atual (aprovação, estorno…), em ISO. */
  quando: string | null;
  /** pix, cartao_credito, cartao_debito… */
  meio: string | null;
  /** Pagamento feito em ambiente de teste do provedor (não é dinheiro de verdade). */
  teste: boolean;
};

/** Estados do Mercado Pago → estados do Ortus. Desconhecido conta como pendente: nunca libera nada. */
export function estadoDoMercadoPago(status: string): EstadoPagamento {
  switch (status) {
    case 'approved':
      return 'aprovado';
    case 'rejected':
      return 'recusado';
    case 'cancelled':
      return 'cancelado';
    case 'refunded':
      return 'estornado';
    case 'charged_back':
    case 'in_mediation':
      return 'contestado';
    default:
      // pending, in_process, authorized e o que vier de novo
      return 'pendente';
  }
}

const MEIOS: Record<string, string> = {
  credit_card: 'cartao_credito',
  debit_card: 'cartao_debito',
  account_money: 'saldo_mercado_pago',
  bank_transfer: 'transferencia',
  ticket: 'boleto',
};

export type PagamentoBruto = {
  id?: number | string;
  status?: string;
  status_detail?: string | null;
  external_reference?: string | null;
  transaction_amount?: number | string | null;
  currency_id?: string | null;
  date_approved?: string | null;
  date_last_updated?: string | null;
  date_created?: string | null;
  payment_type_id?: string | null;
  payment_method_id?: string | null;
  live_mode?: boolean | null;
};

/** O pagamento na língua do Ortus. `null` = veio sem número ou sem estado. */
export function traduzirPagamento(p: PagamentoBruto | null | undefined): PagamentoLido | null {
  if (p?.id == null || !p.status) return null;
  const estado = estadoDoMercadoPago(p.status);
  // Sem valor vira -1, que não bate com cobrança nenhuma: o pagamento vai para conferência.
  const valor = p.transaction_amount == null ? NaN : Number(p.transaction_amount);
  const tipo = p.payment_type_id || null;
  return {
    id: String(p.id),
    referencia: p.external_reference ? String(p.external_reference) : null,
    estado,
    estadoProvedor: String(p.status).slice(0, 40),
    detalhe: p.status_detail ? String(p.status_detail).slice(0, 80) : null,
    valorCentavos: Number.isFinite(valor) ? Math.round(valor * 100) : -1,
    moeda: String(p.currency_id || '').toUpperCase(),
    quando: (estado === 'aprovado' ? p.date_approved : null) || p.date_last_updated || p.date_created || null,
    meio: p.payment_method_id === 'pix' ? 'pix' : tipo && (MEIOS[tipo] ?? tipo.slice(0, 40)),
    // O Mercado Pago marca live_mode=false no pagamento feito com credencial ou usuário de teste.
    teste: p.live_mode === false,
  };
}

/** Teste aceito como pagamento de verdade? Só fora de produção ou com MERCADOPAGO_ACEITAR_TESTE=1 (ambiente de homologação). */
export function aceitaPagamentoDeTeste(): boolean {
  return process.env.NODE_ENV !== 'production' || process.env.MERCADOPAGO_ACEITAR_TESTE === '1';
}

export type NovaCobranca = {
  /** Até 64 caracteres: letras, números, hífen e sublinhado. */
  referencia: string;
  titulo: string;
  valorCentavos: number;
  pagador: { email: string; nome?: string | null };
  /** Para onde o provedor devolve a pessoa depois de pagar (ou desistir). */
  urlRetorno: string;
  /** Endereço público do webhook. */
  urlAviso: string;
  /** Repetir a chamada com a mesma chave não cria outra cobrança. (O token em uso entra junto: com outro, nasce outra.) */
  chaveIdempotencia: string;
};

/** Data no formato que a API pede: com milissegundos e o fuso de Brasília. */
const comFuso = (data: Date) => `${new Date(data.getTime() - 3 * 3_600_000).toISOString().slice(0, 23)}-03:00`;

/** O corpo de `POST /checkout/preferences`. */
export function corpoDaCobranca(c: NovaCobranca, inicio: Date, fim: Date, { avisarSempre = false } = {}) {
  return {
    items: [{ id: c.referencia, title: c.titulo.slice(0, 250), quantity: 1, currency_id: 'BRL', unit_price: c.valorCentavos / 100 }],
    payer: { email: c.pagador.email, ...(c.pagador.nome ? { name: c.pagador.nome.slice(0, 120) } : {}) },
    external_reference: c.referencia,
    back_urls: { success: c.urlRetorno, pending: c.urlRetorno, failure: c.urlRetorno },
    // A volta automática só é aceita pelo Mercado Pago com endereço https.
    ...(c.urlRetorno.startsWith('https://') ? { auto_return: 'approved' } : {}),
    // O Mercado Pago de verdade recusa notification_url que não seja https; o de teste (http) precisa dela.
    ...(avisarSempre || c.urlAviso.startsWith('https://') ? { notification_url: c.urlAviso } : {}),
    statement_descriptor: 'ORTUS',
    // Pix e cartão. Boleto fica de fora: demora dias para compensar.
    payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }], installments: 1 },
    expires: true,
    expiration_date_from: comFuso(inicio),
    expiration_date_to: comFuso(fim),
  };
}

export type AvisoRecebido = { busca: URLSearchParams; cabecalho: (nome: string) => string; corpo: unknown };
export type AvisoConferido =
  /** `pagamentoId: null` = aviso legítimo, mas de outro assunto (nada a fazer). */
  | { ok: true; pagamentoId: string | null }
  | { ok: false; motivo: string };

function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Assinatura do webhook: cabeçalho `x-signature: ts=…,v1=…`, onde v1 é o
 * HMAC-SHA256 (hex), com a assinatura secreta, do texto
 *   id:<data.id da URL>;request-id:<x-request-id>;ts:<ts>;
 * Parte ausente sai do texto. `data.id` alfanumérico entra em minúsculas.
 *
 * O corpo nunca é usado como verdade: só diz qual pagamento reler.
 */
export function conferirAviso({ busca, cabecalho, corpo }: AvisoRecebido, segredo: string): AvisoConferido {
  if (!segredo) return { ok: false, motivo: 'assinatura secreta do webhook não configurada' };

  const partes = new Map<string, string>();
  for (const pedaco of cabecalho('x-signature').split(',')) {
    const corte = pedaco.indexOf('=');
    if (corte > 0) partes.set(pedaco.slice(0, corte).trim(), pedaco.slice(corte + 1).trim());
  }
  const ts = partes.get('ts');
  const v1 = partes.get('v1');
  if (!ts || !v1) return { ok: false, motivo: 'aviso sem assinatura' };

  const noCorpo = corpo as { data?: { id?: unknown }; type?: unknown } | null | undefined;
  const id = busca.get('data.id') || String(noCorpo?.data?.id ?? '');
  const pedido = cabecalho('x-request-id');
  const texto = [
    id && `id:${/^[a-z0-9]+$/i.test(id) ? id.toLowerCase() : id};`,
    pedido && `request-id:${pedido};`,
    `ts:${ts};`,
  ].join('');
  if (!iguais(createHmac('sha256', segredo).update(texto).digest('hex'), v1.toLowerCase())) return { ok: false, motivo: 'assinatura não confere' };

  const tipo = busca.get('type') || noCorpo?.type;
  return { ok: true, pagamentoId: tipo === 'payment' && id ? id : null };
}
