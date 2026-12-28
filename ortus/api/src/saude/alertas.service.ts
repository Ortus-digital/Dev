import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service';
import { origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { emailValido, enviarEmail, pendenciaDoEmail } from '../email/email';
import { emailAlertaCobranca, emailAlertaOperacao } from '../email/modelos';
import { ehDeCobranca, emailsFixos, SEM_DESTINATARIO, semRepetir } from './alertas';

const ORIGEM = 'alertas';

/**
 * Alertas para os donos da plataforma: tudo o que precisa de uma pessoa.
 *
 * Cada alerta é uma linha de `alertas_operacao`, uma por chave. Quem percebe o
 * problema na hora chama `alertarDonos`, que abre a linha e já manda o e-mail.
 * O vigia confere os mesmos problemas a cada passada: manda o que não saiu,
 * repete o aviso enquanto o problema durar e fecha quando acaba.
 */
@Injectable()
export class AlertasService {
  constructor(private readonly banco: BancoService, private readonly registro: RegistroService) {}

  /** Quem recebe os alertas: ALERTA_EMAILS ou, sem ela, o e-mail de login de cada dono da plataforma. */
  async emailsDosDonos(): Promise<string[]> {
    const fixos = emailsFixos();
    if (fixos.length > 0) return fixos;
    try {
      const donos = await this.banco.linhas<{ email: string }>(
        `SELECT u.email
           FROM profissionais p
           JOIN auth.users u ON u.id = p.user_id
          WHERE p.is_super_admin
          ORDER BY p.id`,
      );
      return semRepetir(donos.map((dono) => dono.email).filter(emailValido));
    } catch (erro) {
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'destinatarios' } }, erro);
      return [];
    }
  }

  /**
   * Abre o alerta e avisa os donos agora. Devolve true quando o e-mail saiu (ou
   * já tinha saído antes para esta chave).
   *
   * Nunca lança: quem chama está no meio de um pagamento ou de uma rotina, e o
   * aviso não pode derrubar o trabalho. O que não sair, o vigia manda depois.
   * `detalhe` não leva nome, telefone nem e-mail de cliente.
   */
  async alertarDonos(chave: string, detalhe: string): Promise<boolean> {
    try {
      const texto = detalhe.slice(0, 500);
      await this.banco.executar(
        'INSERT INTO alertas_operacao (chave, detalhe) VALUES ($1, $2) ON CONFLICT (chave) DO NOTHING', [chave, texto],
      );

      const pendencia = pendenciaDoEmail();
      const para = pendencia ? [] : await this.emailsDosDonos();
      if (para.length === 0) {
        await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'sem_envio', chave } }, new Error(pendencia ? `${pendencia}.` : SEM_DESTINATARIO));
        return false;
      }
      // Reserva antes de enviar: o webhook, a página de retorno e o vigia podem chegar juntos.
      const reserva = await this.banco.valor<string>(
        'UPDATE alertas_operacao SET avisado_em = now() WHERE chave = $1 AND avisado_em IS NULL RETURNING avisado_em', [chave],
      );
      if (!reserva) return true;

      const origem = origemParaEmail();
      const pronto = ehDeCobranca(chave)
        ? emailAlertaCobranca({ itens: [texto], origem })
        : emailAlertaOperacao({ voltou: false, itens: [texto], origem });
      const envio = await enviarEmail({ para, ...pronto, categoria: 'alerta' });
      if (envio.ok) return true;
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'email', chave, status: envio.status ?? 0 } }, new Error(envio.erro));
      await this.banco.executar('UPDATE alertas_operacao SET avisado_em = NULL WHERE chave = $1 AND avisado_em = $2', [chave, reserva]);
      return false;
    } catch (erro) {
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'inesperado', chave } }, erro);
      return false;
    }
  }
}
