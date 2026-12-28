import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service';
import { RegistroService, type ContextoFalha } from '../comum/registro.service';
import { fraseDoPagamentoAConferir } from '../saude/alertas';
import { AlertasService } from '../saude/alertas.service';
import { AcessoService } from './acesso.service';
import { AvisosService } from './avisos.service';
import { aceitaPagamentoDeTeste, EM_ANALISE, PROVEDOR, type AvisoRecebido, type PagamentoLido } from './mercadopago';
import { PagamentoService } from './pagamento.service';
import { resposta, type Cobrado, type Resposta } from './regras';

const ORIGEM = 'assinatura/pagamento';
/** Enquanto não dá para pagar, ninguém é bloqueado: o prazo fica sempre pelo menos estes dias à frente. */
const DIAS_SEM_BLOQUEIO = 7;
const DEZ_MINUTOS = 10 * 60_000;

/** Por onde o pagamento chegou. Fica na trilha (`pagamento_eventos.origem`). */
type Porta = 'webhook' | 'retorno' | 'rotina';

type RespostaDoBanco = {
  resultado: 'aplicado' | 'ignorado' | 'revisar';
  motivo: string | null;
  alvo: 'pedido' | 'fatura' | 'desconhecido';
  pedido_id: string | null;
  fatura_id: number | null;
  rede_id: string | null;
  provisionar: boolean;
};

export type Conferencia = {
  /** `false` = o provedor não respondeu, ou não está configurado. */
  consultou: boolean;
  aplicados: number;
  /** Há cartão em análise: ainda pode ser aprovado, e quem pagar de outro jeito paga duas vezes. */
  emAnalise: boolean;
};

/**
 * O que o provedor informou vira baixa.
 *
 * Três portas levam ao mesmo lugar (`aplicar`): o webhook assinado, a volta da
 * pessoa do checkout e a conferência da rotina. As três releem o pagamento no
 * provedor; nenhuma acredita no que veio escrito no pedido. A mudança em si
 * acontece no banco (`pagamento_aplicar`), numa transação e com a linha
 * travada: a mesma entrega repetida não quita duas vezes nem cria duas contas.
 */
@Injectable()
export class RecebimentoService {
  /** A página de retorno pergunta a cada poucos segundos, e aviso forjado chega aos montes: um registro a cada 10 minutos basta. */
  private readonly registradoEm = { recusa: 0, semResposta: 0 };

  constructor(
    private readonly banco: BancoService,
    private readonly pagamento: PagamentoService,
    private readonly acesso: AcessoService,
    private readonly avisos: AvisosService,
    private readonly alertas: AlertasService,
    private readonly registro: RegistroService,
  ) {}

  /**
   * O aviso do provedor. A assinatura vem primeiro: sem ela, nada é lido. O
   * corpo só serve para saber qual pagamento mudou; o estado e o valor são
   * relidos na API do provedor.
   *
   * 200 quando o aviso foi tratado (inclusive "nada a fazer") e 5xx quando
   * vale a pena o provedor tentar de novo.
   */
  async receberAviso(aviso: AvisoRecebido): Promise<Resposta> {
    if (!this.pagamento.ligado()) return resposta(503, { error: 'Provedor de pagamento não configurado.' });
    // Formato antigo (IPN: ?topic=…&id=…). O Mercado Pago avisa que a assinatura desse formato não confere com a chave;
    // responder 401 faria o provedor repetir a cada 15 minutos. Não é processado: o aviso do formato novo e a conferência
    // da rotina cobrem o mesmo pagamento.
    if (aviso.busca.has('topic') && !aviso.busca.has('data.id')) return resposta(200, { ok: true, tratado: false });

    // Banco sem devolver o segredo: não dá para dizer que a assinatura está errada. O erro sobe, e o provedor avisa de novo.
    const conferido = await this.pagamento.conferirAviso(aviso);
    if (!conferido.ok) {
      await this.registrarDeVezEmQuando('recusa', { origem: 'api/pagamentos/webhook', extra: { motivo: conferido.motivo } }, 'Aviso de pagamento recusado: assinatura inválida ou ausente.');
      return resposta(401, { error: 'Assinatura inválida.' });
    }
    if (!conferido.pagamentoId) return resposta(200, { ok: true, tratado: false });

    const leitura = await this.pagamento.lerPagamento(conferido.pagamentoId);
    if (!leitura.ok) {
      // Pagamento que o provedor não conhece (ex.: simulação do painel dele): nada a fazer. Se for atraso dele logo depois de
      // criar o pagamento, a conferência pela referência (página de retorno e rotina) acha depois.
      if (leitura.status === 404) return resposta(200, { ok: true, tratado: false });
      await this.registro.falha({ origem: 'api/pagamentos/webhook', extra: { etapa: 'leitura', status: leitura.status ?? null } }, leitura.erro);
      return resposta(503, { error: 'Não foi possível consultar o pagamento agora.' });
    }
    const resultado = await this.aplicar(leitura.pagamento, 'webhook');
    if (resultado === 'erro') return resposta(500, { error: 'Falha ao gravar o pagamento.' });
    return resposta(200, { ok: true, tratado: true, resultado });
  }

