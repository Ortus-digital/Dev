import { Injectable } from '@nestjs/common';
import { BancoService, json } from '../banco/banco.service';
import type { Chamador } from '../chamador/chamador.service';
import { RegistroService } from '../comum/registro.service';
import type { Pessoa } from '../login/pessoa';
import { AcessoService } from './acesso.service';
import { AvisosService } from './avisos.service';
import { RecebimentoService } from './recebimento.service';
import { aCompra, aFatura, lerNumero, resposta, UUID, type Cobrado, type Resposta } from './regras';

/** O que faltar ou estiver errado quem recusa é a função do banco. */
export type FaturaDoPainel = {
  rede?: string;
  /** Primeiro dia do mês: AAAA-MM-01. */
  competencia?: string;
  vencimento?: string;
  valor_centavos?: number;
  status?: string;
  observacao?: string | null;
  pago_em?: string | null;
  metodo?: string | null;
};

const PROVEDOR_CALADO = resposta(502, { error: 'O provedor de pagamento não respondeu (ou não está configurado).' });

/**
 * As assinaturas no painel do dono da plataforma.
 *
 * Quase tudo é função do banco (`saas_*`): ela confere se quem pede é o dono e
 * deixa na auditoria quem fez. Por isso vão com a identidade da pessoa.
 */
@Injectable()
export class PainelAssinaturasService {
  constructor(
    private readonly banco: BancoService,
    private readonly recebimento: RecebimentoService,
    private readonly acesso: AcessoService,
    private readonly avisos: AvisosService,
    private readonly registro: RegistroService,
  ) {}

  private como(pessoa: Pessoa, sql: string, valores: unknown[] = []): Promise<unknown> {
    return this.banco.comoPessoa(pessoa, (db) => db.valor(sql, valores));
  }

  resumo(pessoa: Pessoa) {
    return this.como(pessoa, 'SELECT saas_assinaturas_resumo()');
  }

  /** Compras pela página, pagamentos a conferir e e-mails que não saíram. */
  pendencias(pessoa: Pessoa) {
    return this.como(pessoa, 'SELECT saas_assinaturas_pendencias()');
  }

  daRede(pessoa: Pessoa, rede: string) {
    return this.como(pessoa, 'SELECT saas_rede_assinatura($1)', [rede]);
  }

  ligarCobranca(pessoa: Pessoa, rede: string, automatica: boolean) {
    return this.como(pessoa, 'SELECT saas_assinatura_cobranca($1, $2)', [rede, automatica]);
  }

  /** Até este dia a rede em atraso não entra em modo de consulta. `null` tira o prazo. */
  darPrazo(pessoa: Pessoa, rede: string, ate: string | null) {
    return this.como(pessoa, 'SELECT saas_assinatura_prazo($1, $2)', [rede, ate]);
  }

  cancelar(pessoa: Pessoa, rede: string, motivo: string) {
    return this.como(pessoa, 'SELECT saas_assinatura_cancelar($1, $2)', [rede, motivo]);
  }

  reativar(pessoa: Pessoa, rede: string) {
    return this.como(pessoa, 'SELECT saas_assinatura_reativar($1)', [rede]);
  }

  faturas(pessoa: Pessoa, rede: string) {
    return this.como(pessoa, 'SELECT saas_rede_faturas($1)', [rede]);
  }

  /** Lança a fatura do mês, ou corrige a que já existe. */
  salvarFatura(pessoa: Pessoa, f: FaturaDoPainel) {
    return this.como(
      pessoa,
      `SELECT saas_fatura_salvar(
                p_rede => $1, p_competencia => $2, p_vencimento => $3, p_valor_centavos => $4,
                p_status => $5, p_observacao => $6, p_pago_em => $7, p_metodo => $8)`,
      [f.rede, f.competencia, f.vencimento, f.valor_centavos, f.status ?? 'aberta', f.observacao ?? null, f.pago_em ?? null, f.metodo ?? null],
    );
  }

