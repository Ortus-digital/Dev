import { Injectable } from '@nestjs/common';
import { ACESSO_GOOGLE_RETIRADO } from '@/lib/googleTextos';
import { BancoService } from '../banco/banco.service';
import { cifrar, decifrar } from '../comum/cifra';
import { novoSegredo, resumir } from '../login/token';
import { ehClienteDeTeste, enderecosGoogle, ErroGoogle, urlDeRetorno } from './regras';

const ESCOPOS = 'openid email https://www.googleapis.com/auth/calendar.events';

export type ConfigGoogle = { ativo: boolean; clientId: string; clientSecret: string };
export type Conexao = { profissional_id: number; refresh_token_cifrado: string; calendario_id: string; ativo: boolean };
export type RespostaDoGoogle = { status: number; dados: Record<string, unknown> };

/** Só a pessoa resolve, conectando de novo: repetir a chamada não muda nada. */
export class AcessoRetirado extends ErroGoogle {
  constructor() {
    super(ACESSO_GOOGLE_RETIRADO);
  }
}

/** A pessoa voltou do Google sem marcar a permissão da agenda: a conta liga, mas nenhuma consulta iria para lá. */
export class SemPermissaoDaAgenda extends ErroGoogle {
  constructor() {
    super('Faltou marcar a permissão da agenda na tela do Google.');
  }
}

/** Marca (em ultimo_erro) do evento que continua no Google porque a pessoa desligou a conexão. Sai quando ela ligar de novo. */
export const FICOU_NO_GOOGLE = 'ficou_no_google';

/** Ligada e com o que precisa para falar com o Google. */
export const prontaParaUsar = (cfg: ConfigGoogle | null): cfg is ConfigGoogle & { ativo: true } =>
  Boolean(cfg?.ativo && (cfg.clientSecret || ehClienteDeTeste(cfg.clientId)));

async function postForm(url: string, campos: Record<string, string>): Promise<RespostaDoGoogle> {
  const r = await fetch(url, { method: 'POST', body: new URLSearchParams(campos), signal: AbortSignal.timeout(15_000) });
  return { status: r.status, dados: (await r.json().catch(() => ({}))) as Record<string, unknown> };
}

/**
 * A agenda do Google de cada profissional: ligar, desligar e chamar a
 * Calendar API em nome dela.
 *
 * A equipe da Ortus cola o Client ID e o segredo em Integrações
 * (plataforma_integracoes) e cada profissional liga a própria conta. O segredo
 * e a chave de renovação ficam cifrados no banco. Nada daqui roda dentro de
 * transação: toda chamada ao Google é rede.
 */
@Injectable()
export class ConexaoService {
  /** Passe de acesso por conexão (e não por profissional): quem liga outra conta não reaproveita o passe da anterior. */
  private readonly passes = new Map<string, { passe: string; expira: number }>();

  constructor(private readonly banco: BancoService) {}

  /** `null` = ninguém preencheu ainda. */
  async config(): Promise<ConfigGoogle | null> {
    const linha = await this.banco.linha<{ ativo: boolean; client_id: string; segredo_cifrado: string | null }>(
      `SELECT ativo, btrim(coalesce(config ->> 'client_id', '')) AS client_id, segredo_cifrado
         FROM plataforma_integracoes WHERE chave = 'google'`,
    );
    if (!linha) return null;
    let clientSecret = '';
    try {
      if (linha.segredo_cifrado) clientSecret = decifrar(linha.segredo_cifrado);
    } catch { /* a chave de cifra mudou: fica sem segredo, e o vigia avisa os donos */ }
    return { ativo: linha.ativo && Boolean(linha.client_id), clientId: linha.client_id, clientSecret };
  }

  private async configPronta(): Promise<ConfigGoogle> {
    const cfg = await this.config();
    if (!prontaParaUsar(cfg)) throw new ErroGoogle('O Google Agenda não está disponível no Ortus agora. Fale com o suporte.');
    return cfg;
  }

  /** O que o perfil mostra. */
  async situacao(profissionalId: number) {
    const cfg = await this.config();
    const con = await this.banco.linha<{ email_google: string | null; bloquear_horarios: boolean; ativo: boolean; ultimo_erro: string | null; created_at: string }>(
      'SELECT email_google, bloquear_horarios, ativo, ultimo_erro, created_at FROM google_conexoes WHERE profissional_id = $1', [profissionalId],
    );
    return {
      integracao: Boolean(cfg?.ativo),
      conectado: Boolean(con),
      ativo: Boolean(con?.ativo),
      email: con?.email_google ?? null,
      bloquear_horarios: con?.bloquear_horarios ?? true,
      ultimo_erro: con?.ultimo_erro ?? null,
      conectado_em: con?.created_at ?? null,
    };
  }

  // ------------------------------------------------------------------- ligar

