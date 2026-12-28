import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { QuemChama, SoProfissional } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { Quem, type Pessoa } from '../login/pessoa';
import { AvisoDoSuporteService } from './aviso.service';
import { SuporteService } from './suporte.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A conversa da clínica com o suporte. Quem lê e escreve é o banco que decide, com a identidade de quem pediu. O texto só anda no corpo. */
@Controller('suporte')
export class SuporteController {
  constructor(private readonly suporte: SuporteService, private readonly avisos: AvisoDoSuporteService) {}

  @Post('abrir')
  @HttpCode(200)
  async abrir(@Quem() pessoa: Pessoa, @Body() corpo: { clinica_id?: unknown }) {
    return { id: await this.suporte.abrir(pessoa, Number(corpo?.clinica_id)) };
  }

  @Get('conversas')
  conversas(@Quem() pessoa: Pessoa) {
    return this.suporte.conversas(pessoa);
  }

  @Get('leitura')
  leitura(@Quem() pessoa: Pessoa, @Query('clinica', ParseIntPipe) clinica: number) {
    return this.suporte.leitura(pessoa, clinica);
  }

  @Get('conversas/:id/mensagens')
  mensagens(@Quem() pessoa: Pessoa, @Param('id') id: string, @Query('desde') desde?: string, @Query('antes') antes?: string) {
    return this.suporte.mensagens(pessoa, id, desde, antes);
  }

  @Post('conversas/:id/mensagens')
  @HttpCode(200)
  escrever(@Quem() pessoa: Pessoa, @Param('id') id: string, @Body() corpo: { texto?: unknown }) {
    return this.suporte.escrever(pessoa, id, typeof corpo?.texto === 'string' ? corpo.texto : '');
  }

  @Post('conversas/:id/lida')
  @HttpCode(204)
  marcarLida(@Quem() pessoa: Pessoa, @Param('id') id: string) {
    return this.suporte.marcarLida(pessoa, id);
  }

  @Post('presenca')
  @HttpCode(204)
  presenca(@Quem() pessoa: Pessoa) {
    return this.suporte.baterPresenca(pessoa);
  }

  /** A tela da clínica chama logo depois de enviar: se ninguém da Ortus estiver olhando, os donos recebem um e-mail. */
  @SoProfissional()
  @Post('avisar')
  @HttpCode(200)
  async avisar(@QuemChama() chamador: Chamador, @Body() corpo: { conversaId?: unknown }) {
    const conversaId = typeof corpo?.conversaId === 'string' ? corpo.conversaId : '';
    if (!UUID.test(conversaId)) throw new Recusa(400, 'Conversa inválida.');
    // Só quem trabalha na clínica dispara o aviso: o lado da Ortus não precisa avisar a si mesmo.
    if (!(await this.suporte.ehDaClinica(chamador.prof.id, conversaId))) throw new Recusa(404, 'Conversa não encontrada.');
    const r = await this.avisos.avisarPendentes({ conversaId });
    return { ok: true, avisado: r.avisadas > 0, olhando: r.olhando };
  }
}
