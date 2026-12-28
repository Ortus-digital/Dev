import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { limparTexto } from '@/lib/registro';
import { BancoService } from '../banco/banco.service';
import { decifrar } from '../comum/cifra';
import { origemParaEmail } from '../comum/origemApp';
import { enderecoDeTeste } from '../comum/servicosExternos';
import { pendenciaDoEmail } from '../email/email';
import {
  aceitaPagamentoDeTeste, conferirAviso, corpoDaCobranca, PROVEDOR, traduzirPagamento,
  type AvisoConferido, type AvisoRecebido, type NovaCobranca, type PagamentoBruto, type PagamentoLido,
} from './mercadopago';

const TEMPO_LIMITE_MS = 12_000;
const TEMPO_DA_CONTA_MS = 5_000;
const CONTA_VALE_MS = 10 * 60_000;
/** A recusa vale pouco: quem reativa o token no Mercado Pago não espera dez minutos. */
const RECUSA_VALE_MS = 60_000;
const VALIDADE_DO_LINK_MS = 72 * 3_600_000;

const FALTA_TOKEN = 'Mercado Pago não configurado: informe o Access Token em Painel SaaS → Integrações (ou defina MERCADOPAGO_ACCESS_TOKEN).';
const FALTA_SEGREDO = 'Falta o segredo do webhook do Mercado Pago: informe em Painel SaaS → Integrações (ou defina MERCADOPAGO_WEBHOOK_SECRET).';
const TOKEN_RECUSADO = 'O Mercado Pago não aceita o Access Token em uso (errado ou revogado): informe outro em Painel SaaS → Integrações (ou defina MERCADOPAGO_ACCESS_TOKEN).';
const TOKEN_DE_TESTE = 'O Access Token do Mercado Pago é de teste (conta de teste) e o servidor está em produção. Use a credencial de produção ou, só em homologação, MERCADOPAGO_ACEITAR_TESTE=1.';

type Falha = { ok: false; erro: string; status?: number };
type Resultado<T> = ({ ok: true } & T) | Falha;

export type Segredos = { accessToken: string; webhookSecret: string };
export type Credenciais = Segredos & { origem: 'painel' | 'ambiente' };
/** O que o Mercado Pago diz de um Access Token: se ele vale e se a conta é de teste. */
export type ContaDoToken = { recusada: boolean; deTeste: boolean };

/** Diz se dois links nasceram do mesmo Access Token sem guardar o token. */
const resumir = (token: string): string => createHash('sha256').update(token).digest('hex').slice(0, 16);

/** Os dois segredos guardados juntos na linha `mercadopago`. `null` = vazio ou ilegível. */
export function lerSegredos(cifrado: string | null | undefined): Segredos | null {
  if (!cifrado) return null;
  try {
    const bruto = JSON.parse(decifrar(cifrado)) as { access_token?: unknown; webhook_secret?: unknown };
    const texto = (valor: unknown) => (typeof valor === 'string' ? valor.trim() : '');
    return { accessToken: texto(bruto.access_token), webhookSecret: texto(bruto.webhook_secret) };
  } catch {
    return null;
  }
}

/**
 * O provedor de pagamento: a credencial em uso e as chamadas ao Mercado Pago.
 *
 * Tudo aqui é rede: nunca chame de dentro de uma transação.
 */
@Injectable()
export class PagamentoService {
  private readonly contas = new Map<string, ContaDoToken & { expira: number }>();

  constructor(private readonly banco: BancoService) {}

  /**
   * As credenciais em uso agora: as que a equipe da Ortus colou em Painel SaaS →
   * Integrações, se a linha está ligada; senão, as do ambiente do servidor.
   *
   * Lança quando o banco não responde: não conseguir ler é diferente de não ter
   * credencial. Quem tomasse uma coisa pela outra daria prazo a todas as redes
   * em atraso, ou cobraria com a chave antiga do servidor.
   */
  async credenciais(): Promise<Credenciais | null> {
    const linha = await this.banco.linha<{ ativo: boolean; segredo_cifrado: string | null }>(
      `SELECT ativo, segredo_cifrado FROM plataforma_integracoes WHERE chave = 'mercadopago'`,
    );
    // Com a chave de cifra trocada nada abre, e valem as do ambiente; o vigia avisa os donos.
    const doPainel = linha?.ativo ? lerSegredos(linha.segredo_cifrado) : null;
    if (doPainel && (doPainel.accessToken || doPainel.webhookSecret)) return { ...doPainel, origem: 'painel' };
    const accessToken = (process.env.MERCADOPAGO_ACCESS_TOKEN || '').trim();
    const webhookSecret = (process.env.MERCADOPAGO_WEBHOOK_SECRET || '').trim();
    return accessToken || webhookSecret ? { accessToken, webhookSecret, origem: 'ambiente' } : null;
  }

