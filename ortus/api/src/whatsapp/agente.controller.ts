import { Body, Controller, Get, Headers, Post } from '@nestjs/common';
import { Aberta } from '../login/pessoa';
import { AgenteWhatsappService } from './agente.service';

/**
 * Rotas do auxiliar local do WhatsApp. São abertas ao login porque o auxiliar
 * se autentica pelo token que recebeu ao parear (cabeçalho x-ortus-agente-token).
 */
@Aberta()
@Controller('agente/whatsapp')
export class AgenteWhatsappController {
  constructor(private readonly agente: AgenteWhatsappService) {}

  @Post('parear')
  parear(@Body() corpo: { codigo?: unknown; nome?: unknown }) {
    return this.agente.parear(corpo?.codigo, corpo?.nome);
  }

  @Get('comandos')
  comandos(@Headers('x-ortus-agente-token') token: string) {
    return this.agente.proximoComando(token);
  }

  @Post('resposta')
  resposta(@Headers('x-ortus-agente-token') token: string, @Body() corpo: unknown) {
    this.agente.responder(token, corpo);
    return { ok: true };
  }

  @Post('repositorio')
  repositorio(
    @Headers('x-ortus-agente-token') token: string,
    @Body() corpo: { metodo?: unknown; args?: unknown },
  ) {
    return this.agente.repositorioRpc(token, corpo?.metodo, corpo?.args);
  }
}
