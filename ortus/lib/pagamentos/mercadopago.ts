import 'server-only';
import crypto from 'node:crypto';
import { limparTexto } from '@/lib/registro';
import { enderecoDoServico } from '@/lib/servicosExternos';
import { credenciaisMercadoPagoEmUso } from '@/lib/pagamentos/credenciais';
import type {
  AvisoConferido,
  EstadoPagamento,
  NovaCobranca,
  PagamentoLido,
  ProvedorPagamento,
  Resultado,
} from '@/lib/pagamentos/tipos';

/**
 * Mercado Pago — Checkout Pro.
 *
 * A pessoa é levada à página do Mercado Pago e escolhe Pix ou cartão lá.
 * O Ortus cria a cobrança (preferência), recebe o aviso assinado e relê o
 * pagamento pela API antes de acreditar em qualquer coisa.
 *
 * Credenciais: o Access Token e o segredo do webhook vêm de Painel SaaS →
 * Integrações (plataforma_integracoes, cifrados) e, sem essa linha ativa, de
 * MERCADOPAGO_ACCESS_TOKEN e MERCADOPAGO_WEBHOOK_SECRET. A assinatura secreta
 * fica em Suas integrações → Webhooks.
 */

const TEMPO_LIMITE_MS = 12_000;

const api = () => enderecoDoServico('PAGAMENTO', 'https://api.mercadopago.com');

/** Mensagem única quando falta a credencial (a tela do painel é o caminho normal). */
const FALTA_TOKEN = 'Mercado Pago não configurado: informe o Access Token em Painel SaaS → Integrações (ou defina MERCADOPAGO_ACCESS_TOKEN).';
const TOKEN_RECUSADO = 'O Mercado Pago não aceita o Access Token em uso (errado ou revogado): informe outro em Painel SaaS → Integrações (ou defina MERCADOPAGO_ACCESS_TOKEN).';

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

function meioDe(tipo: unknown, metodo: unknown): string | null {
  if (metodo === 'pix') return 'pix';
  switch (tipo) {
    case 'credit_card':
      return 'cartao_credito';
    case 'debit_card':
      return 'cartao_debito';
    case 'account_money':
      return 'saldo_mercado_pago';
    case 'bank_transfer':
      return 'transferencia';
    case 'ticket':
      return 'boleto';
    default:
      return typeof tipo === 'string' && tipo ? tipo.slice(0, 40) : null;
  }
}

