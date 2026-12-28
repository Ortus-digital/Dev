import { Injectable } from '@nestjs/common';
import type { ModuleName } from '@/lib/types/permissions';
import { BancoService } from '../banco/banco.service';
import { Recusa } from '../comum/erros';
import type { Pessoa } from '../login/pessoa';

/** A pessoa logada e o cadastro profissional dela. */
export type Chamador = {
  userId: string;
  email: string | null;
  pessoa: Pessoa;
  prof: { id: number; nome: string | null; nivel_acesso: string | null; is_super_admin: boolean | null };
};

type Vinculo = { clinica_id: number; convidado: boolean };

export const ehSuperAdmin = (chamador: Chamador): boolean => chamador.prof.is_super_admin === true;

/**
 * Quem chama a rota e em que clínicas pode agir. São as mesmas regras das
 * funções de acesso do banco (`user_is_clinic_admin`, `user_tem_algum_modulo`):
 * as duas pontas têm que concordar.
 *
 * Leitura que falha lança: na dúvida a rota não entrega nem grava.
 */
@Injectable()
export class ChamadorService {
  constructor(private readonly banco: BancoService) {}

  /** `null` = sem perfil ou com a conta desligada. */
  async identificar(pessoa: Pessoa): Promise<Chamador | null> {
    const prof = await this.banco.linha<Chamador['prof'] & { ativo: boolean | null }>(
      'SELECT id, nome, nivel_acesso, is_super_admin, ativo FROM profissionais WHERE user_id = $1', [pessoa.id],
    );
    // Conta desligada não entra em rota nenhuma, a mesma regra das funções de acesso do banco.
    if (!prof || prof.ativo === false) return null;
    const { ativo: _ativo, ...cadastro } = prof;
    return { userId: pessoa.id, email: pessoa.email, pessoa, prof: cadastro };
  }

  /** `convidado` marca a clínica em que a pessoa entrou por convite de outra rede. */
  private vinculos(chamador: Chamador): Promise<Vinculo[]> {
    return this.banco.linhas<Vinculo>(
      'SELECT clinica_id, coalesce(convidado, false) AS convidado FROM profissionais_clinicas WHERE profissional_id = $1', [chamador.prof.id],
    );
  }

  async clinicas(chamador: Chamador): Promise<Set<string>> {
    return new Set((await this.vinculos(chamador)).map((v) => String(v.clinica_id)));
  }

  /** Trabalha nesta clínica (como membro da casa ou convidado)? */
  async temAcesso(chamador: Chamador, clinicaId: string | number): Promise<boolean> {
    return ehSuperAdmin(chamador) || (await this.clinicas(chamador)).has(String(clinicaId));
  }

  /** Clínicas em que é administrador de verdade: nível `admin` no perfil E vínculo que não veio de convite. */
  async administra(chamador: Chamador): Promise<Set<string>> {
    if (chamador.prof.nivel_acesso !== 'admin') return new Set();
    return new Set((await this.vinculos(chamador)).filter((v) => !v.convidado).map((v) => String(v.clinica_id)));
  }

  async ehAdmin(chamador: Chamador, clinicaId: string | number): Promise<boolean> {
    return ehSuperAdmin(chamador) || (await this.administra(chamador)).has(String(clinicaId));
  }

  /** Pode usar algum destes módulos nesta clínica? Dono da plataforma e administrador, sempre; os demais, só com o módulo ligado. */
  async temAlgumModulo(chamador: Chamador, clinicaId: string | number, modulos: ModuleName[]): Promise<boolean> {
    if (await this.ehAdmin(chamador, clinicaId)) return true;
    if (!(await this.temAcesso(chamador, clinicaId))) return false;
    return (await this.banco.valor<boolean>(
      `SELECT EXISTS (SELECT 1 FROM permissoes_modulos
                       WHERE profissional_id = $1 AND clinica_id = $2 AND pode_acessar AND modulo = ANY ($3))`,
      [chamador.prof.id, clinicaId, modulos],
    )) === true;
  }

  async exigirAcesso(chamador: Chamador, clinicaId: string | number, frase = 'Você não tem acesso a esta clínica.'): Promise<void> {
    if (!(await this.temAcesso(chamador, clinicaId))) throw new Recusa(403, frase);
  }
}
