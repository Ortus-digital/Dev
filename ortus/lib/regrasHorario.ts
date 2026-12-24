/**
 * Regras do horário de uma consulta. Puras, sem banco: quem lê a agenda é lib/conflitoAgenda.ts.
 * O gatilho agendamentos_conferir_horario (migration 20261226_agenda_e_indices) faz a mesma conta
 * na gravação. Mudou aqui, muda lá.
 */
import type { HorarioAtendimento, HorarioDia } from '@/lib/horarioProfissional';

export const DURACAO_PADRAO = 60;
export const DURACAO_MINIMA = 5;
export const DURACAO_MAXIMA = 720;
export const OPCOES_DURACAO = [15, 20, 30, 40, 45, 60, 75, 90, 120, 150, 180, 240];

const MINUTO = 60_000;

/** Duração gravada, ou a padrão quando a linha é antiga e não tem uma. */
export function duracaoValida(valor: unknown): number {
  const n = Math.round(Number(valor));
  if (!Number.isFinite(n) || n < DURACAO_MINIMA) return DURACAO_PADRAO;
  return Math.min(n, DURACAO_MAXIMA);
}

/** 45 min, 1 h, 1 h 30. */
export function textoDuracao(minutos: number): string {
  if (minutos < 60) return `${minutos} min`;
  const resto = minutos % 60;
  return resto ? `${Math.floor(minutos / 60)} h ${String(resto).padStart(2, '0')}` : `${minutos / 60} h`;
}

const doisDigitos = (n: number) => String(n).padStart(2, '0');

/** HH:MM de um instante, no relógio deste aparelho. */
export function horaDe(ms: number): string {
  const d = new Date(ms);
  return `${doisDigitos(d.getHours())}:${doisDigitos(d.getMinutes())}`;
}

type LinhaAgenda = {
  status?: string | null;
  tipo_registro?: string | null;
  observacoes?: string | null;
};

/** Situações em que a cadeira fica livre. */
const NAO_OCUPAM = ['cancelado', 'faltou', 'falta'];
/** Consulta que já aconteceu ocupa o horário, mas ninguém confere de novo por causa dela. */
const JA_ACONTECEU = ['concluido', 'fiado'];

/** A linha ocupa o horário do profissional? Débito manual é guardado em agendamentos, mas não é consulta. */
export function ocupaHorario(linha: LinhaAgenda): boolean {
  return !NAO_OCUPAM.includes(linha.status || 'agendado')
    && linha.tipo_registro !== 'debito_manual'
    && linha.observacoes !== 'Débito manual';
}

export type Periodo = { inicio: number; fim: number };

const cruza = (a: Periodo, b: Periodo) => a.inicio < b.fim && a.fim > b.inicio;

/**
 * Maior número de períodos ao mesmo tempo dentro do alvo. Quem termina quando o outro começa não conta.
 * Contar só quantos cruzam o alvo daria 2 para duas consultas em sequência, que nunca estão juntas.
 */
export function picoSimultaneo(alvo: Periodo, ocupados: Periodo[]): number {
  const dentro = ocupados.filter((o) => cruza(alvo, o));
  const instantes = [alvo.inicio, ...dentro.map((o) => o.inicio).filter((t) => t > alvo.inicio)];
  return Math.max(...instantes.map((t) => dentro.filter((o) => o.inicio <= t && o.fim > t).length));
}

type Marcacao = {
  data_hora: string;
  duracao_minutos?: number | null;
  profissional_id?: number | string | null;
  status?: string | null;
};

/**
 * A consulta precisa ser conferida? Só quando ela é nova, muda de lugar (data, hora ou profissional), estica
 * ou volta a valer. Encurtar, concluir, receber, cancelar e marcar falta nunca passam por aqui.
 */
export function precisaConferir(antes: Marcacao | null, depois: Marcacao): boolean {
  if (!depois.profissional_id || [...NAO_OCUPAM, ...JA_ACONTECEU].includes(depois.status || 'agendado')) return false;
  if (!antes) return true;
  return new Date(antes.data_hora).getTime() !== new Date(depois.data_hora).getTime()
    || duracaoValida(depois.duracao_minutos) > duracaoValida(antes.duracao_minutos)
    || String(antes.profissional_id ?? '') !== String(depois.profissional_id)
    || NAO_OCUPAM.includes(antes.status || 'agendado');
}

