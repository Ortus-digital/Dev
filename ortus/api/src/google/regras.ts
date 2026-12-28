import { createHash } from 'node:crypto';
import { instanteLocal } from '@/lib/fuso';
import { enderecoPublico } from '../comum/origemApp';
import { enderecoDeTeste } from '../comum/servicosExternos';

/** Regras puras da integração com o Google Agenda. Quem fala com o Google é conexao.service.ts. */

/** O Google recusou ou não respondeu. A frase é para a pessoa: aparece na agenda, na consulta que não foi enviada. */
export class ErroGoogle extends Error {}

// ----------------------------------------------------------------- endereços

/**
 * Client ID que começa com "teste-" fala com o Google falso do ambiente de
 * teste (comum/servicosExternos.ts). Credencial real fala com o Google de
 * verdade em qualquer ambiente.
 */
export const ehClienteDeTeste = (clientId: string): boolean => clientId.startsWith('teste-');

export function enderecosGoogle(clientId: string): { consentimento: string; token: string; revogar: string; conta: string; agenda: string } {
  if (!ehClienteDeTeste(clientId)) {
    return {
      consentimento: 'https://accounts.google.com/o/oauth2/v2/auth',
      token: 'https://oauth2.googleapis.com/token',
      revogar: 'https://oauth2.googleapis.com/revoke',
      conta: 'https://openidconnect.googleapis.com/v1/userinfo',
      agenda: 'https://www.googleapis.com/calendar/v3',
    };
  }
  const base = enderecoDeTeste('GOOGLE');
  if (!base) throw new ErroGoogle('Client ID de teste só funciona no ambiente de teste.');
  return {
    consentimento: `${enderecoDeTeste('GOOGLE_PUBLICA') || base}/o/oauth2/v2/auth`,
    token: `${base}/token`,
    revogar: `${base}/revoke`,
    conta: `${base}/userinfo`,
    agenda: `${base}/calendar/v3`,
  };
}

/** A URI de retorno cadastrada no Google Cloud. */
export const urlDeRetorno = (origem: string): string => `${origem.replace(/\/$/, '')}/api/google/retorno`;

// -------------------------------------------------------------------- evento

/**
 * O id do evento é sempre o mesmo para a consulta e o profissional. O Google
 * aceita id escolhido por quem cria (letras de a a v e dígitos). O endereço do
 * site entra na conta para a demonstração e a produção, ligadas na mesma
 * conta do Google, não disputarem o mesmo evento.
 */
export function idDoEvento(agendamentoId: number, profissionalId: number): string {
  return `ortus${createHash('sha256').update(`${enderecoPublico().url}|${agendamentoId}|${profissionalId}`).digest('hex').slice(0, 32)}`;
}

export type ConsultaNoGoogle = {
  id: number; clinica_id: number; data_hora: string; duracao_minutos: number | null; procedimento: string | null; paciente: string | null;
};

/** O evento: primeiro nome e tipo da consulta, sem dado clínico, valor ou telefone. */
export function montarEvento(c: ConsultaNoGoogle) {
  const nome = String(c.paciente || '').trim().split(/\s+/)[0] || 'Paciente';
  const tipo = String(c.procedimento || '').replace(/^tratamento:\s*/i, '').trim().slice(0, 60) || 'Consulta';
  const inicio = new Date(c.data_hora);
  const fim = new Date(inicio.getTime() + (Number(c.duracao_minutos) || 60) * 60_000);
  return {
    summary: `${nome} · ${tipo}`,
    description: 'Consulta marcada no Ortus.',
    start: { dateTime: inicio.toISOString() },
    end: { dateTime: fim.toISOString() },
    extendedProperties: { private: { ortus_agendamento: String(c.id), ortus_clinica: String(c.clinica_id) } },
  };
}

// --------------------------------------------------------- horários ocupados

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
