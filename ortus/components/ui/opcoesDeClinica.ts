import { redeDaUnidade, type ClinicRecord } from '@/app/context/ClinicaContext';
import type { SelectOption } from '@/components/ui/CustomSelect';

/** A unidade primeiro e a rede depois: cortado no fim, o texto ainda diz qual é a unidade. */
export function unidadeERede(clinica?: ClinicRecord | null): string {
  return clinica ? [(clinica.nome || '').trim(), redeDaUnidade(clinica)].filter(Boolean).join(' · ') : '';
}

/**
 * As unidades numa lista de escolha: o nome inteiro e, embaixo, a rede. Com a rede na frente, duas unidades da mesma rede
 * apareciam cortadas no mesmo ponto, com o mesmo texto. O campo fechado mostra só o nome: o que se repete em outra rede
 * leva a rede junto.
 */
export function opcoesDeClinica(clinicas: ClinicRecord[]): SelectOption[] {
  const nome = (c: ClinicRecord) => (c.nome || '').trim() || 'Sem nome';
  return clinicas.map((c) => ({
    value: String(c.id),
    label: clinicas.some((outra) => outra !== c && nome(outra) === nome(c)) ? unidadeERede(c) || nome(c) : nome(c),
    detalhe: redeDaUnidade(c) || undefined,
    inteiro: true,
  }));
}
