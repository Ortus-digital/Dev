import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { QuemChama, SoDono } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { origemDoApp } from '../comum/origemApp';
import { IntegracoesService } from './integracoes.service';

const texto = (valor: unknown): string => (typeof valor === 'string' ? valor.trim() : '');

/** As credenciais do Google e do Mercado Pago. Só a equipe da Ortus. */
@SoDono()
@Controller('super-admin/integracoes')
export class IntegracoesController {
  constructor(private readonly integracoes: IntegracoesService) {}

  @Get()
  ler(@Req() req: Request) {
    return this.integracoes.ler(origemDoApp(req));
  }

  /**
   * { chave?: 'google' | 'mercadopago', ... }:
   *  - google (padrão): { ativo, clientId, clientSecret? }
   *  - mercadopago: { ativo, accessToken?, webhookSecret? }
   */
  @Post()
  @HttpCode(200)
  async salvar(@QuemChama() dono: Chamador, @Body() corpo: Record<string, unknown> | undefined): Promise<{ ok: true }> {
    const ativo = corpo?.ativo === true;
    if (corpo?.chave === 'mercadopago') {
      await this.integracoes.salvarMercadoPago(dono.userId, { ativo, token: texto(corpo.accessToken), segredo: texto(corpo.webhookSecret) });
    } else {
      await this.integracoes.salvarGoogle(dono.userId, { ativo, clientId: texto(corpo?.clientId), segredo: texto(corpo?.clientSecret) });
    }
    return { ok: true };
  }
}
