import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service';
import { ChamadorService, ehSuperAdmin, type Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { origemParaEmail, SEM_ENDERECO } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { enviarEmail, type ResultadoEmail } from '../email/email';
import { emailConviteAceito, emailConviteClinica } from '../email/modelos';
import type { Pessoa } from '../login/pessoa';
import { novoSegredo, resumir } from '../login/token';

type Convite = {
  id: number;
  status: string;
  clinica_ids: number[];
  clinicas: string[];
  convidado_user_id: string | null;
  convidado_email: string;
  convidado_nome: string | null;
  convidante_profissional_id: number | null;
  convidante_nome: string | null;
  cargo: string | null;
  mensagem: string | null;
  email_convite_em: string | null;
  enviado_ha_pouco: boolean;
  email_aceite_em: string | null;
  aceite_hash: string | null;
  email_confirmado_em: string | null;
  email_confirmado_por: string | null;
};

/** O convite já está gravado de qualquer jeito: `enviado` diz só do e-mail. */
export type Aviso = { enviado: true; repetido?: true } | { enviado: false; erro: string };

type Falha = Extract<ResultadoEmail, { ok: false }>;

/** O motivo técnico vai para o registro de falhas; quem convidou lê o que fazer. */
const naoSaiu = (envio: Falha): Aviso => ({
  enviado: false,
  erro: envio.recusado
    ? 'O endereço de e-mail não foi aceito. Confira se está escrito certo.'
    : 'O e-mail não saiu agora. Tente de novo em alguns minutos.',
});

/** A mesma resposta para "não existe" e "não é seu": não confirma o número de convite alheio. */
const naoEncontrado = () => new Recusa(404, 'Convite não encontrado.');

/**
 * Convites de equipe entre redes. Convidar, confirmar, responder e cancelar
 * são funções do banco, que conferem quem é a pessoa. Os e-mails saem daqui, e
 * o destinatário vem sempre do convite gravado, nunca do pedido.
 *
 * O convite é marcado antes de o e-mail sair, e a marca volta se ele não sair:
 * cada e-mail leva uma chave nova, e dois cliques juntos deixariam a pessoa
 * com um link que já não vale.
 */
@Injectable()
export class ConvitesService {
  constructor(
    private readonly banco: BancoService,
    private readonly chamadores: ChamadorService,
    private readonly registro: RegistroService,
  ) {}

  recebidos(pessoa: Pessoa) {
    return this.banco.comoPessoa(pessoa, (db) => db.linhas(
      'SELECT id, status, criado_em, expires_at, convidante_nome, cargo, mensagem, clinicas, rede_nome FROM meus_convites()',
    ));
  }

  convidar(pessoa: Pessoa, convite: { email: string; clinicas: number[] | null; cargo: string | null; mensagem: string | null }) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor(
      'SELECT equipe_convidar($1, $2, $3, $4)', [convite.email, convite.clinicas, convite.cargo, convite.mensagem],
    ));
  }

  /** `chave`: a do link que chegou no e-mail do convite. */
  confirmar(pessoa: Pessoa, id: number, chave: string) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor('SELECT equipe_confirmar_email($1, $2)', [id, chave]));
  }

  responder(pessoa: Pessoa, id: number, aceitar: boolean) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor('SELECT equipe_responder_convite($1, $2)', [id, aceitar]));
  }

  cancelar(pessoa: Pessoa, id: number) {
    return this.banco.comoPessoa(pessoa, (db) => db.valor('SELECT equipe_cancelar_convite($1)', [id]));
  }

  /** O e-mail com o link que libera a resposta. Pede quem convidou, ou quem administra todas as unidades do convite. */
  async avisarConvidado(chamador: Chamador, id: number): Promise<Aviso> {
    const convite = await this.ler(id);
    if (!convite || !(await this.cuidaDo(convite, chamador))) throw naoEncontrado();
    if (convite.status !== 'pendente') throw new Recusa(409, 'Este convite já foi respondido.', { enviado: false });
    if (convite.enviado_ha_pouco) return { enviado: true, repetido: true };
    const origem = origemParaEmail();
    if (!origem) return { enviado: false, erro: SEM_ENDERECO };

    // A chave vai só no e-mail: é ela que prova, no aceite, que quem aceita lê a caixa de entrada do convidado.
    // No banco fica o resumo. Com chave nova, a confirmação feita pelo link anterior não vale mais.
    const chave = novoSegredo();
    const marcadoEm = await this.banco.valor<string>(
      `UPDATE convites_equipe
          SET email_convite_em = now(), aceite_hash = $2, email_confirmado_em = NULL, email_confirmado_por = NULL
        WHERE id = $1 AND status = 'pendente' AND email_convite_em IS NOT DISTINCT FROM $3::timestamptz
        RETURNING email_convite_em`,
      [id, resumir(chave), convite.email_convite_em],
    );
    if (!marcadoEm) return { enviado: true, repetido: true };

    const envio = await enviarEmail({
      para: convite.convidado_email,
      ...emailConviteClinica({
        convidadoNome: convite.convidado_nome,
        convidanteNome: convite.convidante_nome || chamador.prof.nome || 'Um administrador',
        clinicas: convite.clinicas,
        cargo: convite.cargo,
        mensagem: convite.mensagem,
        linkConvite: `${origem}/convite?id=${id}&chave=${chave}`,
      }),
      categoria: 'convite',
    });
    if (envio.ok) return { enviado: true };

    // Sem resposta da Resend o e-mail pode ter saído, então a chave nova fica; só libera o reenvio.
    await this.voltarAtras('convite', envio, () => this.banco.executar(
      `UPDATE convites_equipe
          SET email_convite_em = $3,
              aceite_hash = CASE WHEN $4 THEN aceite_hash ELSE $5 END,
              email_confirmado_em = CASE WHEN $4 THEN email_confirmado_em ELSE $6 END,
              email_confirmado_por = CASE WHEN $4 THEN email_confirmado_por ELSE $7 END
        WHERE id = $1 AND email_convite_em = $2`,
      [id, marcadoEm, convite.email_convite_em, envio.incerto === true, convite.aceite_hash, convite.email_confirmado_em, convite.email_confirmado_por],
    ));
    return naoSaiu(envio);
  }

  /** O próprio convidado, depois de aceitar, avisa quem convidou. */
  async avisarQuemConvidou(chamador: Chamador, id: number): Promise<Aviso> {
    const convite = await this.ler(id);
    const meu = convite && (convite.convidado_user_id === chamador.userId
      || (chamador.email !== null && convite.convidado_email.toLowerCase() === chamador.email.toLowerCase()));
    if (!convite || !meu) throw naoEncontrado();
    if (convite.status !== 'aceito') throw new Recusa(409, 'O convite ainda não foi aceito.', { enviado: false });
    if (convite.email_aceite_em) return { enviado: true, repetido: true };

    const convidante = await this.banco.linha<{ nome: string | null; email: string | null }>(
      'SELECT p.nome, u.email FROM profissionais p LEFT JOIN auth.users u ON u.id = p.user_id WHERE p.id = $1',
      [convite.convidante_profissional_id],
    );
    if (!convidante) return { enviado: false, erro: 'Quem convidou não está mais no sistema.' };
    if (!convidante.email) return { enviado: false, erro: 'Quem convidou não tem e-mail de acesso.' };

    const marcadoEm = await this.banco.valor<string>(
      'UPDATE convites_equipe SET email_aceite_em = now() WHERE id = $1 AND email_aceite_em IS NULL RETURNING email_aceite_em', [id],
    );
    if (!marcadoEm) return { enviado: true, repetido: true };

    const envio = await enviarEmail({
      para: convidante.email,
      ...emailConviteAceito({
        convidanteNome: convidante.nome,
        convidadoNome: convite.convidado_nome || chamador.prof.nome || 'A pessoa convidada',
        clinicas: convite.clinicas,
        origem: origemParaEmail(),
      }),
      categoria: 'convite_aceito',
    });
    if (envio.ok) return { enviado: true };
    await this.voltarAtras('aceito', envio, () => this.banco.executar(
      'UPDATE convites_equipe SET email_aceite_em = NULL WHERE id = $1 AND email_aceite_em = $2', [id, marcadoEm],
    ));
    return naoSaiu(envio);
  }

  private ler(id: number): Promise<Convite | null> {
    return this.banco.linha<Convite>(
      `SELECT c.id, c.status, c.clinica_ids, c.convidado_user_id, c.convidado_email, c.convidado_nome,
              c.convidante_profissional_id, c.convidante_nome, c.cargo, c.mensagem,
              c.email_convite_em, coalesce(c.email_convite_em > now() - interval '10 minutes', false) AS enviado_ha_pouco,
              c.email_aceite_em, c.aceite_hash, c.email_confirmado_em, c.email_confirmado_por,
              array(SELECT cl.nome FROM clinicas cl WHERE cl.id = ANY (c.clinica_ids) ORDER BY cl.nome) AS clinicas
         FROM convites_equipe c
        WHERE c.id = $1`,
      [id],
    );
  }

  private async cuidaDo(convite: Convite, chamador: Chamador): Promise<boolean> {
    if (ehSuperAdmin(chamador) || convite.convidante_profissional_id === chamador.prof.id) return true;
    const administradas = await this.chamadores.administra(chamador);
    return convite.clinica_ids.length > 0 && convite.clinica_ids.every((c) => administradas.has(String(c)));
  }

  /** O e-mail não saiu: guarda o motivo e tira a marca, para dar para tentar de novo. */
  private async voltarAtras(evento: 'convite' | 'aceito', envio: Falha, desmarcar: () => Promise<unknown>): Promise<void> {
    const origem = 'api/convites/notificar';
    await this.registro.falha({ origem, extra: { evento, status: envio.status ?? 0 } }, new Error(envio.erro));
    await desmarcar().catch((erro) => this.registro.falha({ origem, extra: { evento, etapa: 'desfazer' } }, erro));
  }
}
