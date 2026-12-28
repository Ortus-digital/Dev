import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { QuemChama, SoDono } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { Quem, type Pessoa } from '../login/pessoa';
import { PainelAssinaturasService, type FaturaDoPainel } from './painel.service';
import { responder } from './regras';

/**
 * As assinaturas, as faturas e os pagamentos no painel do dono da plataforma.
 * Em `/painel`, quem recusa quem não é dono é a função do banco (42501).
 */
@Controller()
export class PainelAssinaturasController {
  constructor(private readonly painel: PainelAssinaturasService) {}

  @Get('painel/assinaturas/resumo')
  resumo(@Quem() pessoa: Pessoa) {
    return this.painel.resumo(pessoa);
  }

  @Get('painel/assinaturas/pendencias')
  pendencias(@Quem() pessoa: Pessoa) {
    return this.painel.pendencias(pessoa);
  }

  @Get('painel/assinaturas/:rede')
  daRede(@Quem() pessoa: Pessoa, @Param('rede', ParseUUIDPipe) rede: string) {
    return this.painel.daRede(pessoa, rede);
  }

  // As quatro ações abaixo devolvem a assinatura como ficou.

  @Post('painel/assinaturas/:rede/cobranca')
  @HttpCode(200)
  ligarCobranca(@Quem() pessoa: Pessoa, @Param('rede', ParseUUIDPipe) rede: string, @Body() corpo: { automatica?: unknown }) {
    if (typeof corpo?.automatica !== 'boolean') throw new Recusa(400, 'Diga se a cobrança automática fica ligada ou desligada.');
    return this.painel.ligarCobranca(pessoa, rede, corpo.automatica);
  }

  /** `ate: null` tira o prazo. */
  @Post('painel/assinaturas/:rede/prazo')
  @HttpCode(200)
  darPrazo(@Quem() pessoa: Pessoa, @Param('rede', ParseUUIDPipe) rede: string, @Body() corpo: { ate?: unknown }) {
    const ate = corpo?.ate;
    if (ate !== null && typeof ate !== 'string') throw new Recusa(400, 'Informe até que dia vai o prazo.');
    return this.painel.darPrazo(pessoa, rede, ate || null);
  }

  @Post('painel/assinaturas/:rede/cancelar')
  @HttpCode(200)
  cancelar(@Quem() pessoa: Pessoa, @Param('rede', ParseUUIDPipe) rede: string, @Body() corpo: { motivo?: string }) {
    return this.painel.cancelar(pessoa, rede, corpo?.motivo ?? '');
  }

  @Post('painel/assinaturas/:rede/reativar')
  @HttpCode(200)
  reativar(@Quem() pessoa: Pessoa, @Param('rede', ParseUUIDPipe) rede: string) {
    return this.painel.reativar(pessoa, rede);
  }

  @Get('painel/faturas')
  faturas(@Quem() pessoa: Pessoa, @Query('rede', ParseUUIDPipe) rede: string) {
    return this.painel.faturas(pessoa, rede);
  }

  @Post('painel/faturas')
  @HttpCode(200)
  salvarFatura(@Quem() pessoa: Pessoa, @Body() corpo: FaturaDoPainel) {
    // Para o banco, valor que não veio é zero: a fatura que já existe deixaria de ser cobrada.
    if (!Number.isInteger(corpo?.valor_centavos)) throw new Recusa(400, 'Informe o valor da fatura.');
    return this.painel.salvarFatura(pessoa, corpo);
  }

  @Post('painel/faturas/:id/situacao')
  @HttpCode(200)
  mudarSituacaoDaFatura(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number, @Body() corpo: Pick<FaturaDoPainel, 'status' | 'pago_em' | 'metodo'>) {
    return this.painel.mudarSituacaoDaFatura(pessoa, id, corpo ?? {});
  }

  @Post('painel/pagamentos/:evento/conferido')
  @HttpCode(200)
  resolverPagamento(@Quem() pessoa: Pessoa, @Param('evento', ParseIntPipe) evento: number, @Body() corpo: { resolucao?: string }) {
    return this.painel.resolverPagamento(pessoa, evento, corpo?.resolucao ?? '');
  }

  @Post('painel/avisos/:id/tentar')
  @HttpCode(200)
  tentarAviso(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number) {
    return this.painel.tentarAviso(pessoa, id);
  }

  /**
   * As ações que precisam do servidor (login, e-mail e provedor de pagamento):
   *
   *   { acao: 'reprocessar_pedido', pedido }  refaz a criação da conta de compra paga
   *   { acao: 'reenviar_acesso', pedido }     manda de novo o link de criação de senha
   *   { acao: 'conferir_pedido', pedido }     pergunta ao provedor e aplica o que houver
   *   { acao: 'conferir_fatura', fatura }     idem, para uma mensalidade
   *   { acao: 'mandar_avisos', rede }         manda já os e-mails de cobrança desta clínica que estão na fila
   */
  @SoDono()
  @Post('super-admin/assinaturas')
  async agir(@QuemChama() dono: Chamador, @Body() corpo: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    return responder(res, await this.painel.agir(dono, corpo ?? {}));
  }
}
