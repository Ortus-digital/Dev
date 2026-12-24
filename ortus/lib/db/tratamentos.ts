import { dados as tabelas } from '@/lib/local/consulta';
import { jaEstaAssim, MudouEmOutraTela } from '@/lib/db/cancelamento';
import { incluir } from '@/lib/db/inclusao';
import { rowToTratamento, type TratamentoPaciente } from '@/lib/db/types';
import { inserir, listar, modoDados, remover } from '@/lib/local/cliente';

export async function listarTratamentos(pacienteId: string): Promise<TratamentoPaciente[]> {
  const modo = await modoDados();
  if (modo === 'local') {
    const linhas = await listar<Record<string, unknown>>('paciente_tratamentos', {
      filtros: [{ col: 'paciente_id', op: 'eq', valor: pacienteId }],
      ordem: [
        { col: 'data', asc: false },
        { col: 'criado_em', asc: false },
      ],
    });
    return linhas.map(rowToTratamento);
  }

  const { data, error } = await tabelas.from('paciente_tratamentos')
    .select('*')
    .eq('paciente_id', pacienteId)
    .order('data', { ascending: false, nullsFirst: false })
    .order('criado_em', { ascending: false });

  if (error) throw error;
  return (data || []).map(rowToTratamento);
}

export async function criarTratamento(
  pacienteId: string,
  clinicaId: number | string | null | undefined,
  input: Omit<TratamentoPaciente, 'id' | 'paciente_id' | 'clinica_id' | 'criado_em' | 'orcamento_id'>,
): Promise<TratamentoPaciente> {
  const payload = {
    paciente_id: pacienteId,
    clinica_id: clinicaId ? Number(clinicaId) : null,
    procedimento: input.procedimento,
    dente: input.dente || null,
    valor: input.valor ?? 0,
    status: input.status || 'planejado',
    data: input.data || null,
    observacoes: input.observacoes || null,
    profissional_id: input.profissional_id ?? null,
  };

  const modo = await modoDados();
  if (modo === 'local') {
    const salvo = await inserir<Record<string, unknown>>('paciente_tratamentos', { ...payload, legacy_id: Date.now().toString() });
    return rowToTratamento(salvo);
  }
  return rowToTratamento(await incluir('paciente_tratamentos', payload));
}

/**
 * Muda o tratamento. `statusLido` é o status que a pessoa via: se outra pessoa já concluiu ou reabriu,
 * a gravação não entra por cima (concluir duas vezes lançaria a comissão duas vezes).
 */
export async function atualizarTratamento(
  id: string,
  input: Partial<Omit<TratamentoPaciente, 'id' | 'paciente_id' | 'clinica_id' | 'criado_em' | 'orcamento_id'>>,
  statusLido: string,
): Promise<TratamentoPaciente> {
  const mudancas: Record<string, unknown> = {};
  for (const campo of ['procedimento', 'dente', 'valor', 'status', 'data', 'observacoes', 'profissional_id'] as const) {
    if (input[campo] !== undefined) mudancas[campo] = input[campo];
  }
  const { data, error } = await tabelas.from('paciente_tratamentos')
    .update(mudancas)
    .eq('id', id)
    .eq('status', statusLido)
    .select('*');
  if (error) throw error;
  const linha = (data as Record<string, unknown>[] | null)?.[0] ?? await jaEstaAssim('paciente_tratamentos', id, mudancas);
  if (!linha) throw new MudouEmOutraTela('Outra pessoa mudou este tratamento, e a sua mudança não foi salva. Feche, abra de novo e confira.');
  return rowToTratamento(linha);
}

/** Exclusão que a regra de acesso barra não dá erro, só não apaga: sem a linha de volta, não excluiu. */
export async function excluirTratamento(id: string): Promise<void> {
  if ((await modoDados()) === 'local') {
    await remover('paciente_tratamentos', id);
    return;
  }
  const { data, error } = await tabelas.from('paciente_tratamentos').delete().eq('id', id).select('id');
  if (error) throw error;
  if (!(data as unknown[] | null)?.length) throw new MudouEmOutraTela('Você não pode excluir este tratamento, ou ele já foi excluído por outra pessoa.');
}
