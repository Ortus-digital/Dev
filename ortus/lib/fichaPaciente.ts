import { rowToDocumentoUI, type DocumentoPacienteUI } from '@/lib/db/documentos';
import {
  legacyJsonToProntuario,
  maisNovoPrimeiro,
  rowToAnamnese,
  rowToEvolucao,
  rowToTratamento,
  type AnamnesePaciente,
  type EvolucaoPaciente,
  type TratamentoPaciente,
} from '@/lib/db/types';
import { montarContasAReceber, type ConsultaDinheiro, type DebitoDinheiro } from '@/lib/dinheiro';
import { dados as tabelas } from '@/lib/local/consulta';
import { centavos, numero } from '@/lib/orcamentos';
import { consultaVirarDebito } from '@/lib/recebimentoAgendamento';

type Linha = Record<string, unknown>;

export type FichaCarregada = {
  /** Colunas do cadastro, como estão no banco. */
  cadastro: Linha;
  /** O JSON clínico (`ficha_medica`), sem tratamento: é a base da mescla. */
  ficha: Linha;
  tratamentos: TratamentoPaciente[];
  anamneses: AnamnesePaciente[];
  documentos: DocumentoPacienteUI[];
  evolucoes: EvolucaoPaciente[];
  /** Consultas do paciente, da mais nova para a mais antiga. */
  consultas: Linha[];
  /** Débitos do paciente em qualquer situação. */
  debitos: Linha[];
};

const COM_PROFISSIONAL = '*, profissionais(nome)';
const SELECT_DA_FICHA = `*, paciente_tratamentos(*), paciente_anamneses(*), paciente_documentos(*), paciente_evolucoes(*), paciente_debitos(*), agendamentos(${COM_PROFISSIONAL})`;

const linhas = (valor: unknown): Linha[] => (Array.isArray(valor) ? (valor as Linha[]) : []);

function consultasEmOrdem(valor: unknown): Linha[] {
  return linhas(valor)
    .filter((c) => c.tipo_registro !== 'debito_manual' && c.observacoes !== 'Débito manual')
    .sort((a, b) => String(b.data_hora || '').localeCompare(String(a.data_hora || '')));
}

/**
 * A ficha inteira numa ida só ao banco. Ou vem tudo, ou falha: uma parte que não carregou
 * nunca vira "nenhum registro" na tela.
 */
export async function carregarFicha(pacienteId: string): Promise<FichaCarregada> {
  const { data, error } = await tabelas.from('pacientes').select(SELECT_DA_FICHA).eq('id', pacienteId).maybeSingle();
  if (error) throw error;
  if (!data) throw Object.assign(new Error('Paciente não encontrado, ou você não tem acesso a esta ficha.'), { code: 'P0001' });

  const {
    ficha_medica, paciente_tratamentos, paciente_anamneses, paciente_documentos,
    paciente_evolucoes, paciente_debitos, agendamentos, ...cadastro
  } = data as Linha;
  const ficha = (ficha_medica as Linha | null) || {};
  const partes = {
    tratamentos: maisNovoPrimeiro(linhas(paciente_tratamentos).map(rowToTratamento)),
    anamneses: maisNovoPrimeiro(linhas(paciente_anamneses).map(rowToAnamnese)),
    documentos: linhas(paciente_documentos).map(rowToDocumentoUI).sort((a, b) => (b.criado_em || '').localeCompare(a.criado_em || '')),
    evolucoes: maisNovoPrimeiro(linhas(paciente_evolucoes).map(rowToEvolucao)),
  };
  // Prontuário que ainda mora no JSON (banco de antes das tabelas do prontuário).
  const vazio = Object.values(partes).every((parte) => parte.length === 0);
  return {
    cadastro,
    ficha,
    ...(vazio ? legacyJsonToProntuario(ficha) : partes),
    consultas: consultasEmOrdem(agendamentos),
    debitos: linhas(paciente_debitos),
  };
}

