import { Injectable } from '@nestjs/common';
import { FATURA_EM_DIVIDA, mesDaCompetencia, type SituacaoAssinatura, type StatusFatura, type UsoDoPlano } from '@/lib/assinaturas';
import { BancoService } from '../banco/banco.service';
import type { Chamador } from '../chamador/chamador.service';
import { origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import type { Pessoa } from '../login/pessoa';
import { PROVEDOR } from './mercadopago';
import { PagamentoService } from './pagamento.service';
import { RecebimentoService } from './recebimento.service';
import { aFatura, emConferencia, resposta, type Resposta } from './regras';

type Fatura = {
  id: number;
  rede_id: string;
  rede_nome: string;
  competencia: string;
  valor_centavos: number;
  status: StatusFatura;
  /** Já foi aberta alguma cobrança dela no provedor. */
  tem_cobranca: boolean;
  /** O link aberto, se ainda serve: do mesmo valor, do Access Token em uso e com folga para pagar. */
  link: string | null;
  em_conferencia: boolean;
};

const NAO_ENCONTRADA = resposta(404, { error: 'Fatura não encontrada.' });
const INDISPONIVEL = resposta(503, { error: 'O pagamento pela internet está indisponível no momento. Fale com o suporte do Ortus.' });

/** Paga, cancelada, ou `null` se ainda é dívida. */
function fechada(fatura: Fatura): Resposta | null {
  if (FATURA_EM_DIVIDA.includes(fatura.status)) return null;
  return resposta(409, { error: fatura.status === 'paga' ? 'Esta fatura já está paga.' : 'Esta fatura não está em aberto.' });
}

/** A assinatura vista pela clínica: a situação, a mensalidade e o pagamento dela. */
@Injectable()
export class MensalidadeService {
  constructor(
    private readonly banco: BancoService,
    private readonly pagamento: PagamentoService,
    private readonly recebimento: RecebimentoService,
    private readonly registro: RegistroService,
  ) {}

  /**
   * O estado da assinatura da clínica. Qualquer pessoa dela recebe o estado e
   * se pode gravar; valores, datas e, com `detalhe`, as faturas e o uso do
   * plano, só quem administra a clínica principal.
   */
  situacao(pessoa: Pessoa, clinicaId: number, detalhe: boolean): Promise<SituacaoAssinatura> {
    return this.banco.comoPessoa(pessoa, async (db) => {
      const situacao = (await db.valor<SituacaoAssinatura>('SELECT assinatura_situacao($1, $2)', [clinicaId, detalhe]))!;
      if (detalhe && situacao.admin) situacao.uso = await db.valor<UsoDoPlano>('SELECT assinatura_uso_do_plano($1)', [clinicaId]);
      return situacao;
    });
  }

  /** Limites do plano e quanto está em uso. `null` para quem não administra a clínica principal. */
  uso(pessoa: Pessoa, clinicaId: number): Promise<UsoDoPlano | null> {
    return this.banco.comoPessoa(pessoa, (db) => db.valor<UsoDoPlano>('SELECT assinatura_uso_do_plano($1)', [clinicaId]));
  }

  /**
   * Abre o pagamento de uma mensalidade e devolve o endereço da página do
   * provedor. O valor é o da fatura no banco. Se já existe uma cobrança que
   * serve, devolve a mesma.
   */
  async abrirPagamento(chamador: Chamador, faturaId: number): Promise<Resposta> {
    let fatura = await this.lerComo(chamador, faturaId);
    if (!fatura) return NAO_ENCONTRADA;
    if (!chamador.email) return resposta(409, { error: 'Sua conta não tem e-mail para identificar o pagamento.' });
    const jaFechada = fechada(fatura);
    if (jaFechada) return jaFechada;
    if (fatura.valor_centavos <= 0) return resposta(409, { error: 'Fatura sem valor. Fale com o suporte do Ortus.' });
    if (await this.pagamento.pendencia()) return INDISPONIVEL;

    // Já houve cobrança desta fatura: antes de mandar a pessoa pagar, pergunta ao provedor se ela já não pagou.
    if (fatura.tem_cobranca) {
      const conferencia = await this.recebimento.conferir(aFatura(faturaId), 'retorno');
      if (!conferencia.consultou) {
        return resposta(502, { error: 'Não deu para conferir se esta fatura já foi paga. Espere alguns minutos e tente de novo.' });
      }
      fatura = await this.ler(faturaId);
      if (!fatura) return NAO_ENCONTRADA;
      const pagaAgora = fechada(fatura);
      if (pagaAgora) return pagaAgora;
      if (conferencia.emAnalise) {
        return resposta(409, { error: 'O Mercado Pago está analisando um pagamento desta fatura. Espere o resultado antes de pagar de novo.' });
      }
    }
    if (fatura.em_conferencia) {
      return resposta(409, { error: 'Já recebemos um pagamento desta fatura e ele está em conferência. Não pague de novo: fale com o suporte do Ortus.' });
    }
    if (fatura.link) return resposta(200, { url: fatura.link });

    const origem = origemParaEmail();
    const hoje = new Date().toISOString().slice(0, 10);
    const cobranca = await this.pagamento.criarCobranca({
      referencia: aFatura(faturaId).referencia,
      titulo: `Ortus — mensalidade de ${mesDaCompetencia(fatura.competencia)} (${fatura.rede_nome})`,
      valorCentavos: fatura.valor_centavos,
      pagador: { email: chamador.email, nome: chamador.prof.nome },
      urlRetorno: `${origem}/assinatura?fatura=${faturaId}`,
      urlAviso: `${origem}/api/pagamentos/webhook`,
      // O valor entra na chave: se a fatura for corrigida, nasce outra cobrança.
      chaveIdempotencia: `fatura-${faturaId}-${fatura.valor_centavos}-${hoje}`,
    });
    if (!cobranca.ok) {
      await this.registro.falha({ origem: 'assinatura/pagar', extra: { status: cobranca.status ?? null } }, cobranca.erro);
      return resposta(502, { error: 'O provedor de pagamento não abriu a cobrança agora. Tente de novo em alguns minutos.' });
    }

    // Ninguém recebe um link que o banco não guardou: sem `provedor_ref`, nem a rotina nem o próximo "Pagar" achariam este
    // pagamento. E só guarda se a fatura continua como foi lida: nesse meio-tempo o dono pode ter mudado o valor ou dado
    // baixa, e o link cobraria errado ou em dobro.
    const guardou = await this.banco.executar(
      `UPDATE faturas
          SET provedor = $3, provedor_ref = $4, link_pagamento = $5, link_expira_em = $6, link_token = $7, link_valor_centavos = $2
        WHERE id = $1 AND valor_centavos = $2 AND status IN ('aberta', 'estornada', 'contestada')`,
      [faturaId, fatura.valor_centavos, PROVEDOR, cobranca.ref, cobranca.url, cobranca.expiraEm, cobranca.token],
    );
    if (!guardou) return resposta(409, { error: 'Esta fatura mudou agora há pouco. Confira como ela está antes de pagar.' });
    return resposta(200, { url: cobranca.url });
  }

  /**
   * A pessoa voltou do provedor: confere agora se o pagamento entrou, sem
   * esperar o webhook. No máximo uma consulta a cada 15 segundos por fatura.
   */
  async conferirNaVolta(chamador: Chamador, faturaId: number): Promise<Resposta> {
    if (!(await this.lerComo(chamador, faturaId))) return NAO_ENCONTRADA;
    const vale = await this.banco.executar(
      `UPDATE faturas SET conciliado_em = now()
        WHERE id = $1 AND provedor_ref IS NOT NULL AND status IN ('aberta', 'estornada', 'contestada')
          AND (conciliado_em IS NULL OR conciliado_em < now() - interval '15 seconds')`,
      [faturaId],
    );
    if (!vale) return resposta(200, { mudou: false });
    const { aplicados } = await this.recebimento.conferir(aFatura(faturaId), 'retorno');
    return resposta(200, { mudou: aplicados > 0 });
  }

  /**
   * A fatura, se quem pede administra a clínica principal da rede (ou é o dono
   * da plataforma). Quem diz é a mesma função que o banco usa em toda parte.
   * Fatura de outra rede responde igual a fatura que não existe.
   */
  private async lerComo(chamador: Chamador, faturaId: number): Promise<Fatura | null> {
    const fatura = await this.ler(faturaId);
    if (!fatura) return null;
    const administra = await this.banco.comoPessoa(chamador.pessoa, (db) => db.valor<boolean>('SELECT user_is_rede_admin($1)', [fatura.rede_id]));
    return administra ? fatura : null;
  }

  private async ler(faturaId: number): Promise<Fatura | null> {
    return this.banco.linha<Fatura>(
      `SELECT f.id, f.rede_id, r.nome AS rede_nome, f.competencia, f.valor_centavos, f.status,
              f.provedor_ref IS NOT NULL AS tem_cobranca,
              CASE WHEN f.link_token = $3 AND f.link_valor_centavos = f.valor_centavos AND f.link_expira_em > now() + interval '15 minutes'
                   THEN f.link_pagamento END AS link,
              ${emConferencia('(e.fatura_id = f.id OR e.referencia = $2)')} AS em_conferencia
         FROM faturas f
         JOIN redes r ON r.id = f.rede_id
        WHERE f.id = $1`,
      [faturaId, aFatura(faturaId).referencia, await this.pagamento.resumoDoToken()],
    );
  }
}
