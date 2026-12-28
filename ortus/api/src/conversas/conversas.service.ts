import { Injectable } from '@nestjs/common';
import { MENSAGENS_POR_VEZ, type Canal, type MensagemEquipe } from '@/lib/conversasRegras';
import { BancoService } from '../banco/banco.service';
import { Recusa } from '../comum/erros';
import type { Pessoa } from '../login/pessoa';

const CANAL = 'id, clinica_id, nome, geral, arquivado, created_at';
const MENSAGEM = 'id, canal_id, autor_id, texto, created_at';

/**
 * O chat da equipe da clínica.
 *
 * Tudo roda com a identidade de quem pediu: só quem trabalha na clínica lê e
 * escreve (o dono da plataforma não entra), só quem a administra mexe nos
 * canais e cada um apaga só o que escreveu. O autor é o banco que põe.
 */
@Injectable()
export class ConversasService {
  constructor(private readonly banco: BancoService) {}

  canais(pessoa: Pessoa, clinicaId: number): Promise<Canal[]> {
    return this.banco.comoPessoa(pessoa, (db) => db.linhas<Canal>(
      `SELECT ${CANAL} FROM conversa_canais WHERE clinica_id = $1 AND NOT arquivado ORDER BY geral DESC, nome`, [clinicaId],
    ));
  }

  criarCanal(pessoa: Pessoa, clinicaId: number, nome: string): Promise<Canal | null> {
    return this.banco.comoPessoa(pessoa, (db) => db.linha<Canal>(
      `INSERT INTO conversa_canais (clinica_id, nome) VALUES ($1, $2) RETURNING ${CANAL}`, [clinicaId, nome],
    ));
  }

  async arquivarCanal(pessoa: Pessoa, canalId: string): Promise<void> {
    const mudou = await this.banco.comoPessoa(pessoa, (db) => db.executar('UPDATE conversa_canais SET arquivado = true WHERE id = $1', [canalId]));
    // A regra de acesso recusa em silêncio: nenhuma linha é "não".
    if (!mudou) throw new Recusa(403, 'O canal não foi arquivado. Só quem administra a clínica pode arquivar.', { code: '42501' });
  }

  /** As últimas mensagens do canal, da mais antiga para a mais nova: todas, só as de depois de um instante ou só as de antes. */
  async mensagens(pessoa: Pessoa, canalId: string, desde?: string, antes?: string): Promise<MensagemEquipe[]> {
    const linhas = await this.banco.comoPessoa(pessoa, (db) => db.linhas<MensagemEquipe>(
      `SELECT ${MENSAGEM}
         FROM conversa_mensagens
        WHERE canal_id = $1
          AND ($2::timestamptz IS NULL OR created_at > $2)
          AND ($3::timestamptz IS NULL OR created_at < $3)
        ORDER BY created_at DESC
        LIMIT $4`,
      [canalId, desde ?? null, antes ?? null, MENSAGENS_POR_VEZ],
    ));
    return linhas.reverse();
  }

  async escrever(pessoa: Pessoa, canalId: string, texto: string): Promise<MensagemEquipe> {
    // A clínica é a do canal, e não a que o navegador diz: é por ela que o banco confere se a assinatura deixa gravar.
    const mensagem = await this.banco.comoPessoa(pessoa, (db) => db.linha<MensagemEquipe>(
      `INSERT INTO conversa_mensagens (canal_id, clinica_id, texto)
       SELECT c.id, c.clinica_id, $2 FROM conversa_canais c WHERE c.id = $1
       RETURNING ${MENSAGEM}`,
      [canalId, texto],
    ));
    if (!mensagem) throw new Recusa(404, 'Este canal não existe mais. Atualize a tela.', { code: 'P0001' });
    return mensagem;
  }

  async apagarMensagem(pessoa: Pessoa, mensagemId: string): Promise<void> {
    const saiu = await this.banco.comoPessoa(pessoa, (db) => db.executar('DELETE FROM conversa_mensagens WHERE id = $1', [mensagemId]));
    if (!saiu) throw new Recusa(404, 'A mensagem não foi apagada. Atualize a tela e tente de novo.', { code: 'P0001' });
  }

  async marcarLido(pessoa: Pessoa, canalId: string): Promise<void> {
    await this.banco.comoPessoa(pessoa, (db) => db.executar(
      `INSERT INTO conversa_leituras (canal_id, clinica_id, profissional_id)
       SELECT c.id, c.clinica_id, meu_profissional_id() FROM conversa_canais c WHERE c.id = $1
       ON CONFLICT (canal_id, profissional_id) DO UPDATE SET lido_ate = now()`,
      [canalId],
    ));
  }

  /** Por canal da clínica. As próprias mensagens não contam. */
  naoLidas(pessoa: Pessoa, clinicaId: number): Promise<{ canal_id: string; nao_lidas: number }[]> {
    return this.banco.comoPessoa(pessoa, (db) => db.linhas('SELECT canal_id, nao_lidas FROM conversas_nao_lidas($1)', [clinicaId]));
  }
}
