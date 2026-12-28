import { Injectable } from '@nestjs/common';
import { BancoService, json } from '../banco/banco.service';
import type { Pessoa } from '../login/pessoa';

/** O que entrou, do jeito que a tela já contou: quanto da dívida, quanto sobrou da taxa e em que formas. */
export type Recebimento = {
  valor?: unknown;
  liquido?: unknown;
  formas?: unknown;
  taxa_id?: unknown;
  taxa_nome?: unknown;
  taxa_percentual?: unknown;
  quando?: unknown;
};

@Injectable()
export class CobrancasService {
  constructor(private readonly banco: BancoService) {}

  /** Todo ou em parte. Em parte, o que foi pago vira outra linha (`pago_id`) e o débito fica com o que falta. */
  receber(pessoa: Pessoa, debitoId: string, r: Recebimento) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor<{ pago_id: number; restante_id: number | null; restante: number }>(
      `SELECT debito_receber(
                p_debito => $1, p_valor => $2, p_liquido => $3, p_formas => $4,
                p_taxa_id => $5, p_taxa_nome => $6, p_taxa_percentual => $7, p_quando => $8)`,
      [debitoId, r.valor, r.liquido, json(r.formas), r.taxa_id, r.taxa_nome, r.taxa_percentual, r.quando],
    ));
  }

  /** O débito vira a primeira parcela; as outras nascem ligadas a ele. */
  parcelar(pessoa: Pessoa, debitoId: string, parcelas: unknown) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor<{ ids: number[] }>('SELECT debito_parcelar($1, $2)', [debitoId, json(parcelas)]));
  }

  /** Atendeu e não recebeu: a consulta fica concluída, com zero no caixa, e o valor passa para Débitos. */
  async virarDebito(pessoa: Pessoa, consultaId: string) {
    const debito = await this.banco.comoPessoa(pessoa, (db) => db.valor<number>('SELECT consulta_virar_debito($1)', [consultaId]));
    return { debito_id: debito };
  }

  /** Cancela o que ninguém pagou e o que não começou. Volta o que foi desfeito e o que ficou. */
  desfazerAprovacao(pessoa: Pessoa, orcamentoId: string, motivo: unknown) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor<Record<string, number>>('SELECT orcamento_desfazer_aprovacao($1, $2)', [orcamentoId, motivo]));
  }
}
