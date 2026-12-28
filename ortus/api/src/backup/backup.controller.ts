import { Body, Controller, Get, HttpCode, HttpException, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { ERRO_INTERNO } from '@/lib/registro';
import { BancoService, json } from '../banco/banco.service';
import { QuemChama, SoDono } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { SoAgendador } from '../comum/agendador';
import { ehErroDoBanco, Recusa } from '../comum/erros';
import { RegistroService } from '../comum/registro.service';
import { RotinasService } from '../comum/rotinas.service';
import { AlertasService } from '../saude/alertas.service';
import { BackupService } from './backup.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Corpo = { acao?: unknown; id?: unknown; clinica_id?: unknown; pacientes?: unknown; simular?: unknown };

function lerId(valor: unknown, frase = 'Escolha uma cópia.'): number {
  if (!/^\d{1,12}$/.test(String(valor ?? ''))) throw new Recusa(400, frase);
  return Number(valor);
}

/** A mesma recusa do banco, com o código dele: é por ele que se acha a causa no registro de falhas. */
const recusaDoBanco = (frase: string, codigo: string) => Object.assign(new Recusa(503, frase), { code: codigo });

/**
 * Cópias de segurança (Configurações > Backup). Só o dono da plataforma.
 *
 * GET                        → { copias }
 * GET  ?clinicas=<id>        → { clinicas: [{ id, nome, existe }] } (as que estão na cópia)
 * GET  ?partes=<id>          → { partes: [{ id, tabela, linhas }] } (começo do download)
 * GET  ?partes=<id>&parte=<n> → as linhas daquela parte
 * POST { acao: 'criar' }                               → { copia }
 * POST { acao: 'excluir', id }                         → { ok }
 *
 * Devolver leva mais de uma chamada, porque a cópia pode ser grande:
 * POST { acao: 'preparar', id }                        → { total, faltam } (repetir até faltam = 0)
 * POST { acao: 'devolver', id, clinica_id, pacientes?, simular } → { total, tabelas, nao_voltaram, religados, pacientes }
 *      clinica_id: número ou 'todas'; pacientes: ids, para devolver só eles
 *      409 com `preparar: true` se a cópia não está inteira no banco
 * POST { acao: 'soltar', id }                          → { ok } (fim: tira do banco o que veio do armazenamento)
 *
 * Criar, devolver, baixar e excluir ficam em audit_log.
 */
@Controller('backup')
export class BackupController {
  constructor(
    private readonly backup: BackupService,
    private readonly banco: BancoService,
    private readonly registro: RegistroService,
    private readonly rotinas: RotinasService,
    private readonly alertas: AlertasService,
  ) {}

  @SoDono()
  @Get()
  async ler(
    @QuemChama() dono: Chamador, @Query() busca: { clinicas?: unknown; partes?: unknown; parte?: unknown }, @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    try {
      if (busca.clinicas !== undefined) return { clinicas: await this.backup.clinicas(lerId(busca.clinicas)) };
      if (busca.partes === undefined) return { copias: await this.backup.listar() };
      const id = lerId(busca.partes);
      if (busca.parte === undefined) {
        const partes = await this.backup.partesParaBaixar(id);
        await this.auditar(dono, 'baixou', id);
        return { partes };
      }
      const bytes = await this.backup.baixarParte(id, lerId(busca.parte));
      // Já está comprimida, e o navegador abre sozinho.
      res.setHeader('Content-Encoding', 'gzip');
      return new StreamableFile(bytes, { type: 'application/json; charset=utf-8', length: bytes.byteLength });
    } catch (erro) {
      throw this.traduzir(erro);
    }
  }

  @SoDono()
  @Post()
  @HttpCode(200)
  async executar(@QuemChama() dono: Chamador, @Body() corpo?: Corpo): Promise<unknown> {
    try {
      if (corpo?.acao === 'criar') {
        const nova = await this.backup.tirar('manual', `Feita por ${(dono.prof.nome || 'dono da plataforma').slice(0, 60)}`);
        await this.auditar(dono, 'criou', nova.id, { linhas: nova.linhas });
        return { copia: await this.backup.ler(nova.id) };
      }
      const id = lerId(corpo?.id);
      switch (corpo?.acao) {
        case 'excluir':
          if (!(await this.backup.excluir(id))) throw new Recusa(404, 'Esta cópia já não existe.');
          await this.auditar(dono, 'excluiu', id);
          return { ok: true };
        case 'preparar':
          return await this.backup.trazer(id);
        case 'soltar':
          await this.backup.soltar(id);
          return { ok: true };
        case 'devolver':
          return await this.devolver(dono, id, corpo);
        default:
          throw new Recusa(400, 'Ação desconhecida.');
      }
    } catch (erro) {
      throw this.traduzir(erro, corpo?.acao === 'devolver');
    }
  }

  private async devolver(dono: Chamador, id: number, corpo: Corpo) {
    const clinicaId = corpo.clinica_id === 'todas' ? null : lerId(corpo.clinica_id, 'Escolha a clínica.');
    const pacientes = Array.isArray(corpo.pacientes) ? corpo.pacientes.map(String) : null;
    if (pacientes && (!pacientes.length || pacientes.length > 500 || !pacientes.every((p) => UUID.test(p)))) {
      throw new Recusa(400, 'Marque de 1 a 500 pacientes para voltar.');
    }
    const simular = corpo.simular !== false;
    const r = await this.backup.devolver({ id, clinicaId, pacientes, simular });
    if (!simular) await this.auditar(dono, 'restaurou', id, { clinica_id: clinicaId, pacientes: pacientes?.length ?? null, total: r.total, tabelas: r.tabelas });
    return r;
  }

  /**
   * Cópia do dia. Faz uma por dia, guarda no R2 quando ele está configurado,
   * termina as que ficaram no meio e apaga as antigas. Chamar de novo no mesmo
   * dia não faz outra. Se falhar, os donos recebem e-mail na hora.
   *
   *   200  terminou, ou já estava feita, ou parou por tempo (`ok: false`,
   *        `interrompido_por_tempo: true`: a próxima chamada continua).
   *   500  falhou: a cópia não foi tirada (`erro`), ou foi tirada e não saiu do
   *        banco para o armazenamento (`falhou: true`; a próxima chamada tenta
   *        de novo com a mesma cópia).
   */
  @SoAgendador()
  @Get('processar')
  async processar(@Res({ passthrough: true }) res: Response) {
    const { ok, resumo } = await this.rotinas.executar('backup', () => this.backup.copiaDoDia());
    const naoTirada = 'erro' in resumo;
    if (naoTirada || resumo.falhou) {
      await this.alertas.alertarDonos('rotina:backup', naoTirada
        ? 'Cópia de segurança: a de hoje falhou. O motivo está nas falhas do servidor.'
        : 'Cópia de segurança: a de hoje foi tirada, mas não saiu do banco para o armazenamento externo. O motivo está nas falhas do servidor. O Ortus tenta de novo sozinho.');
      res.status(500);
    }
    return { processado_em: new Date().toISOString(), ok, ...resumo };
  }

  /** O que já foi feito vale: não conseguir anotar fica nas falhas do servidor. */
  private async auditar(dono: Chamador, acao: string, id: number, detalhes: Record<string, unknown> = {}): Promise<void> {
    await this.banco.executar(
      `INSERT INTO audit_log (user_id, profissional_nome, acao, entidade, entidade_id, detalhes)
       VALUES ($1, $2, $3, 'backup', $4, $5)`,
      [dono.userId, dono.prof.nome || 'Dono da plataforma', acao, String(id), json(detalhes)],
    ).catch((erro) => this.registro.falha({ origem: 'api/backup', extra: { etapa: 'auditar' } }, erro));
  }

  /** As recusas do banco em palavras. Em todas elas ele desfez tudo, então dá para repetir. */
  private traduzir(erro: unknown, devolvendo = false): unknown {
    if (erro instanceof HttpException || !ehErroDoBanco(erro)) return erro;
    if (erro.hint === 'backup_incompleto') return new Recusa(409, 'A cópia ainda não foi trazida inteira. Tente de novo.', { preparar: true });
    if (erro.code === 'P0001') return new Recusa(409, fraseDeErro(erro, ERRO_INTERNO));
    // A pessoa recebe uma frase, e a cópia que não andou também fica nas falhas do servidor.
    if (erro.code === '55P03' || erro.code === '57014') void this.registro.falha({ origem: 'api/backup' }, erro);
    if (erro.code === '55P03') return recusaDoBanco('O banco está ocupado e nada foi mudado. Espere um minuto e tente de novo.', erro.code);
    if (erro.code !== '57014') return erro;
    return recusaDoBanco(devolvendo
      ? 'É muita coisa para uma vez só e nada foi mudado. Escolha uma clínica ou só alguns pacientes.'
      : 'O banco demorou demais para responder. Tente de novo em alguns minutos.', erro.code);
  }
}