/** Consultas e débitos de novo, depois de receber, agendar ou aprovar orçamento. */
export async function carregarConsultasEDebitos(pacienteId: string): Promise<Pick<FichaCarregada, 'consultas' | 'debitos'>> {
  const [consultas, debitos] = await Promise.all([
    tabelas.from('agendamentos').select(COM_PROFISSIONAL).eq('paciente_id', pacienteId),
    tabelas.from('paciente_debitos').select('*').eq('paciente_id', pacienteId),
  ]);
  if (consultas.error) throw consultas.error;
  if (debitos.error) throw debitos.error;
  return { consultas: consultasEmOrdem(consultas.data), debitos: linhas(debitos.data) };
}

/** Grava o cadastro e devolve a linha como ficou (com o que outra pessoa tiver mudado). */
export async function salvarCadastro(pacienteId: string, mudancas: Linha): Promise<Linha> {
  const { data, error } = await tabelas.from('pacientes').update(mudancas).eq('id', pacienteId).select('*');
  if (error) throw error;
  const linha = linhas(data)[0];
  if (!linha) throw Object.assign(new Error('Você não pode alterar este cadastro.'), { code: '42501' });
  const { ficha_medica: _ficha, ...cadastro } = linha;
  return cadastro;
}

// ---------------------------------------------------------------- trocar de unidade

/** O que o paciente deve na unidade em que está hoje: vai com ele quando muda. */
export function contasDaUnidade(consultas: Linha[], debitos: Linha[], clinicaId: number) {
  const contas = montarContasAReceber({ consultas: consultas as unknown as ConsultaDinheiro[], debitos: debitos as unknown as DebitoDinheiro[] })
    .filter((c) => c.clinicaId === clinicaId);
  return { contas, total: centavos(contas.reduce((soma, c) => soma + c.valor, 0)) };
}

/** A consulta em aberto é da unidade onde aconteceu; o que se cobra por ela passa para um débito, e o débito é que muda. */
export async function passarConsultasParaDebito(contas: ReturnType<typeof contasDaUnidade>['contas']): Promise<void> {
  for (const conta of contas) if (conta.origem === 'consulta') await consultaVirarDebito(conta.refId);
}

/** As contas em aberto passam para a unidade nova. O que já foi recebido fica no caixa da antiga. */
export async function levarContasEmAberto(pacienteId: string, de: number, para: number): Promise<void> {
  const naAntiga = (q: ReturnType<typeof tabelas.from>) => q.eq('paciente_id', pacienteId).eq('clinica_id', de).eq('status', 'pendente');
  const { error } = await naAntiga(tabelas.from('paciente_debitos').update({ clinica_id: para })).select('id');
  if (error) throw error;
  // Mudança que a regra de acesso barra não dá erro: a conta só continua onde estava.
  const ficaram = await naAntiga(tabelas.from('paciente_debitos').select('id')).limit(1);
  if (ficaram.error) throw ficaram.error;
  if ((ficaram.data as unknown[]).length) throw Object.assign(new Error('Seu acesso não permite mudar as contas da unidade antiga.'), { code: 'P0001' });
}

// ---------------------------------------------------------------- total dos tratamentos

/**
 * Quanto somam os tratamentos da ficha. O que veio de orçamento guarda o preço do item, e o desconto é do orçamento
 * inteiro: cada um leva a sua parte dele. `semDescontos` = não deu para ler algum orçamento.
 */
export function totalDosTratamentos(
  tratamentos: Pick<TratamentoPaciente, 'valor' | 'orcamento_id'>[],
  orcamentos: { id: string; valor_total?: number | string | null; desconto?: number | string | null }[],
): { soma: number; desconto: number; total: number; semDescontos: boolean } {
  const porOrcamento = new Map<string, number>();
  for (const t of tratamentos) if (t.orcamento_id) porOrcamento.set(t.orcamento_id, (porOrcamento.get(t.orcamento_id) || 0) + numero(t.valor));
  let desconto = 0;
  let semDescontos = false;
  for (const [id, valor] of porOrcamento) {
    const o = orcamentos.find((x) => String(x.id) === id);
    const cheio = o ? numero(o.valor_total) + numero(o.desconto) : 0;
    if (!o) semDescontos = true;
    else if (cheio > 0) desconto = centavos(desconto + valor * (numero(o.desconto) / cheio));
  }
  const soma = centavos(tratamentos.reduce((s, t) => s + numero(t.valor), 0));
  return { soma, desconto, total: centavos(soma - desconto), semDescontos };
}
