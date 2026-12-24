import 'server-only';
import crypto from 'node:crypto';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { alertarDonos, fraseDaCompraSemConta, fraseDoAcessoQueNaoSaiu, fraseDoPagamentoAConferir } from '@/lib/alertas';
import { EMAILS_POR_LOTE, emailValido, enviarEmail, enviarEmails, pendenciaDoEmail, type PedidoEmail } from '@/lib/email';
import {
  emailAcessoBloqueado,
  emailAcessoReaberto,
  emailAssinaturaAtiva,
  emailFaturaAtrasada,
  emailFaturaGerada,
  emailLinkDeAcesso,
  type EmailPronto,
} from '@/lib/emailModelos';
import { origemParaEmail } from '@/lib/origemApp';
import { emBlocos, lerTudo } from '@/lib/paginar';
import { pendenciaDaVenda, pendenciaDoPagamento, provedorDePagamento } from '@/lib/pagamentos';
import { aceitaPagamentoDeTeste } from '@/lib/pagamentos/mercadopago';
import type { PagamentoLido, ProvedorPagamento } from '@/lib/pagamentos/tipos';
import { limparTexto, registrarFalha } from '@/lib/registro';
import { consumirLimite } from '@/lib/rotaPublica';
import { FATURA_EM_DIVIDA, avisoSemSentido, diasEntre, mesDaCompetencia, type PlanoPublico, type StatusPedido, type TipoDeAviso } from '@/lib/assinaturas';

/**
 * Assinatura — tudo o que o servidor faz.
 *
 * Três portas levam ao mesmo lugar (`aplicarPagamento`): o webhook assinado,
 * a volta da pessoa do checkout e a conferência diária. As três releem o
 * pagamento no provedor; nenhuma acredita no que veio escrito na requisição.
 * A transição em si acontece no banco (`pagamento_aplicar`), numa transação.
 */

type Admin = ReturnType<typeof createSupabaseAdmin>;

const VALIDADE_DO_LINK_HORAS = 72;
const PEDIDO_EXPIRA_EM_DIAS = 4;
const MAX_TENTATIVAS_CONTA = 8;
const MAX_ENVIOS_ACESSO = 8;
/** Cada link de acesso novo mata o anterior: entre dois envios, a pessoa precisa de tempo para usar o que recebeu. */
const ESPERA_ENTRE_ENVIOS_MS = 2 * 60_000;
export const MAX_TENTATIVAS_AVISO = 6;
/** Enquanto não dá para pagar, ninguém é bloqueado: o prazo fica sempre pelo menos estes dias à frente. */
const DIAS_SEM_BLOQUEIO = 7;
/** Estados do provedor em que o cartão ainda pode ser aprovado. Pix gerado e não pago não entra: a pessoa volta ao mesmo link. */
const EM_ANALISE = ['in_process', 'authorized'];
/** Tantas perguntas seguidas sem resposta: o provedor está fora, e insistir só gasta o tempo da passada. */
const SEM_RESPOSTA_SEGUIDAS = 3;

/** Data de hoje em Brasília, mais uns dias. */
const diaBr = (somar = 0) => new Date(Date.now() - 3 * 3_600_000 + somar * 86_400_000).toISOString().slice(0, 10);

export function mascararEmail(email: string): string {
  const [usuario, dominio] = email.split('@');
  if (!usuario || !dominio) return '***';
  return `${usuario.slice(0, 1)}***@${dominio}`;
}

const referenciaDoPedido = (id: string) => `pedido_${id.replace(/-/g, '')}`;
const referenciaDaFatura = (id: number) => `fatura_${id}`;

