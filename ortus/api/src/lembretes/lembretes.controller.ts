import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { SoProfissional } from '../chamador/chamador.guard';
import { SoAgendador } from '../comum/agendador';
import { Recusa } from '../comum/erros';
import { RotinasService } from '../comum/rotinas.service';
import { LembretesService, type ItemLembrete } from './lembretes.service';

@Controller('lembretes')
export class LembretesController {
  constructor(private readonly lembretes: LembretesService, private readonly rotinas: RotinasService) {}

  /** Por quais canais este servidor consegue mandar o lembrete automático. */
  @SoProfissional()
  @Get('canais')
  canais() {
    return this.lembretes.canais();
  }

  /**
   * Lembretes das consultas do dia seguinte.
   *
   *   ?enviar=true       envia por e-mail (Resend) e SMS (Twilio), o que estiver
   *                      configurado, e marca cada envio. Sem isso, só conta, e a
   *                      chamada não vale como a passada do dia para o vigia.
   *   ?clinica_id=N      limita a uma clínica.
   *   ?agendamento_id=N  limita a uma consulta (prova de ponta a ponta sem disparar
   *                      a fila inteira).
   *
   * Status: 200 quando a passada chegou ao fim. `ok: false` quer dizer que sobrou
   * gente (`pendentes`) ou que o envio falhou (`erros`); endereço ou número que o
   * provedor não aceita só conta em `recusados`. 500 quando a rotina parou com
   * erro. Com `interrompido_por_tempo: true` o agendador da VM chama de novo.
   *
   * A resposta traz contagens e números. Nome, telefone e e-mail de paciente não
   * saem daqui: a saída do agendador vai para log.
   */
  @SoAgendador()
  @Get('processar')
  async processar(
    @Res({ passthrough: true }) res: Response,
    @Query('enviar') enviar?: string,
    @Query('clinica_id') clinicaId?: string,
    @Query('agendamento_id') agendamentoId?: string,
  ) {
    // Filtro escrito errado não pode valer como "todas as clínicas": com enviar=true, escreveria para os pacientes de todas.
    // Consulta que nasceu no aplicativo tem número negativo.
    if ((clinicaId !== undefined && !/^\d{1,12}$/.test(clinicaId)) || (agendamentoId !== undefined && !/^-?\d{1,15}$/.test(agendamentoId))) {
      throw new Recusa(400, 'clinica_id e agendamento_id têm de ser números.');
    }
    const opcoes = {
      enviar: enviar === 'true',
      clinicaId: clinicaId === undefined ? null : Number(clinicaId),
      agendamentoId: agendamentoId === undefined ? null : Number(agendamentoId),
    };
    let itens: ItemLembrete[] = [];
    const { ok, resumo } = await this.rotinas.executar('lembretes', async () => {
      const r = await this.lembretes.processar(opcoes);
      itens = r.itens;
      return { ok: r.ok, resumo: r.resumo };
    }, { batimento: opcoes.enviar && opcoes.clinicaId === null && opcoes.agendamentoId === null });

    if ('erro' in resumo) res.status(500);
    const semCanal = 'modo' in resumo && !resumo.resend_configurado && !resumo.twilio_configurado;
    return {
      processado_em: new Date().toISOString(),
      ok,
      ...resumo,
      ...(semCanal ? { aviso: 'Nenhum canal de envio configurado (Resend ou Twilio). Nada foi enviado nem marcado.' } : {}),
      lembretes: itens,
    };
  }
}
