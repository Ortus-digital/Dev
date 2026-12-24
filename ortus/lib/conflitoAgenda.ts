/**
 * Confere se a consulta cabe no horário: outras consultas do profissional em qualquer unidade, o Google
 * Agenda dele e o expediente. Não proíbe nada: devolve o aviso, e a tela pergunta se é para encaixar.
 *
 * O banco confere de novo na gravação (gatilho agendamentos_conferir_horario): só ele enxerga a unidade em
 * que a pessoa não entra e duas gravações ao mesmo tempo. No aplicativo não há gatilho, então esta
 * conferência é a única até a consulta subir.
 */
import { supabase } from '@/lib/supabase';
import { dados as tabelas } from '@/lib/local/consulta';
import { carregarHorarioProfissional } from '@/lib/horarioProfissional';
import {
  DURACAO_MAXIMA,
  avaliarHorario,
  duracaoValida,
  ocupaHorario,
  type AvisoHorario,
  type ConsultaNoHorario,
  type Periodo,
} from '@/lib/regrasHorario';

const MINUTO = 60_000;

export type PedidoHorario = {
  clinicaId: string | number;
  profissionalId: string | number | null | undefined;
  /** Nome para a frase do aviso. */
  profissional?: string | null;
  /** AAAA-MM-DD */
  data: string;
  /** HH:MM */
  hora: string;
  duracao: number;
  /** A própria consulta, na edição. */
  ignorarId?: string | number | null;
};

type LinhaConsulta = {
  id: number;
  data_hora: string;
  duracao_minutos: number | null;
  status: string | null;
  tipo_registro: string | null;
  observacoes: string | null;
  clinica_id: number | string | null;
  pacientes?: { nome?: string | null } | { nome?: string | null }[] | null;
  clinicas?: { nome?: string | null } | { nome?: string | null }[] | null;
};

const primeiro = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

/** Consultas do profissional que podem cruzar o período. A duração não está no filtro do banco: por isso a folga antes. */
async function consultasPerto(p: PedidoHorario, inicio: Date, fim: Date): Promise<ConsultaNoHorario[]> {
  const { data, error } = await tabelas.from('agendamentos')
    .select('id, data_hora, duracao_minutos, status, tipo_registro, observacoes, clinica_id, pacientes(nome), clinicas(nome)')
    .eq('profissional_id', Number(p.profissionalId))
    .gte('data_hora', new Date(inicio.getTime() - DURACAO_MAXIMA * MINUTO).toISOString())
    .lt('data_hora', fim.toISOString())
    .order('data_hora');
  if (error) throw error;
  return ((data || []) as LinhaConsulta[])
    .filter((l) => ocupaHorario(l) && String(l.id) !== String(p.ignorarId ?? ''))
    .map((l) => {
      const comeca = new Date(l.data_hora).getTime();
      return {
        inicio: comeca,
        fim: comeca + duracaoValida(l.duracao_minutos) * MINUTO,
        paciente: primeiro(l.pacientes)?.nome,
        // A unidade só entra na frase quando é outra.
        clinica: String(l.clinica_id) !== String(p.clinicaId) ? primeiro(l.clinicas)?.nome : null,
      };
    });
}

/** Compromissos do Google, lidos da nuvem. Sem internet (ou sem a integração neste banco) não impedem de marcar. */
async function compromissosDoGoogle(profissionalId: string | number, inicio: Date, fim: Date): Promise<Periodo[]> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];
  const { data, error } = await supabase.from('google_bloqueios')
    .select('inicio, fim')
    .eq('profissional_id', Number(profissionalId))
    .lt('inicio', fim.toISOString())
    .gt('fim', inicio.toISOString())
    .order('inicio')
    .limit(5);
  if (error) {
    console.error('[agenda] compromissos do Google não lidos:', error.message);
    return [];
  }
  return ((data || []) as { inicio: string; fim: string }[])
    .map((b) => ({ inicio: new Date(b.inicio).getTime(), fim: new Date(b.fim).getTime() }));
}

/** null = pode marcar. Lança quando a agenda não pôde ser lida: sem conferir, a tela não grava. */
export async function conferirHorario(p: PedidoHorario): Promise<AvisoHorario | null> {
  if (!p.profissionalId) return null;
  const inicio = new Date(`${p.data}T${p.hora}:00`);
  if (Number.isNaN(inicio.getTime())) return null;
  const duracao = duracaoValida(p.duracao);
  const fim = new Date(inicio.getTime() + duracao * MINUTO);
  const [horario, consultas, google] = await Promise.all([
    carregarHorarioProfissional(p.clinicaId, p.profissionalId),
    consultasPerto(p, inicio, fim),
    compromissosDoGoogle(p.profissionalId, inicio, fim),
  ]);
  return avaliarHorario({ data: p.data, hora: p.hora, duracao, profissional: p.profissional, horario, consultas, google });
}

/** A frase do banco quando ele recusa por horário ocupado; null quando a recusa é outra. */
export function recusaDeHorario(erro: unknown): string | null {
  const e = erro as { hint?: unknown; message?: unknown } | null | undefined;
  return e?.hint === 'horario_ocupado' ? String(e.message || 'Este horário já está ocupado.') : null;
}
