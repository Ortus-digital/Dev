import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service';
import { RegistroService } from '../comum/registro.service';
import { pendenciaDoEmail } from '../email/email';
import { AcessoService } from './acesso.service';
import { MAX_TENTATIVAS_AVISO } from './avisos';
import { AvisosService } from './avisos.service';
import { PagamentoService } from './pagamento.service';
import { RecebimentoService } from './recebimento.service';
import { aCompra, aFatura, emAnalise, emConferencia, MAX_TENTATIVAS_CONTA, type Cobrado } from './regras';

const ORIGEM = 'rotina/assinaturas';
/** A passada para perto disto e avisa que sobrou trabalho: o agendador chama de novo (deploy/chamar-rotina.sh). */
const ORCAMENTO_MS = 45_000;
/** Tantas perguntas seguidas sem resposta: o provedor está fora, e insistir só gasta o tempo da passada. */
const SEM_RESPOSTA_SEGUIDAS = 3;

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
  /** `false` = o banco não devolveu a credencial do provedor, e não se sabe se dá para pagar. */
  credencial_lida: boolean;
  provedor_configurado: boolean;
  resend_configurado: boolean;
  /** Sobrou trabalho: a próxima passada (ou a repetição na VM) continua. */
  interrompido_por_tempo: boolean;
};

/** Uma passada: o resumo que ela vai preenchendo e o relógio dela. */
type Passada = { resumo: ResumoAssinaturas; inicio: number };

/** Ainda cabe na parte do tempo que é desta etapa? */
const cabe = ({ inicio }: Passada, parte: number) => Date.now() - inicio < ORCAMENTO_MS * parte;

/** A rotina das assinaturas. Pode rodar várias vezes no dia: nada duplica. */
@Injectable()
export class RotinaAssinaturasService {
  constructor(
    private readonly banco: BancoService,
    private readonly pagamento: PagamentoService,
    private readonly recebimento: RecebimentoService,
    private readonly acesso: AcessoService,
    private readonly avisos: AvisosService,
    private readonly registro: RegistroService,
  ) {}

  /** Só conta o que existe, sem mudar nada. */
  async simular(): Promise<{ ok: boolean; resumo: ResumoAssinaturas }> {
    const { resumo } = await this.comecar(true);
    Object.assign(resumo, await this.banco.linha(
      `SELECT (SELECT count(*) FROM redes WHERE cobranca_automatica) AS redes_com_cobranca,
              (SELECT count(*) FROM assinatura_avisos WHERE enviado_em IS NULL AND tentativas < $1) AS avisos_pendentes`,
      [MAX_TENTATIVAS_AVISO],
    ));
    return { ok: resumo.credencial_lida, resumo };
  }

  /**
   * Antes de tudo: se não há como pagar, quem está em atraso ganha prazo. Quem
   * já pagou e espera a análise do provedor ou a conferência do dono também.
   * 1. Passagem dos dias: em dia → em atraso → modo de consulta (e a volta).
   * 2. Fatura do mês, 5 dias antes do vencimento, uma por competência.
   * 3. Conferência com o provedor do que tem cobrança aberta (pega webhook perdido).
   * 4. Compra paga sem conta: tenta de novo. Compra antiga sem pagamento: expira.
   * 5. E-mails de cobrança que estão na fila.
   *
   * O tempo é dividido: a conferência usa no máximo a metade, e o que ela não
   * alcançar vai primeiro na passada seguinte; conta paga e e-mail têm vez em
   * toda passada.
   */
  async processar(): Promise<{ ok: boolean; resumo: ResumoAssinaturas }> {
    const passada = await this.comecar(false);
    const { resumo, inicio } = passada;

    // Ninguém é bloqueado por uma conta que não tem como pagar, nem por uma que já pagou. Não conseguir ler a credencial não é
    // o mesmo que não ter: aí ninguém ganha prazo por isso, e a passada conta como falha.
    const semComoPagar = resumo.credencial_lida && !resumo.provedor_configurado;
    resumo.prazos_estendidos = await this.recebimento.darPrazo(semComoPagar ? null : await this.redesQueJaPagaram());

    // `null` = o dia de hoje em Brasília.
    const recalculo = await this.banco.valor<{ redes: number; mudancas: unknown[] }>('SELECT assinatura_recalcular_todas(NULL)');
    resumo.redes_com_cobranca = recalculo?.redes ?? 0;
    resumo.mudancas_de_estado = recalculo?.mudancas.length ?? 0;
    const geradas = await this.banco.valor<{ criadas: unknown[] }>('SELECT assinatura_gerar_competencias(NULL, NULL)');
    resumo.faturas_geradas = geradas?.criadas.length ?? 0;

    if (resumo.provedor_configurado) await this.conferirCobrancas(passada);
    await this.criarContasPagas(passada);
    await this.mandarAcessos(passada);

    const avisos = await this.avisos.despachar({ ate: inicio + ORCAMENTO_MS });
    resumo.avisos_enviados = avisos.enviados;
    resumo.avisos_falhos = avisos.falhos;
    resumo.avisos_pendentes = avisos.pendentes;
    resumo.avisos_sem_destino = avisos.sem_destino;
    if (avisos.pendentes > 0) this.temTempo(passada); // se foi o tempo que acabou, a VM chama de novo

    // Passada pela metade não é sucesso: o vigia mostra o que ficou.
    const parou = resumo.provedor_configurado && resumo.resend_configurado && resumo.avisos_pendentes > 0;
    return {
      ok: !resumo.interrompido_por_tempo && !resumo.provedor_sem_resposta && resumo.avisos_falhos === 0 && resumo.leituras_falhas === 0 && !parou,
      resumo,
    };
  }

