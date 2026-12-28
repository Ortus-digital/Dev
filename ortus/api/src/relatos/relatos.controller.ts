import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { RELATOS_POR_HORA, ROTULO_STATUS_RELATO, ROTULO_TIPO_RELATO, validarRelato, type StatusRelato, type TipoRelato } from '@/lib/relatos';
import { QuemChama, SoDono, SoProfissional } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { RelatosService } from './relatos.service';

const umDe = <T extends string>(opcoes: Record<T, string>, valor: unknown): T | null =>
  (typeof valor === 'string' && Object.hasOwn(opcoes, valor) ? (valor as T) : null);

@Controller('relatos')
export class RelatosController {
  constructor(private readonly relatos: RelatosService) {}

  /**
   * POST { tipo: 'bug' | 'sugestao', assunto, descricao, clinicaId } → { ok, id, email: { enviado } }
   *
   * 400 (o que faltou) · 429 (limite por hora, com Retry-After). O e-mail que
   * não sai não é erro para quem relatou: a resposta continua 200.
   */
  @SoProfissional()
  @Post()
  @HttpCode(200)
  async receber(@QuemChama() chamador: Chamador, @Body() corpo: unknown, @Res({ passthrough: true }) res: Response) {
    const validacao = validarRelato(corpo);
    if (!validacao.ok) throw new Recusa(400, validacao.erro);
    const minutos = await this.relatos.espera(chamador);
    if (minutos > 0) {
      res.setHeader('Retry-After', String(minutos * 60));
      throw new Recusa(429, `Você já enviou ${RELATOS_POR_HORA} relatos na última hora. Tente de novo em ${minutos} ${minutos === 1 ? 'minuto' : 'minutos'}.`);
    }
    return this.relatos.receber(chamador, validacao.relato);
  }
}

/** A fila do painel SaaS. */
@SoDono()
@Controller('painel/relatos')
export class FilaDeRelatosController {
  constructor(private readonly relatos: RelatosService) {}

  /** GET ?status=&tipo=&inicio= → { relatos (50 por página), total, abertos } */
  @Get()
  listar(@QuemChama() dono: Chamador, @Query() busca: { status?: unknown; tipo?: unknown; inicio?: unknown }) {
    return this.relatos.listar(dono.pessoa, {
      status: umDe<StatusRelato>(ROTULO_STATUS_RELATO, busca.status),
      tipo: umDe<TipoRelato>(ROTULO_TIPO_RELATO, busca.tipo),
      inicio: Math.max(0, Math.trunc(Number(busca.inicio)) || 0),
    });
  }

  /** PATCH { status } → { id, status, atualizado_em } */
  @Patch(':id')
  async mudar(@QuemChama() dono: Chamador, @Param('id', ParseIntPipe) id: number, @Body() corpo?: { status?: unknown }) {
    const status = umDe<StatusRelato>(ROTULO_STATUS_RELATO, corpo?.status);
    if (!status) throw new Recusa(400, 'Escolha a situação do relato.');
    const gravado = await this.relatos.mudarStatus(dono.pessoa, id, status);
    if (!gravado) throw new Recusa(404, 'O relato não foi alterado. Ele pode ter sido removido ou o seu acesso mudou.');
    return gravado;
  }
}
