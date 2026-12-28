import { Injectable } from '@nestjs/common';
import { fusoValido } from '@/lib/fuso';
import { BancoService } from '../banco/banco.service';
import { RegistroService } from '../comum/registro.service';
import type { Pessoa } from '../login/pessoa';
import { AcessoRetirado, ConexaoService, prontaParaUsar, type ConfigGoogle, type Conexao } from './conexao.service';
import { ErroGoogle, horarioOcupado, type ItemDoGoogle } from './regras';

/** Período lido do Google para os horários ocupados. */
const DIAS_DE_LEITURA = 120;
const DIA_MS = 86_400_000;

type Horario = { inicio: string; fim: string };
export type BloqueioGoogle = Horario & { profissional_id: number };
export type ResultadoBloqueios = { conexoes: number; gravados: number; apagados: number; falhas: number };

/** Compromissos marcados direto no Google: horários ocupados no Ortus, sem título. */
@Injectable()
export class BloqueiosService {
  constructor(private readonly banco: BancoService, private readonly conexoes: ConexaoService, private readonly registro: RegistroService) {}

  /** O que ocupa a agenda destes profissionais no período. O banco só mostra os da equipe de quem pede. */
  noPeriodo(pessoa: Pessoa, profissionalIds: number[], inicio: string, fim: string): Promise<BloqueioGoogle[]> {
    return this.banco.comoPessoa(pessoa, (db) => db.linhas<BloqueioGoogle>(
      `SELECT profissional_id, inicio, fim
         FROM google_bloqueios
        WHERE profissional_id = ANY ($1) AND inicio < $3 AND fim > $2
        ORDER BY inicio, id`,
      [profissionalIds, inicio, fim],
    ));
  }

  /** Relê o Google das agendas que não são lidas há cinco minutos: todas, as da equipe destas clínicas ou a de uma pessoa. */
  async ler({ prazoMs, clinicaIds = null, profissionalId = null }: { prazoMs: number; clinicaIds?: number[] | null; profissionalId?: number | null }): Promise<ResultadoBloqueios> {
    const r: ResultadoBloqueios = { conexoes: 0, gravados: 0, apagados: 0, falhas: 0 };
    const cfg = await this.conexoes.config();
    if (!prontaParaUsar(cfg)) return r;
    const ate = Date.now() + prazoMs;
    while (Date.now() < ate) {
      const con = await this.pegar(clinicaIds, profissionalId);
      if (!con) break;
      r.conexoes += 1;
      try {
        const { gravados, apagados } = await this.guardar(con, await this.compromissos(cfg, con));
        r.gravados += gravados;
        r.apagados += apagados;
      } catch (erro) {
        if (erro instanceof AcessoRetirado) continue; // já ficou marcado na conexão; quem resolve é a pessoa
        r.falhas += 1;
        await this.banco.executar('UPDATE google_conexoes SET ultimo_erro = $2 WHERE profissional_id = $1',
          [con.profissional_id, erro instanceof ErroGoogle ? erro.message : 'Não foi possível guardar os horários lidos do Google.']);
        await this.registro.falha({ origem: 'google/bloqueios', extra: { profissional: con.profissional_id } }, erro);
      }
    }
    return r;
  }

  /** A próxima agenda a ler, já marcada como lida: várias telas abertas não perguntam a mesma coisa ao Google. */
  private pegar(clinicaIds: number[] | null, profissionalId: number | null): Promise<Conexao | null> {
    return this.banco.linha<Conexao>(
      `WITH proxima AS (
         SELECT c.id
           FROM google_conexoes c
          WHERE c.ativo AND c.bloquear_horarios
            AND (c.ultima_leitura_em IS NULL OR c.ultima_leitura_em < now() - interval '5 minutes')
            AND ($1::bigint IS NULL OR c.profissional_id = $1)
            AND ($2::bigint[] IS NULL OR EXISTS (SELECT 1 FROM profissionais_clinicas pc
                                                  WHERE pc.profissional_id = c.profissional_id AND pc.clinica_id = ANY ($2)))
          ORDER BY c.ultima_leitura_em NULLS FIRST
          LIMIT 1
            FOR UPDATE SKIP LOCKED
       )
       UPDATE google_conexoes c SET ultima_leitura_em = now()
         FROM proxima p
        WHERE c.id = p.id
       RETURNING c.profissional_id, c.refresh_token_cifrado, c.calendario_id, c.ativo`,
      [profissionalId, clinicaIds],
    );
  }