  /**
   * Pergunta ao provedor o que existe para uma compra ou fatura e aplica, do
   * mais antigo ao mais novo.
   *
   * Lança se o provedor tem um pagamento e o banco não gravou: tomar isso por
   * "nada foi pago" faria a pessoa pagar de novo. A marca de conferido sai
   * junto, e a próxima pergunta não espera o intervalo.
   */
  async conferir({ tabela, id, referencia }: Cobrado, porta: 'retorno' | 'rotina'): Promise<Conferencia> {
    const semResposta: Conferencia = { consultou: false, aplicados: 0, emAnalise: false };
    let busca: Awaited<ReturnType<PagamentoService['buscarPorReferencia']>>;
    try {
      if (await this.pagamento.pendenciaDaCredencial()) return semResposta;
      busca = await this.pagamento.buscarPorReferencia(referencia);
    } catch (erro) {
      // O banco não devolveu a credencial. Para quem perguntou dá no mesmo: não se sabe se foi pago.
      busca = { ok: false, erro: erro instanceof Error ? erro.message : String(erro) };
    }
    if (!busca.ok) {
      await this.registrarDeVezEmQuando('semResposta', { origem: 'assinatura/conferencia', extra: { porta, status: busca.status ?? null } }, busca.erro);
      return semResposta;
    }
    const resultados: string[] = [];
    for (const pagamento of busca.pagamentos.reverse()) resultados.push(await this.aplicar(pagamento, porta));
    if (resultados.includes('erro')) {
      await this.banco.executar(`UPDATE ${tabela} SET conciliado_em = NULL WHERE id = $1`, [id]).catch(() => undefined);
      throw new Error('O provedor tem um pagamento que o banco não gravou.');
    }
    return { consultou: true, aplicados: resultados.filter((r) => r === 'aplicado').length, emAnalise: busca.pagamentos.some(estaEmAnalise) };
  }

  /** Leva um pagamento relido no provedor à compra ou à fatura dele. `erro` = o banco não gravou, e a falha já está registrada. */
  private async aplicar(pagamento: PagamentoLido, porta: Porta): Promise<RespostaDoBanco['resultado'] | 'erro'> {
    if (pagamento.teste && !aceitaPagamentoDeTeste()) return this.guardarTeste(pagamento, porta);

    let r: RespostaDoBanco;
    try {
      r = (await this.banco.valor<RespostaDoBanco>(
        `SELECT pagamento_aplicar(
                  p_provedor => $1, p_pagamento_ref => $2, p_referencia => $3, p_estado => $4, p_estado_provedor => $5, p_detalhe => $6,
                  p_valor_centavos => $7, p_moeda => $8, p_quando => $9, p_meio => $10, p_origem => $11)`,
        [PROVEDOR, pagamento.id, pagamento.referencia || '', pagamento.estado, pagamento.estadoProvedor, pagamento.detalhe || '',
          pagamento.valorCentavos, pagamento.moeda, pagamento.quando, pagamento.meio, porta],
      ))!;
    } catch (erro) {
      await this.registro.falha({ origem: ORIGEM, extra: { porta, estado: pagamento.estado } }, erro);
      return 'erro';
    }

    const esperaODono = r.resultado === 'revisar' && await this.avisarConferencia(pagamento.id, r.motivo);
    // Quem já pagou e espera a análise do provedor ou a conferência do dono volta a gravar agora, sem esperar a rotina.
    // O que o dono já conferiu não espera mais: a rotina relê o mesmo pagamento todo dia, e a dívida que sobrou vale.
    const espera = pagamento.estado === 'aprovado' ? esperaODono : estaEmAnalise(pagamento);
    if (espera && r.fatura_id && r.alvo === 'fatura') await this.darPrazoAQuemPagou(r.fatura_id);

    if (r.provisionar && r.pedido_id) await this.acesso.criarConta(r.pedido_id);
    if (r.resultado === 'aplicado' && r.rede_id) {
      if (r.alvo === 'fatura' && pagamento.estado === 'aprovado') await this.conferirSeVolta(pagamento.id, r.rede_id);
      // Pagou uma fatura: o aviso de reabertura (se houver) sai agora, sem esperar a rotina.
      await this.avisos.despachar({ redeId: r.rede_id, limite: 5 }).catch((erro) => this.registro.falha({ origem: 'assinatura/avisos' }, erro));
    }
    return r.resultado;
  }

