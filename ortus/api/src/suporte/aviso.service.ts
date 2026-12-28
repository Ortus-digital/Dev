import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service';
import { origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { enviarEmail } from '../email/email';
import { emailSuporteMensagem } from '../email/modelos';
import { SEM_DESTINATARIO } from '../saude/alertas';
import { AlertasService } from '../saude/alertas.service';

const ORIGEM = 'suporte/aviso';

type Reservada = { id: string; clinica_id: number; clinica: string; avisado_antes: string | null };
export type ResultadoAviso = { avisadas: number; olhando: boolean; falhas: number };

/**
 * Aviso por e-mail aos donos: a clínica escreveu no chat de suporte e ninguém
 * da Ortus está com o painel aberto.
 *
 * Chamado logo depois de a clínica enviar (POST /suporte/avisar) e pela rotina
 * rápida, que pega o que falhou ou o que a tela não chegou a pedir. O e-mail
 * não leva o texto da mensagem, que pode ter dado de paciente.
 */
@Injectable()
export class AvisoDoSuporteService {
  constructor(private readonly banco: BancoService, private readonly registro: RegistroService, private readonly alertas: AlertasService) {}

  /** `ate` = instante (ms) em que para de começar e-mails; o que sobrar vai na próxima chamada. */
  async avisarPendentes({ conversaId = null, ate = Infinity }: { conversaId?: string | null; ate?: number } = {}): Promise<ResultadoAviso> {
    const olhando = await this.banco.valor<boolean>(`SELECT EXISTS (SELECT 1 FROM suporte_presenca WHERE visto_em > now() - interval '2 minutes')`);
    if (olhando) return { avisadas: 0, olhando: true, falhas: 0 };

    const para = await this.alertas.emailsDosDonos();
    const origem = origemParaEmail();
    const naoForam: string[] = [];
    let avisadas = 0;
    while (Date.now() < ate) {
      const conversa = await this.reservar(conversaId, naoForam);
      if (!conversa) break;
      const url = origem ? `${origem}/super-admin?aba=suporte&conversa=${conversa.id}` : '';
      const envio = para.length
        ? await enviarEmail({ para, ...emailSuporteMensagem({ clinica: conversa.clinica, url }), categoria: 'suporte' })
        : { ok: false as const, erro: SEM_DESTINATARIO, status: undefined };
      if (envio.ok) {
        avisadas += 1;
        continue;
      }
      naoForam.push(conversa.id);
      // A reserva volta: a próxima chamada tenta de novo.
      await this.banco.executar('UPDATE suporte_conversas SET avisado_em = $2 WHERE id = $1', [conversa.id, conversa.avisado_antes]);
      await this.registro.falha({ origem: ORIGEM, clinicaId: conversa.clinica_id, extra: { etapa: 'email', status: envio.status ?? 0 } }, new Error(envio.erro));
      if (!para.length) break;
    }
    return { avisadas, olhando: false, falhas: naoForam.length };
  }

  /**
   * A conversa em que a clínica escreveu depois da última leitura da Ortus e do
   * último aviso, com pelo menos 15 minutos entre um aviso e outro. Já sai
   * marcada como avisada: duas chamadas ao mesmo tempo não mandam dois e-mails.
   */
  private reservar(conversaId: string | null, naoForam: string[]): Promise<Reservada | null> {
    return this.banco.linha<Reservada>(
      `WITH proxima AS (
         SELECT s.id, s.avisado_em, c.nome AS clinica
           FROM suporte_conversas s
           JOIN clinicas c ON c.id = s.clinica_id
          WHERE ($1::uuid IS NULL OR s.id = $1)
            AND s.id <> ALL ($2::uuid[])
            AND s.ultima_da_clinica_em > coalesce(greatest(s.ortus_leu_ate, s.avisado_em), '-infinity')
            AND coalesce(s.avisado_em <= now() - interval '15 minutes', true)
          ORDER BY s.ultima_da_clinica_em DESC
          LIMIT 1
            FOR UPDATE OF s SKIP LOCKED
       )
       UPDATE suporte_conversas s SET avisado_em = now()
         FROM proxima p
        WHERE s.id = p.id
       RETURNING s.id, s.clinica_id, p.clinica, p.avisado_em AS avisado_antes`,
      [conversaId, naoForam],
    );
  }
}