  /** Começa a conexão: guarda o `state` (só o resumo, por 10 minutos) e devolve o endereço do consentimento. */
  async iniciar(profissionalId: number, usuarioId: string, origem: string): Promise<{ url: string; estado: string }> {
    const cfg = await this.configPronta();
    const estado = novoSegredo();
    await this.banco.executar('DELETE FROM google_oauth_estados WHERE expira_em < now()');
    await this.banco.executar(
      'INSERT INTO google_oauth_estados (estado_hash, profissional_id, usuario_id) VALUES ($1, $2, $3)', [resumir(estado), profissionalId, usuarioId],
    );
    const busca = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: urlDeRetorno(origem),
      response_type: 'code',
      scope: ESCOPOS,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: estado,
    });
    return { url: `${enderecosGoogle(cfg.clientId).consentimento}?${busca}`, estado };
  }

  /**
   * Volta do Google: gasta o `state`, troca o código pela chave de renovação e
   * põe na fila as consultas da pessoa. Devolve de quem é a conexão e as
   * clínicas que têm o que enviar.
   */
  async concluir(estado: string, codigo: string, origem: string): Promise<{ profissionalId: number; clinicaIds: number[] }> {
    // Apagar e ler são um comando só: o mesmo `state` não serve duas vezes, nem ao mesmo tempo.
    const pedido = await this.banco.linha<{ profissional_id: number; usuario_id: string; vale: boolean }>(
      `DELETE FROM google_oauth_estados WHERE estado_hash = $1
       RETURNING profissional_id, usuario_id, expira_em > now() AS vale`,
      [resumir(estado)],
    );
    if (!pedido?.vale) throw new ErroGoogle('O pedido de conexão expirou. Tente de novo.');
    const cfg = await this.configPronta();
    const google = enderecosGoogle(cfg.clientId);
    const troca = await postForm(google.token, {
      code: codigo,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: urlDeRetorno(origem),
      grant_type: 'authorization_code',
    });
    const renovacao = String(troca.dados.refresh_token || '');
    const passe = String(troca.dados.access_token || '');
    if (troca.status !== 200 || !renovacao) throw new ErroGoogle('O Google não liberou o acesso à agenda. Tente de novo.');
    // A resposta diz o que a pessoa permitiu. Sem a agenda, a conexão que já funcionava fica como estava.
    const permitido = String(troca.dados.scope || '');
    if (permitido && !permitido.includes('/auth/calendar')) throw new SemPermissaoDaAgenda();

    let email: string | null = null;
    try {
      const r = await fetch(google.conta, { headers: { Authorization: `Bearer ${passe}` }, signal: AbortSignal.timeout(10_000) });
      if (r.ok) email = String(((await r.json()) as { email?: string }).email || '') || null;
    } catch { /* sem o e-mail a conexão vale do mesmo jeito */ }

    const cifrada = cifrar(renovacao);
    const clinicaIds = await this.guardar(pedido.profissional_id, pedido.usuario_id, email, cifrada);
    if (passe) this.passes.set(cifrada, { passe, expira: Date.now() + 50 * 60_000 });
    return { profissionalId: pedido.profissional_id, clinicaIds };
  }

  /** A conexão e a fila nascem juntas. Devolve as clínicas que têm o que enviar. */
  private guardar(profissionalId: number, usuarioId: string, email: string | null, renovacaoCifrada: string): Promise<number[]> {
    return this.banco.transacao(async (db) => {
      await db.executar(
        `INSERT INTO google_conexoes (profissional_id, usuario_id, email_google, refresh_token_cifrado)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (profissional_id) DO UPDATE
            SET usuario_id = EXCLUDED.usuario_id, email_google = EXCLUDED.email_google,
                refresh_token_cifrado = EXCLUDED.refresh_token_cifrado,
                ativo = true, ultima_leitura_em = NULL, ultimo_erro = NULL, updated_at = now()`,
        [profissionalId, usuarioId, email, renovacaoCifrada],
      );
      // As consultas de agora em diante, da mais próxima para a mais distante.
      const futuras = await db.linhas<{ clinica_id: number }>(
        `INSERT INTO google_fila (agendamento_id, clinica_id)
         SELECT id, clinica_id
           FROM agendamentos
          WHERE profissional_id = $1 AND data_hora >= now() - interval '1 day' AND status IS DISTINCT FROM 'cancelado'
          ORDER BY data_hora, id
         RETURNING clinica_id`,
        [profissionalId],
      );
      // E os eventos que ficaram na agenda dela de consultas que, enquanto estava desligada, foram canceladas, apagadas,
      // passadas a outro profissional ou são de uma clínica de que ela saiu: a fila tira cada um. Se ela ligou outra
      // conta do Google, o evento não existe lá e a fila só fecha a linha.
      const sobras = await db.linhas<{ clinica_id: number }>(
        `WITH sobras AS (
           UPDATE google_eventos e
              SET estado = 'pendente', ultimo_erro = NULL
            WHERE e.profissional_id = $1 AND e.google_event_id IS NOT NULL
              AND (e.estado <> 'removido' OR e.ultimo_erro = $2)
              AND NOT EXISTS (
                    SELECT 1
                      FROM agendamentos a
                      JOIN profissionais_clinicas pc ON pc.profissional_id = a.profissional_id AND pc.clinica_id = a.clinica_id
                     WHERE a.id = e.agendamento_id AND a.profissional_id = e.profissional_id AND a.status IS DISTINCT FROM 'cancelado')
           RETURNING e.agendamento_id, e.clinica_id
         )
         INSERT INTO google_fila (agendamento_id, clinica_id)
         SELECT agendamento_id, clinica_id FROM sobras ORDER BY agendamento_id
         RETURNING clinica_id`,
        [profissionalId, FICOU_NO_GOOGLE],
      );
      return [...new Set([...futuras, ...sobras].map((l) => l.clinica_id))];
    });
  }

  // ---------------------------------------------------------------- desligar

  /** Os eventos que já estão no Google ficam lá, marcados: saem ou voltam a ser cuidados quando a pessoa ligar de novo. */
  async desligar(profissionalId: number): Promise<void> {
    const renovacao = await this.banco.transacao(async (db) => {
      const cifrada = await db.valor<string>('DELETE FROM google_conexoes WHERE profissional_id = $1 RETURNING refresh_token_cifrado', [profissionalId]);
      await db.executar('DELETE FROM google_bloqueios WHERE profissional_id = $1', [profissionalId]);
      await db.executar(
        `UPDATE google_eventos SET estado = 'removido', ultimo_erro = $2, atualizado_em = now()
          WHERE profissional_id = $1 AND estado <> 'removido'`,
        [profissionalId, FICOU_NO_GOOGLE],
      );
      return cifrada;
    });
    if (!renovacao) return;
    this.passes.delete(renovacao);
    try {
      const cfg = await this.config();
      if (cfg?.clientId) await postForm(enderecosGoogle(cfg.clientId).revogar, { token: decifrar(renovacao) });
    } catch { /* revogar é cortesia: a conexão já saiu daqui */ }
  }

  /** Desligar "ocupar o meu horário" libera a agenda na hora. */
  async preferir(profissionalId: number, bloquear: boolean): Promise<void> {
    await this.banco.transacao(async (db) => {
      await db.executar(
        'UPDATE google_conexoes SET bloquear_horarios = $2, ultima_leitura_em = NULL, updated_at = now() WHERE profissional_id = $1', [profissionalId, bloquear],
      );
      if (!bloquear) await db.executar('DELETE FROM google_bloqueios WHERE profissional_id = $1', [profissionalId]);
    });
  }

  // ------------------------------------------------------------------ chamar

  /** A conexão da pessoa, com o acesso valendo ou não. */
  daPessoa(profissionalId: number): Promise<Conexao | null> {
    return this.banco.linha<Conexao>(
      'SELECT profissional_id, refresh_token_cifrado, calendario_id, ativo FROM google_conexoes WHERE profissional_id = $1', [profissionalId],
    );
  }

  /** Um pedido à agenda da pessoa (`/events…`). Com 401, o passe venceu ou foi tirado: troca uma vez e repete. */
  async chamar(cfg: ConfigGoogle, con: Conexao, metodo: string, caminho: string, corpo?: unknown): Promise<RespostaDoGoogle> {
    const pedir = async (passe: string): Promise<RespostaDoGoogle> => {
      const r = await fetch(`${enderecosGoogle(cfg.clientId).agenda}/calendars/${encodeURIComponent(con.calendario_id)}${caminho}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${passe}`, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
        body: corpo ? JSON.stringify(corpo) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
      return { status: r.status, dados: (r.status === 204 ? {} : await r.json().catch(() => ({}))) as Record<string, unknown> };
    };
    const r = await pedir(await this.passe(cfg, con));
    if (r.status !== 401) return r;
    this.passes.delete(con.refresh_token_cifrado);
    return pedir(await this.passe(cfg, con));
  }

  /** @throws AcessoRetirado quando a pessoa tirou a permissão na conta dela. */
  private async passe(cfg: ConfigGoogle, con: Conexao): Promise<string> {
    const guardado = this.passes.get(con.refresh_token_cifrado);
    if (guardado && guardado.expira > Date.now()) return guardado.passe;
    this.passes.delete(con.refresh_token_cifrado);
    const r = await postForm(enderecosGoogle(cfg.clientId).token, {
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: decifrar(con.refresh_token_cifrado),
      grant_type: 'refresh_token',
    });
    if (r.status === 400 && r.dados.error === 'invalid_grant') {
      // Só esta conexão: se a pessoa já ligou de novo, a nova fica.
      await this.banco.executar(
        'UPDATE google_conexoes SET ativo = false, ultimo_erro = $3 WHERE profissional_id = $1 AND refresh_token_cifrado = $2',
        [con.profissional_id, con.refresh_token_cifrado, ACESSO_GOOGLE_RETIRADO],
      );
      throw new AcessoRetirado();
    }
    const passe = String(r.dados.access_token || '');
    if (r.status !== 200 || !passe) throw new ErroGoogle(`O Google não renovou o acesso (HTTP ${r.status}).`);
    this.passes.set(con.refresh_token_cifrado, { passe, expira: Date.now() + (Number(r.dados.expires_in) || 3600) * 1000 - 120_000 });
    return passe;
  }
}
