import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { Quem, type Pessoa } from '../login/pessoa';
import { CobrancasService, type Recebimento } from './cobrancas.service';

/**
 * O dinheiro da clínica que mexe em mais de uma linha: receber, parcelar, passar
 * a consulta para Débitos e desfazer uma aprovação. A conta e a permissão são
 * das funções do banco. A recusa delas chega à tela com o código, a frase e a
 * dica: a tela decide pela dica.
 */
@Controller('cobrancas')
export class CobrancasController {
  constructor(private readonly cobrancas: CobrancasService) {}

  @Post('debitos/:id/receber')
  @HttpCode(200)
  receber(@Quem() pessoa: Pessoa, @Param('id') id: string, @Body() corpo: Recebimento) {
    return this.cobrancas.receber(pessoa, id, corpo ?? {});
  }

  @Post('debitos/:id/parcelar')
  @HttpCode(200)
  parcelar(@Quem() pessoa: Pessoa, @Param('id') id: string, @Body() corpo: { parcelas?: unknown }) {
    return this.cobrancas.parcelar(pessoa, id, corpo?.parcelas);
  }

  @Post('consultas/:id/virar-debito')
  @HttpCode(200)
  virarDebito(@Quem() pessoa: Pessoa, @Param('id') id: string) {
    return this.cobrancas.virarDebito(pessoa, id);
  }

  @Post('orcamentos/:id/desfazer-aprovacao')
  @HttpCode(200)
  desfazerAprovacao(@Quem() pessoa: Pessoa, @Param('id') id: string, @Body() corpo: { motivo?: unknown }) {
    return this.cobrancas.desfazerAprovacao(pessoa, id, corpo?.motivo);
  }
}