type PagamentoBruto = {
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

function lerBruto(p: PagamentoBruto): PagamentoLido | null {
  if (p?.id == null || !p.status) return null;
  const estado = estadoDoMercadoPago(p.status);
  const valor = Number(p.transaction_amount);
  return {
    id: String(p.id),
    referencia: p.external_reference ? String(p.external_reference) : null,
    estado,
    estadoProvedor: String(p.status).slice(0, 40),
    detalhe: p.status_detail ? String(p.status_detail).slice(0, 80) : null,
    valorCentavos: Number.isFinite(valor) ? Math.round(valor * 100) : -1,
    moeda: String(p.currency_id || '').toUpperCase(),
    quando: (estado === 'aprovado' ? p.date_approved : null) || p.date_last_updated || p.date_created || null,
    meio: meioDe(p.payment_type_id, p.payment_method_id),
    // O Mercado Pago marca live_mode=false no pagamento feito com credencial ou usuário de teste.
    teste: p.live_mode === false,
  };
}

/** Teste aceito como pagamento de verdade? Só fora de produção ou com MERCADOPAGO_ACEITAR_TESTE=1 (ambiente de homologação). */
export function aceitaPagamentoDeTeste(): boolean {
  return process.env.NODE_ENV !== 'production' || process.env.MERCADOPAGO_ACEITAR_TESTE === '1';
}

/** Data no formato que a API pede: com milissegundos e o fuso de Brasília. */
function dataComFuso(data: Date): string {
  const local = new Date(data.getTime() - 3 * 3_600_000);
  return `${local.toISOString().slice(0, 23)}-03:00`;
}

/** O que o Mercado Pago diz de um Access Token: se ele vale e se a conta é de teste. */
type Conta = { recusada: boolean; deTeste: boolean };

const contas = new Map<string, Conta & { expira: number }>();
const CONTA_VALE_MS = 10 * 60_000;
/** A recusa vale pouco: quem reativa o token no Mercado Pago não espera dez minutos. */
const RECUSA_VALE_MS = 60_000;

/**
 * A conta de um Access Token. O prefixo `TEST-` já diz que é de teste; as credenciais de teste novas
 * começam com `APP_USR-` como as de produção (e como a Public Key, que não é Access Token), e quem diz é
 * `/users/me`: a de teste traz `test_user` nas tags, a errada ou revogada é recusada.
 *
 * Mercado Pago sem responder não é recusa: vale o que ele disse por último.
 */
async function lerConta(accessToken: string): Promise<Conta> {
  const guardada = contas.get(accessToken);
  if (guardada && guardada.expira > Date.now()) return guardada;
  if (accessToken.startsWith('TEST-')) return { recusada: false, deTeste: true };
  const perguntar = (caminho: string) => fetch(`${api()}${caminho}`, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(5_000),
    cache: 'no-store',
  });
  try {
    const resposta = await perguntar('/users/me');
    // 403 pode ser só da consulta da conta: quem decide é a de pagamentos, que é a que o Ortus usa.
    const recusada = resposta.status === 401
      || (resposta.status === 403 && [401, 403].includes((await perguntar('/v1/payments/search?limit=1')).status));
    if (recusada) return anotarRecusa(accessToken);
    if (resposta.ok) {
      const dados = await resposta.json() as { tags?: unknown };
      const conta = { recusada: false, deTeste: Array.isArray(dados.tags) && dados.tags.includes('test_user') };
      contas.set(accessToken, { ...conta, expira: Date.now() + CONTA_VALE_MS });
      return conta;
    }
  } catch {
    /* sem resposta */
  }
  return guardada ?? { recusada: false, deTeste: false };
}

function anotarRecusa(accessToken: string): Conta {
  const conta = { recusada: true, deTeste: contas.get(accessToken)?.deTeste ?? accessToken.startsWith('TEST-') };
  contas.set(accessToken, { ...conta, expira: Date.now() + RECUSA_VALE_MS });
  return conta;
}

/** Credencial de teste? Em produção ela não cobra ninguém de verdade. */
export async function credencialDeTeste(accessToken: string): Promise<boolean> {
  return Boolean(accessToken) && (await lerConta(accessToken)).deTeste;
}

/** O Mercado Pago recusa este Access Token? Com ele fora do ar a resposta é não. */
export async function credencialRecusada(accessToken: string): Promise<boolean> {
  return Boolean(accessToken) && (await lerConta(accessToken)).recusada;
}

async function chamar<T>(
  caminho: string,
  token: string,
  opcoes: { metodo?: 'GET' | 'POST'; corpo?: unknown; chave?: string } = {},
): Promise<Resultado<{ dados: T }>> {
  if (!token) return { ok: false, erro: FALTA_TOKEN };
  try {
    const resposta = await fetch(`${api()}${caminho}`, {
      method: opcoes.metodo || 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        ...(opcoes.corpo !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opcoes.chave ? { 'x-idempotency-key': opcoes.chave } : {}),
      },
      body: opcoes.corpo !== undefined ? JSON.stringify(opcoes.corpo) : undefined,
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      cache: 'no-store',
    });
    const texto = await resposta.text();
    let dados: unknown = null;
    try {
      dados = texto ? JSON.parse(texto) : null;
    } catch {
      dados = null;
    }
    if (!resposta.ok) {
      // Token revogado no meio do caminho: a venda e a cobrança param já, sem esperar a conta ser relida.
      if (resposta.status === 401) anotarRecusa(token);
      const motivo = (dados as { message?: unknown } | null)?.message;
      return {
        ok: false,
        status: resposta.status,
        erro: `O Mercado Pago recusou a chamada (${resposta.status})${motivo ? `: ${limparTexto(motivo, 160)}` : '.'}`,
      };
    }
    return { ok: true, dados: dados as T };
  } catch (erro) {
    const tempo = erro instanceof Error && (erro.name === 'TimeoutError' || erro.name === 'AbortError');
    return { ok: false, erro: tempo ? 'O Mercado Pago não respondeu a tempo.' : 'Não foi possível falar com o Mercado Pago.' };
  }
}

