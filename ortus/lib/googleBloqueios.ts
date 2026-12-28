/**
 * Horários ocupados no Google Agenda dos profissionais (compromissos marcados direto no Google, lidos pela
 * rotina do servidor), para desenhar na agenda e para conferir na hora de marcar (lib/conflitoAgenda.ts).
 * Vêm da API; sem internet, não aparecem.
 */
import { api } from '@/lib/api';

export type BloqueioGoogle = { profissional_id: number; inicio: string; fim: string };

/** Compromissos de vários profissionais num período. Lança quando a leitura falha. */
export async function bloqueiosNoPeriodo(profissionais: number[], inicio: Date, fim: Date): Promise<BloqueioGoogle[]> {
  if (profissionais.length === 0 || (typeof navigator !== 'undefined' && navigator.onLine === false)) return [];
  const { data, error } = await api.post<BloqueioGoogle[]>('/google/bloqueios', { profissionais, inicio: inicio.toISOString(), fim: fim.toISOString() });
  if (error) throw error;
  return data;
}
