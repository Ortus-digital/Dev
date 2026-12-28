import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service';
import { Recusa } from '../comum/erros';
import { SEM_ENDERECO } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import type { Pessoa } from '../login/pessoa';
import { novoSegredo, resumir } from '../login/token';

export type Chamada = { id: string; senha: number | null; nome_exibicao: string | null; local: string | null; created_at: string };
export type Tv = { id: string; nome: string; ativo: boolean; created_at: string; revogado_em: string | null };

const MINUTO_MS = 60_000;
const DOZE_HORAS_MS = 12 * 60 * MINUTO_MS;
const TOKEN = /^[A-Za-z0-9_-]{30,80}$/;
/** Com este código a tela mostra a frase como ela veio (lib/fraseDeErro.ts). */
const PARA_A_PESSOA = { code: 'P0001' };
/** A TV pergunta a cada 2,5 s (24 por minuto). Bem acima disso é abuso. */
const PEDIDOS_POR_MINUTO = 90;

@Injectable()
export class ChamadasService {
  /** Resumo do token → a hora de cada pedido do último minuto. */
  private readonly pedidos = new Map<string, number[]>();

  private falhaAnotadaEm = 0;

  constructor(private readonly banco: BancoService, private readonly registro: RegistroService) {}

  // ------------------------------------------------------------ recepção

  /** Chama quem tem consulta (`agendamento_id`) ou um paciente. O nome que a TV mostra é o banco que monta. */
  chamar(pessoa: Pessoa, { clinica_id, agendamento_id, paciente_id, local }: Record<string, unknown>): Promise<Chamada> {
    return this.banco.comoPessoa(pessoa, async (db) => (await db.linha<Chamada>(
      `INSERT INTO chamadas (clinica_id, agendamento_id, paciente_id, local)
       VALUES ($1, $2, $3, $4)
       RETURNING id, senha, nome_exibicao, local, created_at`,
      [clinica_id, agendamento_id ?? null, agendamento_id ? null : paciente_id ?? null, local ?? null],
    ))!);
  }

  /** Quem chegou sem consulta: a próxima senha do dia. Se a chamada não entra, o número também não é gasto. */
  chamarSenha(pessoa: Pessoa, { clinica_id, local }: Record<string, unknown>): Promise<Chamada> {
    return this.banco.comoPessoa(pessoa, async (db) => (await db.linha<Chamada>(
      `INSERT INTO chamadas (clinica_id, senha, local)
       VALUES ($1, chamada_proxima_senha($1), $2)
       RETURNING id, senha, nome_exibicao, local, created_at`,
      [clinica_id, local ?? null],
    ))!);
  }

  // ------------------------------------------------------------ as TVs da clínica (só o administrador)

  listarTvs(pessoa: Pessoa, clinicaId: string): Promise<Tv[]> {
    return this.banco.comoPessoa(pessoa, (db) => db.linhas<Tv>(
      `SELECT id, nome, ativo, created_at, revogado_em
         FROM chamadas_tv
        WHERE clinica_id = $1
        ORDER BY created_at DESC`,
      [clinicaId],
    ));
  }

  /** O link completo só existe nesta resposta: o banco guarda o resumo. Perdeu o link? Cria outro e revoga este. */
  async criarTv(pessoa: Pessoa, clinicaId: unknown, nome: string, origem: string): Promise<{ link: string; registro: Tv }> {
    if (!origem) throw new Recusa(503, SEM_ENDERECO, PARA_A_PESSOA);
    const segredo = novoSegredo();
    const registro = await this.banco.comoPessoa(pessoa, (db) => db.linha<Tv>(
      `INSERT INTO chamadas_tv (clinica_id, nome, token_hash)
       VALUES ($1, $2, $3)
       RETURNING id, nome, ativo, created_at, revogado_em`,
      [clinicaId, nome.trim() || 'TV', resumir(segredo)],
    ));
    return { link: `${origem}/tv/${segredo}`, registro: registro! };
  }

  async revogarTv(pessoa: Pessoa, id: string): Promise<void> {
    const mudou = await this.banco.comoPessoa(pessoa, (db) => db.executar('UPDATE chamadas_tv SET ativo = false WHERE id = $1', [id]));
    // Dizer "revogado" sem ter revogado deixaria a TV mostrando as chamadas.
    if (!mudou) throw new Recusa(404, 'Este link não foi encontrado. Atualize a tela.', PARA_A_PESSOA);
  }

  // ------------------------------------------------------------ a tela da TV

  async naTv(token: string, depois: string) {
    if (!TOKEN.test(token)) throw new Recusa(404, 'Link inválido ou revogado.');
    const resumo = resumir(token);
    if (this.passouDoLimite(resumo)) throw new Recusa(429, 'Muitos pedidos. A tela tenta de novo sozinha.');

    const tv = await this.banco.linha<{ clinica_id: number; clinica: string | null; voz: boolean }>(
      `SELECT t.clinica_id, c.nome AS clinica, g.valor -> 'voz' IS DISTINCT FROM 'false' AS voz
         FROM chamadas_tv t
         JOIN clinicas c ON c.id = t.clinica_id
         LEFT JOIN configuracoes_clinica g ON g.clinica_id = t.clinica_id AND g.chave = 'chamada_tv'
        WHERE t.token_hash = $1 AND t.ativo AND t.revogado_em IS NULL`,
      [resumo],
    );
    if (!tv) throw new Recusa(404, 'Link inválido ou revogado.');

    const agora = Date.now();
    const desde = Math.min(Math.max(Date.parse(depois) || 0, agora - DOZE_HORAS_MS), agora);
    const chamadas = await this.banco.linhas<Chamada>(
      `SELECT id, senha, nome_exibicao, local, created_at
         FROM chamadas
        WHERE clinica_id = $1 AND created_at > $2
        ORDER BY created_at DESC
        LIMIT 8`,
      [tv.clinica_id, new Date(desde).toISOString()],
    );
    return { clinica: tv.clinica || 'Clínica', voz: tv.voz, chamadas: chamadas.reverse(), agora: new Date(agora).toISOString() };
  }

  /** Cada TV pergunta 24 vezes por minuto: com o banco fora, uma falha registrada por minuto já diz tudo. */
  async anotarFalhaDaTv(erro: unknown): Promise<void> {
    if (Date.now() - this.falhaAnotadaEm < MINUTO_MS) return;
    this.falhaAnotadaEm = Date.now();
    await this.registro.falha({ origem: 'api/public/tv' }, erro);
  }

  private passouDoLimite(resumo: string): boolean {
    const agora = Date.now();
    const recentes = (this.pedidos.get(resumo) || []).filter((em) => agora - em < MINUTO_MS);
    recentes.push(agora);
    this.pedidos.set(resumo, recentes);
    if (this.pedidos.size > 5000) this.pedidos.clear();
    return recentes.length > PEDIDOS_POR_MINUTO;
  }
}
