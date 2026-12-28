import { Injectable } from '@nestjs/common';
import { compare, hash } from 'bcrypt';
import { BancoService, json, type Consulta } from '../banco/banco.service';
import { novoSegredo, resumir } from './token';

const CUSTO = 10;
/** Conferida quando a conta não existe: a resposta demora o mesmo que uma senha errada, e não diz quem tem cadastro. */
const SENHA_DE_NINGUEM = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8jB1kq8GZ8Wq5l3n5J9i0V9xgkqK1e';
const HORA_MS = 60 * 60 * 1000;

export type Conta = {
  id: string;
  email: string;
  confirmada: boolean;
  /** Nome e cargo dados no cadastro. */
  dados: Record<string, unknown>;
};

const CONTA = `id, email, email_confirmed_at IS NOT NULL AS confirmada, raw_user_meta_data AS dados`;

/** E-mail já usado por outra conta. */
export class ContaExiste extends Error {
  constructor() {
    super('Já existe uma conta com este e-mail.');
  }
}

/**
 * As contas (tabela `auth.users`): criar, achar, trocar a senha, apagar.
 *
 * Os métodos aceitam o `db` de uma transação aberta por quem chama. Criar a
 * conta junto com o perfil e o vínculo é uma operação só: se um falha, nada
 * fica pela metade.
 */
@Injectable()
export class ContasService {
  constructor(private readonly banco: BancoService) {}

  porId(id: string, db: Consulta = this.banco): Promise<Conta | null> {
    return db.linha<Conta>(`SELECT ${CONTA} FROM auth.users WHERE id = $1`, [id]);
  }

  porEmail(email: string, db: Consulta = this.banco): Promise<Conta | null> {
    return db.linha<Conta>(`SELECT ${CONTA} FROM auth.users WHERE lower(email) = lower($1)`, [email.trim()]);
  }

  /** `marcas`: o que só o servidor escreve na conta (de que compra ela nasceu). @throws ContaExiste */
  async criar(
    nova: { email: string; senha: string; confirmada?: boolean; dados?: Record<string, unknown>; marcas?: Record<string, unknown> },
    db: Consulta = this.banco,
  ): Promise<Conta> {
    // Sem dizer qual índice: o e-mail tem dois, e com dois cadastros no mesmo instante qualquer um deles pode acusar primeiro.
    const conta = await db.linha<Conta>(
      `INSERT INTO auth.users (email, encrypted_password, email_confirmed_at, raw_user_meta_data, raw_app_meta_data)
       VALUES (lower($1), $2, CASE WHEN $3 THEN now() END, $4, $5)
       ON CONFLICT DO NOTHING
       RETURNING ${CONTA}`,
      [nova.email.trim(), await hash(nova.senha, CUSTO), nova.confirmada ?? true, json(nova.dados ?? {}), json(nova.marcas ?? {})],
    );
    if (!conta) throw new ContaExiste();
    return conta;
  }

  /** As sessões e os links dela vão junto. */
  async apagar(id: string, db: Consulta = this.banco): Promise<void> {
    await db.executar('DELETE FROM auth.users WHERE id = $1', [id]);
  }

  /** Alguém já entrou nesta conta a partir deste endereço (resumo), e ainda está dentro? */
  async jaEntrouDe(email: string, origem: string): Promise<boolean> {
    return (await this.banco.valor<boolean>(
      `SELECT EXISTS (SELECT 1 FROM auth.sessoes s JOIN auth.users u ON u.id = s.user_id WHERE lower(u.email) = lower($1) AND s.origem = $2)`,
      [email.trim(), origem],
    )) === true;
  }

  /** A conta, se a senha confere, com o resumo da senha que valeu. Demora o mesmo com e-mail que não existe. */
  async conferirSenha(email: string, senha: string): Promise<{ conta: Conta; resumo: string } | null> {
    const guardada = await this.banco.linha<Conta & { senha: string | null; bloqueada: boolean }>(
      `SELECT ${CONTA}, encrypted_password AS senha, coalesce(banned_until > now(), false) AS bloqueada
         FROM auth.users WHERE lower(email) = lower($1)`,
      [email.trim()],
    );
    const confere = await compare(senha, guardada?.senha || SENHA_DE_NINGUEM);
    if (!guardada || !guardada.senha || !confere || guardada.bloqueada) return null;
    const { id, confirmada, dados } = guardada;
    return { conta: { id, email: guardada.email, confirmada, dados }, resumo: guardada.senha };
  }

  async mesmaSenha(id: string, senha: string): Promise<boolean> {
    const guardada = await this.banco.valor<string>('SELECT encrypted_password FROM auth.users WHERE id = $1', [id]);
    return Boolean(guardada) && compare(senha, guardada!);
  }

  async trocarSenha(id: string, senha: string, db: Consulta = this.banco): Promise<void> {
    await db.executar('UPDATE auth.users SET encrypted_password = $2, updated_at = now() WHERE id = $1', [id, await hash(senha, CUSTO)]);
  }

  /**
   * Link de uso único para criar a senha. O segredo só existe no que esta
   * função devolve: o banco guarda o resumo. Pedir outro invalida o anterior.
   */
  async criarLinkDeSenha(id: string, { validoMs = HORA_MS }: { validoMs?: number } = {}): Promise<string> {
    const segredo = novoSegredo();
    await this.banco.transacao(async (db) => {
      await db.executar(`DELETE FROM auth.links WHERE user_id = $1 AND tipo = 'senha'`, [id]);
      await db.executar(
        `INSERT INTO auth.links (resumo, user_id, tipo, vence_em) VALUES ($1, $2, 'senha', now() + make_interval(secs => $3))`,
        [resumir(segredo), id, validoMs / 1000],
      );
    });
    return segredo;
  }

  /** Gasta o link e devolve a conta. Abrir o e-mail prova que ele é da pessoa: a conta fica confirmada. */
  async usarLink(segredo: string, db: Consulta): Promise<Conta | null> {
    const id = await db.valor<string>('DELETE FROM auth.links WHERE resumo = $1 AND vence_em > now() RETURNING user_id', [resumir(segredo)]);
    if (!id) return null;
    return db.linha<Conta>(`UPDATE auth.users SET email_confirmed_at = coalesce(email_confirmed_at, now()) WHERE id = $1 RETURNING ${CONTA}`, [id]);
  }
}
