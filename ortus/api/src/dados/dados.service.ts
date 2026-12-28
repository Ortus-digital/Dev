import { Injectable } from '@nestjs/common';
import { BancoService, type Consulta } from '../banco/banco.service';
import type { Pessoa } from '../login/pessoa';
import { lerCatalogo, type Catalogo } from './catalogo';
import { montar, montarNovidades, PedidoInvalido, type Pergunta } from './montar';
import type { Pedido } from '@/lib/dados/pedido';

const RELER_CATALOGO_MS = 30_000;

/** A porta de dados das telas: executa o pedido com a identidade de quem pediu. */
@Injectable()
export class DadosService {
  private catalogo: Promise<Catalogo> | null = null;

  private lidoEm = 0;

  constructor(private readonly banco: BancoService) {}

  /** A resposta já em JSON: o Postgres monta as linhas, e aqui elas só passam. */
  async executar(pessoa: Pessoa | null, pedido: Pedido): Promise<string> {
    const comando = await this.comCatalogo((catalogo) => montar(catalogo, pedido));
    const total = pedido.op === 'select' && pedido.contar ? await this.comCatalogo((catalogo) => montar(catalogo, { ...pedido, op: 'count' })) : null;
    return this.banco.comoPessoa(pessoa, async (db) => {
      if (pedido.op === 'count') return `{"dados":null,"total":${await this.contar(db, comando)}}`;
      if (pedido.op !== 'select' && !pedido.volta) {
        await db.executar(comando.sql, comando.valores);
        return '{"dados":null}';
      }
      const linhas = await db.valor<string>(comando.sql, comando.valores);
      if (linhas === null) throw new PedidoInvalido('pedido_grande', 'É dado demais para uma resposta só. Peça menos linhas de cada vez.');
      return total ? `{"dados":${linhas},"total":${await this.contar(db, total)}}` : `{"dados":${linhas}}`;
    });
  }

  /** Em quais destas tabelas esta pessoa tem alguma linha para ler, dali em diante. */
  async novidades(pessoa: Pessoa | null, perguntas: Pergunta[]): Promise<boolean[]> {
    const { sql, valores } = await this.comCatalogo((catalogo) => montarNovidades(catalogo, perguntas));
    return this.banco.comoPessoa(pessoa, async (db) => (await db.valor<boolean[]>(sql, valores))!);
  }

  private contar = async (db: Consulta, { sql, valores }: { sql: string; valores: unknown[] }) => Number(await db.valor(sql, valores));

  private async comCatalogo<T>(montarCom: (catalogo: Catalogo) => T): Promise<T> {
    try {
      return montarCom(await this.lerCatalogo());
    } catch (erro) {
      // Tabela ou coluna que uma migration acabou de criar: olha o banco de novo, sem deixar um pedido errado insistir.
      if (!(erro instanceof PedidoInvalido) || !['42P01', '42703', 'sem_ligacao'].includes(erro.codigo) || Date.now() - this.lidoEm < RELER_CATALOGO_MS) throw erro;
      this.catalogo = null;
      return montarCom(await this.lerCatalogo());
    }
  }

  private lerCatalogo(): Promise<Catalogo> {
    if (!this.catalogo) {
      this.lidoEm = Date.now();
      this.catalogo = lerCatalogo(this.banco);
      this.catalogo.catch(() => { this.catalogo = null; });
    }
    return this.catalogo;
  }
}
