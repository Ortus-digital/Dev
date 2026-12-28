import { Injectable } from '@nestjs/common';
import { BancoService } from '../banco/banco.service';
import { Recusa } from './erros';
import { RegistroService } from './registro.service';

/** A mesma frase do gatilho assinatura_barrar_escrita (migration 20261124_assinaturas): a tela recebe um aviso só. */
export const AVISO_MODO_CONSULTA =
  'Assinatura suspensa: o sistema está em modo de consulta. Os dados continuam disponíveis para leitura; para voltar a gravar, regularize o pagamento em Assinatura.';
const AVISO_SEM_CONFERENCIA = 'Não foi possível conferir a assinatura da clínica agora. Tente de novo em instantes.';

/**
 * Modo de consulta para o que o servidor grava a pedido de alguém da clínica.
 *
 * Quando a gravação é com a identidade da pessoa (`banco.comoPessoa`), o
 * gatilho do banco já recusa. Quando é o servidor que grava, ele deixa passar
 * de propósito (rotinas, scripts): a rota chama isto antes, depois de conferir
 * o acesso.
 */
@Injectable()
export class EscritaService {
  constructor(private readonly banco: BancoService, private readonly registro: RegistroService) {}

  /** Recusa com 402 se a clínica está em modo de consulta, e com 503 se não deu para saber (na dúvida, não grava). */
  async exigir(clinicaId: number | string): Promise<void> {
    let aceita: boolean | null = null;
    try {
      aceita = await this.banco.valor<boolean>('SELECT clinica_aceita_escrita($1)', [Number(clinicaId)]);
      if (typeof aceita !== 'boolean') throw new Error('clinica_aceita_escrita sem resposta booleana');
    } catch (erro) {
      await this.registro.falha({ origem: 'assinatura/escrita', clinicaId, extra: { etapa: 'clinica_aceita_escrita' } }, erro);
      throw new Recusa(503, AVISO_SEM_CONFERENCIA);
    }
    if (!aceita) throw new Recusa(402, AVISO_MODO_CONSULTA);
  }
}
