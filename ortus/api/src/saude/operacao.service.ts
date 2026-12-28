import { Injectable } from '@nestjs/common';
import { ROTINAS } from '@/lib/rotinas';
import { BancoService } from '../banco/banco.service';
import type { Pessoa } from '../login/pessoa';
import { versao } from './maquina';

type Alerta = { chave: string; parado_desde: string; avisado_em: string | null; detalhe: string | null };
type Falha = { origem: string; criado_em: string; mensagem: string; codigo: string | null; onde: string | null };
type Execucao = { rotina: string; iniciou_em: string; terminou_em: string | null; ok: boolean | null };

/** O que a aba Operação do painel mostra. As três tabelas só abrem para o dono da plataforma, e a leitura é com a identidade dele. */
@Injectable()
export class OperacaoService {
  constructor(private readonly banco: BancoService) {}

  ler(pessoa: Pessoa) {
    return this.banco.comoPessoa(pessoa, async (db) => ({
      versao: versao(),
      alertas: await db.linhas<Alerta>('SELECT chave, parado_desde, avisado_em, detalhe FROM alertas_operacao ORDER BY parado_desde DESC'),
      falhas: await db.linhas<Falha>(
        `SELECT origem, criado_em, mensagem, codigo, onde
           FROM falhas_servidor
          WHERE criado_em > now() - interval '24 hours'
          ORDER BY criado_em DESC
          LIMIT 200`,
      ),
      totalFalhas: await db.valor<number>(`SELECT count(*) FROM falhas_servidor WHERE criado_em > now() - interval '24 hours'`),
      /** A última execução de cada rotina. A que nunca rodou não vem. */
      ultimas: await db.linhas<Execucao>(
        `SELECT DISTINCT ON (rotina) rotina, iniciou_em, terminou_em, ok
           FROM rotinas_execucoes
          WHERE rotina = ANY ($1)
          ORDER BY rotina, iniciou_em DESC`,
        [Object.keys(ROTINAS)],
      ),
    }));
  }
}