// ---------------------------------------------------------------------------
// Planos
// ---------------------------------------------------------------------------
export async function listarPlanosPublicos(admin: Admin): Promise<PlanoPublico[]> {
  const { data, error } = await admin
    .from('planos_saas')
    .select('codigo, nome, descricao, valor_centavos, recursos, destaque')
    .eq('ativo', true)
    .eq('publico', true)
    .gt('valor_centavos', 0)
    .order('ordem', { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []).map((p) => ({
    codigo: String(p.codigo),
    nome: String(p.nome),
    descricao: p.descricao ? String(p.descricao) : null,
    valor_centavos: Number(p.valor_centavos),
    recursos: Array.isArray(p.recursos) ? p.recursos.map(String).slice(0, 12) : [],
    destaque: Boolean(p.destaque),
  }));
}

// ---------------------------------------------------------------------------
// Compra pela página pública
// ---------------------------------------------------------------------------
export type EntradaDoPedido = {
  plano?: unknown;
  clinica?: unknown;
  responsavel?: unknown;
  email?: unknown;
  telefone?: unknown;
  aceite?: unknown;
};

export type RespostaDoPedido =
  | { ok: true; pedido: string; url: string | null; pago: boolean }
  | { ok: false; status: number; erro: string; campo?: string };

const texto = (valor: unknown, limite: number) => (typeof valor === 'string' ? valor.replace(/\s+/g, ' ').trim().slice(0, limite) : '');

export async function criarPedido(admin: Admin, entrada: EntradaDoPedido, origemHash: string): Promise<RespostaDoPedido> {
  const pendencia = await pendenciaDaVenda();
  const provedor = provedorDePagamento();
  const indisponivel: RespostaDoPedido = { ok: false, status: 503, erro: 'A assinatura pela internet está indisponível no momento. Fale com o suporte do Ortus.' };
  if (pendencia || !provedor) return indisponivel;
  const origem = origemParaEmail();

  const clinica = texto(entrada.clinica, 120);
  const responsavel = texto(entrada.responsavel, 120);
  const email = texto(entrada.email, 254).toLowerCase();
  const telefone = texto(entrada.telefone, 40).replace(/\D/g, '');
  const codigo = texto(entrada.plano, 40).toLowerCase();

  if (clinica.length < 2) return { ok: false, status: 400, erro: 'Informe o nome da clínica.', campo: 'clinica' };
  if (responsavel.length < 2) return { ok: false, status: 400, erro: 'Informe o nome de quem vai administrar a conta.', campo: 'responsavel' };
  if (!emailValido(email)) return { ok: false, status: 400, erro: 'Informe um e-mail válido.', campo: 'email' };
  if (telefone && (telefone.length < 10 || telefone.length > 13)) {
    return { ok: false, status: 400, erro: 'Informe o telefone com DDD.', campo: 'telefone' };
  }
  if (entrada.aceite !== true) return { ok: false, status: 400, erro: 'É preciso aceitar os Termos de Uso e a Política de Privacidade.', campo: 'aceite' };

  // O preço sai do catálogo. O que o navegador mandou de valor, se mandou, não é lido.
  const { data: plano, error: erroPlano } = await admin
    .from('planos_saas')
    .select('codigo, nome, valor_centavos')
    .eq('codigo', codigo)
    .eq('ativo', true)
    .eq('publico', true)
    .gt('valor_centavos', 0)
    .maybeSingle();
  if (erroPlano) return naoDeuParaIniciar('plano', erroPlano);
  if (!plano) return { ok: false, status: 400, erro: 'Plano indisponível. Escolha um dos planos da página.', campo: 'plano' };

  // Limites antes de qualquer consulta por e-mail: 8 tentativas por hora por endereço (contando
  // também as recusadas por e-mail já cadastrado, para a página não servir de consulta de quem
  // tem conta) e um teto geral por hora, que avisa o dono quando é atingido.
  if (!(await consumirLimite(admin, `compra:ip:${origemHash}`, 8, 3600))) {
    return { ok: false, status: 429, erro: 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente de novo.' };
  }
  if (!(await consumirLimite(admin, 'compra:geral', 300, 3600))) {
    await registrarFalha({ origem: 'assinatura/checkout', extra: { etapa: 'teto_geral' } }, 'Teto geral de compras por hora atingido.');
    return { ok: false, status: 429, erro: 'Muitas compras sendo abertas agora. Tente de novo em alguns minutos.' };
  }

  // Sem conseguir conferir a conta ou a compra anterior, não vende: cobraria quem já pagou.
  const { data: jaTemConta, error: erroConta } = await admin.rpc('assinatura_usuario_por_email', { p_email: email });
  if (erroConta) return naoDeuParaIniciar('conta', erroConta);
  if (jaTemConta) {
    return {
      ok: false,
      status: 409,
      erro: 'Este e-mail já tem cadastro no Ortus. Entre com a sua conta ou use outro e-mail para a nova clínica.',
      campo: 'email',
    };
  }

  // Compra já paga para este e-mail (a conta está sendo criada): não nasce outra cobrança.
  // O identificador dessa compra nunca volta para quem só informou o e-mail.
  const { count: pagas, error: erroPagas } = await admin
    .from('assinatura_pedidos')
    .select('id', { count: 'exact', head: true })
    .eq('email', email)
    .in('status', ['pago', 'provisionado']);
  if (erroPagas) return naoDeuParaIniciar('compra_anterior', erroPagas);
  if ((pagas ?? 0) > 0) {
    return {
      ok: false,
      status: 409,
      erro: 'Este e-mail já tem uma assinatura paga. O link de acesso vai para ele: confira a caixa de entrada.',
      campo: 'email',
    };
  }

  // Cada envio do formulário é uma compra nova. Uma compra anterior do mesmo e-mail não é
  // reaproveitada, alterada nem cancelada daqui: saber o e-mail de alguém não dá acesso à
  // compra dele. Quando uma for paga, o banco encerra as outras (pagamento_aplicar).
  const { data: novo, error: erroNovo } = await admin
    .from('assinatura_pedidos')
    .insert({
      plano: plano.codigo,
      plano_nome: plano.nome,
      valor_centavos: plano.valor_centavos,
      clinica_nome: clinica,
      responsavel_nome: responsavel,
      email,
      telefone: telefone || null,
      aceite_termos_em: new Date().toISOString(),
      origem_hash: origemHash,
    })
    .select('id')
    .single();
  if (erroNovo || !novo) return naoDeuParaIniciar('gravar', erroNovo);

  const cobranca = await provedor.criarCobranca({
    referencia: referenciaDoPedido(novo.id),
    titulo: `Ortus — plano ${plano.nome} (mensalidade)`,
    valorCentavos: plano.valor_centavos,
    pagador: { email, nome: responsavel },
    urlRetorno: `${origem}/checkout/retorno?pedido=${novo.id}`,
    urlAviso: `${origem}/api/pagamentos/webhook`,
    validadeHoras: VALIDADE_DO_LINK_HORAS,
    chaveIdempotencia: `pedido-${novo.id}`,
  });
  if (!cobranca.ok) {
    // Nenhum pagamento pode existir para uma cobrança que não nasceu: a compra some.
    const { error: erroLimpar } = await admin.from('assinatura_pedidos').delete().eq('id', novo.id).eq('status', 'aguardando_pagamento');
    if (erroLimpar) await registrarFalha({ origem: 'assinatura/checkout', extra: { etapa: 'limpar' } }, erroLimpar);
    await registrarFalha({ origem: 'assinatura/checkout', extra: { etapa: 'cobranca', status: cobranca.status ?? null } }, cobranca.erro);
    // Credencial recusada não se resolve esperando: "tente em alguns minutos" faria a pessoa tentar à toa.
    if (cobranca.status === 401) return indisponivel;
    return { ok: false, status: 502, erro: 'O provedor de pagamento não abriu a cobrança agora. Tente de novo em alguns minutos.' };
  }

  const { error: erroLink } = await admin
    .from('assinatura_pedidos')
    .update({
      provedor: provedor.nome,
      provedor_ref: cobranca.cobranca.ref,
      link_pagamento: cobranca.cobranca.url,
      link_expira_em: cobranca.cobranca.expiraEm,
    })
    .eq('id', novo.id);
  // A pessoa segue para o pagamento: o aviso do provedor acha a compra pela referência, sem estes campos.
  if (erroLink) await registrarFalha({ origem: 'assinatura/checkout', extra: { etapa: 'link' } }, erroLink);

  return { ok: true, pedido: novo.id, url: cobranca.cobranca.url, pago: false };
}

async function naoDeuParaIniciar(etapa: string, erro: unknown): Promise<RespostaDoPedido> {
  await registrarFalha({ origem: 'assinatura/checkout', extra: { etapa } }, erro);
  return { ok: false, status: 500, erro: 'Não foi possível iniciar a compra agora. Tente de novo em instantes.' };
}

// ---------------------------------------------------------------------------
// Aplicar um pagamento (webhook, volta do checkout e conferência)
// ---------------------------------------------------------------------------
export type ResultadoDoPagamento = {
  resultado: 'aplicado' | 'ignorado' | 'revisar' | 'erro';
  motivo: string | null;
  alvo: 'pedido' | 'fatura' | 'desconhecido';
  pedidoId: string | null;
  faturaId: number | null;
  redeId: string | null;
  contaCriada: boolean;
};

/**
 * O dono fica sabendo na hora. Pagamento que ele já resolveu no painel não reabre o alerta quando o provedor avisa de
 * novo. Devolve se o pagamento ainda espera por ele.
 */
async function avisarConferencia(admin: Admin, ref: string, motivo: string | null): Promise<boolean> {
  const { count, error } = await admin.from('pagamento_eventos').select('id', { count: 'exact', head: true })
    .eq('pagamento_ref', ref).eq('resultado', 'revisar').is('resolvido_em', null);
  // Sem saber se já foi resolvido, avisa: um e-mail a mais é melhor que um pagamento parado sem ninguém ver.
  if (error) await registrarFalha({ origem: 'assinatura/pagamento', extra: { etapa: 'conferencia' } }, error);
  const espera = (count ?? 0) > 0;
  if (error || espera) await alertarDonos(admin, `pagamento:${ref}`, fraseDoPagamentoAConferir(ref, motivo));
  return espera;
}

export async function aplicarPagamento(admin: Admin, pagamento: PagamentoLido, origem: 'webhook' | 'retorno' | 'rotina' | 'painel'): Promise<ResultadoDoPagamento> {
  // Pagamento de teste (credencial ou comprador de teste) em produção não libera nada: fica na
  // trilha para o dono conferir. Em homologação, MERCADOPAGO_ACEITAR_TESTE=1 aceita.
  if (pagamento.teste && !aceitaPagamentoDeTeste()) {
    const { error: erroTrilha } = await admin.from('pagamento_eventos').insert({
      origem,
      provedor: provedorDePagamento()?.nome || 'mercadopago',
      pagamento_ref: pagamento.id,
      referencia: (pagamento.referencia || '').slice(0, 120),
      estado: pagamento.estado,
      estado_provedor: pagamento.estadoProvedor,
      detalhe: `teste:${pagamento.detalhe || ''}`.slice(0, 80),
      valor_centavos: pagamento.valorCentavos,
      moeda: pagamento.moeda || null,
      meio: pagamento.meio,
      alvo: 'desconhecido',
      resultado: 'revisar',
      motivo: 'pagamento_de_teste',
    });
    if (erroTrilha && erroTrilha.code !== '23505') {
      await registrarFalha({ origem: 'assinatura/pagamento', extra: { porta: origem, etapa: 'teste' } }, erroTrilha);
    }
    await avisarConferencia(admin, pagamento.id, 'pagamento_de_teste');
    return { resultado: 'revisar', motivo: 'pagamento_de_teste', alvo: 'desconhecido', pedidoId: null, faturaId: null, redeId: null, contaCriada: false };
  }

  const { data, error } = await admin.rpc('pagamento_aplicar', {
    p_provedor: provedorDePagamento()?.nome || 'mercadopago',
    p_pagamento_ref: pagamento.id,
    p_referencia: pagamento.referencia || '',
    p_estado: pagamento.estado,
    p_estado_provedor: pagamento.estadoProvedor,
    p_detalhe: pagamento.detalhe || '',
    p_valor_centavos: pagamento.valorCentavos,
    p_moeda: pagamento.moeda || '',
    p_quando: pagamento.quando,
    p_meio: pagamento.meio,
    p_origem: origem,
  });
  if (error || !data) {
    await registrarFalha({ origem: 'assinatura/pagamento', extra: { porta: origem, estado: pagamento.estado } }, error || 'pagamento_aplicar sem resposta');
    return { resultado: 'erro', motivo: 'falha_ao_gravar', alvo: 'desconhecido', pedidoId: null, faturaId: null, redeId: null, contaCriada: false };
  }
  const r = data as {
    resultado: 'aplicado' | 'ignorado' | 'revisar';
    motivo: string | null;
    alvo: 'pedido' | 'fatura' | 'desconhecido';
    pedido_id: string | null;
    fatura_id: number | null;
    rede_id: string | null;
    provisionar: boolean;
  };

  const emConferencia = r.resultado === 'revisar' && await avisarConferencia(admin, pagamento.id, r.motivo);
  // Quem já pagou e espera a análise do provedor ou a conferência do dono volta a gravar agora, sem esperar a rotina.
  // O que o dono já conferiu não espera mais: a rotina relê o mesmo pagamento todo dia, e a dívida que sobrou vale.
  const espera = pagamento.estado === 'aprovado' ? emConferencia : pagamento.estado === 'pendente' && EM_ANALISE.includes(pagamento.estadoProvedor);
  if (espera && r.alvo === 'fatura' && r.fatura_id && r.rede_id) await prazoDeQuemPagou(admin, r.fatura_id, r.rede_id);

  let contaCriada = false;
  if (r.provisionar && r.pedido_id) {
    contaCriada = (await criarContaDoPedido(admin, r.pedido_id)).feito;
  }
  if (r.resultado === 'aplicado' && r.alvo === 'fatura' && pagamento.estado === 'aprovado' && r.rede_id) {
    await conferirSeVolta(admin, pagamento.id, r.rede_id);
  }
  // Pagou uma fatura: o aviso de reabertura (se houver) sai agora, sem esperar a rotina.
  if (r.resultado === 'aplicado' && r.rede_id) {
    await despacharAvisos(admin, { redeId: r.rede_id, limite: 5 }).catch((erro) => registrarFalha({ origem: 'assinatura/avisos' }, erro));
  }
  return {
    resultado: r.resultado,
    motivo: r.motivo,
    alvo: r.alvo,
    pedidoId: r.pedido_id,
    faturaId: r.fatura_id,
    redeId: r.rede_id,
    contaCriada,
  };
}

/**
 * A fatura foi paga, mas a assinatura da clínica está encerrada ou suspensa: o pagamento quita a dívida e
 * não devolve o acesso, porque isso é decisão do dono. Ele entra em "a conferir" para alguém falar com ela.
 */
async function conferirSeVolta(admin: Admin, pagamentoRef: string, redeId: string) {
  const { data: rede, error } = await admin.from('redes').select('ativa, cancelada_em').eq('id', redeId).maybeSingle();
  if (!error && (!rede || (!rede.cancelada_em && rede.ativa !== false))) return;
  const motivo = 'assinatura_encerrada';
  const marca = error ? { error } : await admin.from('pagamento_eventos').update({ resultado: 'revisar', motivo })
    .eq('pagamento_ref', pagamentoRef).eq('estado', 'aprovado').eq('resultado', 'aplicado').is('resolvido_em', null);
  if (marca.error) {
    await registrarFalha({ origem: 'assinatura/pagamento', extra: { etapa: 'encerrada' } }, marca.error);
    return;
  }
  await avisarConferencia(admin, pagamentoRef, motivo);
}

/** Só se a fatura ainda conta como dívida: pagamento em dobro também espera conferência e não pede prazo nenhum. */
async function prazoDeQuemPagou(admin: Admin, faturaId: number, redeId: string) {
  try {
    const { data, error } = await admin.from('faturas').select('status').eq('id', faturaId).maybeSingle();
    if (error) throw error;
    if (data && FATURA_EM_DIVIDA.includes(String(data.status))) await darPrazo(admin, [redeId]);
  } catch (erro) {
    // A rotina dá o mesmo prazo na próxima passada.
    await registrarFalha({ origem: 'assinatura/pagamento', extra: { etapa: 'prazo' } }, erro);
  }
}

/** No máximo um registro a cada 10 minutos por processo: a página de retorno pergunta a cada poucos segundos. */
let ultimoSemResposta = 0;
async function registrarSemResposta(porta: string, status: number | undefined, erro: unknown) {
  if (Date.now() - ultimoSemResposta < 10 * 60_000) return;
  ultimoSemResposta = Date.now();
  await registrarFalha({ origem: 'assinatura/conferencia', extra: { porta, status: status ?? null } }, erro);
}

/** Pergunta ao provedor o que existe para uma referência e aplica, do mais antigo ao mais novo. */
export async function conferirReferencia(
  admin: Admin,
  referencia: string,
  origem: 'retorno' | 'rotina',
): Promise<{ consultou: boolean; aplicados: number; pagamentos: PagamentoLido[] }> {
  const semResposta = { consultou: false, aplicados: 0, pagamentos: [] };
  const provedor = provedorDePagamento();
  let busca: Awaited<ReturnType<ProvedorPagamento['buscarPorReferencia']>>;
  try {
    if (!provedor || await provedor.pendencia()) return semResposta;
    busca = await provedor.buscarPorReferencia(referencia);
  } catch (erro) {
    busca = { ok: false, erro: erro instanceof Error ? erro.message : String(erro) };
  }
  if (!busca.ok) {
    await registrarSemResposta(origem, busca.status, busca.erro);
    return semResposta;
  }
  let aplicados = 0;
  for (const pagamento of [...busca.pagamentos].reverse()) {
    const r = await aplicarPagamento(admin, pagamento, origem);
    if (r.resultado === 'aplicado') aplicados += 1;
  }
  return { consultou: true, aplicados, pagamentos: busca.pagamentos };
}

/** Destas faturas (ou de todas), as que têm pagamento aprovado esperando a conferência do dono. */
async function faturasEmConferencia(admin: Admin, ids?: number[]): Promise<Set<number>> {
  if (ids && !ids.length) return new Set();
  const lidas = await lerTudo<{ fatura_id: number | null }>((de, ate) => {
    let consulta = admin.from('pagamento_eventos').select('fatura_id')
      .eq('estado', 'aprovado').eq('resultado', 'revisar').is('resolvido_em', null).not('fatura_id', 'is', null).order('id').range(de, ate);
    if (ids) consulta = consulta.in('fatura_id', ids);
    return consulta;
  });
  return new Set(lidas.map((l) => Number(l.fatura_id)));
}

/** Existe pagamento aprovado para esta referência esperando a conferência do dono? */
async function temPagamentoEmConferencia(admin: Admin, referencia: string): Promise<boolean> {
  const { count, error } = await admin.from('pagamento_eventos').select('id', { count: 'exact', head: true })
    .eq('referencia', referencia).eq('estado', 'aprovado').eq('resultado', 'revisar').is('resolvido_em', null);
  if (error) throw new Error(error.message);
  return (count ?? 0) > 0;
}

/**
 * Destas compras ou faturas, as que têm cartão em análise no provedor. De cada pagamento vale o último
 * estado que ele informou; o que a compra ou a fatura guarda é só a tentativa mais recente, que pode ser outra.
 */
async function referenciasEmAnalise(admin: Admin, referencias: string[]): Promise<Set<string>> {
  const ultimo = new Map<string, { referencia: string; estado: string }>();
  for (const bloco of emBlocos(referencias, 200)) {
    const eventos = await lerTudo<{ pagamento_ref: string; referencia: string; estado_provedor: string }>((de, ate) => admin.from('pagamento_eventos')
      .select('pagamento_ref, referencia, estado_provedor').in('referencia', bloco).order('atualizado_em').order('id').range(de, ate));
    for (const e of eventos) ultimo.set(e.pagamento_ref, { referencia: e.referencia, estado: e.estado_provedor });
  }
  return new Set([...ultimo.values()].filter((u) => EM_ANALISE.includes(u.estado)).map((u) => u.referencia));
}

// ---------------------------------------------------------------------------
// Conta de quem pagou
// ---------------------------------------------------------------------------
type Pedido = {
  id: string;
  status: StatusPedido;
  plano: string;
  plano_nome: string;
  valor_centavos: number;
  clinica_nome: string;
  responsavel_nome: string;
  email: string;
  telefone: string | null;
  rede_id: string | null;
  clinica_id: number | null;
  user_id: string | null;
  provisionamento_tentativas: number;
  email_acesso_em: string | null;
  email_acesso_erro: string | null;
  email_acesso_envios: number;
  email_acesso_tentado_em: string | null;
  pagamento_status: string | null;
  pagamento_detalhe: string | null;
  link_pagamento: string | null;
  link_expira_em: string | null;
  provedor_ref: string | null;
  conciliado_em: string | null;
  criado_em: string;
};

const CAMPOS_DO_PEDIDO =
  'id, status, plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, telefone, rede_id, clinica_id, user_id, ' +
  'provisionamento_tentativas, email_acesso_em, email_acesso_erro, email_acesso_envios, email_acesso_tentado_em, ' +
  'pagamento_status, pagamento_detalhe, link_pagamento, link_expira_em, provedor_ref, conciliado_em, criado_em';

/** Lança se o banco não responder: "não encontrada" para quem pagou seria mentira. */
async function lerPedido(admin: Admin, id: string): Promise<Pedido | null> {
  const { data, error } = await admin.from('assinatura_pedidos').select(CAMPOS_DO_PEDIDO).eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as unknown as Pedido | null) || null;
}

/**
 * Cria a conta de um pedido pago: usuário do Auth, depois rede + clínica +
 * administrador + vínculo + primeira fatura (numa transação no banco) e, por
 * fim, o e-mail com o link para criar a senha.
 */
export async function criarContaDoPedido(admin: Admin, pedidoId: string): Promise<{ feito: boolean; motivo?: string }> {
  const { data: reservado, error: erroReserva } = await admin.rpc('assinatura_pedido_reservar', { p_pedido: pedidoId });
  if (erroReserva) await registrarFalha({ origem: 'assinatura/conta', extra: { motivo: 'reserva' } }, erroReserva);
  if (!reservado) return { feito: false, motivo: 'sem_reserva' };
  const pedido = reservado as unknown as Pedido;

  const falhar = async (motivo: string, erro: unknown) => {
    const { error: erroAnotar } = await admin
      .from('assinatura_pedidos')
      .update({ provisionamento_erro: limparTexto(motivo, 200), atualizado_em: new Date().toISOString() })
      .eq('id', pedidoId);
    if (erroAnotar) await registrarFalha({ origem: 'assinatura/conta', extra: { motivo: 'anotar' } }, erroAnotar);
    await registrarFalha({ origem: 'assinatura/conta', extra: { motivo: limparTexto(motivo, 80) } }, erro);
    await alertarDonos(admin, `compra:${pedidoId}`, fraseDaCompraSemConta(motivo));
    return { feito: false, motivo };
  };

  try {
    // 1. Usuário do Auth. A senha de nascimento é aleatória e ninguém a vê:
    //    o único caminho de entrada é o link enviado para o e-mail.
    let userId: string | null = null;
    let criadoAgora = false;
    const { data: existente, error: erroBusca } = await admin.rpc('assinatura_usuario_por_email', { p_email: pedido.email });
    if (erroBusca) return await falhar('falha_no_login', erroBusca);
    if (existente) {
      const { data: achado, error: erroAchado } = await admin.auth.admin.getUserById(String(existente));
      if (erroAchado) return await falhar('falha_no_login', erroAchado);
      const dono = (achado?.user?.app_metadata as { pedido_assinatura?: string } | undefined)?.pedido_assinatura;
      if (dono !== pedidoId) return await falhar('email_em_uso', 'O e-mail do pedido ganhou uma conta antes do pagamento.');
      userId = String(existente);
    } else {
      const { data: criado, error: erroAuth } = await admin.auth.admin.createUser({
        email: pedido.email,
        password: crypto.randomBytes(24).toString('base64url'),
        email_confirm: true,
        user_metadata: { nome: pedido.responsavel_nome },
        app_metadata: { pedido_assinatura: pedidoId },
      });
      if (erroAuth || !criado?.user) return await falhar('falha_no_login', erroAuth || 'createUser sem usuário');
      userId = criado.user.id;
      criadoAgora = true;
    }

    // 2. Rede, clínica, administrador, vínculo e primeira fatura.
    const { error: erroConta, status } = await admin.rpc('assinatura_provisionar', { p_pedido: pedidoId, p_user: userId });
    if (erroConta) {
      // Só a recusa do próprio banco (código de cinco caracteres) desfaz o login. Quando a resposta se perde no caminho, a
      // clínica pode ter nascido, e sem o login quem pagou não entraria nunca. Se não nasceu, a próxima tentativa segue dele.
      const recusou = status > 0 && /^[0-9A-Z]{5}$/.test(erroConta.code || '');
      if (criadoAgora && userId && recusou) await admin.auth.admin.deleteUser(userId).catch(() => undefined);
      return await falhar(erroConta.code === '23505' ? 'email_em_uso' : 'falha_ao_criar_clinica', erroConta);
    }

    // 3. E-mail de confirmação com o link de acesso. Se não sair, a conta
    //    continua criada e o motivo fica gravado (painel e página de retorno).
    if (await reservarEnvioDeAcesso(admin, pedidoId, MAX_ENVIOS_ACESSO, ESPERA_ENTRE_ENVIOS_MS)) await enviarAcesso(admin, pedidoId, 'primeiro');
    return { feito: true };
  } catch (erro) {
    return falhar('erro_inesperado', erro);
  }
}

/** Gera um link novo de acesso e envia. `primeiro` = e-mail de pagamento confirmado; `reenvio` = só o link. */
async function enviarAcesso(admin: Admin, pedidoId: string, tipo: 'primeiro' | 'reenvio'): Promise<{ ok: boolean; erro?: string }> {
  const pedido = await lerPedido(admin, pedidoId);
  if (!pedido || !pedido.user_id) return { ok: false, erro: 'Conta ainda não criada.' };

  // Só conta como envio o que a Resend recebeu ou recusou por causa deste e-mail: falta de configuração, cota
  // esgotada e serviço fora não gastam as tentativas da pessoa, e a rotina manda na próxima passada.
  const registrar = async (erro: string | null, tentou = true) => {
    const { error } = await admin
      .from('assinatura_pedidos')
      .update({
        email_acesso_em: erro ? pedido.email_acesso_em : new Date().toISOString(),
        email_acesso_erro: erro ? limparTexto(erro, 240) : null,
        email_acesso_envios: pedido.email_acesso_envios + (tentou ? 1 : 0),
        email_acesso_tentado_em: new Date().toISOString(),
        atualizado_em: new Date().toISOString(),
      })
      .eq('id', pedidoId);
    if (error) await registrarFalha({ origem: 'assinatura/acesso', extra: { etapa: 'anotar' } }, error);
    // Quem pagou e nunca recebeu o link não tem como entrar: o dono precisa saber.
    if (erro && !pedido.email_acesso_em) await alertarDonos(admin, `acesso:${pedidoId}`, fraseDoAcessoQueNaoSaiu(limparTexto(erro, 200)));
    return erro ? { ok: false, erro } : { ok: true };
  };

  const origem = origemParaEmail();
  if (!origem) return registrar('NEXT_PUBLIC_APP_URL não configurada: sem endereço para o link de acesso.', false);
  const faltaEmail = pendenciaDoEmail();
  if (faltaEmail) return registrar(`E-mail não configurado (${faltaEmail}).`, false);

  const { data: link, error: erroLink } = await admin.auth.admin.generateLink({ type: 'recovery', email: pedido.email });
  const token = link?.properties?.hashed_token;
  if (erroLink || !token) {
    await registrarFalha({ origem: 'assinatura/acesso' }, erroLink || 'generateLink sem token');
    return registrar('O serviço de login não gerou o link de acesso.', false);
  }
  const linkAcesso = `${origem}/acesso?token=${encodeURIComponent(token)}&pedido=${pedidoId}`;

  let proximoVencimento: string | null = null;
  if (tipo === 'primeiro' && pedido.rede_id) {
    const { data: rede } = await admin.from('redes').select('dia_vencimento, assinatura_inicio').eq('id', pedido.rede_id).maybeSingle();
    if (rede?.assinatura_inicio && rede.dia_vencimento) {
      const [ano, mes] = String(rede.assinatura_inicio).split('-').map(Number);
      const seguinte = new Date(Date.UTC(ano, mes, Math.min(Number(rede.dia_vencimento), 28)));
      proximoVencimento = seguinte.toISOString().slice(0, 10);
    }
  }

  const mensagem: EmailPronto =
    tipo === 'primeiro'
      ? emailAssinaturaAtiva({
          nome: pedido.responsavel_nome,
          clinica: pedido.clinica_nome,
          plano: pedido.plano_nome,
          valorCentavos: pedido.valor_centavos,
          proximoVencimento,
          linkAcesso,
        })
      : emailLinkDeAcesso({ nome: pedido.responsavel_nome, clinica: pedido.clinica_nome, linkAcesso });

  const envio = await enviarEmail({ para: pedido.email, assunto: mensagem.assunto, texto: mensagem.texto, html: mensagem.html, categoria: 'assinatura' });
  return envio.ok ? registrar(null) : registrar(envio.erro, Boolean(envio.recusado || envio.incerto));
}

/**
 * A conta ainda não tem senha escolhida? Decide pelo perfil (precisa_trocar_senha), não pelo
 * último login: quem tocou "Continuar" no link e não terminou a troca de senha continua podendo
 * pedir outro link (a senha de nascimento é aleatória e ninguém a conhece).
 */
async function contaAindaSemSenha(admin: Admin, userId: string): Promise<boolean> {
  const { data, error } = await admin
    .from('profissionais')
    .select('precisa_trocar_senha')
    .eq('user_id', userId)
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data?.precisa_trocar_senha === true;
}

/**
 * Reserva o envio numa única operação: no máximo `maximo` envios e um a cada `esperaMs`.
 * Dois pedidos ao mesmo tempo não mandam dois e-mails (cada um invalidaria o link do outro).
 */
async function reservarEnvioDeAcesso(admin: Admin, pedidoId: string, maximo: number, esperaMs: number): Promise<boolean> {
  const antes = new Date(Date.now() - esperaMs).toISOString();
  let consulta = admin
    .from('assinatura_pedidos')
    .update({ email_acesso_tentado_em: new Date().toISOString() })
    .eq('id', pedidoId)
    .lt('email_acesso_envios', maximo);
  if (esperaMs > 0) consulta = consulta.or(`email_acesso_tentado_em.is.null,email_acesso_tentado_em.lt.${antes}`);
  const { data, error } = await consulta.select('id');
  if (error) throw new Error(error.message);
  return Boolean(data?.length);
}

/** Pedido de novo link, feito na página de retorno ou na tela de acesso (rota pública). */
export async function reenviarAcesso(admin: Admin, pedidoId: string): Promise<{ status: number; corpo: Record<string, unknown> }> {
  const pedido = await lerPedido(admin, pedidoId);
  if (!pedido || pedido.status !== 'provisionado' || !pedido.user_id) {
    return { status: 404, corpo: { error: 'Compra não encontrada ou conta ainda não criada.' } };
  }
  if (!(await contaAindaSemSenha(admin, pedido.user_id))) {
    return {
      status: 409,
      corpo: { error: 'Esta conta já tem senha. Entre com o seu e-mail e a sua senha, ou use "Esqueci a senha" na tela de login.', ja_acessou: true },
    };
  }
  if (!(await reservarEnvioDeAcesso(admin, pedidoId, MAX_ENVIOS_ACESSO, ESPERA_ENTRE_ENVIOS_MS))) {
    const agora = await lerPedido(admin, pedidoId);
    return (agora?.email_acesso_envios ?? 0) >= MAX_ENVIOS_ACESSO
      ? { status: 429, corpo: { error: 'Limite de envios atingido. Fale com o suporte do Ortus.' } }
      : { status: 429, corpo: { error: 'Acabamos de enviar um link. Aguarde dois minutos antes de pedir outro.' } };
  }
  const envio = await enviarAcesso(admin, pedidoId, 'reenvio');
  if (!envio.ok) {
    // O motivo (recusa da Resend, configuração faltando) fica gravado na compra e aparece no painel
    // do dono; a página pública diz que o e-mail não saiu, sem detalhe de configuração.
    return {
      status: 502,
      corpo: { enviado: false, error: 'O e-mail não saiu agora. O Ortus tenta de novo sozinho; se tiver pressa, fale com o suporte.', email: mascararEmail(pedido.email) },
    };
  }
  return { status: 200, corpo: { enviado: true, email: mascararEmail(pedido.email) } };
}

/** Painel SaaS: refaz a criação da conta de uma compra paga que parou no caminho. */
export async function reprocessarPedido(admin: Admin, pedidoId: string): Promise<{ status: number; corpo: Record<string, unknown> }> {
  const pedido = await lerPedido(admin, pedidoId);
  if (!pedido) return { status: 404, corpo: { error: 'Compra não encontrada.' } };
  if (pedido.status === 'provisionado') return { status: 409, corpo: { error: 'A conta desta compra já foi criada.' } };
  if (pedido.status !== 'pago') return { status: 409, corpo: { error: 'Só compra com pagamento confirmado gera conta.' } };
  const { error } = await admin
    .from('assinatura_pedidos')
    .update({ provisionamento_tentativas: 0, provisionando_em: null, atualizado_em: new Date().toISOString() })
    .eq('id', pedidoId)
    .eq('status', 'pago');
  if (error) throw new Error(error.message);
  const r = await criarContaDoPedido(admin, pedidoId);
  const depois = await lerPedido(admin, pedidoId);
  return r.feito
    ? { status: 200, corpo: { feito: true } }
    : { status: 502, corpo: { feito: false, error: depois?.email_acesso_erro || 'A conta não foi criada. Veja o motivo na compra.', motivo: r.motivo ?? null } };
}

/** Painel SaaS: manda de novo o link de criação de senha (respeita o limite de envios; não serve para conta já acessada). */
export async function reenviarAcessoPeloDono(admin: Admin, pedidoId: string): Promise<{ status: number; corpo: Record<string, unknown> }> {
  const pedido = await lerPedido(admin, pedidoId);
  if (!pedido || pedido.status !== 'provisionado' || !pedido.user_id) {
    return { status: 404, corpo: { error: 'Compra não encontrada ou conta ainda não criada.' } };
  }
  if (!(await contaAindaSemSenha(admin, pedido.user_id))) {
    return { status: 409, corpo: { error: 'Esta conta já tem senha. Para trocar, a pessoa usa "Esqueci a senha" na tela de login.' } };
  }
  if (!(await reservarEnvioDeAcesso(admin, pedidoId, MAX_ENVIOS_ACESSO * 2, 0))) {
    return { status: 429, corpo: { error: 'Limite de envios atingido para esta compra.' } };
  }
  const envio = await enviarAcesso(admin, pedidoId, 'reenvio');
  return envio.ok
    ? { status: 200, corpo: { enviado: true, email: mascararEmail(pedido.email) } }
    : { status: 502, corpo: { enviado: false, error: `O e-mail não saiu: ${envio.erro}` } };
}

// ---------------------------------------------------------------------------
// Página de retorno do checkout
// ---------------------------------------------------------------------------
export type SituacaoDoPedido = {
  pedido: string;
  status: StatusPedido;
  plano: string;
  valor_centavos: number;
  clinica: string;
  email: string;
  pagamento_status: string | null;
  pagamento_detalhe: string | null;
  link_pagamento: string | null;
  conta_criada: boolean;
  email_acesso: 'enviado' | 'falhou' | 'pendente';
  /** Pago, mas a conta não pôde ser criada depois de todas as tentativas: o suporte resolve. */
  conta_com_problema: boolean;
  /** Esta compra foi encerrada porque outra compra do mesmo e-mail foi paga. */
  outra_compra_paga: boolean;
  /** O provedor confirmou um pagamento que precisa da conferência do dono: a pessoa não deve pagar de novo. */
  em_conferencia: boolean;
  /** Cartão em análise no provedor: ainda pode ser aprovado, e quem pagar de outro jeito paga duas vezes. */
  em_analise: boolean;
  /** O aviso sobre esta compra já saiu para a equipe do Ortus. */
  equipe_avisada: boolean;
};

/**
 * Estado da compra para quem tem o identificador dela (um UUID, que só a
 * pessoa e o provedor conhecem). Devolve o mínimo: nada de dado da clínica.
 * Enquanto o pagamento não aparece, pergunta ao provedor — assim a conta
 * nasce mesmo que o webhook se perca.
 */
export async function situacaoDoPedido(admin: Admin, pedidoId: string): Promise<SituacaoDoPedido | null> {
  let pedido = await lerPedido(admin, pedidoId);
  if (!pedido) return null;

  // Também confere compra encerrada que tem cobrança aberta no provedor: o Pix ou o link antigo
  // pode ter sido pago depois (quem pagou é atendido; se já há conta, vai para conferência).
  const encerradaComCobranca = (pedido.status === 'cancelado' || pedido.status === 'expirado')
    && Boolean(pedido.provedor_ref) && pedido.pagamento_status !== 'aprovado'
    && Date.now() - new Date(pedido.criado_em).getTime() < 10 * 86_400_000;
  if (pedido.status === 'aguardando_pagamento' || encerradaComCobranca) {
    const ultima = pedido.conciliado_em ? new Date(pedido.conciliado_em).getTime() : 0;
    if (Date.now() - ultima > 15_000) {
      await admin.from('assinatura_pedidos').update({ conciliado_em: new Date().toISOString() }).eq('id', pedidoId);
      await conferirReferencia(admin, referenciaDoPedido(pedidoId), 'retorno');
      pedido = (await lerPedido(admin, pedidoId)) || pedido;
    }
  }
  if (pedido.status === 'pago' && pedido.provisionamento_tentativas < MAX_TENTATIVAS_CONTA) {
    await criarContaDoPedido(admin, pedidoId);
    pedido = (await lerPedido(admin, pedidoId)) || pedido;
  }

  const aberta = ['aguardando_pagamento', 'cancelado', 'expirado'].includes(pedido.status);
  const emConferencia = aberta && await temPagamentoEmConferencia(admin, referenciaDoPedido(pedidoId));
  const emAnalise = aberta && (await referenciasEmAnalise(admin, [referenciaDoPedido(pedidoId)])).size > 0;
  const { data: avisada } = await admin.from('alertas_operacao').select('avisado_em').eq('chave', `compra:${pedidoId}`).maybeSingle();

  const linkValido = !emConferencia && !emAnalise && pedido.status === 'aguardando_pagamento' && pedido.link_pagamento && pedido.link_expira_em
    && new Date(pedido.link_expira_em).getTime() > Date.now();
  let outraCompraPaga = false;
  if (pedido.status === 'cancelado' || pedido.status === 'expirado') {
    const { count, error } = await admin
      .from('assinatura_pedidos')
      .select('id', { count: 'exact', head: true })
      .eq('email', pedido.email)
      .neq('id', pedido.id)
      .in('status', ['pago', 'provisionado']);
    if (error) throw new Error(error.message);
    outraCompraPaga = (count ?? 0) > 0;
  }
  return {
    pedido: pedido.id,
    status: pedido.status,
    plano: pedido.plano_nome,
    valor_centavos: pedido.valor_centavos,
    clinica: pedido.clinica_nome,
    email: mascararEmail(pedido.email),
    pagamento_status: pedido.pagamento_status,
    pagamento_detalhe: pedido.pagamento_detalhe,
    link_pagamento: linkValido ? pedido.link_pagamento : null,
    conta_criada: pedido.status === 'provisionado',
    email_acesso: pedido.email_acesso_em ? 'enviado' : pedido.email_acesso_erro ? 'falhou' : 'pendente',
    conta_com_problema: pedido.status === 'pago' && pedido.provisionamento_tentativas >= MAX_TENTATIVAS_CONTA,
    outra_compra_paga: outraCompraPaga,
    em_conferencia: emConferencia,
    em_analise: emAnalise,
    equipe_avisada: Boolean(avisada?.avisado_em),
  };
}

// ---------------------------------------------------------------------------
// Mensalidade: link de pagamento da fatura
// ---------------------------------------------------------------------------
export async function linkDePagamentoDaFatura(
  admin: Admin,
  faturaId: number,
  redesPermitidas: Set<string>,
  pagador: { email: string; nome?: string | null },
): Promise<{ status: number; corpo: Record<string, unknown> }> {
  const ler = async () => {
    const { data, error } = await admin
      .from('faturas')
      .select('id, rede_id, competencia, valor_centavos, status, link_pagamento, link_expira_em, link_valor_centavos, provedor, provedor_ref')
      .eq('id', faturaId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  };
  let fatura = await ler();
  // Fatura de outra rede responde igual a fatura inexistente.
  if (!fatura || !redesPermitidas.has(String(fatura.rede_id))) return { status: 404, corpo: { error: 'Fatura não encontrada.' } };
  const emDivida = () => FATURA_EM_DIVIDA.includes(String(fatura?.status));
  const fechada = () => ({ status: 409, corpo: { error: fatura?.status === 'paga' ? 'Esta fatura já está paga.' : 'Esta fatura não está em aberto.' } });
  if (!emDivida()) return fechada();
  if (Number(fatura.valor_centavos) <= 0) return { status: 409, corpo: { error: 'Fatura sem valor. Fale com o suporte do Ortus.' } };

  const provedor = provedorDePagamento();
  if (!provedor || await pendenciaDoPagamento()) {
    return { status: 503, corpo: { error: 'O pagamento pela internet está indisponível no momento. Fale com o suporte do Ortus.' } };
  }
  // Já houve cobrança desta fatura: antes de mandar a pessoa pagar, pergunta ao provedor se ela já não pagou.
  if (fatura.provedor_ref) {
    const referencia = referenciaDaFatura(faturaId);
    const r = await conferirReferencia(admin, referencia, 'retorno');
    if (!r.consultou) {
      return { status: 502, corpo: { error: 'Não deu para conferir se esta fatura já foi paga. Espere alguns minutos e tente de novo.' } };
    }
    fatura = await ler();
    if (!fatura) return { status: 404, corpo: { error: 'Fatura não encontrada.' } };
    if (!emDivida()) return fechada();
    if (await temPagamentoEmConferencia(admin, referencia)) {
      return { status: 409, corpo: { error: 'Já recebemos um pagamento desta fatura e ele está em conferência. Não pague de novo: fale com o suporte do Ortus.' } };
    }
    // Cartão em análise ainda pode ser aprovado. Pix gerado e não pago não entra aqui: a pessoa volta ao mesmo link.
    if (r.pagamentos.some((p) => p.estado === 'pendente' && EM_ANALISE.includes(p.estadoProvedor))) {
      return { status: 409, corpo: { error: 'O Mercado Pago está analisando um pagamento desta fatura. Espere o resultado antes de pagar de novo.' } };
    }
  }
  // O link aberto só é reaproveitado se ainda vale e é do mesmo valor: fatura corrigida pelo
  // dono depois do link gera cobrança nova (pagar o link antigo deixaria a fatura em aberto).
  if (fatura.provedor === provedor.nome && fatura.link_pagamento && fatura.link_expira_em
    && Number(fatura.link_valor_centavos) === Number(fatura.valor_centavos)
    && new Date(fatura.link_expira_em).getTime() > Date.now() + 15 * 60_000) {
    return { status: 200, corpo: { url: fatura.link_pagamento } };
  }

  const origem = origemParaEmail();
  const { data: rede } = await admin.from('redes').select('nome').eq('id', fatura.rede_id).maybeSingle();
  const hoje = new Date().toISOString().slice(0, 10);
  const cobranca = await provedor.criarCobranca({
    referencia: referenciaDaFatura(Number(fatura.id)),
    titulo: `Ortus — mensalidade de ${mesDaCompetencia(String(fatura.competencia))}${rede?.nome ? ` (${rede.nome})` : ''}`,
    valorCentavos: Number(fatura.valor_centavos),
    pagador,
    urlRetorno: `${origem}/assinatura?fatura=${fatura.id}`,
    urlAviso: `${origem}/api/pagamentos/webhook`,
    validadeHoras: VALIDADE_DO_LINK_HORAS,
    // Valor entra na chave: se a fatura for corrigida, nasce outra cobrança.
    chaveIdempotencia: `fatura-${fatura.id}-${fatura.valor_centavos}-${hoje}`,
  });
  if (!cobranca.ok) {
    await registrarFalha({ origem: 'assinatura/pagar', extra: { status: cobranca.status ?? null } }, cobranca.erro);
    return { status: 502, corpo: { error: 'O provedor de pagamento não abriu a cobrança agora. Tente de novo em alguns minutos.' } };
  }
  const { error: erroLink } = await admin
    .from('faturas')
    .update({
      provedor: provedor.nome,
      provedor_ref: cobranca.cobranca.ref,
      link_pagamento: cobranca.cobranca.url,
      link_expira_em: cobranca.cobranca.expiraEm,
      link_valor_centavos: Number(fatura.valor_centavos),
    })
    .eq('id', fatura.id);
  // Sem `provedor_ref` a conferência diária não acha este pagamento: sobra o aviso do provedor.
  if (erroLink) await registrarFalha({ origem: 'assinatura/pagar', extra: { etapa: 'link' } }, erroLink);
  return { status: 200, corpo: { url: cobranca.cobranca.url } };
}

/** Volta do checkout da mensalidade: confere na hora, sem esperar o webhook. */
export async function conferirFatura(admin: Admin, faturaId: number, redesPermitidas: Set<string>): Promise<boolean> {
  const { data: fatura, error } = await admin.from('faturas').select('id, rede_id, status, provedor_ref, conciliado_em').eq('id', faturaId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!fatura || !redesPermitidas.has(String(fatura.rede_id)) || !fatura.provedor_ref) return false;
  if (!FATURA_EM_DIVIDA.includes(String(fatura.status))) return false;
  const ultima = fatura.conciliado_em ? new Date(fatura.conciliado_em).getTime() : 0;
  if (Date.now() - ultima < 15_000) return false;
  await admin.from('faturas').update({ conciliado_em: new Date().toISOString() }).eq('id', faturaId);
  const r = await conferirReferencia(admin, referenciaDaFatura(faturaId), 'retorno');
  return r.aplicados > 0;
}

// ---------------------------------------------------------------------------
// Avisos de cobrança (caixa de saída)
// ---------------------------------------------------------------------------
type Aviso = { id: number; rede_id: string; fatura_id: number | null; tipo: TipoDeAviso; tentativas: number; erro: string | null };
type RedeDoAviso = {
  id: string; nome: string; assinatura_status: string | null; divida_desde: string | null; bloqueio_suspenso_ate: string | null; contato_nome: string | null;
};
type FaturaDoAviso = { id: number; competencia: string; vencimento: string; valor_centavos: number; status: string };

const EM_DIVIDA = [...FATURA_EM_DIVIDA];
/** Falta para quem mandar: não é falha do envio, e o e-mail sai assim que o contato for preenchido. O vigia avisa os donos. */
const SEM_DESTINO = 'sem destinatário: a clínica não tem e-mail de contato nem administrador com login na unidade principal';
export const avisoSemDestino = (erro: string | null | undefined) => Boolean(erro?.startsWith('sem destinatário'));

/** O e-mail de um aviso, ou o motivo de ele não fazer mais sentido (a situação de agora é a que vale). */
function mensagemDoAviso(aviso: Aviso, rede: RedeDoAviso | undefined, fatura: FaturaDoAviso | undefined, emConferencia: boolean, origem: string): EmailPronto | { dispensa: string } {
  const motivo = avisoSemSentido(aviso.tipo, fatura?.status, rede && (rede.assinatura_status ?? null));
  if (motivo || !rede) return { dispensa: `dispensado: ${motivo}` };
  if (fatura && (aviso.tipo === 'fatura_gerada' || aviso.tipo === 'fatura_atrasada')) {
    if (emConferencia) return { dispensa: 'dispensado: um pagamento desta fatura está em conferência' };
    const competencia = mesDaCompetencia(fatura.competencia);
    const valorCentavos = Number(fatura.valor_centavos);
    if (aviso.tipo === 'fatura_gerada') {
      return emailFaturaGerada({ nome: rede.contato_nome, rede: rede.nome, competencia, valorCentavos, vencimento: fatura.vencimento, origem });
    }
    const desde = rede.divida_desde || fatura.vencimento;
    const somar = (dia: string, dias: number) => {
      const d = new Date(`${dia}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + dias);
      return d.toISOString().slice(0, 10);
    };
    let bloqueioEm = somar(desde, 8);
    if (rede.bloqueio_suspenso_ate && rede.bloqueio_suspenso_ate >= bloqueioEm) bloqueioEm = somar(rede.bloqueio_suspenso_ate, 1);
    return emailFaturaAtrasada({ rede: rede.nome, competencia, valorCentavos, diasAtraso: Math.max(0, diasEntre(desde, diaBr())), bloqueioEm, origem });
  }
  if (aviso.tipo === 'acesso_bloqueado') {
    return emailAcessoBloqueado({ rede: rede.nome, valorCentavos: fatura ? Number(fatura.valor_centavos) : 0, origem });
  }
  return emailAcessoReaberto({ rede: rede.nome, origem });
}

export type ResultadoDosAvisos = {
  enviados: number;
  falhos: number;
  dispensados: number;
  /** Não couberam no tempo ou na cota, ou esperam o pagamento pela internet voltar. */
  pendentes: number;
  /** Clínica sem ninguém para receber. */
  sem_destino: number;
};

/**
 * Manda o que está na caixa de saída, em lotes. O que não couber no tempo ou
 * na cota da Resend volta para a fila sem gastar tentativa e fica em
 * `pendentes`: a próxima passada continua dali.
 */
export async function despacharAvisos(
  admin: Admin,
  opcoes: { redeId?: string; limite?: number; ate?: number } = {},
): Promise<ResultadoDosAvisos> {
  const saida: ResultadoDosAvisos = { enviados: 0, falhos: 0, dispensados: 0, pendentes: 0, sem_destino: 0 };
  const ler = async (esgotados: boolean, limite: number) => {
    let consulta = admin.from('assinatura_avisos').select('id, rede_id, fatura_id, tipo, tentativas, erro').is('enviado_em', null);
    consulta = esgotados ? consulta.gte('tentativas', MAX_TENTATIVAS_AVISO) : consulta.lt('tentativas', MAX_TENTATIVAS_AVISO);
    if (opcoes.redeId) consulta = consulta.eq('rede_id', opcoes.redeId);
    const { data, error } = await consulta.order('id', { ascending: true }).limit(limite);
    if (error) throw new Error(error.message);
    return (data || []) as Aviso[];
  };
  const naFila = await ler(false, opcoes.limite ?? 500);
  // Os que gastaram as tentativas não saem mais sozinhos, mas se encerram quando perdem o sentido (a fatura foi
  // paga, por exemplo): sem isso o alerta dos donos nunca fecharia.
  const fila = [...naFila, ...await ler(true, 200)];

  // Sem e-mail configurado nada é marcado como enviado: os avisos esperam.
  if (pendenciaDoEmail()) return { ...saida, pendentes: naFila.length };
  // Sem como pagar, a fatura também espera: um "Ver e pagar" que não abre só confunde.
  let semComoPagar = false;
  if (fila.some((a) => a.tipo.startsWith('fatura_'))) {
    try {
      semComoPagar = (await pendenciaDoPagamento()) !== null;
    } catch (erro) {
      semComoPagar = true;
      await registrarFalha({ origem: 'assinatura/avisos', extra: { etapa: 'credencial' } }, erro);
    }
  }
  // A fatura nova que não saiu a tempo e já venceu vai num e-mail só, o de atraso.
  const comAtraso = new Set(naFila.filter((a) => a.tipo === 'fatura_atrasada').map((a) => Number(a.fatura_id)));
  const ate = opcoes.ate ?? Date.now() + 40_000;
  const origem = origemParaEmail();
  const agora = () => new Date().toISOString();

  for (const bloco of emBlocos(fila, EMAILS_POR_LOTE)) {
    if (Date.now() >= ate) { saida.pendentes += bloco.filter((a) => a.tentativas < MAX_TENTATIVAS_AVISO).length; continue; }
    // Reserva antes de enviar: o webhook e a rotina podem chegar ao mesmo aviso juntos. Reserva
    // presa (processo que caiu no meio) vence em 5 minutos.
    const { data: reservados, error: erroReserva } = await admin
      .from('assinatura_avisos')
      .update({ reservado_em: agora() })
      .in('id', bloco.map((a) => a.id))
      .is('enviado_em', null)
      .or(`reservado_em.is.null,reservado_em.lt.${new Date(Date.now() - 5 * 60_000).toISOString()}`)
      .select('id');
    if (erroReserva) throw new Error(erroReserva.message);
    const meus = new Set((reservados || []).map((r) => Number(r.id)));
    const lote = bloco.filter((a) => meus.has(Number(a.id)));
    if (!lote.length) continue;

    const fechar = async (ids: number[], campos: Record<string, unknown>) => {
      if (!ids.length) return;
      const { error: erro } = await admin.from('assinatura_avisos').update({ reservado_em: null, ...campos }).in('id', ids);
      if (erro) await registrarFalha({ origem: 'assinatura/avisos', extra: { etapa: 'fechar' } }, erro);
    };

    try {
      const redeIds = [...new Set(lote.map((a) => String(a.rede_id)))];
      const faturaIds = [...new Set(lote.map((a) => a.fatura_id).filter((id): id is number => id != null))];
      const [redes, faturas, emConferencia, emAnalise] = await Promise.all([
        admin.from('redes').select('id, nome, assinatura_status, divida_desde, bloqueio_suspenso_ate, contato_nome').in('id', redeIds),
        faturaIds.length
          ? admin.from('faturas').select('id, competencia, vencimento, valor_centavos, status').in('id', faturaIds)
          : Promise.resolve({ data: [], error: null }),
        faturasEmConferencia(admin, faturaIds),
        referenciasEmAnalise(admin, faturaIds.map(referenciaDaFatura)),
      ]);
      if (redes.error || faturas.error) throw redes.error || faturas.error;
      const redePorId = new Map(((redes.data || []) as RedeDoAviso[]).map((r) => [String(r.id), r]));
      const faturaPorId = new Map(((faturas.data || []) as FaturaDoAviso[]).map((f) => [Number(f.id), f]));
      const destinos = new Map<string, string[]>();
      for (const grupo of emBlocos(redeIds, 20)) {
        await Promise.all(grupo.map(async (redeId) => {
          const { data: pessoas, error: erro } = await admin.rpc('assinatura_destinatarios', { p_rede: redeId });
          if (erro) throw erro;
          destinos.set(redeId, ((pessoas || []) as { email: string }[]).map((p) => p.email).filter(emailValido).slice(0, 20));
        }));
      }

      const prontos: Array<{ aviso: Aviso; pedido: PedidoEmail }> = [];
      const semSentido = new Map<string, number[]>();
      const semDestino: Aviso[] = [];
      /** Voltam para a fila como estavam. */
      const soltos: number[] = [];
      for (const aviso of lote) {
        const faturaId = Number(aviso.fatura_id);
        const daFatura = aviso.tipo.startsWith('fatura_');
        const rede = redePorId.get(String(aviso.rede_id));
        const mensagem = aviso.tipo === 'fatura_gerada' && comAtraso.has(faturaId) && rede?.assinatura_status === 'em_atraso'
          ? { dispensa: 'dispensado: a fatura venceu antes de o e-mail sair, e vai só o de atraso' }
          : mensagemDoAviso(aviso, rede, faturaPorId.get(faturaId), emConferencia.has(faturaId), origem);
        if ('dispensa' in mensagem) { semSentido.set(mensagem.dispensa, [...(semSentido.get(mensagem.dispensa) || []), aviso.id]); continue; }
        // Cartão em análise: se for recusado, o e-mail sai depois; se for aprovado, nem precisa.
        if (daFatura && emAnalise.has(referenciaDaFatura(faturaId))) { soltos.push(aviso.id); continue; }
        // O dono mudou o vencimento depois do aviso: espera, porque ela pode vencer de novo.
        if (aviso.tipo === 'fatura_atrasada' && rede?.assinatura_status === 'ativa') { soltos.push(aviso.id); continue; }
        if (aviso.tentativas >= MAX_TENTATIVAS_AVISO && !avisoSemDestino(aviso.erro)) { soltos.push(aviso.id); continue; }
        if (daFatura && semComoPagar) { soltos.push(aviso.id); saida.pendentes += 1; continue; }
        const para = destinos.get(String(aviso.rede_id)) || [];
        if (!para.length) { semDestino.push(aviso); continue; }
        prontos.push({ aviso, pedido: { para, assunto: mensagem.assunto, texto: mensagem.texto, html: mensagem.html, categoria: 'cobranca' } });
      }
      for (const [motivo, ids] of semSentido) {
        await fechar(ids, { tentado_em: agora(), enviado_em: agora(), destinatarios: 0, erro: motivo });
        saida.dispensados += ids.length;
      }
      for (const aviso of semDestino) {
        await fechar([aviso.id], { tentado_em: agora(), tentativas: Math.max(aviso.tentativas, 1), erro: SEM_DESTINO });
        saida.sem_destino += 1;
      }

      const envios = await enviarEmails(prontos.map((p) => p.pedido), { ate, semRepetir: true });
      const gerais = new Map<string, number>();
      for (const [i, { aviso, pedido }] of prontos.entries()) {
        const envio = envios[i];
        if (envio.ok) {
          await fechar([aviso.id], { tentado_em: agora(), enviado_em: agora(), destinatarios: pedido.para.length, tentativas: aviso.tentativas + 1, erro: null });
          saida.enviados += 1;
        } else if (envio.adiado) {
          soltos.push(aviso.id);
          saida.pendentes += 1;
        } else {
          // Chave, remetente ou serviço recusado não é culpa deste e-mail: ele aparece no painel com o motivo e
          // continua na fila até o conserto. As tentativas são para o endereço que a Resend não aceita.
          const tentativas = envio.geral ? Math.max(aviso.tentativas, 1) : aviso.tentativas + 1;
          if (envio.geral) gerais.set(envio.erro, envio.status ?? 0);
          await fechar([aviso.id], { tentado_em: agora(), tentativas, erro: limparTexto(envio.erro, 240) });
          saida.falhos += 1;
        }
      }
      for (const [motivo, status] of gerais) await registrarFalha({ origem: 'assinatura/avisos', extra: { etapa: 'envio', status } }, motivo);
      await fechar(soltos, {});
    } catch (erro) {
      await fechar(lote.filter((a) => !a.erro).map((a) => a.id), { tentado_em: agora(), erro: 'falha ao montar ou enviar o aviso' });
      await fechar(lote.filter((a) => a.erro).map((a) => a.id), { tentado_em: agora() });
      await registrarFalha({ origem: 'assinatura/avisos' }, erro);
      saida.falhos += lote.length;
    }
  }
  return saida;
}

// ---------------------------------------------------------------------------
// Rotina diária
// ---------------------------------------------------------------------------
export type ResumoAssinaturas = {
  simulacao: boolean;
  redes_com_cobranca: number;
  mudancas_de_estado: number;
  faturas_geradas: number;
  cobrancas_conferidas: number;
  pagamentos_aplicados: number;
  compras_expiradas: number;
  contas_criadas: number;
  acessos_reenviados: number;
  avisos_enviados: number;
  avisos_falhos: number;
  avisos_pendentes: number;
  /** Clínica sem ninguém para receber: não é falha da rotina, e o vigia avisa os donos. */
  avisos_sem_destino: number;
  /** Redes em atraso que ganharam prazo: o pagamento pela internet está fora, ou o que pagaram está em análise ou em conferência. */
  prazos_estendidos: number;
  /** Consultas ao banco que falharam; o motivo está nas falhas do servidor. */
  leituras_falhas: number;
  /** O provedor parou de responder no meio da conferência. */
  provedor_sem_resposta: boolean;
  /** Ficaram cobranças por conferir. Não é atraso: a passada seguinte começa por elas. */
  conferencia_incompleta: boolean;
  /** false = o banco não devolveu a credencial do provedor, e não se sabe se dá para pagar. */
  credencial_lida: boolean;
  provedor_configurado: boolean;
  resend_configurado: boolean;
  /** Sobrou trabalho: a próxima passada (ou a repetição na VM) continua. */
  interrompido_por_tempo: boolean;
};

/**
 * O prazo se renova a cada passada (só quando falta pouco, para não encher a
 * auditoria) e, quando o motivo acaba, ainda sobram dias para pagar.
 */
async function darPrazo(admin: Admin, redes?: string[]): Promise<number> {
  if (redes && !redes.length) return 0;
  let consulta = admin
    .from('redes')
    .update({ bloqueio_suspenso_ate: diaBr(DIAS_SEM_BLOQUEIO), atualizado_em: new Date().toISOString() })
    .eq('cobranca_automatica', true)
    .is('cancelada_em', null)
    .not('divida_desde', 'is', null)
    .or(`bloqueio_suspenso_ate.is.null,bloqueio_suspenso_ate.lt.${diaBr(DIAS_SEM_BLOQUEIO - 3)}`);
  if (redes) consulta = consulta.in('id', redes);
  const { data, error } = await consulta.select('id');
  if (error) throw new Error(error.message);
  return data?.length ?? 0;
}

/**
 * Redes com fatura em aberto que já pagaram e esperam: o dono conferir (valor diferente, por exemplo) ou o
 * provedor analisar o cartão. Nos dois casos a tela não deixa pagar de novo.
 */
async function redesQueJaPagaram(admin: Admin): Promise<string[]> {
  const redes = new Set<string>();
  for (const bloco of emBlocos([...(await faturasEmConferencia(admin))], 200)) {
    const { data, error } = await admin.from('faturas').select('rede_id').in('id', bloco).in('status', EM_DIVIDA);
    if (error) throw new Error(error.message);
    (data || []).forEach((f) => redes.add(String(f.rede_id)));
  }
  const tentadas = await lerTudo<{ id: number; rede_id: string }>((de, ate) => admin.from('faturas').select('id, rede_id')
    .in('status', EM_DIVIDA).not('pagamento_status', 'is', null).order('id').range(de, ate));
  const emAnalise = await referenciasEmAnalise(admin, tentadas.map((f) => referenciaDaFatura(Number(f.id))));
  tentadas.filter((f) => emAnalise.has(referenciaDaFatura(Number(f.id)))).forEach((f) => redes.add(String(f.rede_id)));
  return [...redes];
}

/**
 * Antes de tudo: se não há como pagar, quem está em atraso ganha prazo. Quem já
 * pagou e espera a análise do provedor ou a conferência do dono também.
 * 1. Passagem dos dias: em dia → em atraso → modo de consulta (e a volta).
 * 2. Fatura do mês, 5 dias antes do vencimento, uma por competência.
 * 3. Conferência com o provedor do que tem cobrança aberta (pega webhook perdido).
 * 4. Compra paga sem conta: tenta de novo. Compra antiga sem pagamento: expira.
 * 5. E-mails de cobrança que estão na caixa de saída.
 *
 * O tempo é dividido: a conferência usa no máximo a metade e o que ela não
 * alcançar vai primeiro na passada seguinte; conta paga e e-mail têm vez em
 * toda passada.
 */
export async function processarAssinaturas(admin: Admin, opcoes: { simular?: boolean; orcamentoMs?: number } = {}): Promise<{ ok: boolean; resumo: ResumoAssinaturas }> {
  const inicio = Date.now();
  const orcamento = opcoes.orcamentoMs ?? 45_000;
  // Não conseguir ler a credencial não é o mesmo que não ter: aí ninguém ganha prazo, e a passada conta como falha.
  let credencialLida = true;
  let provedorPronto = false;
  try {
    provedorPronto = (await pendenciaDoPagamento()) === null;
  } catch (erro) {
    credencialLida = false;
    await registrarFalha({ origem: 'rotina/assinaturas', extra: { etapa: 'credencial' } }, erro);
  }
  const resumo: ResumoAssinaturas = {
    simulacao: Boolean(opcoes.simular),
    redes_com_cobranca: 0,
    mudancas_de_estado: 0,
    faturas_geradas: 0,
    cobrancas_conferidas: 0,
    pagamentos_aplicados: 0,
    compras_expiradas: 0,
    contas_criadas: 0,
    acessos_reenviados: 0,
    avisos_enviados: 0,
    avisos_falhos: 0,
    avisos_pendentes: 0,
    avisos_sem_destino: 0,
    prazos_estendidos: 0,
    leituras_falhas: credencialLida ? 0 : 1,
    provedor_sem_resposta: false,
    conferencia_incompleta: false,
    credencial_lida: credencialLida,
    provedor_configurado: provedorPronto,
    resend_configurado: pendenciaDoEmail() === null,
    interrompido_por_tempo: false,
  };
  /** Ainda cabe na parte do tempo que é desta etapa? */
  const cabe = (parte: number) => Date.now() - inicio < orcamento * parte;
  const temTempo = (parte = 1) => {
    const tem = cabe(parte);
    if (!tem) resumo.interrompido_por_tempo = true;
    return tem;
  };
  /** Uma leitura que falha não segura as outras etapas, mas a passada não conta como boa. */
  const lista = async <T>(etapa: string, { data, error }: { data: T[] | null; error: unknown }): Promise<T[]> => {
    if (error) {
      resumo.leituras_falhas += 1;
      await registrarFalha({ origem: 'rotina/assinaturas', extra: { etapa } }, error);
    }
    return data || [];
  };

  if (opcoes.simular) {
    const redes = await admin.from('redes').select('id', { count: 'exact', head: true }).eq('cobranca_automatica', true);
    const avisos = await admin.from('assinatura_avisos').select('id', { count: 'exact', head: true }).is('enviado_em', null).lt('tentativas', MAX_TENTATIVAS_AVISO);
    if (redes.error || avisos.error) throw new Error((redes.error || avisos.error)?.message);
    resumo.redes_com_cobranca = redes.count ?? 0;
    resumo.avisos_pendentes = avisos.count ?? 0;
    return { ok: credencialLida, resumo };
  }

  // Ninguém é bloqueado por uma conta que não tem como pagar, nem por uma que já pagou.
  resumo.prazos_estendidos = await darPrazo(admin, credencialLida && !provedorPronto ? undefined : await redesQueJaPagaram(admin));

  const { data: recalculo, error: erroRecalculo } = await admin.rpc('assinatura_recalcular_todas', { p_hoje: null });
  if (erroRecalculo) throw new Error(erroRecalculo.message);
  resumo.redes_com_cobranca = Number((recalculo as { redes?: number })?.redes ?? 0);
  resumo.mudancas_de_estado = ((recalculo as { mudancas?: unknown[] })?.mudancas || []).length;

  const { data: geradas, error: erroGerar } = await admin.rpc('assinatura_gerar_competencias', { p_hoje: null, p_rede: null });
  if (erroGerar) throw new Error(erroGerar.message);
  resumo.faturas_geradas = ((geradas as { criadas?: unknown[] })?.criadas || []).length;

  if (provedorPronto) {
    let semRespostaSeguidas = 0;
    const conferir = async (referencia: string) => {
      const r = await conferirReferencia(admin, referencia, 'rotina');
      semRespostaSeguidas = r.consultou ? 0 : semRespostaSeguidas + 1;
      if (r.consultou) resumo.cobrancas_conferidas += 1;
      // Três seguidas sem resposta, ou nenhuma respondida até aqui: a passada não conferiu, e isso não é sucesso.
      resumo.provedor_sem_resposta = semRespostaSeguidas >= SEM_RESPOSTA_SEGUIDAS || resumo.cobrancas_conferidas === 0;
      resumo.pagamentos_aplicados += r.aplicados;
      return r.consultou;
    };
    const podeConferir = (parte: number) => {
      const pode = semRespostaSeguidas < SEM_RESPOSTA_SEGUIDAS && cabe(parte);
      if (!pode) resumo.conferencia_incompleta = true;
      return pode;
    };
    const seisHoras = new Date(Date.now() - 6 * 3_600_000).toISOString();
    const faturas = await lista('faturas', await admin
      .from('faturas')
      .select('id')
      .in('status', EM_DIVIDA)
      .not('provedor_ref', 'is', null)
      .or(`conciliado_em.is.null,conciliado_em.lt.${seisHoras}`)
      .order('conciliado_em', { ascending: true, nullsFirst: true })
      .limit(200));
    for (const fatura of faturas) {
      if (!podeConferir(0.3)) break;
      await admin.from('faturas').update({ conciliado_em: new Date().toISOString() }).eq('id', fatura.id);
      await conferir(referenciaDaFatura(Number(fatura.id)));
    }

    // Compras com cobrança no provedor: as que esperam pagamento e, por 10 dias, as encerradas
    // (o Pix ou o link antigo ainda pode ser pago). Vai das menos conferidas para as mais: uma
    // compra com Pix abandonado não toma a vez das novas.
    const dezDias = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const pedidos = await lista('compras', await admin
      .from('assinatura_pedidos')
      .select('id, status, criado_em, pagamento_status')
      .in('status', ['aguardando_pagamento', 'cancelado', 'expirado'])
      .not('provedor_ref', 'is', null)
      .gte('criado_em', dezDias)
      .or(`conciliado_em.is.null,conciliado_em.lt.${seisHoras}`)
      .order('conciliado_em', { ascending: true, nullsFirst: true })
      .limit(200));
    const limiteDeIdade = Date.now() - PEDIDO_EXPIRA_EM_DIAS * 86_400_000;
    for (const pedido of pedidos) {
      if (!podeConferir(0.5)) break;
      if (pedido.status !== 'aguardando_pagamento' && pedido.pagamento_status === 'aprovado') continue;
      await admin.from('assinatura_pedidos').update({ conciliado_em: new Date().toISOString() }).eq('id', pedido.id);
      const consultou = await conferir(referenciaDoPedido(String(pedido.id)));
      // Só expira o que foi conferido agora e continua sem pagamento em andamento.
      if (pedido.status === 'aguardando_pagamento' && consultou && new Date(String(pedido.criado_em)).getTime() < limiteDeIdade) {
        resumo.compras_expiradas += (await lista('compra vencida', await admin
          .from('assinatura_pedidos')
          .update({ status: 'expirado', atualizado_em: new Date().toISOString() })
          .eq('id', pedido.id)
          .eq('status', 'aguardando_pagamento')
          .or('pagamento_status.is.null,pagamento_status.in.(recusado,cancelado)')
          .select('id'))).length;
      }
    }

    // Compra parada há mais de 10 dias (ex.: Pix gerado e abandonado que o provedor não cancelou)
    // expira de vez. Se ainda for paga, o pagamento é atendido do mesmo jeito (pagamento_aplicar).
    resumo.compras_expiradas += (await lista('compras paradas', await admin
      .from('assinatura_pedidos')
      .update({ status: 'expirado', atualizado_em: new Date().toISOString() })
      .eq('status', 'aguardando_pagamento')
      .lt('criado_em', dezDias)
      .select('id'))).length;

    // O token foi revogado no meio da passada: vale já a regra de quem não tem como cobrar.
    if (resumo.provedor_sem_resposta && (await pendenciaDoPagamento().catch(() => null)) !== null) {
      resumo.provedor_configurado = false;
      resumo.prazos_estendidos += await darPrazo(admin);
    }
  }

  const pagos = await lista('contas a criar', await admin
    .from('assinatura_pedidos')
    .select('id')
    .eq('status', 'pago')
    .lt('provisionamento_tentativas', MAX_TENTATIVAS_CONTA)
    .order('criado_em', { ascending: true })
    .limit(10));
  for (const pedido of pagos) {
    if (!temTempo(0.8)) break;
    if ((await criarContaDoPedido(admin, String(pedido.id))).feito) resumo.contas_criadas += 1;
  }

  const semEmail = await lista('acessos a enviar', await admin
    .from('assinatura_pedidos')
    .select('id')
    .eq('status', 'provisionado')
    .is('email_acesso_em', null)
    .lt('email_acesso_envios', MAX_ENVIOS_ACESSO)
    // A que tentou há mais tempo primeiro: uma que nunca sai não toma a vez das outras.
    .order('email_acesso_tentado_em', { ascending: true, nullsFirst: true })
    .limit(10));
  for (const pedido of semEmail) {
    if (!temTempo(0.8)) break;
    // A conta pode estar nascendo agora, pela página de retorno, que manda o mesmo e-mail.
    if (!(await reservarEnvioDeAcesso(admin, String(pedido.id), MAX_ENVIOS_ACESSO, ESPERA_ENTRE_ENVIOS_MS))) continue;
    if ((await enviarAcesso(admin, String(pedido.id), 'primeiro')).ok) resumo.acessos_reenviados += 1;
  }

  const avisos = await despacharAvisos(admin, { ate: inicio + orcamento });
  resumo.avisos_enviados = avisos.enviados;
  resumo.avisos_falhos = avisos.falhos;
  resumo.avisos_pendentes = avisos.pendentes;
  resumo.avisos_sem_destino = avisos.sem_destino;
  if (avisos.pendentes > 0) temTempo(); // se foi o tempo que acabou, a VM chama de novo

  // Passada pela metade não é sucesso: o vigia mostra o que ficou.
  const parou = provedorPronto && resumo.resend_configurado && resumo.avisos_pendentes > 0;
  return {
    ok: !resumo.interrompido_por_tempo && !resumo.provedor_sem_resposta && resumo.avisos_falhos === 0 && resumo.leituras_falhas === 0 && !parou,
    resumo,
  };
}
