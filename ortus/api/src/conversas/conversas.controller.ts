import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Quem, type Pessoa } from '../login/pessoa';
import { ConversasService } from './conversas.service';

const texto = (valor: unknown): string => (typeof valor === 'string' ? valor : '');

/** O chat da equipe. Quem lê e escreve é o banco que decide, com a identidade de quem pediu. O texto só anda no corpo. */
@Controller('conversas')
export class ConversasController {
  constructor(private readonly conversas: ConversasService) {}

  @Get('canais')
  canais(@Quem() pessoa: Pessoa, @Query('clinica', ParseIntPipe) clinica: number) {
    return this.conversas.canais(pessoa, clinica);
  }

  @Post('canais')
  @HttpCode(200)
  criarCanal(@Quem() pessoa: Pessoa, @Body() corpo: { clinica_id?: unknown; nome?: unknown }) {
    return this.conversas.criarCanal(pessoa, Number(corpo?.clinica_id), texto(corpo?.nome));
  }

  @Post('canais/:id/arquivar')
  @HttpCode(204)
  arquivarCanal(@Quem() pessoa: Pessoa, @Param('id') id: string) {
    return this.conversas.arquivarCanal(pessoa, id);
  }

  @Get('canais/:id/mensagens')
  mensagens(@Quem() pessoa: Pessoa, @Param('id') id: string, @Query('desde') desde?: string, @Query('antes') antes?: string) {
    return this.conversas.mensagens(pessoa, id, desde, antes);
  }

  @Post('canais/:id/mensagens')
  @HttpCode(200)
  escrever(@Quem() pessoa: Pessoa, @Param('id') id: string, @Body() corpo: { texto?: unknown }) {
    return this.conversas.escrever(pessoa, id, texto(corpo?.texto));
  }

  @Post('canais/:id/lido')
  @HttpCode(204)
  marcarLido(@Quem() pessoa: Pessoa, @Param('id') id: string) {
    return this.conversas.marcarLido(pessoa, id);
  }

  @Delete('mensagens/:id')
  @HttpCode(204)
  apagarMensagem(@Quem() pessoa: Pessoa, @Param('id') id: string) {
    return this.conversas.apagarMensagem(pessoa, id);
  }

  @Get('nao-lidas')
  naoLidas(@Quem() pessoa: Pessoa, @Query('clinica', ParseIntPipe) clinica: number) {
    return this.conversas.naoLidas(pessoa, clinica);
  }
}
