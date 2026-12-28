import { Controller, Get } from '@nestjs/common';
import { Quem, type Pessoa } from '../login/pessoa';
import { AplicativoService, type Acesso } from './aplicativo.service';

/** O que só o aplicativo de Windows pergunta. Os dados ele lê e grava por `POST /api/dados`, como as telas. */
@Controller('aplicativo')
export class AplicativoController {
  constructor(private readonly aplicativo: AplicativoService) {}

  /**
   * GET /api/aplicativo/acesso — em que clínicas a pessoa entra agora e o que pode em cada uma.
   *
   * O computador guarda uma cópia dos dados: pela resposta ele tira o que ela não pode mais ver e desce o que ganhou.
   */
  @Get('acesso')
  acesso(@Quem() pessoa: Pessoa): Promise<Acesso> {
    return this.aplicativo.acesso(pessoa);
  }
}
