import { Injectable } from '@nestjs/common';
import { MENSAGENS_POR_VEZ, type ConversaSuporte, type MensagemSuporte } from '@/lib/conversasRegras';
import { BancoService } from '../banco/banco.service';
import type { Pessoa } from '../login/pessoa';

const MENSAGEM = 'id, conversa_id, lado, autor_nome, autor_user_id, texto, created_at';

/**
 * A conversa de cada clínica com o suporte da Ortus.
 *
 * Tudo roda com a identidade de quem pediu: só a própria clínica e os donos da
 * plataforma leem e escrevem. O lado (clínica ou Ortus), o autor e a hora de
 * cada mensagem é o banco que põe.
 */
@Injectable()
export class SuporteService {
  constructor(private readonly banco: BancoService) {}

  /** O id da conversa da clínica, que nasce no primeiro acesso. Só quem trabalha nela abre. */
  abrir(pessoa: Pessoa, clinicaId: number): Promise<string | null> {
    return this.banco.comoPessoa(pessoa, (db) => db.valor<string>('SELECT suporte_abrir($1)', [clinicaId]));
  }

  /** As que já têm mensagem, da mais recente para a mais antiga. */
  conversas(pessoa: Pessoa): Promise<ConversaSuporte[]> {
    return this.banco.comoPessoa(pessoa, (db) => db.linhas<ConversaSuporte>(
      `SELECT s.id, s.clinica_id, s.ultima_mensagem_em, s.ultima_da_clinica_em, s.ultima_da_ortus_em,
              s.clinica_leu_ate, s.ortus_leu_ate, jsonb_build_object('nome', c.nome) AS clinicas
         FROM suporte_conversas s
         JOIN clinicas c ON c.id = s.clinica_id
        WHERE s.ultima_mensagem_em IS NOT NULL
        ORDER BY s.ultima_mensagem_em DESC
        LIMIT 300`,
    ));
  }

  /** Quando a Ortus escreveu e até onde a clínica leu. `null` = a clínica nunca abriu a conversa. */
  leitura(pessoa: Pessoa, clinicaId: number): Promise<Pick<ConversaSuporte, 'ultima_da_ortus_em' | 'clinica_leu_ate'> | null> {
    return this.banco.comoPessoa(pessoa, (db) => db.linha(
      'SELECT ultima_da_ortus_em, clinica_leu_ate FROM suporte_conversas WHERE clinica_id = $1', [clinicaId],
    ));
  }

  /** As últimas mensagens, da mais antiga para a mais nova: todas, só as de depois de um instante ou só as de antes. */
  async mensagens(pessoa: Pessoa, conversaId: string, desde?: string, antes?: string): Promise<MensagemSuporte[]> {
    const linhas = await this.banco.comoPessoa(pessoa, (db) => db.linhas<MensagemSuporte>(
      `SELECT ${MENSAGEM}
         FROM suporte_mensagens
        WHERE conversa_id = $1
          AND ($2::timestamptz IS NULL OR created_at > $2)
          AND ($3::timestamptz IS NULL OR created_at < $3)
        ORDER BY created_at DESC
        LIMIT $4`,
      [conversaId, desde ?? null, antes ?? null, MENSAGENS_POR_VEZ],
    ));
    return linhas.reverse();
  }

  escrever(pessoa: Pessoa, conversaId: string, texto: string): Promise<MensagemSuporte | null> {
    return this.banco.comoPessoa(pessoa, (db) => db.linha<MensagemSuporte>(
      `INSERT INTO suporte_mensagens (conversa_id, texto) VALUES ($1, $2) RETURNING ${MENSAGEM}`, [conversaId, texto],
    ));
  }

  async marcarLida(pessoa: Pessoa, conversaId: string): Promise<void> {
    await this.banco.comoPessoa(pessoa, (db) => db.executar('SELECT suporte_marcar_lido($1)', [conversaId]));
  }

  /** Alguém da Ortus está com o painel de suporte aberto: a clínica que escrever agora não gera e-mail. */
  async baterPresenca(pessoa: Pessoa): Promise<void> {
    await this.banco.comoPessoa(pessoa, (db) => db.executar('SELECT suporte_presenca_bater()'));
  }

  /** Trabalha na clínica desta conversa? */
  async ehDaClinica(profissionalId: number, conversaId: string): Promise<boolean> {
    return (await this.banco.valor<boolean>(
      `SELECT EXISTS (SELECT 1
                        FROM suporte_conversas s
                        JOIN profissionais_clinicas pc ON pc.clinica_id = s.clinica_id
                       WHERE s.id = $1 AND pc.profissional_id = $2)`,
      [conversaId, profissionalId],
    )) === true;
  }
}
