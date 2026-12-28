import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service';
import type { Pessoa } from '../login/pessoa';

/** Clínica → módulos liberados nela. `['*']` é quem administra. Conta desligada: `ativo` falso, e clínica nenhuma. */
export type Acesso = { ativo: boolean; clinicas: Record<string, string[]> };

@Injectable()
export class AplicativoService {
  constructor(private readonly banco: BancoService) {}

  async acesso(pessoa: Pessoa): Promise<Acesso> {
    return this.banco.comoPessoa(pessoa, async (db) => (await db.valor<Acesso>('SELECT acesso_do_aplicativo()'))!);
  }
}
