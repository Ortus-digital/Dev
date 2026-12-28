import { Injectable } from '@nestjs/common';
import { RELATOS_POR_HORA, type RelatoSuporte, type RelatoValidado, type RespostaRelato, type StatusRelato, type TipoRelato } from '@/lib/relatos';
import { BancoService } from '../banco/banco.service';
import { ChamadorService, type Chamador } from '../chamador/chamador.service';
import { origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { enviarEmail } from '../email/email';
import { emailRelato } from '../email/modelos';
import type { Pessoa } from '../login/pessoa';
import { SEM_DESTINATARIO } from '../saude/alertas';
import { AlertasService } from '../saude/alertas.service';

const ORIGEM = 'api/relatos';
const PAGINA = 50;

/** Relatos de bug e sugestão: a fila que o painel do dono mostra, com um e-mail avisando que chegou. */
@Injectable()
export class RelatosService {
  constructor(
    private readonly banco: BancoService,
    private readonly chamadores: ChamadorService,
    private readonly alertas: AlertasService,
    private readonly registro: RegistroService,
  ) {}

  /** Quantos minutos faltam para a pessoa poder enviar outro. 0 = já pode. */
  async espera(chamador: Chamador): Promise<number> {
    const falta = await this.banco.valor<number>(
      `SELECT CASE WHEN count(*) >= $2
                   THEN extract(epoch FROM min(criado_em) + interval '1 hour' - now())
                   ELSE 0 END
         FROM relatos_suporte
        WHERE autor_user_id = $1 AND criado_em > now() - interval '1 hour'`,
      [chamador.userId, RELATOS_POR_HORA],
    );
    return Math.ceil(Number(falta) / 60);
  }

  /** O que vale é a gravação: se o e-mail não sair, o motivo fica na linha, para o painel mostrar. */
  async receber(chamador: Chamador, relato: RelatoValidado): Promise<RespostaRelato> {
    const { tipo, assunto, descricao } = relato;
    // A clínica vem da tela, então só entra se a pessoa trabalha nela. O nome é copiado para a fila continuar legível se
    // a clínica for removida.
    const clinica = relato.clinicaId !== null && (await this.chamadores.temAcesso(chamador, relato.clinicaId))
      ? await this.banco.linha<{ id: number; nome: string | null }>('SELECT id, trim(nome) AS nome FROM clinicas WHERE id = $1', [relato.clinicaId])
      : null;
    const autor = (chamador.prof.nome || '').trim();
    const id = (await this.banco.valor<number>(
      `INSERT INTO relatos_suporte (tipo, assunto, descricao, autor_user_id, autor_profissional_id, autor_nome, clinica_id, clinica_nome)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [tipo, assunto, descricao, chamador.userId, chamador.prof.id, autor || null, clinica?.id ?? null, clinica?.nome || null],
    ))!;
    const erro = await this.avisar(chamador, clinica?.id ?? null, {
      tipo, assunto, descricao, autor: autor || 'Pessoa sem nome no cadastro', clinica: clinica?.nome || 'Não informada', origem: origemParaEmail(),
    });
    await this.banco.executar(
      'UPDATE relatos_suporte SET email_enviado_em = CASE WHEN $2::text IS NULL THEN now() END, email_erro = $2 WHERE id = $1', [id, erro],
    ).catch((falha) => this.registro.falha({ origem: ORIGEM, clinicaId: clinica?.id, extra: { etapa: 'anotar_email' } }, falha));
    return { ok: true, id, email: { enviado: erro === null } };
  }

  /**
   * Avisa os donos da plataforma. Devolve `null`, ou por que o e-mail não saiu.
   *
   * Nunca lança: o relato já está gravado. Se a falha do aviso virasse erro
   * para quem enviou, a pessoa reenviaria e a fila ficaria com duplicatas.
   */
  private async avisar(chamador: Chamador, clinicaId: number | null, relato: Parameters<typeof emailRelato>[0]): Promise<string | null> {
    const para = await this.alertas.emailsDosDonos();
    // Responder ao aviso escreve direto para quem relatou.
    const envio = para.length
      ? await enviarEmail({ para, ...emailRelato(relato), categoria: 'relato', responderPara: chamador.email })
      : { ok: false as const, erro: SEM_DESTINATARIO, status: 0 };
    if (envio.ok) return null;
    await this.registro.falha({ origem: ORIGEM, clinicaId, extra: { etapa: 'email', status: envio.status ?? 0 } }, new Error(envio.erro));
    return envio.erro.slice(0, 300);
  }

  // ------------------------------------------------------------ a fila, no painel do dono

  /** Uma página da fila, do mais novo ao mais antigo, com quantos há no filtro e quantos estão abertos ao todo. */
  listar(pessoa: Pessoa, { status, tipo, inicio }: { status: StatusRelato | null; tipo: TipoRelato | null; inicio: number }) {
    return this.banco.comoPessoa(pessoa, async (db) => {
      const relatos = await db.linhas<RelatoSuporte>(
        `SELECT id, criado_em, tipo, assunto, descricao, autor_user_id, autor_profissional_id, autor_nome,
                clinica_id, clinica_nome, status, atualizado_em, email_enviado_em, email_erro
           FROM relatos_suporte
          WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR tipo = $2)
          ORDER BY criado_em DESC, id DESC
          LIMIT $3 OFFSET $4`,
        [status, tipo, PAGINA, inicio],
      );
      const contagem = await db.linha<{ total: number; abertos: number }>(
        `SELECT count(*) FILTER (WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR tipo = $2)) AS total,
                count(*) FILTER (WHERE status = 'aberto') AS abertos
           FROM relatos_suporte`,
        [status, tipo],
      );
      return { relatos, ...contagem! };
    });
  }

  /**
   * Muda a situação. A hora e a trilha em `audit_log` são do banco, pelos
   * gatilhos da tabela: por isso a gravação leva a identidade de quem mudou.
   */
  mudarStatus(pessoa: Pessoa, id: number, status: StatusRelato) {
    return this.banco.comoPessoa(pessoa, (db) => db.linha<Pick<RelatoSuporte, 'id' | 'status' | 'atualizado_em'>>(
      'UPDATE relatos_suporte SET status = $2 WHERE id = $1 RETURNING id, status, atualizado_em', [id, status],
    ));
  }
}
