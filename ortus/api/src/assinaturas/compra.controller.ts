import { Body, Controller, Get, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PlanoPublico } from '@/lib/assinaturas';
import { AbertaParaOSite } from '../comum/daCasa';
import { Recusa } from '../comum/erros';
import { LimitesService, resumoDaOrigem } from '../comum/limites.service';
import { Aberta } from '../login/pessoa';
import { AcessoService } from './acesso.service';
import { CompraService, type EntradaDaCompra, type SituacaoDaCompra } from './compra.service';
import { responder, UUID } from './regras';

const NAO_ENCONTRADA = 'Compra não encontrada.';
/** Os cinco campos do formulário cabem com folga. */
const CORPO_MAXIMO = 4000;

/** A compra do plano, pela página pública. Quem compra ainda não tem login. */
@Controller('public/assinatura')
export class CompraController {
  constructor(private readonly compra: CompraService, private readonly acesso: AcessoService, private readonly limites: LimitesService) {}

  @Aberta()
  @Get('planos')
  planos(): Promise<{ disponivel: boolean; planos: PlanoPublico[] }> {
    return this.compra.vitrine();
  }

  /**
   * Corpo: { plano, clinica, responsavel, email, telefone?, aceite: true }.
   * O valor não vem do navegador: é lido do catálogo pelo código do plano.
   */
  @AbertaParaOSite()
  @Post('checkout')
  async checkout(@Req() req: Request, @Body() corpo: EntradaDaCompra, @Res({ passthrough: true }) res: Response) {
    if (Number(req.headers['content-length'] ?? 0) > CORPO_MAXIMO) throw new Recusa(413, 'Pedido grande demais.');
    return responder(res, await this.compra.abrir(corpo ?? {}, resumoDaOrigem(req)));
  }

  /** Em que pé está a compra. Só quem tem o identificador dela vê, e só o mínimo. */
  @Aberta()
  @Get('pedido')
  async pedido(@Query('id') id: unknown): Promise<SituacaoDaCompra> {
    const situacao = typeof id === 'string' && UUID.test(id) ? await this.compra.situacao(id.toLowerCase()) : null;
    if (!situacao) throw new Recusa(404, NAO_ENCONTRADA);
    return situacao;
  }

  /** Outro link para criar a senha. Vai sempre para o e-mail da compra; a resposta mostra esse e-mail mascarado. */
  @AbertaParaOSite()
  @Post('reenviar-acesso')
  async reenviarAcesso(@Req() req: Request, @Body() corpo: { pedido?: unknown }, @Res({ passthrough: true }) res: Response) {
    const id = corpo?.pedido;
    if (typeof id !== 'string' || !UUID.test(id)) throw new Recusa(404, NAO_ENCONTRADA);
    if (!(await this.limites.consumir(`acesso:ip:${resumoDaOrigem(req)}`, 20, 3600))) {
      throw new Recusa(429, 'Muitas tentativas em pouco tempo. Aguarde alguns minutos.');
    }
    return responder(res, await this.acesso.reenviar(id.toLowerCase()));
  }
}
