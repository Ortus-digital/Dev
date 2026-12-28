import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { BancoService, type Consulta } from '../banco/banco.service';
import { Recusa } from '../comum/erros';
import { LimitesService, resumoDaOrigem, resumoDoEmail } from '../comum/limites.service';
import { RegistroService } from '../comum/registro.service';
import { ContasService, type Conta } from './contas.service';
import type { Pessoa } from './pessoa';
import { DIAS_SEM_USO, FOLGA_DA_TROCA_SEGUNDOS, novoSegredo, PASSE_SEGUNDOS, resumir, SENHA_MAXIMA_BYTES, SENHA_MINIMA } from './token';

/** O que a tela guarda depois de entrar. */
export type Entrada = {
  access_token: string;
  refresh_token: string;
  token_type: 'bearer';
  expires_in: number;
  /** Em segundos, no relógio do servidor. */
  expires_at: number;
  user: { id: string; email: string };
};

type Passe = { sub: string; email: string; sid: string };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const QUINZE_MINUTOS = 15 * 60;
/** Conferir senha é conta pesada de propósito: poucas por vez, e fila curta, para não tomar o processador das clínicas. */
const CONFERINDO_JUNTAS = 2;
const NA_FILA = 40;
/** Uma sessão encerrada em outro aparelho para de valer aqui em, no máximo, este tempo. */
const LEMBRAR_SESSAO_MS = 10_000;
const DIA_MS = 24 * 60 * 60 * 1000;

const SENHA_ERRADA = () => new Recusa(400, 'E-mail ou senha incorretos.', { code: 'invalid_credentials' });
const CHAVE_INVALIDA = () => new Recusa(400, 'Seu acesso terminou. Entre de novo.', { code: 'refresh_token_not_found' });

/**
 * Entrar, continuar dentro e sair.
 *
 * Quem entra recebe duas coisas: um passe (JWT) que vai em cada pedido e vale
 * uma hora, e uma chave que troca o passe vencido por outro. A chave vale uma
 * vez: cada troca entrega a próxima, e a sessão tem uma viva por vez. Se
 * aparece outra (a antiga, depois que a seguinte já foi usada, ou uma que foi
 * posta de lado), é porque há duas cópias: a sessão acaba para as duas.
 */
@Injectable()
export class LoginService implements OnApplicationBootstrap, OnModuleDestroy {
  /** Sessão → até quando não é preciso perguntar de novo ao banco. */
  private readonly vistas = new Map<string, number>();

  private faxina?: NodeJS.Timeout;

  private conferindo = 0;

  private readonly fila: (() => void)[] = [];

  constructor(
    private readonly banco: BancoService,
    private readonly contas: ContasService,
    private readonly jwt: JwtService,
    private readonly limites: LimitesService,
    private readonly registro: RegistroService,
  ) {}

