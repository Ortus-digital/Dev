import { dados as tabelas } from '@/lib/local/consulta';
import { rowToEvolucao, type EvolucaoPaciente } from '@/lib/db/types';
import { cancelarRegistro } from '@/lib/db/cancelamento';
import { incluir } from '@/lib/db/inclusao';
import { inserir, listar, modoDados } from '@/lib/local/cliente';
import { meuProfissionalId } from '@/lib/meuProfissional';

export async function listarEvolucoes(pacienteId: string): Promise<EvolucaoPaciente[]> {
  const modo = await modoDados();
  if (modo === 'local') {
    const linhas = await listar<Record<string, unknown>>('paciente_evolucoes', {
      filtros: [{ col: 'paciente_id', op: 'eq', valor: pacienteId }],
      ordem: [
        { col: 'data', asc: false },
        { col: 'criado_em', asc: false },
      ],
    });
    return linhas.map(rowToEvolucao);
  }

  const { data, error } = await tabelas.from('paciente_evolucoes')
    .select('*')
    .eq('paciente_id', pacienteId)
    .order('data', { ascending: false, nullsFirst: false })
    .order('criado_em', { ascending: false });

  if (error) throw error;
  return (data || []).map(rowToEvolucao);
}

export async function criarEvolucao(
  pacienteId: string,
  input: { texto: string; data?: string | null; profissional?: string | null; complementoDe?: string | null },
): Promise<EvolucaoPaciente> {
  const payload = {
    paciente_id: pacienteId,
    texto: input.texto,
    data: input.data || null,
    profissional_nome: input.profissional || null,
    ...(input.complementoDe ? { complemento_de: input.complementoDe } : {}),
  };

  const modo = await modoDados();
  if (modo === 'local') {
    // Sem internet, quem assina vai na linha: outra pessoa pode ser quem envia depois. No site quem assina é o banco.
    const salva = await inserir<Record<string, unknown>>('paciente_evolucoes', { ...payload, legacy_id: Date.now().toString(), profissional_id: await meuProfissionalId() });
    return rowToEvolucao(salva);
  }
  return rowToEvolucao(await incluir('paciente_evolucoes', payload));
}

/** Evolução não se apaga nem se edita: cancela com motivo, ou recebe complemento. */
export async function cancelarEvolucao(id: string, motivo: string, quem: string | null): Promise<EvolucaoPaciente> {
  return rowToEvolucao(await cancelarRegistro('paciente_evolucoes', id, motivo, quem));
}
