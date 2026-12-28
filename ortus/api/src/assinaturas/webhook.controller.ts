import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Recusa } from '../comum/erros';
import { Aberta } from '../login/pessoa';
import { RecebimentoService } from './recebimento.service';
import { responder } from './regras';

const CORPO_MAXIMO = 65_536;

/** O aviso do Mercado Pago. Sem login: quem prova de onde veio é a assinatura, conferida antes de tudo. */
@Controller('pagamentos')
export class WebhookController {
  constructor(private readonly recebimento: RecebimentoService) {}

  @Aberta()
  @Post('webhook')
  async receber(@Req() req: Request, @Body() corpo: unknown, @Res({ passthrough: true }) res: Response) {
    if (Number(req.headers['content-length'] ?? 0) > CORPO_MAXIMO) throw new Recusa(413, 'Corpo grande demais.');
    return responder(res, await this.recebimento.receberAviso({
      busca: new URL(req.originalUrl, 'http://local').searchParams,
      cabecalho: (nome) => String(req.headers[nome] ?? ''),
      corpo,
    }));
  }
}
