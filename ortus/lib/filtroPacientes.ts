/** Regras da lista de Pacientes, iguais às da vista v_pacientes_lista. Puro: serve ao aplicativo e aos testes. */
import { pacienteCombina, semAcento } from '@/lib/textoBusca';

export type SituacaoPaciente = 'novo' | 'ativo' | 'agendado';

export type PacienteDaLista = {
  id: string;
  nome: string;
  telefone: string | null;
  email: string | null;
  cpf: string | null;
  foto_url: string | null;
  clinica_id: number | null;
  plano_id: string | null;
  clinica_nome: string | null;
  plano_rotulo: string;
  /** null quando o banco ainda não tem a vista da lista. */
  situacao: SituacaoPaciente | null;
};

export type FiltrosPacientes = {
  termo: string;
  /** Id da clínica, ou 'todas'. */
  clinica: string;
  situacao: 'todos' | SituacaoPaciente;
  comDebito: boolean;
  semConsultaDias: number | null;
  procedimento: string;
  ordem: { campo: 'nome' | 'plano' | 'status'; dir: 'asc' | 'desc' };
};

/** O que os filtros olham e a tela não mostra. */
export type PacienteLocal = PacienteDaLista & {
  ultima_consulta: string | null;
  tem_debito: boolean;
  procedimentos_pendentes: string;
};

export type ConsultaDoPaciente = {
  data_hora: string;
  status?: string | null;
  tipo_registro?: string | null;
  observacoes?: string | null;
};

/** Situação, última consulta e débito de um paciente, a partir das linhas dele. */
export function resumirPaciente(
  consultas: ConsultaDoPaciente[],
  tratamentos: { procedimento?: string | null; status?: string | null }[],
  temDebitoAberto: boolean,
  agora = Date.now(),
): Pick<PacienteLocal, 'situacao' | 'ultima_consulta' | 'tem_debito' | 'procedimentos_pendentes'> {
  const deVerdade = consultas.filter((c) => c.tipo_registro !== 'debito_manual' && c.observacoes !== 'Débito manual');
  const realizadas = deVerdade.filter((c) => c.status === 'concluido' || c.status === 'fiado').map((c) => c.data_hora);
  return {
    // Consulta futura cancelada não deixa ninguém "agendado".
    situacao: deVerdade.some((c) => (c.status || 'agendado') === 'agendado' && new Date(c.data_hora).getTime() > agora)
      ? 'agendado'
      : deVerdade.length > 0 ? 'ativo' : 'novo',
    ultima_consulta: realizadas.length ? realizadas.reduce((a, b) => (new Date(a) > new Date(b) ? a : b)) : null,
    tem_debito: temDebitoAberto || consultas.some((c) => c.status === 'fiado'),
    procedimentos_pendentes: tratamentos
      .filter((t) => t.status !== 'concluido' && t.status !== 'cancelado')
      .map((t) => semAcento(t.procedimento)).join(' | '),
  };
}

/** Antes deste dia (AAAA-MM-DD), a última consulta já passou dos dias pedidos. */
export function corteSemConsulta(dias: number, agora = Date.now()): string {
  return new Date(agora - dias * 86_400_000).toISOString().slice(0, 10);
}

/** Os filtros e a ordem da tela, para quem já tem as linhas na mão (aplicativo). */
export function filtrarPacientes<T extends PacienteLocal>(linhas: T[], f: FiltrosPacientes, agora = Date.now()): T[] {
  const procedimento = semAcento(f.procedimento).trim();
  const corte = f.semConsultaDias === null ? null : corteSemConsulta(f.semConsultaDias, agora);
  const campo = (p: T) => (f.ordem.campo === 'plano' ? p.plano_rotulo : f.ordem.campo === 'status' ? p.situacao || '' : p.nome);
  const sinal = f.ordem.dir === 'asc' ? 1 : -1;
  return linhas
    .filter((p) => pacienteCombina(p, f.termo)
      && (f.clinica === 'todas' || String(p.clinica_id) === f.clinica)
      && (f.situacao === 'todos' || p.situacao === f.situacao)
      && (!f.comDebito || p.tem_debito)
      && (corte === null || p.ultima_consulta === null || p.ultima_consulta < corte)
      && (!procedimento || p.procedimentos_pendentes.includes(procedimento)))
    .sort((a, b) => sinal * semAcento(campo(a)).localeCompare(semAcento(campo(b)), 'pt-BR')
      || semAcento(a.nome).localeCompare(semAcento(b.nome), 'pt-BR'));
}
