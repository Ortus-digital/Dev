import { isDeepStrictEqual } from 'node:util';
import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service';
import type { Pessoa } from '../login/pessoa';
import { AcessoRetirado, ConexaoService, FICOU_NO_GOOGLE, prontaParaUsar, type ConfigGoogle, type RespostaDoGoogle } from './conexao.service';
import { ErroGoogle, idDoEvento, montarEvento, type ConsultaNoGoogle } from './regras';

const MAX_TENTATIVAS = 8;

type Item = { agendamento_id: number; ids: number[]; tentativas: number };
/** `vai`: a consulta existe para o Google de quem atende. */
type Consulta = ConsultaNoGoogle & { profissional_id: number | null; vai: boolean };
type Evento = { profissional_id: number; google_event_id: string | null; estado: string };
/** O que a agenda mostra de uma consulta no Google. */
export type EstadoNoGoogle = { agendamento_id: number; estado: string; ultimo_erro: string | null };

export type ResultadoFila = { processados: number; enviados: number; removidos: number; falhas: number; ignorado?: string };

const curto = (erro: unknown) => (erro instanceof Error ? erro.message : String(erro)).slice(0, 200);
const sumiu = (r: RespostaDoGoogle) => r.status === 404 || r.status === 410;

/**
 * Leva ao Google o que mudou na agenda.
 *
 * Um gatilho em `agendamentos` enche `google_fila`. Aqui cada consulta vira um
 * evento criado, alterado ou apagado na agenda de quem atende. Se o Google
 * falhar, a consulta já está salva no Ortus: o evento fica "falha" (a agenda
 * avisa) e a fila tenta de novo, com espera crescente.
 */
@Injectable()
export class FilaService {
  constructor(private readonly banco: BancoService, private readonly conexoes: ConexaoService) {}

  async processar({ limite, prazoMs, clinicaIds = null }: { limite: number; prazoMs: number; clinicaIds?: number[] | null }): Promise<ResultadoFila> {
    const r: ResultadoFila = { processados: 0, enviados: 0, removidos: 0, falhas: 0 };
    const cfg = await this.conexoes.config();
    if (!prontaParaUsar(cfg)) return { ...r, ignorado: cfg?.ativo ? 'sem o segredo do Google' : 'integração desligada' };
    const ate = Date.now() + prazoMs;
    while (r.processados < limite && Date.now() < ate) {
      const item = await this.pegar(clinicaIds);
      if (!item) break;
      r.processados += 1;
      try {
        const feito = await this.sincronizar(cfg, item.agendamento_id);
        r.enviados += feito.enviado ? 1 : 0;
        r.removidos += feito.removidos;
        await this.banco.executar('DELETE FROM google_fila WHERE id = ANY ($1)', [item.ids]);
      } catch (erro) {
        const semVolta = erro instanceof AcessoRetirado;
        if (!semVolta) r.falhas += 1;
        await this.adiar(item, erro, semVolta);
      }
    }
    return r;
  }

  /**
   * Reserva a próxima consulta da fila, com todas as linhas dela: por três
   * minutos as outras passadas não a veem, e se esta cair no meio a reserva
   * vence sozinha.
   *
   * A trava é na primeira linha de cada consulta. A rotina e duas telas
   * salvando ao mesmo tempo pulam (SKIP LOCKED) a que outra já pegou, em vez
   * de esperar por ela ou mandar a mesma consulta.
   */
  private pegar(clinicaIds: number[] | null): Promise<Item | null> {
    return this.banco.linha<Item>(
      `WITH proxima AS (
         SELECT f.agendamento_id
           FROM google_fila f
          WHERE f.proxima_tentativa_em <= now()
            AND ($1::bigint[] IS NULL OR f.clinica_id = ANY ($1))
            AND NOT EXISTS (SELECT 1 FROM google_fila g
                             WHERE g.agendamento_id = f.agendamento_id AND g.id < f.id AND g.proxima_tentativa_em <= now()
                               AND ($1::bigint[] IS NULL OR g.clinica_id = ANY ($1)))
          ORDER BY f.id
          LIMIT 1
            FOR UPDATE SKIP LOCKED
       ), minhas AS (
         UPDATE google_fila f
            SET proxima_tentativa_em = now() + interval '3 minutes'
           FROM proxima p
          WHERE f.agendamento_id = p.agendamento_id AND f.proxima_tentativa_em <= now()
         RETURNING f.id, f.agendamento_id, f.tentativas
       )
       SELECT agendamento_id, array_agg(id) AS ids, max(tentativas) AS tentativas FROM minhas GROUP BY agendamento_id`,
      [clinicaIds],
    );
  }

