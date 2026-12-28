import { Injectable } from '@nestjs/common';
import type { TipoDeAviso } from '@/lib/assinaturas';
import { limparTexto } from '@/lib/registro';
import { BancoService } from '../banco/banco.service';
import { origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { EMAILS_POR_LOTE, emailValido, enviarEmails, pendenciaDoEmail, type PedidoEmail } from '../email/email';
import { decidirAviso, MAX_TENTATIVAS_AVISO, SEM_DESTINO, type Aviso } from './avisos';
import { PagamentoService } from './pagamento.service';
import { emAnalise, emConferencia } from './regras';

const ORIGEM = 'assinatura/avisos';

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
 * Os avisos na fila de uma clínica, ou de todas. Os que gastaram as tentativas
 * não saem mais sozinhos, mas entram no fim: eles se encerram quando perdem o
 * sentido (a fatura foi paga, por exemplo), e sem isso o alerta dos donos
 * nunca fecharia.
 */
const SQL_DA_FILA = `
  (SELECT id, tipo, false AS esgotado
     FROM assinatura_avisos
    WHERE enviado_em IS NULL AND tentativas < $1 AND ($2::uuid IS NULL OR rede_id = $2)
    ORDER BY id LIMIT $3)
   UNION ALL
  (SELECT id, tipo, true AS esgotado
     FROM assinatura_avisos
    WHERE enviado_em IS NULL AND tentativas >= $1 AND ($2::uuid IS NULL OR rede_id = $2)
    ORDER BY id LIMIT 200)
    ORDER BY esgotado, id`;

/**
 * Reserva os avisos e já traz a situação de agora. A reserva vem antes do
 * envio porque o webhook e a rotina podem chegar ao mesmo aviso juntos. A que
 * ficou presa (o processo caiu no meio) vence em 5 minutos.
 */
const SQL_DA_RESERVA = `
  WITH meus AS (
    UPDATE assinatura_avisos SET reservado_em = now()
     WHERE id = ANY ($1) AND enviado_em IS NULL
       AND (reservado_em IS NULL OR reservado_em < now() - interval '5 minutes')
    RETURNING id, rede_id, fatura_id, tipo, tentativas, erro
  )
  SELECT a.id, a.tipo, a.tentativas, a.erro,
         r.nome AS rede, r.contato_nome, r.assinatura_status,
         ARRAY(SELECT d.email FROM assinatura_destinatarios(r.id) d) AS para,
         f.status AS fatura_status, f.competencia, f.vencimento, f.valor_centavos,
         hoje_br() - coalesce(r.divida_desde, f.vencimento) AS dias_de_atraso,
         -- O primeiro dia em modo de consulta: a mesma conta de assinatura_situacao.
         greatest(coalesce(r.divida_desde, f.vencimento) + assinatura_tolerancia_dias() + 1, r.bloqueio_suspenso_ate + 1) AS bloqueio_em,
         ${emConferencia('e.fatura_id = a.fatura_id')} AS em_conferencia,
         ${emAnalise(`'fatura_' || a.fatura_id`)} AS em_analise,
         EXISTS (SELECT 1 FROM assinatura_avisos o
                  WHERE o.fatura_id = a.fatura_id AND o.tipo = 'fatura_atrasada'
                    AND o.enviado_em IS NULL AND o.tentativas < $2) AS tem_o_de_atraso
    FROM meus a
    JOIN redes r ON r.id = a.rede_id
    LEFT JOIN faturas f ON f.id = a.fatura_id
   ORDER BY a.id`;

/**
 * Os e-mails de cobrança. O banco põe o aviso na fila na hora em que o motivo
 * acontece (`assinatura_recalcular`, `assinatura_gerar_competencias`); aqui
 * ele sai, ou se encerra.
 */
@Injectable()
export class AvisosService {
  constructor(
    private readonly banco: BancoService,
    private readonly pagamento: PagamentoService,
    private readonly registro: RegistroService,
  ) {}

  /**
   * Manda o que está na fila, em lotes. O que não couber no tempo (`ate`, em
   * ms) ou na cota da Resend volta sem gastar tentativa e fica em `pendentes`:
   * a próxima passada continua dali.
   */
  async despachar({ redeId = null, limite = 500, ate = Date.now() + 40_000 }: { redeId?: string | null; limite?: number; ate?: number } = {}): Promise<ResultadoDosAvisos> {
    const saida: ResultadoDosAvisos = { enviados: 0, falhos: 0, dispensados: 0, pendentes: 0, sem_destino: 0 };
    const fila = await this.banco.linhas<{ id: number; tipo: TipoDeAviso; esgotado: boolean }>(SQL_DA_FILA, [MAX_TENTATIVAS_AVISO, redeId, limite]);
    const contar = (avisos: typeof fila) => avisos.filter((a) => !a.esgotado).length;
    // Sem e-mail configurado nada é marcado como enviado: os avisos esperam.
    if (pendenciaDoEmail()) return { ...saida, pendentes: contar(fila) };

    const semComoPagar = fila.some((a) => a.tipo.startsWith('fatura_')) && await this.semComoPagar();
    for (let i = 0; i < fila.length; i += EMAILS_POR_LOTE) {
      const bloco = fila.slice(i, i + EMAILS_POR_LOTE);
      if (Date.now() >= ate) saida.pendentes += contar(bloco);
      else await this.mandarLote(bloco.map((a) => a.id), { semComoPagar, ate, saida });
    }
    return saida;
  }

  private async semComoPagar(): Promise<boolean> {
    try {
      return (await this.pagamento.pendencia()) !== null;
    } catch (erro) {
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'credencial' } }, erro);
      return true;
    }
  }

  private async mandarLote(ids: number[], { semComoPagar, ate, saida }: { semComoPagar: boolean; ate: number; saida: ResultadoDosAvisos }): Promise<void> {
    const lote = await this.banco.linhas<Aviso>(SQL_DA_RESERVA, [ids, MAX_TENTATIVAS_AVISO]);
    try {
      const origem = origemParaEmail();
      const prontos: Array<{ id: number; pedido: PedidoEmail & { para: string[] } }> = [];
      const dispensados = new Map<string, number[]>();
      const semDestino: number[] = [];
      /** Voltam para a fila como estavam. */
      const soltos: number[] = [];
      for (const aviso of lote) {
        const para = aviso.para.filter(emailValido).slice(0, 20);
        const decisao = decidirAviso({ ...aviso, para }, { origem, semComoPagar });
        if (decisao.fazer === 'mandar') prontos.push({ id: aviso.id, pedido: { para, ...decisao.email, categoria: 'cobranca' } });
        else if (decisao.fazer === 'dispensar') dispensados.set(decisao.motivo, [...(dispensados.get(decisao.motivo) ?? []), aviso.id]);
        else if (decisao.fazer === 'sem_destino') semDestino.push(aviso.id);
        else {
          soltos.push(aviso.id);
          if (decisao.pendente) saida.pendentes += 1;
        }
      }

      for (const [motivo, quais] of dispensados) {
        await this.fechar(quais, 'tentado_em = now(), enviado_em = now(), destinatarios = 0, erro = $2', [`dispensado: ${motivo}`]);
        saida.dispensados += quais.length;
      }
      await this.fechar(semDestino, 'tentado_em = now(), tentativas = greatest(tentativas, 1), erro = $2', [SEM_DESTINO]);
      saida.sem_destino += semDestino.length;

      const envios = await enviarEmails(prontos.map((p) => p.pedido), { ate, semRepetir: true });
      const gerais = new Map<string, number>();
      for (const [i, { id, pedido }] of prontos.entries()) {
        const envio = envios[i];
        if (envio.ok) {
          await this.fechar([id], 'tentado_em = now(), enviado_em = now(), destinatarios = $2, tentativas = tentativas + 1, erro = NULL', [pedido.para.length]);
          saida.enviados += 1;
        } else if (envio.adiado) {
          soltos.push(id);
          saida.pendentes += 1;
        } else {
          // Chave, remetente ou serviço recusado não é culpa deste e-mail: ele aparece no painel com o motivo e
          // continua na fila até o conserto. As tentativas são para o endereço que a Resend não aceita.
          if (envio.geral) gerais.set(envio.erro, envio.status ?? 0);
          await this.fechar([id], `tentado_em = now(), tentativas = ${envio.geral ? 'greatest(tentativas, 1)' : 'tentativas + 1'}, erro = $2`, [limparTexto(envio.erro, 240)]);
          saida.falhos += 1;
        }
      }
      for (const [motivo, status] of gerais) await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'envio', status } }, motivo);
      await this.fechar(soltos);
    } catch (erro) {
      await this.fechar(lote.map((a) => a.id), `tentado_em = now(), erro = coalesce(erro, 'falha ao montar ou enviar o aviso')`);
      await this.registro.falha({ origem: ORIGEM }, erro);
      saida.falhos += lote.length;
    }
  }

  /**
   * Solta a reserva, com o desfecho. `mudar` é um pedaço de SQL fixo, com os
   * valores a partir de `$2`. Não lança: o e-mail já pode ter saído, e quem
   * não for marcado tenta de novo sem que a Resend mande em dobro.
   */
  private async fechar(ids: number[], mudar = '', valores: unknown[] = []): Promise<void> {
    if (!ids.length) return;
    await this.banco
      .executar(`UPDATE assinatura_avisos SET reservado_em = NULL${mudar && `, ${mudar}`} WHERE id = ANY ($1) AND enviado_em IS NULL`, [ids, ...valores])
      .catch((erro) => this.registro.falha({ origem: ORIGEM, extra: { etapa: 'fechar' } }, erro));
  }
}
