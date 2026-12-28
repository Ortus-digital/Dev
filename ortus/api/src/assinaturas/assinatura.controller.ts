import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { SituacaoAssinatura, UsoDoPlano } from '@/lib/assinaturas';
import { QuemChama, SoProfissional } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { Quem, type Pessoa } from '../login/pessoa';
import { MensalidadeService } from './mensalidade.service';
import { lerNumero, responder } from './regras';

const lerFatura = (corpo: { fatura_id?: unknown } | undefined): number => {
  const fatura = lerNumero(corpo?.fatura_id);
  if (!fatura) throw new Recusa(404, 'Fatura não encontrada.');
  return fatura;
};

/** A assinatura vista pela clínica: a faixa de aviso e a tela Assinatura. */
@Controller('assinatura')
export class AssinaturaController {
  constructor(private readonly mensalidade: MensalidadeService) {}

  /** `?detalhe=1` traz também as faturas e o uso do plano, para quem administra a clínica principal. */
  @Get('clinicas/:clinica')
  situacao(@Quem() pessoa: Pessoa, @Param('clinica', ParseIntPipe) clinica: number, @Query('detalhe') detalhe?: string): Promise<SituacaoAssinatura> {
    return this.mensalidade.situacao(pessoa, clinica, detalhe === '1');
  }

  @Get('clinicas/:clinica/uso')
  uso(@Quem() pessoa: Pessoa, @Param('clinica', ParseIntPipe) clinica: number): Promise<UsoDoPlano | null> {
    return this.mensalidade.uso(pessoa, clinica);
  }

  @SoProfissional()
  @Post('pagar')
  async pagar(@QuemChama() chamador: Chamador, @Body() corpo: { fatura_id?: unknown }, @Res({ passthrough: true }) res: Response) {
    return responder(res, await this.mensalidade.abrirPagamento(chamador, lerFatura(corpo)));
  }

  /** `mudou` diz à tela se vale recarregar. */
  @SoProfissional()
  @Post('conferir')
  async conferir(@QuemChama() chamador: Chamador, @Body() corpo: { fatura_id?: unknown }, @Res({ passthrough: true }) res: Response) {
    return responder(res, await this.mensalidade.conferirNaVolta(chamador, lerFatura(corpo)));
  }
}