  /** Volta para a fila daqui a 2, 4, 8… minutos (no máximo uma hora). Sem acesso, ou depois de muitas tentativas, sai dela. */
  private async adiar({ ids, tentativas }: Item, erro: unknown, semVolta: boolean): Promise<void> {
    if (semVolta || tentativas + 1 >= MAX_TENTATIVAS) {
      await this.banco.executar('DELETE FROM google_fila WHERE id = ANY ($1)', [ids]);
      return;
    }
    await this.banco.executar(
      `UPDATE google_fila SET tentativas = $2, proxima_tentativa_em = now() + make_interval(mins => $3), ultimo_erro = $4 WHERE id = ANY ($1)`,
      [ids, tentativas + 1, Math.min(2 ** (tentativas + 1), 60), curto(erro)],
    );
  }

  // ------------------------------------------------- o que a agenda mostra

  /** As consultas de `desde` em diante que não foram ao Google. A que já passou não precisa mais ir. */
  falhas(pessoa: Pessoa, clinicaIds: number[], desde: string): Promise<EstadoNoGoogle[]> {
    return this.banco.comoPessoa(pessoa, (db) => db.linhas<EstadoNoGoogle>(
      `SELECT e.agendamento_id, e.estado, e.ultimo_erro
         FROM google_eventos e
         JOIN agendamentos a ON a.id = e.agendamento_id
        WHERE e.clinica_id = ANY ($1) AND e.estado = 'falha' AND a.data_hora >= $2
        ORDER BY e.atualizado_em DESC
        LIMIT 200`,
      [clinicaIds, desde],
    ));
  }

  daConsulta(pessoa: Pessoa, agendamentoId: number): Promise<EstadoNoGoogle | null> {
    return this.banco.comoPessoa(pessoa, (db) => db.linha<EstadoNoGoogle>(
      `SELECT agendamento_id, estado, ultimo_erro FROM google_eventos WHERE agendamento_id = $1 AND estado <> 'removido' LIMIT 1`, [agendamentoId],
    ));
  }

  /**
   * "Tentar de novo" da agenda. Só volta para a fila o que falhou, e quem pede
   * tem de entrar na clínica: o banco confere. A consulta excluída nesse
   * meio-tempo fica de fora, sem derrubar as outras.
   */
  async tentarDeNovo(pessoa: Pessoa, agendamentoIds: number[]): Promise<number> {
    return (await this.banco.comoPessoa(pessoa, (db) => db.valor<number>(
      'SELECT count(*) FILTER (WHERE google_tentar_de_novo(a.id)) FROM agendamentos a WHERE a.id = ANY ($1)', [agendamentoIds],
    ))) ?? 0;
  }

  // ---------------------------------------------------------- uma consulta

  /**
   * Deixa o Google igual à consulta. Se ela mudar enquanto o evento viaja
   * (outra pessoa remarcou), faz de novo com o que vale agora: a última escrita
   * é sempre a do estado atual.
   */
  private async sincronizar(cfg: ConfigGoogle, agendamentoId: number): Promise<{ enviado: boolean; removidos: number }> {
    let consulta = await this.ler(agendamentoId);
    let enviado = false;
    let removidos = 0;
    for (let volta = 0; volta < 3; volta += 1) {
      const r = await this.levar(cfg, agendamentoId, consulta);
      enviado = r.enviado;
      removidos += r.removidos;
      const depois = await this.ler(agendamentoId);
      if (isDeepStrictEqual(depois, consulta)) break;
      consulta = depois;
    }
    return { enviado, removidos };
  }

  /**
   * `null` = foi apagada. Só vai para o Google de quem a enxerga no Ortus: pessoa
   * ativa e com vínculo na clínica dela. Quem saiu da clínica deixa de receber,
   * e o que já estava na agenda dela sai.
   */
  private ler(agendamentoId: number): Promise<Consulta | null> {
    return this.banco.linha<Consulta>(
      `SELECT a.id, a.clinica_id, a.profissional_id, a.data_hora, a.duracao_minutos, a.procedimento, p.nome AS paciente,
              a.status IS DISTINCT FROM 'cancelado' AND a.tipo_registro IS DISTINCT FROM 'debito_manual'
                AND EXISTS (SELECT 1
                              FROM profissionais_clinicas pc
                              JOIN profissionais pr ON pr.id = pc.profissional_id
                             WHERE pc.profissional_id = a.profissional_id AND pc.clinica_id = a.clinica_id
                               AND coalesce(pr.ativo, true)) AS vai
         FROM agendamentos a
         LEFT JOIN pacientes p ON p.id = a.paciente_id
        WHERE a.id = $1`,
      [agendamentoId],
    );
  }

