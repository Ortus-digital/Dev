import { Controller, Delete, Get, HttpCode, Logger, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  comecarConexao, comecoGuardado, concluirConexao, darPlaylists, darToken, lerEstado, provedorDe, sairDaConta, usarConta,
  type LerBiscoito, type ProvedorMusica, type RespostaMusica,
} from '@/lib/musicaServidor';
import { Recusa } from '../comum/erros';
import { origemDoApp, SEM_ENDERECO } from '../comum/origemApp';
import { Aberta } from '../login/pessoa';

const NOMES = { spotify: 'O Spotify', youtube: 'O YouTube Music' };

function qual(nome: string): ProvedorMusica {
  const provedor = provedorDe(nome);
  if (!provedor) throw new Recusa(404, 'Não encontrado.');
  return provedor;
}

const biscoitosDo = (req: Request): LerBiscoito => (nome) => {
  const par = String(req.headers.cookie ?? '').split(';').map((p) => p.trim()).find((p) => p.startsWith(`${nome}=`));
  if (!par) return undefined;
  const valor = par.slice(nome.length + 1);
  try {
    return decodeURIComponent(valor);
  } catch {
    return valor;
  }
};

function responder(res: Response, { status, corpo, biscoitos = [] }: RespostaMusica): unknown {
  for (const { nome, valor, maxAge } of biscoitos) {
    res.cookie(nome, valor, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: maxAge * 1000 });
  }
  res.status(status);
  return corpo;
}

/**
 * Som da clínica. Não há nada no banco: a conta fica num cookie httpOnly do
 * navegador que está ligado no som, e só o servidor o lê. No aplicativo de
 * computador estes endereços são atendidos por ele mesmo (app/api/musica).
 */
@Controller('musica/:provedor')
export class MusicaController {
  private readonly registro = new Logger('Musica');

  @Get('estado')
  estado(@Param('provedor') nome: string, @Req() req: Request) {
    qual(nome);
    return lerEstado(biscoitosDo(req));
  }

  /** O endereço do consentimento. A tela abre: assim o pedido leva o login, que uma navegação não leva. */
  @Get('iniciar')
  iniciar(@Param('provedor') nome: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const provedor = qual(nome);
    const origem = origemDoApp(req);
    if (!origem) throw new Recusa(503, SEM_ENDERECO);
    const inicio = comecarConexao(provedor, origem);
    if (!inicio) throw new Recusa(400, `${NOMES[provedor]} ainda não está ligado neste servidor.`);
    return responder(res, { status: 200, corpo: { url: inicio.url }, biscoitos: inicio.biscoitos });
  }

  /**
   * A volta do Spotify e do Google. É o navegador que abre, sem o login: quem
   * vale é o state de uso único que ficou no cookie de quem começou. State
   * certo em outro navegador não conclui.
   */
  @Aberta()
  @Get('retorno')
  async retorno(@Param('provedor') nome: string, @Query() busca: Record<string, unknown>, @Req() req: Request, @Res() res: Response): Promise<void> {
    const provedor = qual(nome);
    const texto = (campo: string) => (typeof busca[campo] === 'string' ? (busca[campo] as string) : '');
    const painel = (som: string) => res.redirect(307, `/dashboard?${som}`);
    if (texto('error') || !texto('code')) return painel('som=erro&motivo=recusado');
    const resultado = await concluirConexao(provedor, origemDoApp(req), texto('state'), texto('code'), comecoGuardado(provedor, biscoitosDo(req)));
    if ('motivo' in resultado) {
      this.registro.warn(`${provedor}: ${resultado.motivo} (${resultado.detalhe.slice(0, 80)})`);
      return painel(`som=erro&motivo=${resultado.motivo}`);
    }
    responder(res, { status: 200, corpo: null, biscoitos: resultado.biscoitos });
    return painel(`som=ok&provedor=${provedor}`);
  }

  @Get('token')
  async token(@Param('provedor') nome: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return responder(res, await darToken(qual(nome), biscoitosDo(req)));
  }

  @Get('playlists')
  async playlists(@Param('provedor') nome: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return responder(res, await darPlaylists(qual(nome), biscoitosDo(req)));
  }

  @Post('usar')
  @HttpCode(200)
  usar(@Param('provedor') nome: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return responder(res, usarConta(qual(nome), biscoitosDo(req)));
  }

  @Delete('sair')
  sair(@Param('provedor') nome: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return responder(res, sairDaConta(qual(nome), biscoitosDo(req)));
  }
}
