import { Controller, Get } from '@nestjs/common';
import { QuemChama, SoDono } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { OperacaoService } from './operacao.service';

@SoDono()
@Controller('painel/operacao')
export class OperacaoController {
  constructor(private readonly operacao: OperacaoService) {}

  /** → { versao, alertas, falhas (até 200 das últimas 24 h), totalFalhas, ultimas } */
  @Get()
  ler(@QuemChama() dono: Chamador) {
    return this.operacao.ler(dono.pessoa);
  }
}