  onApplicationBootstrap(): void {
    this.faxina = setInterval(() => void this.limpar(), DIA_MS);
    this.faxina.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.faxina);
  }

  async entrar(req: Request, email: string, senha: string): Promise<Entrada> {
    // O Postgres e o JavaScript não concordam em toda letra ao passar para minúscula: com uma de fora do ASCII, a conta
    // seria a mesma e o limite, outro. Nenhuma conta nasce com e-mail assim.
    if (!/^[\x21-\x7e]+$/.test(email)) throw SENHA_ERRADA();
    const origem = resumoDaOrigem(req);
    const dono = resumoDoEmail(email);
    const limites: [string, number][] = [[`entrar:par:${origem}:${dono}`, 10], [`entrar:ip:${origem}`, 60]];
    // O limite da conta não vale para o endereço de onde ela já entrou: senão um estranho, de vários endereços, deixaria a
    // pessoa para fora do próprio sistema.
    if (!(await this.contas.jaEntrouDe(email, origem))) limites.push([`entrar:email:${dono}`, 50]);
    // Conta antes de conferir: tentativas juntas não passam todas. E nesta ordem: quem parou no limite do próprio endereço
    // não gasta o da conta.
    for (const [chave, maximo] of limites) {
      if (!(await this.limites.consumir(chave, maximo, QUINZE_MINUTOS))) {
        throw new Recusa(429, 'Muitas tentativas em pouco tempo. Espere quinze minutos ou use "Esqueci a senha".', { code: 'over_request_rate_limit' });
      }
    }
    const conferida = await this.naVez(() => this.contas.conferirSenha(email, senha));
    if (!conferida) throw SENHA_ERRADA();
    // Quem acerta não gasta: a recepção inteira sai pelo mesmo endereço e entra de manhã ao mesmo tempo.
    await this.limites.devolver(limites.map(([chave]) => chave));
    const { conta, resumo } = conferida;
    if (!conta.confirmada) throw new Recusa(400, 'Confirme o seu e-mail antes de entrar.', { code: 'email_not_confirmed' });
    return this.banco.transacao((db) => this.abrirSessao(conta, origem, db, resumo));
  }

  /** O link do e-mail ("Esqueci a senha", primeiro acesso) vale por uma senha: a pessoa já entra e escolhe a nova. */
  async entrarPeloLink(req: Request, segredo: string): Promise<Entrada> {
    return this.banco.transacao(async (db) => {
      const conta = await this.contas.usarLink(segredo, db);
      if (!conta) throw new Recusa(403, 'Este link não vale mais. Peça outro.', { code: 'otp_expired' });
      return this.abrirSessao(conta, resumoDaOrigem(req), db);
    });
  }

  /** Troca a chave por um passe novo e pela chave seguinte. */
  async renovar(chave: string): Promise<Entrada> {
    const resumo = resumir(chave);
    const entrada = await this.banco.transacao(async (db) => {
      const atual = await db.linha<{ sessao_id: string; id: string; email: string; anulada: boolean; trocada: boolean; na_folga: boolean; parada: boolean }>(
        `SELECT s.id AS sessao_id, u.id, u.email,
                c.anulada_em IS NOT NULL AS anulada,
                c.trocada_em IS NOT NULL AS trocada,
                coalesce(c.trocada_em > now() - make_interval(secs => $2), false) AS na_folga,
                s.usada_em < now() - make_interval(days => $3) AS parada
           FROM auth.chaves c
           JOIN auth.sessoes s ON s.id = c.sessao_id
           JOIN auth.users u ON u.id = s.user_id
          WHERE c.resumo = $1 AND coalesce(u.banned_until < now(), true)
            FOR UPDATE OF s, c`,
        [resumo, FOLGA_DA_TROCA_SEGUNDOS, DIAS_SEM_USO],
      );
      if (!atual) return null;
      // Já trocada: vale se foi agora há pouco, ou se a que a substituiu nunca chegou a ser usada (a resposta se perdeu).
      const copiada = atual.anulada || (atual.trocada && !atual.na_folga && (await db.valor<boolean>(
        'SELECT EXISTS (SELECT 1 FROM auth.chaves WHERE mae = $1 AND trocada_em IS NOT NULL)', [resumo],
      )) === true);
      if (atual.parada || copiada) {
        await db.executar('DELETE FROM auth.sessoes WHERE id = $1', [atual.sessao_id]);
        return null;
      }
      // A que ninguém usou até agora se perdeu no caminho, ou está com outra pessoa. Se ela aparecer, há duas cópias.
      await db.executar(
        `UPDATE auth.chaves SET anulada_em = now()
          WHERE sessao_id = $1 AND resumo <> $2 AND trocada_em IS NULL AND anulada_em IS NULL
            AND criada_em < now() - make_interval(secs => $3)`,
        [atual.sessao_id, resumo, FOLGA_DA_TROCA_SEGUNDOS],
      );
      await db.executar('UPDATE auth.chaves SET trocada_em = coalesce(trocada_em, now()) WHERE resumo = $1', [resumo]);
      await db.executar('UPDATE auth.sessoes SET usada_em = now() WHERE id = $1', [atual.sessao_id]);
      return this.entregar(atual, atual.sessao_id, resumo, db);
    });
    // Fora da transação: a sessão apagada acima tem de continuar apagada.
    if (!entrada) throw CHAVE_INVALIDA();
    return entrada;
  }

  /** Sai deste aparelho, ou de todos. */
  async sair(pessoa: Pessoa, { todos = false } = {}): Promise<void> {
    if (todos) await this.banco.executar('DELETE FROM auth.sessoes WHERE user_id = $1', [pessoa.id]);
    else await this.banco.executar('DELETE FROM auth.sessoes WHERE id = $1 AND user_id = $2', [pessoa.sessao, pessoa.id]);
    if (todos) this.vistas.clear();
    else this.vistas.delete(pessoa.sessao);
  }

  async sairPelaChave(chave: string): Promise<void> {
    await this.banco.executar('DELETE FROM auth.sessoes WHERE id = (SELECT sessao_id FROM auth.chaves WHERE resumo = $1)', [resumir(chave)]);
  }

  /** A senha nova vale já, e os outros aparelhos saem: quem trocou a senha pode estar tirando alguém. */
  async trocarSenha(pessoa: Pessoa, senha: string): Promise<void> {
    if (senha.length < SENHA_MINIMA || !/[A-Za-z]/.test(senha) || !/[0-9]/.test(senha)) {
      throw new Recusa(422, `Use pelo menos ${SENHA_MINIMA} caracteres, com letras e números.`, { code: 'weak_password' });
    }
    if (Buffer.byteLength(senha) > SENHA_MAXIMA_BYTES) throw new Recusa(422, 'Esta senha é longa demais. Use até 70 caracteres.', { code: 'weak_password' });
    if (await this.contas.mesmaSenha(pessoa.id, senha)) throw new Recusa(422, 'A senha nova precisa ser diferente da atual.', { code: 'same_password' });
    await this.banco.transacao(async (db) => {
      await this.contas.trocarSenha(pessoa.id, senha, db);
      await db.executar('DELETE FROM auth.sessoes WHERE user_id = $1 AND id <> $2', [pessoa.id, pessoa.sessao]);
      await db.executar('DELETE FROM auth.links WHERE user_id = $1', [pessoa.id]);
    });
    this.vistas.clear();
  }

  /** Quem é, pelo passe. `null` = passe vencido ou falso, ou sessão encerrada. */
  async pessoaDoPasse(passe: string): Promise<Pessoa | null> {
    let lido: Passe;
    try {
      lido = await this.jwt.verifyAsync<Passe>(passe);
    } catch {
      return null;
    }
    if (!UUID.test(lido.sub ?? '') || !UUID.test(lido.sid ?? '') || !(await this.sessaoAberta(lido.sid))) return null;
    return { id: lido.sub, email: lido.email ?? null, sessao: lido.sid };
  }

  private async sessaoAberta(id: string): Promise<boolean> {
    const agora = Date.now();
    if ((this.vistas.get(id) ?? 0) > agora) return true;
    const aberta = (await this.banco.valor<boolean>('SELECT true FROM auth.sessoes WHERE id = $1', [id])) === true;
    if (this.vistas.size > 5_000) this.vistas.clear();
    if (aberta) this.vistas.set(id, agora + LEMBRAR_SESSAO_MS);
    else this.vistas.delete(id);
    return aberta;
  }

  /** `senhaConferida`: o resumo com que a senha digitada bateu. Se a senha mudou nesse meio-tempo, quem sabe a antiga não entra. */
  private async abrirSessao(conta: Conta, origem: string, db: Consulta, senhaConferida: string | null = null): Promise<Entrada> {
    const vale = await db.executar(
      'UPDATE auth.users SET last_sign_in_at = now() WHERE id = $1 AND ($2::text IS NULL OR encrypted_password = $2)', [conta.id, senhaConferida],
    );
    if (!vale) throw SENHA_ERRADA();
    const sessao = (await db.valor<string>('INSERT INTO auth.sessoes (user_id, origem) VALUES ($1, $2) RETURNING id', [conta.id, origem]))!;
    return this.entregar(conta, sessao, null, db);
  }

  private async naVez<T>(fn: () => Promise<T>): Promise<T> {
    if (this.conferindo < CONFERINDO_JUNTAS) this.conferindo += 1;
    else if (this.fila.length >= NA_FILA) throw new Recusa(503, 'Muita gente entrando ao mesmo tempo. Tente de novo em instantes.', { code: 'sem_vaga' });
    // Quem termina passa a vez direto para o próximo: a conta de quantos estão conferindo não muda.
    else await new Promise<void>((chegou) => { this.fila.push(chegou); });
    try {
      return await fn();
    } finally {
      const proximo = this.fila.shift();
      if (proximo) proximo();
      else this.conferindo -= 1;
    }
  }

  private async entregar(conta: Pick<Conta, 'id' | 'email'>, sessao: string, mae: string | null, db: Consulta): Promise<Entrada> {
    const chave = novoSegredo();
    await db.executar('INSERT INTO auth.chaves (resumo, sessao_id, mae) VALUES ($1, $2, $3)', [resumir(chave), sessao, mae]);
    const passe: Passe = { sub: conta.id, email: conta.email, sid: sessao };
    return {
      access_token: await this.jwt.signAsync(passe, { expiresIn: PASSE_SEGUNDOS }),
      refresh_token: chave,
      token_type: 'bearer',
      expires_in: PASSE_SEGUNDOS,
      expires_at: Math.floor(Date.now() / 1000) + PASSE_SEGUNDOS,
      user: { id: conta.id, email: conta.email },
    };
  }

  /** Uma vez por dia: aparelhos parados há muito tempo, chaves já trocadas e links vencidos. */
  private async limpar(): Promise<void> {
    try {
      await this.banco.executar('DELETE FROM auth.sessoes WHERE usada_em < now() - make_interval(days => $1)', [DIAS_SEM_USO]);
      await this.banco.executar(`DELETE FROM auth.chaves WHERE coalesce(trocada_em, anulada_em) < now() - interval '30 days'`);
      await this.banco.executar('DELETE FROM auth.links WHERE vence_em < now()');
    } catch (erro) {
      await this.registro.falha({ origem: 'login/faxina' }, erro);
    }
  }
}