  mudarSituacaoDaFatura(pessoa: Pessoa, fatura: number, { status, pago_em, metodo }: Pick<FaturaDoPainel, 'status' | 'pago_em' | 'metodo'>) {
    return this.como(
      pessoa, 'SELECT saas_fatura_status(p_id => $1, p_status => $2, p_pago_em => $3, p_metodo => $4)', [fatura, status, pago_em ?? null, metodo ?? null],
    );
  }

  /** Dá por conferido um pagamento que pedia revisão, com o que foi feito. */
  resolverPagamento(pessoa: Pessoa, evento: number, resolucao: string) {
    return this.como(pessoa, 'SELECT saas_pagamento_resolver($1, $2)', [evento, resolucao]);
  }

  /** O aviso que parou volta para a fila com todas as tentativas. */
  tentarAviso(pessoa: Pessoa, aviso: number) {
    return this.como(pessoa, 'SELECT saas_aviso_tentar($1)', [aviso]);
  }

  /** As ações que falam com o provedor de pagamento ou mandam e-mail. Cada uma fica na auditoria. */
  async agir(dono: Chamador, corpo: { acao?: unknown; pedido?: unknown; fatura?: unknown; rede?: unknown }): Promise<Resposta> {
    const { acao } = corpo;
    const uuid = (valor: unknown) => (typeof valor === 'string' && UUID.test(valor) ? valor.toLowerCase() : null);
    switch (acao) {
      case 'reprocessar_pedido':
      case 'reenviar_acesso':
      case 'conferir_pedido': {
        const pedido = uuid(corpo.pedido);
        if (!pedido) return resposta(404, { error: 'Compra não encontrada.' });
        if (acao === 'conferir_pedido') return this.conferir(dono, acao, aCompra(pedido));
        const r = acao === 'reprocessar_pedido' ? await this.acesso.reprocessar(pedido) : await this.acesso.reenviar(pedido, { peloDono: true });
        await this.auditar(dono, acao, pedido, { status: r.status });
        return r;
      }
      case 'conferir_fatura': {
        const fatura = lerNumero(corpo.fatura);
        if (!fatura || !(await this.banco.valor<number>('SELECT id FROM faturas WHERE id = $1', [fatura]))) {
          return resposta(404, { error: 'Fatura não encontrada.' });
        }
        return this.conferir(dono, acao, aFatura(fatura));
      }
      case 'mandar_avisos': {
        const rede = uuid(corpo.rede);
        if (!rede) return resposta(404, { error: 'Clínica não encontrada.' });
        const r = await this.avisos.despachar({ redeId: rede });
        await this.auditar(dono, acao, rede, r);
        return resposta(200, { ok: true, ...r });
      }
      default:
        return resposta(400, { error: 'Ação desconhecida.' });
    }
  }

  private async conferir(dono: Chamador, acao: string, cobrado: Cobrado): Promise<Resposta> {
    const { consultou, aplicados } = await this.recebimento.conferir(cobrado, 'rotina');
    await this.auditar(dono, acao, String(cobrado.id), { consultou, aplicados });
    return consultou ? resposta(200, { ok: true, aplicados }) : PROVEDOR_CALADO;
  }

  private async auditar(dono: Chamador, acao: string, id: string, detalhes: Record<string, unknown>): Promise<void> {
    await this.banco.executar(
      `INSERT INTO audit_log (user_id, profissional_nome, acao, entidade, entidade_id, detalhes)
       VALUES ($1, $2, 'editou', 'assinatura', $3, $4)`,
      [dono.userId, dono.prof.nome || 'Painel SaaS', id, json({ origem: 'painel_saas', acao, ...detalhes })],
    ).catch((erro) => this.registro.falha({ origem: 'painel/assinaturas', extra: { etapa: 'auditoria', acao } }, erro));
  }
}