  /**
   * O período inteiro, sempre com a mesma pergunta. A leitura "só do que mudou" do
   * Google devolve os repetidos de outro jeito e fica presa ao período da primeira
   * leitura; perguntar tudo custa uma chamada e não tem esses casos.
   */
  private async compromissos(cfg: ConfigGoogle, con: Conexao): Promise<Map<string, Horario>> {
    const ocupados = new Map<string, Horario>();
    const busca = new URLSearchParams({
      timeMin: new Date(Date.now() - DIA_MS).toISOString(),
      timeMax: new Date(Date.now() + DIAS_DE_LEITURA * DIA_MS).toISOString(),
      singleEvents: 'true',
      maxResults: '2500',
      fields: 'timeZone,nextPageToken,items(id,status,transparency,start,end,extendedProperties/private)',
    });
    for (let pagina = 0; pagina < 10; pagina += 1) {
      const { status, dados } = await this.conexoes.chamar(cfg, con, 'GET', `/events?${busca}`);
      if (status !== 200) throw new ErroGoogle(`O Google não listou a agenda (HTTP ${status}).`);
      const fuso = fusoValido(dados.timeZone);
      for (const item of (dados.items || []) as ItemDoGoogle[]) {
        const horario = horarioOcupado(item, fuso);
        if (horario) ocupados.set(item.id, horario);
      }
      if (!dados.nextPageToken) break;
      busca.set('pageToken', String(dados.nextPageToken));
    }
    return ocupados;
  }

  /** Deixa a tabela igual ao que o Google respondeu, e conta só o que mudou: é por esse número que a tela sabe se relê a agenda. */
  private guardar(con: Conexao, ocupados: Map<string, Horario>): Promise<{ gravados: number; apagados: number }> {
    const ids = [...ocupados.keys()];
    const horarios = [...ocupados.values()];
    return this.banco.transacao(async (db) => {
      // Enquanto o Google respondia, a pessoa pode ter desligado, ou tirado o "ocupar o meu horário": aí nada entra.
      const vale = await db.executar(
        `UPDATE google_conexoes SET ultimo_erro = NULL
          WHERE profissional_id = $1 AND refresh_token_cifrado = $2 AND bloquear_horarios`,
        [con.profissional_id, con.refresh_token_cifrado],
      );
      if (!vale) return { gravados: 0, apagados: 0 };
      const apagados = await db.executar('DELETE FROM google_bloqueios WHERE profissional_id = $1 AND google_event_id <> ALL ($2)', [con.profissional_id, ids]);
      const gravados = await db.executar(
        `INSERT INTO google_bloqueios AS b (profissional_id, google_event_id, inicio, fim)
         SELECT $1::bigint, lido.id, lido.inicio, lido.fim
           FROM unnest($2::text[], $3::timestamptz[], $4::timestamptz[]) AS lido(id, inicio, fim)
         ON CONFLICT (profissional_id, google_event_id) DO UPDATE
            SET inicio = EXCLUDED.inicio, fim = EXCLUDED.fim, atualizado_em = now()
          WHERE (b.inicio, b.fim) IS DISTINCT FROM (EXCLUDED.inicio, EXCLUDED.fim)`,
        [con.profissional_id, ids, horarios.map((h) => h.inicio), horarios.map((h) => h.fim)],
      );
      return { gravados, apagados };
    });
  }
}
