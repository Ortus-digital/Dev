import { Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { PedidoWhatsapp, RespostaWhatsapp } from '@/lib/whatsappRota';
import { QuemChama, SoProfissional } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { WhatsappService } from './whatsapp.service';

type Pedido = PedidoWhatsapp & { clinicaId?: unknown };

const responder = (res: Response, { status, corpo }: RespostaWhatsapp): unknown => {
  res.status(status);
  return corpo;
};

/**
 * O WhatsApp da clínica: estado, conversas e envio. No aplicativo de computador
 * este endereço é atendido por ele mesmo (app/api/whatsapp).
 */
@SoProfissional()
@Controller('whatsapp')
export class WhatsappController {
  constructor(private readonly whatsapp: WhatsappService) {}

  @Get()
  async consultar(@QuemChama() chamador: Chamador, @Query() pedido: Pedido, @Res({ passthrough: true }) res: Response) {
    return responder(res, await this.whatsapp.atender('consultar', chamador, pedido));
  }

  @Post()
  async executar(@QuemChama() chamador: Chamador, @Body() pedido: Pedido, @Res({ passthrough: true }) res: Response) {
    return responder(res, await this.whatsapp.atender('executar', chamador, pedido ?? {}));
  }
}
