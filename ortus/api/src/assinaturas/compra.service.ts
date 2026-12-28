import { Injectable } from '@nestjs/common';
import type { PlanoPublico, StatusPedido } from '@/lib/assinaturas';
import { BancoService } from '../banco/banco.service';
import { LimitesService } from '../comum/limites.service';
import { origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { emailValido } from '../email/email';
import { AcessoService } from './acesso.service';
import { PROVEDOR } from './mercadopago';
import { PagamentoService } from './pagamento.service';
import { RecebimentoService } from './recebimento.service';
import { aCompra, emAnalise, emConferencia, mascararEmail, MAX_TENTATIVAS_CONTA, resposta, type Resposta } from './regras';

const INDISPONIVEL = resposta(503, { error: 'A assinatura pela internet está indisponível no momento. Fale com o suporte do Ortus.' });

/** O que a página pública manda. Nada aqui é confiável. */
export type EntradaDaCompra = Partial<Record<'plano' | 'clinica' | 'responsavel' | 'email' | 'telefone' | 'aceite', unknown>>;

/** O que a página de retorno mostra. O mínimo: nada de dado da clínica além do que a própria pessoa digitou. */
export type SituacaoDaCompra = {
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

type CompraLida = Pick<SituacaoDaCompra, 'status' | 'valor_centavos' | 'pagamento_status' | 'pagamento_detalhe' | 'link_pagamento'
  | 'outra_compra_paga' | 'em_conferencia' | 'em_analise' | 'equipe_avisada'> & {
  plano_nome: string;
  clinica_nome: string;
  email: string;
  provisionamento_tentativas: number;
  email_acesso_em: string | null;
  email_acesso_erro: string | null;
};

const texto = (valor: unknown, limite: number) => (typeof valor === 'string' ? valor.replace(/\s+/g, ' ').trim().slice(0, limite) : '');
const recusar = (campo: string, error: string, status = 400) => resposta(status, { error, campo });

/** A compra do plano pela página pública: a vitrine, o pedido e a página de retorno. */
@Injectable()
export class CompraService {
  constructor(
    private readonly banco: BancoService,
    private readonly pagamento: PagamentoService,
    private readonly recebimento: RecebimentoService,
    private readonly acesso: AcessoService,
    private readonly limites: LimitesService,
    private readonly registro: RegistroService,
  ) {}

  /**
   * Os planos à venda. `disponivel: false` quando falta configurar algo (o
   * pagamento ou o e-mail): a página deixa de oferecer "Assinar" e mostra o
   * contato, sem dizer o que falta. Lança se não deu para ler: aí a página
   * oferece "Tentar de novo".
   */
  async vitrine(): Promise<{ disponivel: boolean; planos: PlanoPublico[] }> {
    const planos = await this.banco.linhas<PlanoPublico>(
      `SELECT codigo, nome, descricao, valor_centavos, recursos, destaque
         FROM planos_saas
        WHERE ativo AND publico AND valor_centavos > 0
        ORDER BY ordem`,
    );
    return {
      disponivel: planos.length > 0 && (await this.pagamento.pendenciaDaVenda()) === null,
      planos: planos.map((p) => ({ ...p, recursos: Array.isArray(p.recursos) ? p.recursos.map(String).slice(0, 12) : [] })),
    };
  }

  /** Abre uma compra e devolve o endereço da página do provedor, onde a pessoa escolhe Pix ou cartão. */
  async abrir(entrada: EntradaDaCompra, origemHash: string): Promise<Resposta> {
    if (await this.pagamento.pendenciaDaVenda()) return INDISPONIVEL;

    const clinica = texto(entrada.clinica, 120);
    const responsavel = texto(entrada.responsavel, 120);
    const email = texto(entrada.email, 254).toLowerCase();
    const telefone = texto(entrada.telefone, 40).replace(/\D/g, '');
    if (clinica.length < 2) return recusar('clinica', 'Informe o nome da clínica.');
    if (responsavel.length < 2) return recusar('responsavel', 'Informe o nome de quem vai administrar a conta.');
    if (!emailValido(email)) return recusar('email', 'Informe um e-mail válido.');
    if (telefone && (telefone.length < 10 || telefone.length > 13)) return recusar('telefone', 'Informe o telefone com DDD.');
    if (entrada.aceite !== true) return recusar('aceite', 'É preciso aceitar os Termos de Uso e a Política de Privacidade.');

    let compra: { id: string; plano_nome: string; valor_centavos: number };
    try {
      const gravada = await this.gravar({ clinica, responsavel, email, telefone, plano: texto(entrada.plano, 40).toLowerCase() }, origemHash);
      if ('status' in gravada) return gravada;
      compra = gravada;
    } catch (erro) {
      // Sem conseguir conferir a conta ou a compra anterior, não vende: cobraria quem já pagou.
      return this.naoAbriu('gravar', erro);
    }

    const origem = origemParaEmail();
    const cobranca = await this.pagamento.criarCobranca({
      referencia: aCompra(compra.id).referencia,
      titulo: `Ortus — plano ${compra.plano_nome} (mensalidade)`,
      valorCentavos: compra.valor_centavos,
      pagador: { email, nome: responsavel },
      urlRetorno: `${origem}/checkout/retorno?pedido=${compra.id}`,
      urlAviso: `${origem}/api/pagamentos/webhook`,
      chaveIdempotencia: `pedido-${compra.id}`,
    });
    if (!cobranca.ok) {
      await this.registro.falha({ origem: 'assinatura/checkout', extra: { etapa: 'cobranca', status: cobranca.status ?? null } }, cobranca.erro);
      // Nenhum pagamento pode existir para uma cobrança que não nasceu: a compra some.
      await this.banco.executar(`DELETE FROM assinatura_pedidos WHERE id = $1 AND status = 'aguardando_pagamento'`, [compra.id])
        .catch((erro) => this.registro.falha({ origem: 'assinatura/checkout', extra: { etapa: 'limpar' } }, erro));
      // Credencial recusada não se resolve esperando: "tente em alguns minutos" faria a pessoa tentar à toa.
      return cobranca.status === 401
        ? INDISPONIVEL
        : resposta(502, { error: 'O provedor de pagamento não abriu a cobrança agora. Tente de novo em alguns minutos.' });
    }

    try {
      await this.banco.executar(
        'UPDATE assinatura_pedidos SET provedor = $2, provedor_ref = $3, link_pagamento = $4, link_expira_em = $5, link_token = $6 WHERE id = $1',
        [compra.id, PROVEDOR, cobranca.ref, cobranca.url, cobranca.expiraEm, cobranca.token],
      );
    } catch (erro) {
      // Ninguém recebe um link que o banco não guardou: se o aviso do provedor se perdesse, a rotina não acharia o pagamento.
      return this.naoAbriu('link', erro);
    }
    return resposta(200, { pedido: compra.id, url: cobranca.url, pago: false });
  }

  private async naoAbriu(etapa: string, erro: unknown): Promise<Resposta> {
    await this.registro.falha({ origem: 'assinatura/checkout', extra: { etapa } }, erro);
    return resposta(500, { error: 'Não foi possível iniciar a compra agora. Tente de novo em instantes.' });
  }

  /** Confere quem pode comprar e grava o pedido, ou devolve a recusa. */
  private async gravar(
    dados: { clinica: string; responsavel: string; email: string; telefone: string; plano: string }, origemHash: string,
  ): Promise<Resposta | { id: string; plano_nome: string; valor_centavos: number }> {
    // O preço sai do catálogo. O que o navegador mandou de valor, se mandou, não é lido.
    const plano = await this.banco.linha<{ codigo: string; nome: string; valor_centavos: number }>(
      'SELECT codigo, nome, valor_centavos FROM planos_saas WHERE codigo = $1 AND ativo AND publico AND valor_centavos > 0', [dados.plano],
    );
    if (!plano) return recusar('plano', 'Plano indisponível. Escolha um dos planos da página.');

    // Limites antes de qualquer consulta por e-mail: 8 tentativas por hora por endereço (contando também as recusadas por
    // e-mail já cadastrado, para a página não servir de consulta de quem tem conta) e um teto geral, que avisa o dono.
    if (!(await this.limites.consumir(`compra:ip:${origemHash}`, 8, 3600))) {
      return resposta(429, { error: 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente de novo.' });
    }
    if (!(await this.limites.consumir('compra:geral', 300, 3600))) {
      await this.registro.falha({ origem: 'assinatura/checkout', extra: { etapa: 'teto_geral' } }, 'Teto geral de compras por hora atingido.');
      return resposta(429, { error: 'Muitas compras sendo abertas agora. Tente de novo em alguns minutos.' });
    }

    let anterior = await this.comprasDe(dados.email);
    // Quem diz como está a análise é o provedor, agora: o cartão pode já ter sido recusado, e o aviso ter se perdido. Sem
    // resposta dele, vale o que o banco sabe.
    let aindaEmAnalise = false;
    for (const id of anterior.em_analise) {
      const conferencia = await this.recebimento.conferir(aCompra(id), 'retorno');
      aindaEmAnalise ||= conferencia.emAnalise || !conferencia.consultou;
    }
    if (anterior.em_analise.length) anterior = await this.comprasDe(dados.email);
    if (anterior.tem_conta) {
      return recusar('email', 'Este e-mail já tem cadastro no Ortus. Entre com a sua conta ou use outro e-mail para a nova clínica.', 409);
    }
    // Compra já paga para este e-mail (a conta está sendo criada): não nasce outra cobrança. O identificador dela nunca
    // volta para quem só informou o e-mail.
    if (anterior.ja_pagou) {
      return recusar('email', 'Este e-mail já tem uma assinatura paga. O link de acesso vai para ele: confira a caixa de entrada.', 409);
    }

    // Cartão em análise ainda pode ser aprovado, e valor em conferência já saiu da conta da pessoa: outra compra agora
    // cobraria duas vezes.
    if (aindaEmAnalise) {
      return recusar('email', 'O Mercado Pago está analisando um pagamento feito com este e-mail. Espere a resposta, que chega por e-mail, antes de pagar de novo.', 409);
    }
    if (anterior.em_conferencia) {
      return recusar('email', 'Já recebemos um pagamento feito com este e-mail e ele está em conferência. Não pague de novo: fale com o suporte do Ortus.', 409);
    }

    // Cada envio do formulário é uma compra nova. Uma compra anterior ainda sem pagamento não é reaproveitada, alterada nem
    // cancelada daqui: saber o e-mail de alguém não dá acesso à compra dele. Quando uma for paga, o banco encerra as
    // outras (pagamento_aplicar).
    return (await this.banco.linha<{ id: string; plano_nome: string; valor_centavos: number }>(
      `INSERT INTO assinatura_pedidos (plano, plano_nome, valor_centavos, clinica_nome, responsavel_nome, email, telefone, aceite_termos_em, origem_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now(), $8)
       RETURNING id, plano_nome, valor_centavos`,
      [plano.codigo, plano.nome, plano.valor_centavos, dados.clinica, dados.responsavel, dados.email, dados.telefone || null, origemHash],
    ))!;
  }

  /** O que já existe para um e-mail: a conta e as compras de antes. */
  private async comprasDe(email: string): Promise<{ tem_conta: boolean; ja_pagou: boolean; em_analise: string[]; em_conferencia: boolean }> {
    const referencia = `'pedido_' || replace(p.id::text, '-', '')`;
    return (await this.banco.linha(
      `SELECT EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = $1) AS tem_conta,
              EXISTS (SELECT 1 FROM assinatura_pedidos WHERE email = $1 AND status IN ('pago', 'provisionado')) AS ja_pagou,
              ARRAY(SELECT p.id FROM assinatura_pedidos p WHERE p.email = $1 AND ${emAnalise(referencia)}) AS em_analise,
              EXISTS (SELECT 1 FROM assinatura_pedidos p WHERE p.email = $1 AND ${emConferencia(`e.referencia = ${referencia}`)}) AS em_conferencia`,
      [email],
    ))!;
  }

  /**
   * Em que pé está a compra, para quem tem o identificador dela (só a pessoa
   * e o provedor conhecem). Enquanto o pagamento não aparece, pergunta ao
   * provedor, e se já foi aprovado cria a conta: ela nasce mesmo que o
   * webhook se perca. `null` = não existe. Lança se o provedor tem um
   * pagamento que o banco não gravou: a página tenta de novo sozinha.
   */
  async situacao(compraId: string): Promise<SituacaoDaCompra | null> {
    if (await this.reservarConferencia(compraId)) await this.recebimento.conferir(aCompra(compraId), 'retorno');
    let c = await this.ler(compraId);
    if (c?.status === 'pago' && c.provisionamento_tentativas < MAX_TENTATIVAS_CONTA) {
      await this.acesso.criarConta(compraId);
      c = await this.ler(compraId);
    }
    if (!c) return null;

    const encerrada = c.status === 'cancelado' || c.status === 'expirado';
    const semPagamento = encerrada || c.status === 'aguardando_pagamento';
    const em_conferencia = semPagamento && c.em_conferencia;
    const em_analise = semPagamento && c.em_analise;
    return {
      pedido: compraId,
      status: c.status,
      plano: c.plano_nome,
      valor_centavos: c.valor_centavos,
      clinica: c.clinica_nome,
      email: mascararEmail(c.email),
      pagamento_status: c.pagamento_status,
      pagamento_detalhe: c.pagamento_detalhe,
      link_pagamento: c.status === 'aguardando_pagamento' && !em_conferencia && !em_analise ? c.link_pagamento : null,
      conta_criada: c.status === 'provisionado',
      email_acesso: c.email_acesso_em ? 'enviado' : c.email_acesso_erro ? 'falhou' : 'pendente',
      conta_com_problema: c.status === 'pago' && c.provisionamento_tentativas >= MAX_TENTATIVAS_CONTA,
      outra_compra_paga: encerrada && c.outra_compra_paga,
      em_conferencia,
      em_analise,
      equipe_avisada: c.equipe_avisada,
    };
  }

  /**
   * Vale perguntar ao provedor agora? No máximo uma vez a cada 15 segundos por
   * compra. Vale também para a encerrada que tem cobrança aberta: o Pix ou o
   * link antigo pode ter sido pago depois (quem pagou é atendido; se já há
   * conta, vai para conferência).
   */
  private async reservarConferencia(compraId: string): Promise<boolean> {
    return (await this.banco.executar(
      `UPDATE assinatura_pedidos SET conciliado_em = now()
        WHERE id = $1
          AND (conciliado_em IS NULL OR conciliado_em < now() - interval '15 seconds')
          AND (status = 'aguardando_pagamento'
               OR (status IN ('cancelado', 'expirado') AND provedor_ref IS NOT NULL
                   AND pagamento_status IS DISTINCT FROM 'aprovado' AND criado_em > now() - interval '10 days'))`,
      [compraId],
    )) > 0;
  }

  private async ler(compraId: string): Promise<CompraLida | null> {
    return this.banco.linha<CompraLida>(
      `SELECT p.status, p.plano_nome, p.valor_centavos, p.clinica_nome, p.email, p.pagamento_status, p.pagamento_detalhe,
              p.provisionamento_tentativas, p.email_acesso_em, p.email_acesso_erro,
              CASE WHEN p.link_token = $3 AND p.link_expira_em > now() THEN p.link_pagamento END AS link_pagamento,
              ${emConferencia('e.referencia = $2')} AS em_conferencia,
              ${emAnalise('$2')} AS em_analise,
              EXISTS (SELECT 1 FROM alertas_operacao a WHERE a.chave = 'compra:' || p.id AND a.avisado_em IS NOT NULL) AS equipe_avisada,
              EXISTS (SELECT 1 FROM assinatura_pedidos o
                       WHERE o.email = p.email AND o.id <> p.id AND o.status IN ('pago', 'provisionado')) AS outra_compra_paga
         FROM assinatura_pedidos p
        WHERE p.id = $1`,
      [compraId, aCompra(compraId).referencia, await this.pagamento.resumoDoToken()],
    );
  }
}