function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export const mercadoPago: ProvedorPagamento = {
  nome: 'mercadopago',

  async pendencia() {
    const credenciais = await credenciaisMercadoPagoEmUso();
    if (!credenciais?.accessToken) return FALTA_TOKEN;
    if (!credenciais.webhookSecret) {
      return 'Falta o segredo do webhook do Mercado Pago: informe em Painel SaaS → Integrações (ou defina MERCADOPAGO_WEBHOOK_SECRET).';
    }
    const conta = await lerConta(credenciais.accessToken);
    if (conta.recusada) return TOKEN_RECUSADO;
    // Credencial de teste em produção criaria contas com pagamento de mentira.
    if (conta.deTeste && !aceitaPagamentoDeTeste()) {
      return 'O Access Token do Mercado Pago é de teste (conta de teste) e o servidor está em produção. Use a credencial de produção ou, só em homologação, MERCADOPAGO_ACEITAR_TESTE=1.';
    }
    return null;
  },

  async criarCobranca(dados: NovaCobranca) {
    const credenciais = await credenciaisMercadoPagoEmUso();
    const token = credenciais?.accessToken || '';
    if (!token) return { ok: false, erro: FALTA_TOKEN };
    const deTeste = await credencialDeTeste(token);
    const agora = new Date();
    const expira = new Date(agora.getTime() + dados.validadeHoras * 3_600_000);
    const resposta = await chamar<{ id?: string; init_point?: string; sandbox_init_point?: string }>('/checkout/preferences', token, {
      metodo: 'POST',
      chave: dados.chaveIdempotencia,
      corpo: {
        items: [
          {
            id: dados.referencia,
            title: dados.titulo.slice(0, 250),
            quantity: 1,
            currency_id: 'BRL',
            unit_price: dados.valorCentavos / 100,
          },
        ],
        payer: { email: dados.pagador.email, ...(dados.pagador.nome ? { name: dados.pagador.nome.slice(0, 120) } : {}) },
        external_reference: dados.referencia,
        back_urls: { success: dados.urlRetorno, pending: dados.urlRetorno, failure: dados.urlRetorno },
        // A volta automática só é aceita pelo Mercado Pago com endereço https.
        ...(dados.urlRetorno.startsWith('https://') ? { auto_return: 'approved' } : {}),
        // O Mercado Pago de verdade recusa notification_url que não seja https público; o
        // provedor falso do ambiente local (http) precisa dela para mandar o aviso.
        ...(dados.urlAviso && (dados.urlAviso.startsWith('https://') || api() !== 'https://api.mercadopago.com')
          ? { notification_url: dados.urlAviso }
          : {}),
        statement_descriptor: 'ORTUS',
        // Pix e cartão. Boleto fica de fora: demora dias para compensar.
        payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }], installments: 1 },
        expires: true,
        expiration_date_from: dataComFuso(agora),
        expiration_date_to: dataComFuso(expira),
      },
    });
    if (!resposta.ok) return resposta;
    const { id, init_point: pagina, sandbox_init_point: paginaDeTeste } = resposta.dados || {};
    // Conta de teste (TEST-… ou com a tag test_user) usa a página de teste; a de produção, a normal.
    const urlFinal = deTeste ? paginaDeTeste || pagina : pagina || paginaDeTeste;
    if (!id || !urlFinal) return { ok: false, erro: 'O Mercado Pago não devolveu o endereço de pagamento.' };
    return { ok: true, cobranca: { ref: String(id), url: urlFinal, expiraEm: expira.toISOString() } };
  },

  async lerPagamento(id: string) {
    if (!/^[0-9A-Za-z_-]{1,64}$/.test(id)) return { ok: false, erro: 'Identificador de pagamento inválido.' };
    const token = (await credenciaisMercadoPagoEmUso())?.accessToken || '';
    const resposta = await chamar<PagamentoBruto>(`/v1/payments/${encodeURIComponent(id)}`, token);
    if (!resposta.ok) return resposta;
    const pagamento = lerBruto(resposta.dados);
    if (!pagamento) return { ok: false, erro: 'O Mercado Pago devolveu um pagamento sem estado.' };
    return { ok: true, pagamento };
  },

  async buscarPorReferencia(referencia: string) {
    const busca = new URLSearchParams({ external_reference: referencia, sort: 'date_created', criteria: 'desc', limit: '20' });
    const token = (await credenciaisMercadoPagoEmUso())?.accessToken || '';
    const resposta = await chamar<{ results?: PagamentoBruto[] }>(`/v1/payments/search?${busca.toString()}`, token);
    if (!resposta.ok) return resposta;
    const pagamentos = (resposta.dados?.results || [])
      .map(lerBruto)
      .filter((p): p is PagamentoLido => Boolean(p) && p!.referencia === referencia);
    return { ok: true, pagamentos };
  },

  /**
   * Assinatura do webhook: cabeçalho `x-signature: ts=…,v1=…`, onde v1 é o
   * HMAC-SHA256 (hex), com a assinatura secreta, do texto
   *   id:<data.id da URL>;request-id:<x-request-id>;ts:<ts>;
   * Parte ausente sai do texto. `data.id` alfanumérico entra em minúsculas.
   */
  async conferirAviso({ url, cabecalhos, corpo }): Promise<AvisoConferido> {
    const segredo = (await credenciaisMercadoPagoEmUso())?.webhookSecret || '';
    if (!segredo) return { ok: false, motivo: 'assinatura secreta do webhook não configurada' };

    const partes = new Map<string, string>();
    for (const pedaco of (cabecalhos.get('x-signature') || '').split(',')) {
      const corte = pedaco.indexOf('=');
      if (corte > 0) partes.set(pedaco.slice(0, corte).trim(), pedaco.slice(corte + 1).trim());
    }
    const ts = partes.get('ts') || '';
    const v1 = partes.get('v1') || '';
    if (!ts || !v1) return { ok: false, motivo: 'aviso sem assinatura' };

    const noCorpo = (corpo as { data?: { id?: unknown }; type?: unknown } | null) || null;
    const idDaUrl = url.searchParams.get('data.id') || '';
    const idDoCorpo = noCorpo?.data?.id != null ? String(noCorpo.data.id) : '';
    const id = idDaUrl || idDoCorpo;
    const pedido = cabecalhos.get('x-request-id') || '';

    let texto = '';
    if (id) texto += `id:${/^[a-z0-9]+$/i.test(id) ? id.toLowerCase() : id};`;
    if (pedido) texto += `request-id:${pedido};`;
    texto += `ts:${ts};`;
    const esperado = crypto.createHmac('sha256', segredo).update(texto).digest('hex');
    if (!iguais(esperado, v1.toLowerCase())) return { ok: false, motivo: 'assinatura não confere' };

    const tipo = url.searchParams.get('type') || (typeof noCorpo?.type === 'string' ? noCorpo.type : '');
    if (tipo !== 'payment' || !id) return { ok: true, pagamentoId: null };
    return { ok: true, pagamentoId: id };
  },
};
