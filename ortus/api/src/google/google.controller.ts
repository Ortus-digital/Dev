import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { QuemChama, SoProfissional } from '../chamador/chamador.guard';
import { ChamadorService, type Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { origemDoApp, SEM_ENDERECO } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { Aberta, Quem, type Pessoa } from '../login/pessoa';
import { BloqueiosService } from './bloqueios.service';
import { ConexaoService, SemPermissaoDaAgenda } from './conexao.service';
import { FilaService } from './fila.service';
import { ErroGoogle } from './regras';

/** Prende a volta do Google ao navegador que começou a conexão. */
const COOKIE = 'ortus_google_estado';
const CAMINHO_DO_COOKIE = '/api/google';
const DEZ_MINUTOS_MS = 600_000;

const numeros = (valor: unknown, maximo: number): number[] => {
  const lista = Array.isArray(valor) ? valor.map(Number) : [];
  if (!lista.length || lista.length > maximo || !lista.every(Number.isSafeInteger)) throw new Recusa(400, 'Pedido inválido.');
  return lista;
};
const lerCookie = (req: Request, nome: string): string | undefined =>
  String(req.headers.cookie || '').split(';').map((parte) => parte.trim()).find((parte) => parte.startsWith(`${nome}=`))?.slice(nome.length + 1);

/** A agenda do Google do profissional logado, e o que a agenda do Ortus mostra dela. */
@Controller('google')
export class GoogleController {
  constructor(
    private readonly conexoes: ConexaoService,
    private readonly fila: FilaService,
    private readonly bloqueios: BloqueiosService,
    private readonly chamadores: ChamadorService,
    private readonly registro: RegistroService,
  ) {}

  // -------------------------------------------------------------- a conexão

  @SoProfissional()
  @Get('status')
  status(@QuemChama() chamador: Chamador) {
    return this.conexoes.situacao(chamador.prof.id);
  }

  /** Devolve o endereço do consentimento e põe o cookie sem o qual a volta não vale. */
  @SoProfissional()
  @Post('conectar')
  @HttpCode(200)
  async conectar(@QuemChama() chamador: Chamador, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const origem = origemDoApp(req);
    if (!origem) throw new Recusa(409, SEM_ENDERECO);
    // A volta do Google cai em `origem`. Se a pessoa abriu o Ortus por outro endereço, o cookie não estaria lá.
    if (req.headers.origin && req.headers.origin !== origem) throw new Recusa(409, `Abra o Ortus por ${origem} para conectar o Google Agenda.`);
    try {
      const { url, estado } = await this.conexoes.iniciar(chamador.prof.id, chamador.userId, origem);
      res.cookie(COOKIE, estado, { httpOnly: true, sameSite: 'lax', secure: origem.startsWith('https://'), path: CAMINHO_DO_COOKIE, maxAge: DEZ_MINUTOS_MS });
      return { url };
    } catch (erro) {
      if (erro instanceof ErroGoogle) throw new Recusa(409, erro.message);
      throw erro;
    }
  }

  /**
   * A volta do consentimento. A chamada vem do Google, sem o login do Ortus. No
   * lugar dele valem duas coisas, que têm de ser iguais: o `state`, guardado só em
   * resumo por 10 minutos e usado uma vez, e o cookie posto em quem tocou em
   * Conectar. Só termina a conexão o navegador que começou.
   *
   * Leva ao perfil com ?google=conectado | recusado | sem_agenda | erro. O endereço
   * é relativo: a pessoa continua no mesmo site em que o Google a devolveu.
   */
  @Aberta()
  @Get('retorno')
  async retorno(@Req() req: Request, @Res() res: Response, @Query() busca: { state?: unknown; code?: unknown; error?: unknown }): Promise<void> {
    const situacao = await this.concluir(req, busca);
    res.clearCookie(COOKIE, { path: CAMINHO_DO_COOKIE });
    res.redirect(303, `/perfil?google=${situacao}`);
  }

  private async concluir(req: Request, { state, code, error }: { state?: unknown; code?: unknown; error?: unknown }): Promise<string> {
    if (error) return 'recusado';
    if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(state) || lerCookie(req, COOKIE) !== state) return 'erro';
    if (typeof code !== 'string' || !code || code.length > 2000) return 'erro';
    try {
      const { profissionalId, clinicaIds } = await this.conexoes.concluir(state, code, origemDoApp(req));
      // Depois de responder, manda as consultas que já estavam marcadas. O que não for agora a rotina rápida manda.
      void this.primeiroEnvio(profissionalId, clinicaIds)
        .catch((erro) => this.registro.falha({ origem: 'api/google/retorno', extra: { etapa: 'primeiro_envio' } }, erro));
      return 'conectado';
    } catch (erro) {
      if (erro instanceof SemPermissaoDaAgenda) return 'sem_agenda';
      if (!(erro instanceof ErroGoogle)) await this.registro.falha({ origem: 'api/google/retorno' }, erro);
      return 'erro';
    }
  }

  private async primeiroEnvio(profissionalId: number, clinicaIds: number[]): Promise<void> {
    if (clinicaIds.length) await this.fila.processar({ clinicaIds, limite: 200, prazoMs: 35_000 });
    await this.bloqueios.ler({ profissionalId, prazoMs: 10_000 });
  }

  @SoProfissional()
  @Post('desconectar')
  @HttpCode(200)
  async desconectar(@QuemChama() chamador: Chamador) {
    await this.conexoes.desligar(chamador.prof.id);
    return { ok: true };
  }

  @SoProfissional()
  @Post('preferencias')
  @HttpCode(200)
  async preferencias(@QuemChama() chamador: Chamador, @Body() corpo: { bloquear_horarios?: unknown }) {
    await this.conexoes.preferir(chamador.prof.id, corpo?.bloquear_horarios === true);
    return { ok: true };
  }

  // ------------------------------------------------------ a agenda do Ortus

  /**
   * Envia já o que está na fila das clínicas de quem chama e relê os horários
   * ocupados. A tela chama depois de salvar, ao abrir a Agenda e depois do "tentar
   * de novo"; o resto fica com a rotina rápida.
   */
  @SoProfissional()
  @Post('empurrar')
  @HttpCode(200)
  async empurrar(@QuemChama() chamador: Chamador) {
    const clinicaIds = [...await this.chamadores.clinicas(chamador)].map(Number);
    if (!clinicaIds.length) return { ok: true, processados: 0 };
    const enviados = await this.fila.processar({ clinicaIds, limite: 20, prazoMs: 8_000 });
    const lidos = await this.bloqueios.ler({ clinicaIds, prazoMs: 6_000 });
    return { ok: true, ...enviados, bloqueios: lidos.gravados + lidos.apagados };
  }

  /** Põe de volta na fila as consultas que falharam. Quem envia é `empurrar`, ou a rotina. */
  @Post('tentar-de-novo')
  @HttpCode(200)
  async tentarDeNovo(@Quem() pessoa: Pessoa, @Body() corpo: { agendamentos?: unknown }) {
    return { na_fila: await this.fila.tentarDeNovo(pessoa, numeros(corpo?.agendamentos, 50)) };
  }

  /** As consultas de `desde` em diante que não foram ao Google. */
  @Post('falhas')
  @HttpCode(200)
  falhas(@Quem() pessoa: Pessoa, @Body() corpo: { clinicas?: unknown; desde?: unknown }) {
    return this.fila.falhas(pessoa, numeros(corpo?.clinicas, 1000), String(corpo?.desde ?? ''));
  }

  /** Como está uma consulta no Google. */
  @Get('consultas/:id')
  consulta(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number) {
    return this.fila.daConsulta(pessoa, id);
  }

  /** Os horários que os compromissos do Google ocupam no período. */
  @Post('bloqueios')
  @HttpCode(200)
  noPeriodo(@Quem() pessoa: Pessoa, @Body() corpo: { profissionais?: unknown; inicio?: unknown; fim?: unknown }) {
    return this.bloqueios.noPeriodo(pessoa, numeros(corpo?.profissionais, 1000), String(corpo?.inicio ?? ''), String(corpo?.fim ?? ''));
  }
}
