import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { SoAgendador } from '../comum/agendador';
import { Aberta } from '../login/pessoa';
import { versao } from './maquina';
import { VigiaService, type RespostaVigia, type SaudePublica } from './vigia.service';
import { portaDoGateway } from '@/lib/whatsappGateway';
import { diagnosticarGateway } from '../whatsapp/processo';

@Controller('saude')
export class SaudeController {
  constructor(private readonly vigia: VigiaService) {}

  /**
   * Saúde do servidor, para o monitor externo. Nunca traz dado de clínica,
   * e-mail, contagem nem nome ou valor de variável.
   *
   *   200  o banco respondeu e o vigia está em dia. `ok: false` no corpo quando
   *        falta configuração obrigatória ou o vigia ainda não rodou nenhuma vez.
   *   503  o banco não respondeu, ou o vigia parou de dar sinal (ou falhou).
   *
   * O que fazer com cada resposta: docs/OPERACAO.md.
   */
  @Aberta()
  @Get()
  async saude(@Res({ passthrough: true }) res: Response): Promise<SaudePublica> {
    const { status, corpo } = await this.vigia.saude();
    res.status(status);
    return corpo;
  }

  /** A versão que acabou de ser publicada subiu e fala com o banco? Não olha vigia, configuração nem rotina. */
  @Aberta()
  @Get('viva')
  async viva(@Res({ passthrough: true }) res: Response): Promise<{ ok: true; versao: string } | { ok: false }> {
    if (await this.vigia.viva()) return { ok: true, versao: versao() };
    res.status(503);
    return { ok: false };
  }

  /** Diagnóstico do navegador do WhatsApp (temporário, para saber por que o Chrome não abre no servidor). */
  @Aberta()
  @Get('navegador')
  async navegador(): Promise<unknown> {
    return diagnosticarGateway(portaDoGateway());
  }

  /**
   * Vigia da operação, a cada 15 minutos.
   *
   *   200  conferiu (com ou sem alerta aberto).
   *   503  o banco não respondeu: nada foi gravado.
   *   500  parou no meio (o motivo vai para as falhas do servidor).
   */
  @SoAgendador()
  @Get('vigia')
  async rodar(@Res({ passthrough: true }) res: Response): Promise<RespostaVigia> {
    const { status, corpo } = await this.vigia.rodar();
    res.status(status);
    return corpo;
  }
}
