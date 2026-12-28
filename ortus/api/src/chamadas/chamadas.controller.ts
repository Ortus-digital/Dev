import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ERRO_INTERNO } from '@/lib/registro';
import { Recusa } from '../comum/erros';
import { origemDoApp } from '../comum/origemApp';
import { Aberta, Quem, type Pessoa } from '../login/pessoa';
import { ChamadasService } from './chamadas.service';

type Pedido = { clinica_id?: unknown; agendamento_id?: unknown; paciente_id?: unknown; local?: unknown; nome?: unknown };

/** Chamar pacientes numa TV: a recepção chama, a TV da sala de espera mostra. Quem pode o quê é o banco que diz. */
@Controller()
export class ChamadasController {
  constructor(private readonly chamadas: ChamadasService) {}

  @Post('chamadas')
  @HttpCode(200)
  chamar(@Quem() pessoa: Pessoa, @Body() corpo: Pedido) {
    return this.chamadas.chamar(pessoa, corpo ?? {});
  }

  @Post('chamadas/senha')
  @HttpCode(200)
  chamarSenha(@Quem() pessoa: Pessoa, @Body() corpo: Pedido) {
    return this.chamadas.chamarSenha(pessoa, corpo ?? {});
  }

  @Get('chamadas/tvs/:clinicaId')
  listarTvs(@Quem() pessoa: Pessoa, @Param('clinicaId') clinicaId: string) {
    return this.chamadas.listarTvs(pessoa, clinicaId);
  }

  @Post('chamadas/tvs')
  @HttpCode(200)
  criarTv(@Quem() pessoa: Pessoa, @Req() req: Request, @Body() corpo: Pedido) {
    return this.chamadas.criarTv(pessoa, corpo?.clinica_id, typeof corpo?.nome === 'string' ? corpo.nome : '', origemDoApp(req));
  }

  @Post('chamadas/tvs/:id/revogar')
  @HttpCode(204)
  revogarTv(@Quem() pessoa: Pessoa, @Param('id') id: string) {
    return this.chamadas.revogarTv(pessoa, id);
  }

  /**
   * GET /api/public/tv/<token>?depois=ISO, a tela da TV. Sem login: vale o
   * token do link. Devolve as chamadas das últimas 12 horas (ou só as de
   * `depois` para cá) com o nome curto que o banco montou, nunca o nome
   * completo, telefone ou dado clínico.
   *
   * 200 { clinica, voz, chamadas, agora } · 404 link inválido ou revogado · 429 · 500
   */
  @Aberta()
  @Get('public/tv/:token')
  async naTv(@Param('token') token: string, @Query('depois') depois: unknown, @Res({ passthrough: true }) res: Response) {
    try {
      return await this.chamadas.naTv(token, typeof depois === 'string' ? depois : '');
    } catch (erro) {
      if (erro instanceof Recusa) throw erro;
      await this.chamadas.anotarFalhaDaTv(erro);
      res.status(500);
      return { error: ERRO_INTERNO };
    }
  }
}