  private async levar(cfg: ConfigGoogle, agendamentoId: number, consulta: Consulta | null): Promise<{ enviado: boolean; removidos: number }> {
    const eventos = await this.banco.linhas<Evento>('SELECT profissional_id, google_event_id, estado FROM google_eventos WHERE agendamento_id = $1', [agendamentoId]);
    const con = consulta?.vai ? await this.conexoes.daPessoa(consulta.profissional_id!) : null;

    // 1. Sai das agendas que não são mais de quem atende: cancelou, trocou de profissional, apagou, saiu da clínica.
    let removidos = 0;
    for (const evento of eventos) {
      if (evento.estado === 'removido' || evento.profissional_id === con?.profissional_id) continue;
      const saiu = await this.apagar(cfg, evento);
      await this.banco.executar(
        `UPDATE google_eventos SET estado = 'removido', ultimo_erro = $3, atualizado_em = now() WHERE agendamento_id = $1 AND profissional_id = $2`,
        [agendamentoId, evento.profissional_id, saiu ? null : FICOU_NO_GOOGLE],
      );
      if (saiu) removidos += 1;
    }
    if (!consulta || !con) return { enviado: false, removidos };

    // 2. Entra, ou é atualizada, na agenda de quem atende.
    const fixo = idDoEvento(consulta.id, con.profissional_id);
    const anterior = eventos.find((e) => e.profissional_id === con.profissional_id);
    const conhecido = anterior?.google_event_id ?? null;
    const anotar = (eventId: string, estado: string, erro: string | null = null) => this.banco.executar(
      `INSERT INTO google_eventos (agendamento_id, profissional_id, clinica_id, google_event_id, estado, ultimo_erro)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (agendamento_id, profissional_id) DO UPDATE
          SET clinica_id = EXCLUDED.clinica_id, google_event_id = EXCLUDED.google_event_id,
              estado = EXCLUDED.estado, ultimo_erro = EXCLUDED.ultimo_erro, atualizado_em = now()`,
      [consulta.id, con.profissional_id, consulta.clinica_id, eventId, estado, erro],
    );
    // Anota antes de criar: se o processo cair no meio, um cancelamento depois ainda sabe qual evento tirar.
    if (!anterior || anterior.estado === 'removido') await anotar(conhecido ?? fixo, 'pendente');
    try {
      if (!con.ativo) throw new AcessoRetirado();
      const chamar = (metodo: string, caminho: string, corpo?: unknown) => this.conexoes.chamar(cfg, con, metodo, caminho, corpo);
      await anotar(await this.gravar(chamar, montarEvento(consulta), conhecido, fixo), 'enviado');
      return { enviado: true, removidos };
    } catch (erro) {
      await anotar(conhecido ?? fixo, 'falha', curto(erro)).catch(() => undefined);
      throw erro;
    }
  }

  /** `false` = o evento continua no Google, porque o acesso acabou. Sai quando a pessoa ligar de novo (conexao.service.ts). */
  private async apagar(cfg: ConfigGoogle, evento: Evento): Promise<boolean> {
    if (!evento.google_event_id) return true;
    const con = await this.conexoes.daPessoa(evento.profissional_id);
    if (!con?.ativo) return false;
    try {
      const r = await this.conexoes.chamar(cfg, con, 'DELETE', `/events/${encodeURIComponent(evento.google_event_id)}`);
      if (r.status >= 400 && !sumiu(r)) throw new ErroGoogle(`O Google não apagou o evento (HTTP ${r.status}).`);
      return true;
    } catch (erro) {
      if (erro instanceof AcessoRetirado) return false;
      throw erro;
    }
  }

  /**
   * Cria ou altera o evento, e devolve o id. `conhecido` é o id guardado da última
   * vez (inclusive de uma conexão anterior). Id que já existe no Google (409) é
   * alterado, e o `status` traz de volta o evento que tinha sido apagado.
   */
  private async gravar(
    chamar: (metodo: string, caminho: string, corpo?: unknown) => Promise<RespostaDoGoogle>,
    corpo: ReturnType<typeof montarEvento>,
    conhecido: string | null,
    fixo: string,
  ): Promise<string> {
    const conferir = (r: RespostaDoGoogle) => {
      if (r.status >= 300 || !r.dados.id) throw new ErroGoogle(`O Google recusou o evento (HTTP ${r.status}).`);
      return String(r.dados.id);
    };
    const alterar = (id: string) => chamar('PATCH', `/events/${encodeURIComponent(id)}`, { ...corpo, status: 'confirmed' });
    if (conhecido) {
      const r = await alterar(conhecido);
      if (!sumiu(r)) return conferir(r);
    }
    // O segundo id só é usado se o Google guardar o primeiro como apagado e não deixar trazer de volta.
    for (const id of [fixo, `${fixo}b`]) {
      const criado = await chamar('POST', '/events', { id, ...corpo });
      if (criado.status !== 409) return conferir(criado);
      const alterado = await alterar(id);
      if (!sumiu(alterado)) return conferir(alterado);
    }
    throw new ErroGoogle('O Google não aceitou o evento desta consulta.');
  }
}
