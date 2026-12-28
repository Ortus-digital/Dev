import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Pool, escapeLiteral, type PoolClient } from 'pg';
import type { Pessoa } from '../login/pessoa';
import { leitores } from './tipos';

export type Linha = Record<string, unknown>;

/**
 * SQL com `$1`, `$2`… e os valores à parte. Valor nunca entra no texto do SQL.
 *
 *   const clinica = await db.linha<{ nome: string }>('SELECT nome FROM clinicas WHERE id = $1', [id]);
 */
export interface Consulta {
  /** Todas as linhas. */
  linhas<T = Linha>(sql: string, valores?: unknown[]): Promise<T[]>;
  /** A primeira linha, ou `null`. */
  linha<T = Linha>(sql: string, valores?: unknown[]): Promise<T | null>;
  /** A primeira coluna da primeira linha, ou `null`: contagem, um campo só, o retorno de uma função. */
  valor<T = unknown>(sql: string, valores?: unknown[]): Promise<T | null>;
  /** Para INSERT, UPDATE e DELETE: quantas linhas mudaram. */
  executar(sql: string, valores?: unknown[]): Promise<number>;
}

/** Objeto ou lista para uma coluna jsonb. (O `pg` mandaria uma lista como array do Postgres, e a coluna recusaria.) */
export const json = (valor: unknown): string | null => (valor === undefined || valor === null ? null : JSON.stringify(valor));

/** A pessoa espera a resposta na tela: passou disto, algo está errado. */
const PRAZO_DA_PESSOA_MS = 20_000;
/** Rotina do servidor. As de cópia de segurança dizem o próprio prazo. */
const PRAZO_DO_SERVIDOR_MS = 60_000;

const consultaEm = (cliente: Pick<PoolClient, 'query'>): Consulta => ({
  linhas: async (sql, valores = []) => (await cliente.query(sql, valores)).rows as never,
  linha: async (sql, valores = []) => ((await cliente.query(sql, valores)).rows[0] ?? null) as never,
  valor: async (sql, valores = []) => {
    const linha = (await cliente.query(sql, valores)).rows[0];
    return (linha ? (Object.values(linha)[0] ?? null) : null) as never;
  },
  executar: async (sql, valores = []) => (await cliente.query(sql, valores)).rowCount ?? 0,
});

/**
 * O banco, visto de dois jeitos:
 *
 * - direto (`banco.linhas(...)`): como o servidor, que enxerga tudo. Só depois
 *   de a rota conferir quem pede e o que essa pessoa pode;
 * - `banco.comoPessoa(pessoa, db => ...)`: com a identidade de quem pediu. As
 *   regras de acesso do próprio Postgres (RLS) recortam o que ela vê e grava.
 *   Na dúvida entre os dois, é este.
 */
@Injectable()
export class BancoService implements Consulta, OnApplicationShutdown {
  private readonly registro = new Logger('Banco');

  private readonly pool: Pool;

  private readonly direto: Consulta;

  constructor() {
    this.pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: Number(process.env.DATABASE_CONEXOES || 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      application_name: 'ortus-api',
      types: leitores,
      // Cada conexão já nasce no papel do servidor, em UTC, e com prazo.
      options: [
        'role=service_role',
        'timezone=UTC',
        'search_path=public',
        'request.jwt.claims={"role":"service_role"}',
        `statement_timeout=${PRAZO_DO_SERVIDOR_MS}`,
        `idle_in_transaction_session_timeout=${PRAZO_DO_SERVIDOR_MS}`,
      ].map((opcao) => `-c ${opcao}`).join(' '),
    });
    // Sem ouvinte, uma conexão parada que o banco derruba levaria o processo junto.
    this.pool.on('error', (erro) => this.registro.warn(`conexão parada caiu: ${erro.message}`));
    this.direto = consultaEm(this.pool as unknown as PoolClient);
  }

  linhas<T = Linha>(sql: string, valores?: unknown[]): Promise<T[]> { return this.direto.linhas<T>(sql, valores); }

  linha<T = Linha>(sql: string, valores?: unknown[]): Promise<T | null> { return this.direto.linha<T>(sql, valores); }

  valor<T = unknown>(sql: string, valores?: unknown[]): Promise<T | null> { return this.direto.valor<T>(sql, valores); }

  executar(sql: string, valores?: unknown[]): Promise<number> { return this.direto.executar(sql, valores); }

  /** Tudo ou nada, como o servidor. */
  transacao<T>(fn: (db: Consulta) => Promise<T>): Promise<T> {
    return this.emTransacao('BEGIN', fn);
  }

  /** Tudo ou nada, com o acesso desta pessoa. `null` é quem não entrou. */
  comoPessoa<T>(pessoa: Pessoa | null, fn: (db: Consulta) => Promise<T>): Promise<T> {
    const papel = pessoa ? 'authenticated' : 'anon';
    const quem = JSON.stringify(pessoa ? { sub: pessoa.id, email: pessoa.email, role: papel } : { role: papel });
    return this.emTransacao(
      `BEGIN; SET LOCAL ROLE ${papel}; SET LOCAL statement_timeout = ${PRAZO_DA_PESSOA_MS}; `
        + `SELECT set_config('request.jwt.claims', ${escapeLiteral(quem)}, true)`,
      fn,
    );
  }

  private async emTransacao<T>(abertura: string, fn: (db: Consulta) => Promise<T>): Promise<T> {
    const cliente = await this.pool.connect();
    let quebrou: Error | undefined;
    // Fora da fila a conexão não tem ouvinte: se o banco a derrubasse no meio, o processo inteiro cairia junto.
    const aoCair = (erro: Error) => { quebrou = erro; };
    cliente.on('error', aoCair);
    try {
      await cliente.query(abertura);
      const resultado = await fn(consultaEm(cliente));
      await cliente.query('COMMIT');
      return resultado;
    } catch (erro) {
      // Se nem desfazer deu, a conexão não volta para a fila: voltaria com o papel da pessoa.
      await cliente.query('ROLLBACK').catch((falha: Error) => { quebrou = falha; });
      throw erro;
    } finally {
      cliente.off('error', aoCair);
      cliente.release(quebrou);
    }
  }

  /** Por último, depois de o servidor terminar os pedidos em andamento: fechar antes perderia a gravação de quem estava no meio de um. */
  async onApplicationShutdown(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }
}
