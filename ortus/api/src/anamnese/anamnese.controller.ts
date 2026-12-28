import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { QuemChama, SoProfissional } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { ehErroDoBanco, Recusa } from '../comum/erros';
import { origemDoApp } from '../comum/origemApp';
import { Aberta } from '../login/pessoa';
import { AnamneseService } from './anamnese.service';

/**
 * Anamnese por link: a clínica gera, o paciente responde sem login. Quem tem o
 * endereço tem o formulário, então ele vence em 72 horas e vale uma vez só.
 */
@Controller()
export class AnamneseController {
  constructor(private readonly anamnese: AnamneseService) {}

  @SoProfissional()
  @Post('anamnese/gerar-link')
  @HttpCode(200)
  gerarLink(@QuemChama() chamador: Chamador, @Req() req: Request, @Body() corpo: { paciente_id?: unknown; modelo_id?: unknown }) {
    if (!corpo?.paciente_id || !corpo.modelo_id) throw new Recusa(400, 'paciente_id e modelo_id são obrigatórios.');
    return this.anamnese.gerarLink(chamador, String(corpo.paciente_id), String(corpo.modelo_id), origemDoApp(req));
  }

  @Aberta()
  @Get('public/anamnese/:token')
  abrir(@Param('token') token: string) {
    return this.semDetalhe(() => this.anamnese.abrir(token));
  }

  @Aberta()
  @Post('public/anamnese/:token')
  @HttpCode(200)
  responder(@Param('token') token: string, @Body() corpo: { respostas?: unknown }) {
    return this.semDetalhe(() => this.anamnese.responder(token, corpo?.respostas));
  }

  /** Quem abre esta página é de fora: o texto do erro do banco vai para o registro, nunca para a resposta. */
  private async semDetalhe<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (erro) {
      throw ehErroDoBanco(erro) ? new Error(`${erro.code} ${erro.message}`) : erro;
    }
  }
}
