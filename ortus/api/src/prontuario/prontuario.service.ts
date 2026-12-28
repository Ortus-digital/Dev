import { Injectable } from '@nestjs/common';
import type { VersaoDoRegistro } from '@/lib/db/types';
import type { FichaGravada } from '@/lib/fichaMescla';
import { BancoService, json } from '../banco/banco.service';
import type { Pessoa } from '../login/pessoa';

@Injectable()
export class ProntuarioService {
  constructor(private readonly banco: BancoService) {}

  /** A mescla é do banco (`ficha_mesclar`), com a linha do paciente travada: duas gravações ao mesmo tempo entram uma depois da outra. */
  mesclarFicha(pessoa: Pessoa, pacienteId: string, alteracoes: unknown): Promise<FichaGravada | null> {
    return this.banco.comoPessoa(pessoa, (db) => db.valor<FichaGravada>('SELECT ficha_mesclar($1, $2)', [pacienteId, json(alteracoes)]));
  }

  versoes(pessoa: Pessoa, tabela: string, linhaId: string): Promise<VersaoDoRegistro[]> {
    return this.banco.comoPessoa(pessoa, (db) => db.linhas<VersaoDoRegistro>(
      `SELECT id, motivo, versao, autor_nome, criado_em
         FROM prontuario_versoes
        WHERE tabela = $1 AND linha_id = $2
        ORDER BY criado_em DESC
        LIMIT 100`,
      [tabela, linhaId],
    ));
  }
}
