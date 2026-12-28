import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AbertaParaOSite } from '../comum/daCasa';
import { texto } from './pedido';
import { SenhaService } from './senha.service';

@Controller('public')
export class SenhaController {
  constructor(private readonly senha: SenhaService) {}

  @AbertaParaOSite()
  @Post('recuperar-senha')
  @HttpCode(200)
  recuperar(@Req() req: Request, @Body() corpo: { email?: unknown }) {
    return this.senha.recuperar(req, texto(corpo?.email, 255).toLowerCase());
  }
}
