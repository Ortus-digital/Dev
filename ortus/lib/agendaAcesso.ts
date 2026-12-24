import { presetIdFromCargo } from '@/lib/permissionPresets';

/**
 * De quem é a agenda que a pessoa vê e marca nesta clínica.
 *
 * Quem administra vê a de todos. Recepção, comercial, gestão e quem mais não
 * atende também: marcar para os dentistas é o trabalho deles. Quem atende
 * fica na própria agenda, e quem veio por convite de outra rede também.
 *
 * Só decide o que a tela mostra e oferece; quem lê e grava é o banco que confere.
 */
export function veAgendaDeTodos({ administra, convidado, cargo }: {
  administra: boolean;
  convidado: boolean;
  cargo: string | null | undefined;
}): boolean {
  if (administra) return true;
  if (convidado) return false;
  return !atendePacientes(cargo);
}

// Apoio nunca atende, mesmo citando quem atende ("Auxiliar de dentista"). Gestão só atende quando também diz a profissão
// ("Dentista e gestora"): "Gerente da clínica" e "Administrador odontológico" não têm agenda própria.
const APOIO = /auxiliar|assistente|secret|recep|atendente/i;
const GESTAO = /gerent|gestor|gest[aã]o|administra|financeir|comercial|vendas/i;
const PROFISSAO = /dentist|dontist|cirurgi|protesist|implant/i;
const ATENDE = /cl[ií]nic|cirurgi|bucomaxil|endodont|periodont|odont[oó]|prot[eé]s|prot[eé]t|higienista|harmoniza|\btsb\b|\basb\b|^dra?\.?(\s|$)/i;

/** O cargo é de quem atende (dentista e especialidades)? Auxiliar e recepção não têm agenda própria. */
export function atendePacientes(cargo: string | null | undefined): boolean {
  const texto = (cargo || '').trim();
  if (!texto || APOIO.test(texto)) return false;
  if (GESTAO.test(texto)) return PROFISSAO.test(texto);
  return presetIdFromCargo(texto) === 'dentista' || ATENDE.test(texto);
}

/** Quem está usando a agenda: a linha dela em `profissionais`. */
export type PessoaDaAgenda = {
  /** Vazio quando o login não tem cadastro de profissional. */
  profissionalId: string;
  cargo: string | null;
  admin: boolean;
  donoPlataforma: boolean;
};

type Id = string | number;
type ClinicaDaAgenda = { id: Id; convidado?: boolean | null };

/** A pessoa vê e marca na agenda de todos nesta clínica? */
export function veTodosNaClinica(pessoa: PessoaDaAgenda, clinica: ClinicaDaAgenda | null | undefined): boolean {
  const convidado = clinica?.convidado === true;
  return veAgendaDeTodos({
    // Convidado de outra rede é membro comum aqui, mesmo sendo administrador na clínica de origem.
    administra: pessoa.donoPlataforma || (pessoa.admin && !convidado),
    convidado,
    cargo: pessoa.cargo,
  });
}

export type EscopoDaAgenda = {
  /** Clínicas em que a pessoa vê a agenda de todos. */
  inteiras: string[];
  /** Clínicas em que ela vê só as próprias consultas. */
  soMinhas: string[];
};

/** Em "Todas as clínicas" a regra é de cada uma: quem administra a sua e é convidado em outra vê, na outra, só a dele. */
export function escopoDaAgenda(pessoa: PessoaDaAgenda, clinicas: ClinicaDaAgenda[]): EscopoDaAgenda {
  const inteiras: string[] = [];
  const soMinhas: string[] = [];
  for (const clinica of clinicas) {
    (!pessoa.profissionalId || veTodosNaClinica(pessoa, clinica) ? inteiras : soMinhas).push(String(clinica.id));
  }
  return { inteiras, soMinhas };
}

/** Consulta (ou coluna, ou horário ocupado) deste profissional nesta clínica aparece para a pessoa? */
export function apareceNaAgenda(
  pessoa: PessoaDaAgenda, escopo: EscopoDaAgenda, clinicaId: Id | null | undefined, profissionalId: Id | null | undefined,
): boolean {
  const clinica = String(clinicaId ?? '');
  if (escopo.inteiras.includes(clinica)) return true;
  return escopo.soMinhas.includes(clinica) && String(profissionalId ?? '') === pessoa.profissionalId;
}

/** Da equipe, quem entra nos filtros e nas colunas: quem atende numa clínica do escopo e tem a agenda à vista. */
export function profissionaisDaAgenda<T extends { id: Id; clinicas: Id[] }>(equipe: T[], pessoa: PessoaDaAgenda, escopo: EscopoDaAgenda): T[] {
  return equipe.filter((p) => p.clinicas.some((clinica) => apareceNaAgenda(pessoa, escopo, clinica, p.id)));
}

export type Unidade = { id: Id; rede_id?: Id | null };

/** As duas unidades são da mesma rede? null quando não dá para saber: uma delas não está na lista da pessoa, ou a lista ainda não chegou. */
export function mesmaRede(a: Id, b: Id, unidades: Unidade[]): boolean | null {
  if (String(a) === String(b)) return true;
  const [de, para] = [a, b].map((id) => unidades.find((u) => String(u.id) === String(id))?.rede_id);
  if (de === undefined || para === undefined) return null;
  return de !== null && String(de) === String(para);
}

/**
 * Em que unidade fica a consulta: na do atendimento, que é a escolhida no menu ou no popup. A do cadastro do paciente só
 * entra quando ninguém escolheu, ou quando a escolhida é de outra rede: ali o banco não aceita este paciente.
 */
export function unidadeDaConsulta(escolhida: string, doPaciente: Id | null | undefined, unidades: Unidade[]): string {
  if (doPaciente === null || doPaciente === undefined || doPaciente === '') return escolhida;
  if (!escolhida || mesmaRede(escolhida, doPaciente, unidades) === false) return String(doPaciente);
  return escolhida;
}

/** Onde procurar o paciente de uma unidade: nas da rede dela que a pessoa vê. Com o cadastro em outra, ele não é cadastrado de novo. */
export function unidadesDaRede(clinica: Id, unidades: Unidade[]): Id[] {
  const daRede = unidades.filter((u) => mesmaRede(u.id, clinica, unidades)).map((u) => u.id);
  return daRede.length > 0 ? daRede : [clinica];
}
