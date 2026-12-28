import { Injectable } from '@nestjs/common';
import type { NomeRotina } from '@/lib/rotinas';
import { BancoService, json } from '../banco/banco.service';
import { RegistroService } from './registro.service';

type Contagens = Record<string, string | number | boolean | null>;

/** Roda uma rotina agendada e grava o batimento dela, que o vigia confere. */
@Injectable()
export class RotinasService {
  constructor(private readonly banco: BancoService, private readonly registro: RegistroService) {}

  /**
   * O resumo nunca recebe nome, telefone ou e-mail de paciente.
   *
   * `batimento: false` em simulação e em chamada limitada a uma clínica: não é
   * a passada do dia, e contar como tal esconderia do vigia que ela não rodou.
   */
  async executar<T extends Contagens>(
    rotina: NomeRotina,
    fn: () => Promise<{ ok: boolean; resumo: T }>,
    { batimento = true }: { batimento?: boolean } = {},
  ): Promise<{ ok: boolean; resumo: T | { erro: string } }> {
    // Sem conseguir gravar o batimento a rotina roda do mesmo jeito, e o motivo fica nas falhas.
    const semBatimento = async (erro: unknown) => {
      await this.registro.falha({ origem: `rotina/${rotina}`, extra: { etapa: 'batimento' } }, erro);
      return null;
    };
    const execucao = batimento
      ? await this.banco.valor<number>('INSERT INTO rotinas_execucoes (rotina) VALUES ($1) RETURNING id', [rotina]).catch(semBatimento)
      : null;
    const fechar = async (ok: boolean, resumo: Contagens) => {
      if (execucao == null) return;
      await this.banco
        .executar('UPDATE rotinas_execucoes SET terminou_em = now(), ok = $2, resumo = $3 WHERE id = $1', [execucao, ok, json(resumo)])
        .catch(semBatimento);
    };
    try {
      const resultado = await fn();
      await fechar(resultado.ok, resultado.resumo);
      return resultado;
    } catch (erro) {
      await this.registro.falha({ origem: `rotina/${rotina}` }, erro);
      await fechar(false, { erro: 'a rotina parou com erro (veja falhas do servidor)' });
      return { ok: false, resumo: { erro: 'A rotina parou com erro.' } };
    }
  }
}