  /** PAGAMENTO_PROVEDOR com outro nome desliga o pagamento pela internet. */
  ligado(): boolean {
    return (process.env.PAGAMENTO_PROVEDOR || PROVEDOR).trim().toLowerCase() === PROVEDOR;
  }

  /** O que falta para falar com o provedor, inclusive credencial que ele recusa. `null` = pronto. Lança se o banco não responder. */
  async pendenciaDaCredencial(): Promise<string | null> {
    if (!this.ligado()) return 'PAGAMENTO_PROVEDOR desconhecido (use mercadopago).';
    const credenciais = await this.credenciais();
    if (!credenciais?.accessToken) return FALTA_TOKEN;
    if (!credenciais.webhookSecret) return FALTA_SEGREDO;
    const conta = await this.conta(credenciais.accessToken);
    if (conta.recusada) return TOKEN_RECUSADO;
    // Credencial de teste em produção criaria contas com pagamento de mentira.
    return conta.deTeste && !aceitaPagamentoDeTeste() ? TOKEN_DE_TESTE : null;
  }

  /** O que falta para cobrar a mensalidade de quem já é cliente. */
  async pendencia(): Promise<string | null> {
    const falta = await this.pendenciaDaCredencial();
    if (falta || origemParaEmail()) return falta;
    return 'NEXT_PUBLIC_APP_URL não configurada (o provedor precisa do endereço público para o retorno e o webhook).';
  }

  /** O que falta para vender para quem ainda não é cliente: além do pagamento, o e-mail, por onde a pessoa recebe o acesso. */
  async pendenciaDaVenda(): Promise<string | null> {
    const semEmail = pendenciaDoEmail();
    return semEmail ? `${semEmail} (quem compra recebe o acesso por e-mail).` : this.pendencia();
  }

  /**
   * A conta de um Access Token. O prefixo `TEST-` já diz que é de teste; as
   * credenciais de teste novas começam com `APP_USR-` como as de produção (e
   * como a Public Key, que não é Access Token), e quem diz é `/users/me`: a de
   * teste traz `test_user` nas tags, a errada ou revogada é recusada.
   *
   * Mercado Pago sem responder não é recusa: vale o que ele disse por último.
   */
  async conta(token: string): Promise<ContaDoToken> {
    if (!token) return { recusada: false, deTeste: false };
    const guardada = this.contas.get(token);
    if (guardada && guardada.expira > Date.now()) return guardada;
    if (token.startsWith('TEST-')) return { recusada: false, deTeste: true };
    try {
      const resposta = await this.pedir('/users/me', token, { limite: TEMPO_DA_CONTA_MS });
      // 403 pode ser só da consulta da conta: quem decide é a de pagamentos, que é a que o Ortus usa.
      const recusada = resposta.status === 401
        || (resposta.status === 403 && [401, 403].includes((await this.pedir('/v1/payments/search?limit=1', token, { limite: TEMPO_DA_CONTA_MS })).status));
      if (recusada) return this.anotarRecusa(token);
      if (resposta.ok) {
        const { tags } = await resposta.json() as { tags?: unknown };
        const conta = { recusada: false, deTeste: Array.isArray(tags) && tags.includes('test_user') };
        this.contas.set(token, { ...conta, expira: Date.now() + CONTA_VALE_MS });
        return conta;
      }
    } catch {
      /* sem resposta */
    }
    return guardada ?? { recusada: false, deTeste: false };
  }

  /**
   * Que Access Token está em uso, em resumo (`null` = nenhum). O link guarda o
   * do token que o abriu (`link_token`): com outro em uso, aquele link pode
   * levar a outra conta do Mercado Pago, e o pagamento não seria visto daqui.
   */
  async resumoDoToken(): Promise<string | null> {
    const token = await this.token();
    return token ? resumir(token) : null;
  }