  private async comecar(simulacao: boolean): Promise<Passada> {
    const inicio = Date.now();
    let credencialLida = true;
    let provedorPronto = false;
    try {
      provedorPronto = (await this.pagamento.pendencia()) === null;
    } catch (erro) {
      credencialLida = false;
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'credencial' } }, erro);
    }
    return {
      inicio,
      resumo: {
        simulacao,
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
      },
    };
  }

  private temTempo(passada: Passada, parte = 1): boolean {
    const tem = cabe(passada, parte);
    if (!tem) passada.resumo.interrompido_por_tempo = true;
    return tem;
  }

  /** Uma etapa que falha no banco não segura as outras, mas a passada não conta como boa. */
  private async tentar<T>({ resumo }: Passada, etapa: string, fn: () => Promise<T>, senao: T): Promise<T> {
    try {
      return await fn();
    } catch (erro) {
      resumo.leituras_falhas += 1;
      await this.registro.falha({ origem: ORIGEM, extra: { etapa } }, erro);
      return senao;
    }
  }

  /**
   * Redes com fatura em aberto que já pagaram e esperam: o dono conferir
   * (valor diferente, por exemplo) ou o provedor analisar o cartão. Nos dois
   * casos a tela não deixa pagar de novo.
   */
  private async redesQueJaPagaram(): Promise<string[]> {
    const redes = await this.banco.linhas<{ rede_id: string }>(
      `SELECT DISTINCT f.rede_id
         FROM faturas f
        WHERE f.status IN ('aberta', 'estornada', 'contestada')
          AND (${emConferencia('e.fatura_id = f.id')}
               OR (f.pagamento_status IS NOT NULL AND ${emAnalise(`'fatura_' || f.id`)}))`,
    );
    return redes.map((r) => r.rede_id);
  }

  /** Pergunta ao provedor pelo que tem cobrança aberta, das que estão há mais tempo sem conferir para as mais recentes. */
  private async conferirCobrancas(passada: Passada): Promise<void> {
    const { resumo } = passada;
    let semRespostaSeguidas = 0;
    const conferir = async (cobrado: Cobrado) => {
      // A marca vem antes da pergunta: a cobrança que ficou sem resposta não toma a vez das outras na próxima passada.
      const r = await this.tentar(passada, 'conferir', async () => {
        await this.banco.executar(`UPDATE ${cobrado.tabela} SET conciliado_em = now() WHERE id = $1`, [cobrado.id]);
        return this.recebimento.conferir(cobrado, 'rotina');
      }, null);
      if (!r) return false;
      semRespostaSeguidas = r.consultou ? 0 : semRespostaSeguidas + 1;
      if (r.consultou) resumo.cobrancas_conferidas += 1;
      // Três seguidas sem resposta, ou nenhuma respondida até aqui: a passada não conferiu, e isso não é sucesso.
      resumo.provedor_sem_resposta = semRespostaSeguidas >= SEM_RESPOSTA_SEGUIDAS || resumo.cobrancas_conferidas === 0;
      resumo.pagamentos_aplicados += r.aplicados;
      return r.consultou;
    };
    const podeConferir = (parte: number) => {
      const pode = semRespostaSeguidas < SEM_RESPOSTA_SEGUIDAS && cabe(passada, parte);
      if (!pode) resumo.conferencia_incompleta = true;
      return pode;
    };

    const faturas = await this.tentar(passada, 'faturas', () => this.banco.linhas<{ id: number }>(
      `SELECT id FROM faturas
        WHERE status IN ('aberta', 'estornada', 'contestada') AND provedor_ref IS NOT NULL
          AND (conciliado_em IS NULL OR conciliado_em < now() - interval '6 hours')
        ORDER BY conciliado_em NULLS FIRST
        LIMIT 200`,
    ), []);
    for (const { id } of faturas) {
      if (!podeConferir(0.3)) break;
      await conferir(aFatura(id));
    }

    // Compras com cobrança no provedor: as que esperam pagamento e, por 10 dias, as encerradas (o Pix ou o link antigo ainda
    // pode ser pago). Vai das menos conferidas para as mais: uma compra com Pix abandonado não toma a vez das novas.
    const compras = await this.tentar(passada, 'compras', () => this.banco.linhas<{ id: string; vencida: boolean }>(
      `SELECT id, status = 'aguardando_pagamento' AND criado_em < now() - interval '4 days' AS vencida
         FROM assinatura_pedidos
        WHERE provedor_ref IS NOT NULL AND criado_em >= now() - interval '10 days'
          AND (status = 'aguardando_pagamento' OR (status IN ('cancelado', 'expirado') AND pagamento_status IS DISTINCT FROM 'aprovado'))
          AND (conciliado_em IS NULL OR conciliado_em < now() - interval '6 hours')
        ORDER BY conciliado_em NULLS FIRST
        LIMIT 200`,
    ), []);
    for (const { id, vencida } of compras) {
      if (!podeConferir(0.5)) break;
      const consultou = await conferir(aCompra(id));
      // Só expira o que foi conferido agora e continua sem pagamento em andamento.
      if (consultou && vencida) {
        resumo.compras_expiradas += await this.tentar(passada, 'compra vencida', () => this.banco.executar(
          `UPDATE assinatura_pedidos SET status = 'expirado', atualizado_em = now()
            WHERE id = $1 AND status = 'aguardando_pagamento' AND (pagamento_status IS NULL OR pagamento_status IN ('recusado', 'cancelado'))`, [id],
        ), 0);
      }
    }

    // Compra parada há mais de 10 dias (ex.: Pix gerado e abandonado que o provedor não cancelou) expira de vez. Se ainda for
    // paga, o pagamento é atendido do mesmo jeito (pagamento_aplicar).
    resumo.compras_expiradas += await this.tentar(passada, 'compras paradas', () => this.banco.executar(
      `UPDATE assinatura_pedidos SET status = 'expirado', atualizado_em = now()
        WHERE status = 'aguardando_pagamento' AND criado_em < now() - interval '10 days'`,
    ), 0);

    // O token foi revogado no meio da passada: vale já a regra de quem não tem como cobrar.
    if (resumo.provedor_sem_resposta && (await this.pagamento.pendencia().catch(() => null)) !== null) {
      resumo.provedor_configurado = false;
      resumo.prazos_estendidos += await this.recebimento.darPrazo();
    }
  }

  private async criarContasPagas(passada: Passada): Promise<void> {
    const pagas = await this.tentar(passada, 'contas a criar', () => this.banco.linhas<{ id: string }>(
      `SELECT id FROM assinatura_pedidos
        WHERE status = 'pago' AND provisionamento_tentativas < $1
        ORDER BY criado_em
        LIMIT 10`,
      [MAX_TENTATIVAS_CONTA],
    ), []);
    for (const { id } of pagas) {
      if (!this.temTempo(passada, 0.8)) break;
      if ((await this.acesso.criarConta(id)).feito) passada.resumo.contas_criadas += 1;
    }
  }

  private async mandarAcessos(passada: Passada): Promise<void> {
    const semLink = await this.tentar(passada, 'acessos a enviar', () => this.acesso.esperandoAcesso(), []);
    for (const { id } of semLink) {
      if (!this.temTempo(passada, 0.8)) break;
      // Sem a reserva, a conta está nascendo agora pela página de retorno, que manda o mesmo e-mail.
      const mandou = await this.tentar(passada, 'acesso', async () => (await this.acesso.reservarEnvio(id)) && (await this.acesso.enviar(id, 'primeiro')).ok, false);
      if (mandou) passada.resumo.acessos_reenviados += 1;
    }
  }
}
