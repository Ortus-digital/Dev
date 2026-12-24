/**
 * Horário de atendimento de cada profissional em cada clínica (tabela profissionais_horarios, que também
 * existe no aplicativo). As regras de conflito estão em lib/regrasHorario.ts.
 */
import { dados as tabelas } from '@/lib/local/consulta';
import { carregarConfigComErro, salvarConfig } from '@/lib/configClinica';
import { horarioProfissionalKey } from '@/lib/configKeys';

export type HorarioDia = 'seg' | 'ter' | 'qua' | 'qui' | 'sex' | 'sab' | 'dom';

export type HorarioAtendimento = {
  inicio: string;
  fim: string;
  intervalo: number;
  limiteSimultaneo: number;
  dias: Record<HorarioDia, boolean>;
  observacoes: string;
};

type LinhaHorario = {
  inicio: string;
  fim: string;
  intervalo_minutos: number;
  limite_simultaneo: number;
  dias_semana: Record<string, boolean>;
  observacoes?: string | null;
};

function daLinha(linha: LinhaHorario): HorarioAtendimento {
  return {
    inicio: String(linha.inicio).slice(0, 5),
    fim: String(linha.fim).slice(0, 5),
    intervalo: linha.intervalo_minutos,
    limiteSimultaneo: linha.limite_simultaneo,
    dias: linha.dias_semana as Record<HorarioDia, boolean>,
    observacoes: linha.observacoes || '',
  };
}

/** Valor JSON guardado em `configuracoes_clinica`, de antes da tabela. */
function doValor(valor: unknown): HorarioAtendimento | null {
  if (!valor || typeof valor !== 'object') return null;
  const bruto = valor as Partial<HorarioAtendimento>;
  if (typeof bruto.inicio !== 'string' || typeof bruto.fim !== 'string') return null;
  if (!bruto.dias || typeof bruto.dias !== 'object') return null;
  return {
    inicio: bruto.inicio.slice(0, 5),
    fim: bruto.fim.slice(0, 5),
    intervalo: Number(bruto.intervalo) || 0,
    limiteSimultaneo: Number(bruto.limiteSimultaneo) || 1,
    dias: bruto.dias as Record<HorarioDia, boolean>,
    observacoes: typeof bruto.observacoes === 'string' ? bruto.observacoes : '',
  };
}

/** null quando ninguém cadastrou o horário desta pessoa. Lança quando a leitura falha. */
export async function carregarHorarioProfissional(
  clinicaId: string | number,
  profissionalId: string | number,
): Promise<HorarioAtendimento | null> {
  const { data, error } = await tabelas.from('profissionais_horarios')
    .select('inicio, fim, intervalo_minutos, limite_simultaneo, dias_semana, observacoes')
    .eq('clinica_id', Number(clinicaId))
    .eq('profissional_id', Number(profissionalId))
    .maybeSingle();
  if (error) throw error;
  if (data) return daLinha(data as LinhaHorario);
  return doValor(await carregarConfigComErro<unknown>(clinicaId, horarioProfissionalKey(profissionalId), null));
}

export async function salvarHorarioProfissional(
  clinicaId: string | number,
  profissionalId: string | number,
  horario: HorarioAtendimento,
): Promise<void> {
  const { data, error } = await tabelas.from('profissionais_horarios').upsert(
    {
      clinica_id: Number(clinicaId),
      profissional_id: Number(profissionalId),
      inicio: horario.inicio,
      fim: horario.fim,
      intervalo_minutos: horario.intervalo,
      limite_simultaneo: horario.limiteSimultaneo,
      dias_semana: horario.dias,
      observacoes: horario.observacoes || null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'profissional_id,clinica_id' },
  ).select('id');
  if (error) throw error;
  if (Array.isArray(data) && data.length === 0) throw new Error('O horário não foi salvo.');

  // Cópia em configuração, que versões antigas do aplicativo ainda leem. Só o administrador grava: a recusa
  // dela não desfaz o que já foi salvo acima.
  await salvarConfig(clinicaId, horarioProfissionalKey(profissionalId), horario).catch(() => undefined);
}