  /**
   * Pagamento de teste (credencial ou comprador de teste) em produção não
   * libera nada: fica na trilha para o dono conferir. Em homologação,
   * MERCADOPAGO_ACEITAR_TESTE=1 aceita.
   */
  private async guardarTeste(pagamento: PagamentoLido, porta: Porta): Promise<'revisar'> {
    const motivo = 'pagamento_de_teste';
    try {
      await this.banco.executar(
        `INSERT INTO pagamento_eventos (origem, provedor, pagamento_ref, referencia, estado, estado_provedor, detalhe,
                                        valor_centavos, moeda, meio, alvo, resultado, motivo)
         VALUES ($1, $2, $3, left($4, 120), $5, $6, left($7, 80), $8, $9, $10, 'desconhecido', 'revisar', $11)
         ON CONFLICT DO NOTHING`,
        [porta, PROVEDOR, pagamento.id, pagamento.referencia || '', pagamento.estado, pagamento.estadoProvedor, `teste:${pagamento.detalhe || ''}`,
          pagamento.valorCentavos, pagamento.moeda || null, pagamento.meio, motivo],
      );
    } catch (erro) {
      await this.registro.falha({ origem: ORIGEM, extra: { porta, etapa: 'teste' } }, erro);
    }
    await this.avisarConferencia(pagamento.id, motivo);
    return 'revisar';
  }

  /**
   * O dono fica sabendo na hora. Pagamento que ele já resolveu no painel não
   * reabre o alerta quando o provedor avisa de novo. Devolve se o pagamento
   * ainda espera por ele.
   */
  private async avisarConferencia(ref: string, motivo: string | null): Promise<boolean> {
    let espera = false;
    let naoSei = false;
    try {
      espera = (await this.banco.valor<boolean>(
        `SELECT EXISTS (SELECT 1 FROM pagamento_eventos WHERE pagamento_ref = $1 AND resultado = 'revisar' AND resolvido_em IS NULL)`, [ref],
      )) === true;
    } catch (erro) {
      // Sem saber se já foi resolvido, avisa: um e-mail a mais é melhor que um pagamento parado sem ninguém ver.
      naoSei = true;
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'conferencia' } }, erro);
    }
    if (espera || naoSei) await this.alertas.alertarDonos(`pagamento:${ref}`, fraseDoPagamentoAConferir(ref, motivo));
    return espera;
  }

  /**
   * A fatura foi paga, mas a assinatura da clínica está encerrada ou suspensa:
   * o pagamento quita a dívida e não devolve o acesso, porque isso é decisão
   * do dono. Ele entra em "a conferir" para alguém falar com ela.
   */
  private async conferirSeVolta(ref: string, redeId: string): Promise<void> {
    const motivo = 'assinatura_encerrada';
    try {
      const encerrada = await this.banco.executar(
        `UPDATE pagamento_eventos e SET resultado = 'revisar', motivo = $3
           FROM redes r
          WHERE r.id = $2 AND (r.cancelada_em IS NOT NULL OR r.ativa IS FALSE)
            AND e.pagamento_ref = $1 AND e.estado = 'aprovado' AND e.resultado = 'aplicado' AND e.resolvido_em IS NULL`,
        [ref, redeId, motivo],
      );
      if (encerrada) await this.avisarConferencia(ref, motivo);
    } catch (erro) {
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'encerrada' } }, erro);
    }
  }

  /** Só se a fatura ainda conta como dívida: pagamento em dobro também espera conferência e não pede prazo nenhum. */
  private async darPrazoAQuemPagou(faturaId: number): Promise<void> {
    try {
      const redeId = await this.banco.valor<string>(
        `SELECT rede_id FROM faturas WHERE id = $1 AND status IN ('aberta', 'estornada', 'contestada')`, [faturaId],
      );
      if (redeId) await this.darPrazo([redeId]);
    } catch (erro) {
      // A rotina dá o mesmo prazo na próxima passada.
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'prazo' } }, erro);
    }
  }

  /**
   * Adia o modo de consulta das redes em atraso (todas, sem `redes`). O prazo
   * se renova a cada passada, só quando falta pouco, para não encher a
   * auditoria; quando o motivo acaba, ainda sobram dias para pagar.
   */
  async darPrazo(redes: string[] | null = null): Promise<number> {
    return this.banco.executar(
      `UPDATE redes SET bloqueio_suspenso_ate = hoje_br() + $1::int, atualizado_em = now()
        WHERE cobranca_automatica AND cancelada_em IS NULL AND divida_desde IS NOT NULL
          AND (bloqueio_suspenso_ate IS NULL OR bloqueio_suspenso_ate < hoje_br() + $1::int - 3)
          AND ($2::uuid[] IS NULL OR id = ANY ($2))`,
      [DIAS_SEM_BLOQUEIO, redes],
    );
  }

  private async registrarDeVezEmQuando(qual: 'recusa' | 'semResposta', contexto: ContextoFalha, erro: unknown): Promise<void> {
    if (Date.now() - this.registradoEm[qual] < DEZ_MINUTOS) return;
    this.registradoEm[qual] = Date.now();
    await this.registro.falha(contexto, erro);
  }
}

const estaEmAnalise = (p: PagamentoLido): boolean => p.estado === 'pendente' && EM_ANALISE.includes(p.estadoProvedor);
