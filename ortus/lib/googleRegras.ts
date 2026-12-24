import { createHash } from 'node:crypto';
import { instanteLocal } from '@/lib/fuso';

/** Regras puras da integração com o Google Agenda (quem fala com o Google é lib/googleAgenda.ts). */

/**
 * O id do evento é sempre o mesmo para a consulta e o profissional. O Google
 * aceita id escolhido por quem cria (letras de a a v e dígitos). O endereço do
 * banco entra na conta para a demonstração e a produção, ligadas na mesma
 * conta do Google, não disputarem o mesmo evento.
 */
export function idDoEvento(agendamentoId: number, profissionalId: number): string {
  const banco = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().toLowerCase();
  return `ortus${createHash('sha256').update(`${banco}|${agendamentoId}|${profissionalId}`).digest('hex').slice(0, 32)}`;
}

export type ItemDoGoogle = {
  id: string; status?: string; transparency?: string;
  start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
  extendedProperties?: { private?: Record<string, string> };
};

/** Meia-noite daquele dia no fuso da agenda. Compromisso de dia inteiro vem só com a data. */
function meiaNoite(dia: string, fuso: string): string {
  const [a, m, d] = dia.split('-').map(Number);
  return instanteLocal(a, m, d, 0, 0, fuso).toISOString();
}

/** O horário que o compromisso ocupa, ou null quando ele não ocupa (livre, cancelado ou criado pelo próprio Ortus). */
export function horarioOcupado(it: ItemDoGoogle, fuso: string): { inicio: string; fim: string } | null {
  if (it.extendedProperties?.private?.ortus_agendamento || it.status === 'cancelled' || it.transparency === 'transparent') return null;
  const inicio = it.start?.dateTime ? new Date(it.start.dateTime).toISOString() : it.start?.date ? meiaNoite(it.start.date, fuso) : null;
  const fim = it.end?.dateTime ? new Date(it.end.dateTime).toISOString() : it.end?.date ? meiaNoite(it.end.date, fuso) : null;
  return inicio && fim && fim > inicio ? { inicio, fim } : null;
}
