import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { SoAgendador } from '../comum/agendador';
import { RotinasService } from '../comum/rotinas.service';
import { RotinaAssinaturasService, type ResumoAssinaturas } from './rotina.service';

@Controller('assinaturas')
export class RotinaAssinaturasController {
  constructor(private readonly rotinas: RotinasService, private readonly rotina: RotinaAssinaturasService) {}

  /**
   * A passada das assinaturas, chamada pelo agendador. A resposta traz só
   * contagens.
   *
   *   ?simular=true   só conta o que existe, sem mudar nada (e não vale como a
   *                   passada do dia para o vigia).
   *
   * 200 quando chegou ao fim, mesmo que tenha sobrado trabalho (`ok: false`);
   * 500 quando parou com erro. Com `interrompido_por_tempo: true` o agendador
   * chama de novo.
   */
  @SoAgendador()
  @Get('processar')
  async processar(@Query('simular') simular: unknown, @Res({ passthrough: true }) res: Response) {
    const simulacao = simular === 'true';
    const { ok, resumo } = await this.rotinas.executar(
      'assinaturas', () => (simulacao ? this.rotina.simular() : this.rotina.processar()), { batimento: !simulacao },
    );
    if ('erro' in resumo) res.status(500);
    const avisos = 'erro' in resumo ? [] : avisosDaPassada(resumo);
    return { processado_em: new Date().toISOString(), ok, ...resumo, ...(avisos.length ? { avisos } : {}) };
  }
}

/** O que quem lê o registro do agendador precisa saber, em palavras. */
function avisosDaPassada(r: ResumoAssinaturas): string[] {
  const avisos: string[] = [];
  if (!r.credencial_lida) avisos.push('A credencial do provedor de pagamento não pôde ser lida: nenhuma cobrança foi conferida e ninguém ganhou prazo por isso.');
  else if (!r.provedor_configurado) avisos.push('Provedor de pagamento sem credencial que valha: nenhuma cobrança foi conferida e quem está em atraso ganhou prazo.');
  if (!r.resend_configurado && r.avisos_pendentes > 0) avisos.push('Resend não configurada: os avisos de cobrança continuam na fila, nada foi marcado como enviado.');
  return avisos;
}
