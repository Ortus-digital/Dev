import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post } from '@nestjs/common';
import { QuemChama, SoProfissional } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { Quem, type Pessoa } from '../login/pessoa';
import { ConvitesService, type Aviso } from './convites.service';
import { numero, numeros, texto } from './pedido';

@Controller()
export class ConvitesController {
  constructor(private readonly convites: ConvitesService) {}

  /** Os que a pessoa logada recebeu. */
  @Get('equipe/convites/recebidos')
  recebidos(@Quem() pessoa: Pessoa) {
    return this.convites.recebidos(pessoa);
  }

  @Post('equipe/convites')
  @HttpCode(200)
  convidar(@Quem() pessoa: Pessoa, @Body() corpo: { email?: unknown; clinicas?: unknown; cargo?: unknown; mensagem?: unknown }) {
    return this.convites.convidar(pessoa, {
      email: texto(corpo?.email, 254),
      clinicas: numeros(corpo?.clinicas),
      cargo: texto(corpo?.cargo, 80) || null,
      mensagem: texto(corpo?.mensagem, 500) || null,
    });
  }

  /** Chegou pelo link do e-mail, já logada: prova que lê a caixa de entrada do convidado. */
  @Post('equipe/convites/:id/confirmar')
  @HttpCode(200)
  confirmar(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number, @Body() corpo: { chave?: unknown }) {
    return this.convites.confirmar(pessoa, id, texto(corpo?.chave, 200));
  }

  @Post('equipe/convites/:id/responder')
  @HttpCode(200)
  responder(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number, @Body() corpo: { aceitar?: unknown }) {
    if (typeof corpo?.aceitar !== 'boolean') throw new Recusa(400, 'Diga se aceita ou não o convite.');
    return this.convites.responder(pessoa, id, corpo.aceitar);
  }

  @Post('equipe/convites/:id/cancelar')
  @HttpCode(200)
  cancelar(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number) {
    return this.convites.cancelar(pessoa, id);
  }

  /** Só manda o e-mail de um convite já gravado: `convite` para o convidado, `aceito` para quem convidou. */
  @SoProfissional()
  @Post('convites/notificar')
  @HttpCode(200)
  notificar(@QuemChama() chamador: Chamador, @Body() corpo: { conviteId?: unknown; evento?: unknown }): Promise<Aviso> {
    const id = numero(corpo?.conviteId);
    if (id === null) throw new Recusa(400, 'Convite inválido.');
    return corpo.evento === 'aceito' ? this.convites.avisarQuemConvidou(chamador, id) : this.convites.avisarConvidado(chamador, id);
  }
}
