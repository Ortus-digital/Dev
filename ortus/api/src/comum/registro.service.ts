import { Injectable } from '@nestjs/common';
import { escreverFalha, linhaDeFalha, type ContextoFalha } from '@/lib/registro';
import { BancoService, json } from '../banco/banco.service';

export type { ContextoFalha };

/** Falha do servidor: no stderr e na tabela que o painel do dono mostra. Sem dado pessoal (ver lib/registro.ts). */
@Injectable()
export class RegistroService {
  constructor(private readonly banco: BancoService) {}

  /** Nunca lança: registrar um erro não pode derrubar a rota que já estava falhando. */
  async falha(contexto: ContextoFalha, erro: unknown): Promise<void> {
    const linha = linhaDeFalha(contexto, erro);
    escreverFalha(linha);
    try {
      await this.banco.executar(
        `INSERT INTO falhas_servidor (origem, mensagem, codigo, tipo, onde, clinica_id, extra)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [linha.origem, linha.mensagem, linha.codigo, linha.tipo, linha.onde, linha.clinica_id, json(linha.extra)],
      );
    } catch {
      /* banco fora do ar: o stderr já tem a falha */
    }
  }
}
