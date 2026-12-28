import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Quem, type Pessoa } from '../login/pessoa';
import { ProntuarioService } from './prontuario.service';

/** O que a ficha do paciente pede além de ler e gravar tabela. Quem pode ver ou mudar a ficha é o banco que diz. */
@Controller('prontuario')
export class ProntuarioController {
  constructor(private readonly prontuario: ProntuarioService) {}

  /** Grava só o que mudou na ficha. Volta a ficha inteira, com o que outra pessoa mudou nesse meio-tempo. */
  @Post('ficha/:pacienteId')
  @HttpCode(200)
  mesclarFicha(@Quem() pessoa: Pessoa, @Param('pacienteId') pacienteId: string, @Body() corpo: { alteracoes?: unknown }) {
    return this.prontuario.mesclarFicha(pessoa, pacienteId, corpo?.alteracoes);
  }

  /** Como um registro do prontuário estava antes de cada mudança. */
  @Get('versoes/:tabela/:linhaId')
  versoes(@Quem() pessoa: Pessoa, @Param('tabela') tabela: string, @Param('linhaId') linhaId: string) {
    return this.prontuario.versoes(pessoa, tabela, linhaId);
  }
}