  /** Abre a cobrança e devolve o endereço da página em que a pessoa paga. */
  async criarCobranca(cobranca: NovaCobranca): Promise<Resultado<{ ref: string; url: string; expiraEm: string; token: string }>> {
    const token = await this.token();
    const resumo = resumir(token);
    const { deTeste } = await this.conta(token);
    const inicio = new Date();
    const fim = new Date(inicio.getTime() + VALIDADE_DO_LINK_MS);
    const resposta = await this.chamar<{ id?: string; init_point?: string; sandbox_init_point?: string }>('/checkout/preferences', token, {
      corpo: corpoDaCobranca(cobranca, inicio, fim, { avisarSempre: enderecoDeTeste('PAGAMENTO') !== null }),
      chave: `${cobranca.chaveIdempotencia}-${resumo}`,
    });
    if (!resposta.ok) return resposta;
    const { id, init_point: pagina, sandbox_init_point: paginaDeTeste } = resposta.dados || {};
    const url = deTeste ? paginaDeTeste || pagina : pagina || paginaDeTeste;
    if (!id || !url) return { ok: false, erro: 'O Mercado Pago não devolveu o endereço de pagamento.' };
    return { ok: true, ref: String(id), url, expiraEm: fim.toISOString(), token: resumo };
  }

  async lerPagamento(id: string): Promise<Resultado<{ pagamento: PagamentoLido }>> {
    if (!/^[0-9A-Za-z_-]{1,64}$/.test(id)) return { ok: false, erro: 'Identificador de pagamento inválido.' };
    const resposta = await this.chamar<PagamentoBruto>(`/v1/payments/${encodeURIComponent(id)}`, await this.token());
    if (!resposta.ok) return resposta;
    const pagamento = traduzirPagamento(resposta.dados);
    return pagamento ? { ok: true, pagamento } : { ok: false, erro: 'O Mercado Pago devolveu um pagamento sem estado.' };
  }

  /** Os pagamentos de uma compra ou fatura, do mais novo ao mais antigo. */
  async buscarPorReferencia(referencia: string): Promise<Resultado<{ pagamentos: PagamentoLido[] }>> {
    const busca = new URLSearchParams({ external_reference: referencia, sort: 'date_created', criteria: 'desc', limit: '20' });
    const resposta = await this.chamar<{ results?: PagamentoBruto[] }>(`/v1/payments/search?${busca.toString()}`, await this.token());
    if (!resposta.ok) return resposta;
    const lidos = (resposta.dados?.results || []).map(traduzirPagamento);
    return { ok: true, pagamentos: lidos.filter((p): p is PagamentoLido => p?.referencia === referencia) };
  }

  /** O aviso veio mesmo do Mercado Pago? Lança se o banco não devolver o segredo. */
  async conferirAviso(aviso: AvisoRecebido): Promise<AvisoConferido> {
    return conferirAviso(aviso, (await this.credenciais())?.webhookSecret || '');
  }

  private async token(): Promise<string> {
    return (await this.credenciais())?.accessToken || '';
  }

  private anotarRecusa(token: string): ContaDoToken {
    const conta = { recusada: true, deTeste: this.contas.get(token)?.deTeste ?? token.startsWith('TEST-') };
    this.contas.set(token, { ...conta, expira: Date.now() + RECUSA_VALE_MS });
    return conta;
  }

  private pedir(caminho: string, token: string, { corpo, chave, limite = TEMPO_LIMITE_MS }: { corpo?: unknown; chave?: string; limite?: number } = {}): Promise<Response> {
    return fetch(`${enderecoDeTeste('PAGAMENTO') ?? 'https://api.mercadopago.com'}${caminho}`, {
      method: corpo === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(corpo === undefined ? {} : { 'content-type': 'application/json' }),
        ...(chave ? { 'x-idempotency-key': chave } : {}),
      },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(limite),
    });
  }

  private async chamar<T>(caminho: string, token: string, opcoes: { corpo?: unknown; chave?: string } = {}): Promise<Resultado<{ dados: T | null }>> {
    if (!token) return { ok: false, erro: FALTA_TOKEN };
    try {
      const resposta = await this.pedir(caminho, token, opcoes);
      const texto = await resposta.text();
      let dados: unknown = null;
      try {
        dados = texto ? JSON.parse(texto) : null;
      } catch {
        /* não é JSON: segue sem dados */
      }
      if (resposta.ok) return { ok: true, dados: dados as T | null };
      // Token revogado no meio do caminho: a venda e a cobrança param já, sem esperar a conta ser relida.
      if (resposta.status === 401) this.anotarRecusa(token);
      const motivo = (dados as { message?: unknown } | null)?.message;
      return {
        ok: false,
        status: resposta.status,
        erro: `O Mercado Pago recusou a chamada (${resposta.status})${motivo ? `: ${limparTexto(motivo, 160)}` : '.'}`,
      };
    } catch (erro) {
      const demorou = erro instanceof Error && (erro.name === 'TimeoutError' || erro.name === 'AbortError');
      return { ok: false, erro: demorou ? 'O Mercado Pago não respondeu a tempo.' : 'Não foi possível falar com o Mercado Pago.' };
    }
  }
}
