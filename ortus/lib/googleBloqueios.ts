/**
 * Horários ocupados no Google Agenda dos profissionais (compromissos marcados direto no Google, lidos pela
 * rotina do servidor), para desenhar na agenda. Quem confere na hora de marcar é lib/conflitoAgenda.ts.
 * Lido da nuvem; sem internet, não aparecem.
 */
import { supabase } from '@/lib/supabase';
import { lerTudo } from '@/lib/paginar';

export type BloqueioGoogle = { profissional_id: number; inicio: string; fim: string };

/** Compromissos de vários profissionais num período. */
export async function bloqueiosNoPeriodo(profissionalIds: number[], inicio: Date, fim: Date): Promise<BloqueioGoogle[]> {
  if (profissionalIds.length === 0) return [];
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];
  // Em páginas: equipe grande passa de 500 compromissos no mês, e os do fim do mês sumiam da grade.
  return lerTudo<BloqueioGoogle>((de, ate) => supabase.from('google_bloqueios')
    .select('profissional_id, inicio, fim')
    .in('profissional_id', profissionalIds)
    .lt('inicio', fim.toISOString())
    .gt('fim', inicio.toISOString())
    .order('inicio').order('id')
    .range(de, ate));
}
