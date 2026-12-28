import { pipeline } from 'node:stream/promises';
import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { QuemChama, SoProfissional } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { Aberta } from '../login/pessoa';
import type { Arquivo } from './armazem';
import { ArquivosService } from './arquivos.service';

type Corpo = { acao?: unknown; caminho?: unknown; caminhos?: unknown; tamanho?: unknown; contentType?: unknown };

/** Um arquivo de clínica nunca roda nada no endereço do Ortus, mesmo aberto direto numa aba. */
const SEGURANCA = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
};

/**
 * Por onde este pedido chegou. Só para o endereço de envio, que volta para
 * quem acabou de pedir e não vale nada sem a assinatura. Link que vai para
 * outra pessoa sai de comum/origemApp.ts.
 */
function origemDoPedido(req: Request): string {
  const primeiro = (nome: string) => String(req.headers[nome] ?? '').split(',')[0].trim();
  return `${primeiro('x-forwarded-proto') || req.protocol}://${primeiro('x-forwarded-host') || primeiro('host')}`;
}

/** Em pedaços, do armazenamento para o navegador: o arquivo não passa inteiro pela memória. */
async function entregar(res: Response, { fluxo, tamanho, tipo }: Arquivo, cabecalhos: Record<string, string>): Promise<void> {
  res.writeHead(200, { ...SEGURANCA, ...cabecalhos, 'Content-Type': tipo, 'Content-Length': String(tamanho) });
  await pipeline(fluxo, res);
}

@Controller()
export class ArquivosController {
  constructor(private readonly arquivos: ArquivosService) {}

  /** GET ?clinicaId= → { clinicas: [{ clinicaId, nome, usado, limite }], total, teto, usuario } */
  @SoProfissional()
  @Get('armazenamento')
  uso(@QuemChama() chamador: Chamador, @Query('clinicaId') clinicaId?: unknown) {
    return this.arquivos.uso(chamador, clinicaId);
  }

  /**
   * POST { acao: 'preparar', caminho, tamanho, contentType } → { modo, url, caminho }: o navegador faz PUT na `url`
   * POST { acao: 'confirmar', caminho }                      → { urlPublica }
   * POST { acao: 'apagar', caminhos }                        → { ok }
   */
  @SoProfissional()
  @Post('armazenamento')
  @HttpCode(200)
  executar(@Req() req: Request, @QuemChama() chamador: Chamador, @Body() corpo?: Corpo) {
    if (corpo?.acao === 'confirmar') return this.arquivos.confirmar(chamador, String(corpo.caminho || ''));
    if (corpo?.acao === 'apagar') return this.arquivos.apagar(chamador, corpo.caminhos);
    return this.arquivos.preparar(chamador, corpo ?? {}, origemDoPedido(req));
  }

  /** O endereço de envio quando os arquivos moram no disco. Quem autoriza é a assinatura dele, como no R2: não leva login. */
  @Aberta()
  @Put('armazenamento/envio')
  @HttpCode(204)
  async receber(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    try {
      await this.arquivos.receber(req.query, { tipo: req.headers['content-type'], tamanho: req.headers['content-length'] }, req);
    } catch (erro) {
      // O resto de um envio recusado não é lido: a conexão fecha com a resposta.
      res.setHeader('Connection', 'close');
      throw erro;
    }
  }

  @SoProfissional()
  @Get('armazenamento/arquivo')
  async abrir(@QuemChama() chamador: Chamador, @Query('caminho') caminho: unknown, @Res() res: Response): Promise<void> {
    await entregar(res, await this.arquivos.abrirPrivado(chamador, String(caminho ?? '')), { 'Cache-Control': 'private, no-store' });
  }

  @Aberta()
  @Get('public/midia/*caminho')
  async midia(@Param('caminho') partes: string | string[], @Res() res: Response): Promise<void> {
    const arquivo = await this.arquivos.abrirPublico([partes].flat().join('/'));
    const cabecalhos = { 'Cross-Origin-Resource-Policy': 'same-site' };
    if (arquivo) return entregar(res, arquivo, { ...cabecalhos, 'Cache-Control': 'public, max-age=86400, s-maxage=2592000' });
    res.set({ ...SEGURANCA, ...cabecalhos, 'Cache-Control': 'public, s-maxage=600' });
    throw new Recusa(404, 'Não encontrado.');
  }
}