export type ConsultaNoHorario = Periodo & { paciente?: string | null; clinica?: string | null };

export type MotivoHorario = 'ocupado' | 'google' | 'expediente';

export type AvisoHorario = {
  motivos: MotivoHorario[];
  titulo: string;
  /** Uma frase por linha. */
  mensagem: string;
};

const DIA_JS_PARA_CHAVE: HorarioDia[] = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
const NOS_DIAS: Record<HorarioDia, string> = {
  dom: 'aos domingos', seg: 'às segundas', ter: 'às terças', qua: 'às quartas', qui: 'às quintas', sex: 'às sextas', sab: 'aos sábados',
};

function minutosDoDia(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function foraDoExpediente(horario: HorarioAtendimento, data: string, hora: string, duracao: number, quem: string): string | null {
  const dia = DIA_JS_PARA_CHAVE[new Date(`${data}T12:00:00`).getDay()];
  if (!horario.dias[dia]) return `${quem} não atende ${NOS_DIAS[dia]}.`;
  const inicio = minutosDoDia(hora);
  const abre = minutosDoDia(horario.inicio);
  const fecha = minutosDoDia(horario.fim);
  if (inicio < abre || inicio >= fecha) return `${quem} atende das ${horario.inicio} às ${horario.fim}.`;
  if (inicio + duracao > fecha) return `A consulta passaria do fim do expediente (${horario.fim}).`;
  return null;
}

/**
 * O que atrapalha marcar neste horário. null = livre. Nada aqui proíbe: a tela mostra e a pessoa
 * decide se encaixa.
 */
export function avaliarHorario(p: {
  data: string;
  hora: string;
  duracao: number;
  profissional?: string | null;
  /** Expediente salvo em Equipe; null quando a pessoa não tem um. Aí valem só o limite de uma consulta por vez e o Google. */
  horario: HorarioAtendimento | null;
  consultas: ConsultaNoHorario[];
  google: Periodo[];
}): AvisoHorario | null {
  const inicio = new Date(`${p.data}T${p.hora}:00`).getTime();
  if (!Number.isFinite(inicio)) return null;
  const alvo: Periodo = { inicio, fim: inicio + p.duracao * MINUTO };
  const quem = p.profissional || 'O profissional';
  const motivos: MotivoHorario[] = [];
  const linhas: string[] = [];

  const limite = Math.max(1, Number(p.horario?.limiteSimultaneo) || 1);
  const juntas = p.consultas.filter((c) => cruza(alvo, c)).sort((a, b) => a.inicio - b.inicio);
  if (juntas.length && picoSimultaneo(alvo, juntas) >= limite) {
    motivos.push('ocupado');
    const c = juntas[0];
    const detalhe = [c.paciente, c.clinica].filter(Boolean).join(', ');
    const mais = juntas.length > 1 ? ` e mais ${juntas.length - 1} no mesmo período` : '';
    linhas.push(`${quem} já tem consulta das ${horaDe(c.inicio)} às ${horaDe(c.fim)}${detalhe ? ` (${detalhe})` : ''}${mais}.`);
    if (limite > 1) linhas.push(`O limite é de ${limite} atendimentos ao mesmo tempo.`);
  }

  const compromisso = p.google.find((g) => cruza(alvo, g));
  if (compromisso) {
    motivos.push('google');
    linhas.push(`${quem} tem um compromisso no Google Agenda das ${horaDe(compromisso.inicio)} às ${horaDe(compromisso.fim)}.`);
  }

  const expediente = p.horario ? foraDoExpediente(p.horario, p.data, p.hora, p.duracao, quem) : null;
  if (expediente) {
    motivos.push('expediente');
    linhas.push(expediente);
  }

  if (!motivos.length) return null;
  const soExpediente = motivos.length === 1 && motivos[0] === 'expediente';
  return {
    motivos,
    titulo: soExpediente ? 'Fora do expediente' : 'Horário ocupado',
    mensagem: linhas.join('\n'),
  };
}
