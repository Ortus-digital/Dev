'use client';

import { useEffect, useState } from 'react';
import { atendePacientes } from '@/lib/agendaAcesso';
import { fetchUserEquipe, type ProfissionalEquipe } from '@/lib/clinicScoped';
import { useMeuProfissionalId } from '@/lib/meuProfissional';
import { semAcento } from '@/lib/textoBusca';

/** Pelo cargo do cadastro: quem faz o tratamento e assina documento. Técnico e higienista atendem, mas não assinam. */
function assina(cargo: string | null | undefined): boolean {
  const texto = semAcento(cargo);
  return (atendePacientes(texto) || /bucomaxil/.test(texto)) && !/tecnic|higienista|\b[ta]sb\b/.test(texto);
}

export function equipeDaClinica(equipe: ProfissionalEquipe[], clinicaId: number | string | null): ProfissionalEquipe[] {
  return equipe.filter((p) => p.is_super_admin !== true && p.clinicas.some((c) => String(c.id) === String(clinicaId)));
}

/** Quem já vem escolhido: a própria pessoa, se assina; senão, o único que assina na clínica. A recepção escolhe. */
export function profissionalSugerido(daClinica: Pick<ProfissionalEquipe, 'id' | 'cargo' | 'ativo'>[], meuId: number | null): string {
  const eu = daClinica.find((p) => meuId !== null && Number(p.id) === meuId);
  if (eu && assina(eu.cargo)) return String(eu.id);
  const quemAssina = daClinica.filter((p) => p.ativo !== false && assina(p.cargo));
  return quemAssina.length === 1 ? String(quemAssina[0].id) : '';
}

/** Equipe da clínica do paciente, lida só quando um popup precisa escolher alguém. */
export function useEquipeDaFicha(clinicaId: number | null) {
  const [equipe, setEquipe] = useState<ProfissionalEquipe[] | null>(null);
  const meuId = useMeuProfissionalId();
  useEffect(() => {
    let vivo = true;
    fetchUserEquipe().catch(() => []).then((lista) => { if (vivo) setEquipe(lista); });
    return () => { vivo = false; };
  }, []);
  const daClinica = equipeDaClinica(equipe ?? [], clinicaId);
  // A clínica tem ao menos quem está usando: lista vazia é leitura que falhou, e o campo diz isso.
  const dica = equipe === null ? 'Carregando…' : equipe.length === 0 ? 'A equipe não carregou. Feche e abra de novo.' : 'Escolha o profissional';
  return { carregando: equipe === null, dica, daClinica, sugerido: profissionalSugerido(daClinica, meuId) };
}
