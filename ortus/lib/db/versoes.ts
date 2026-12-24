import { supabase } from '@/lib/supabase';
import type { TabelaDoProntuario } from '@/lib/db/cancelamento';

export type VersaoDoRegistro = {
  id: string;
  motivo: 'edicao' | 'cancelamento' | 'exclusao';
  /** A linha como estava antes da mudança. */
  versao: Record<string, unknown>;
  /** Quem mudou (não quem escreveu a versão guardada). */
  autor_nome: string | null;
  criado_em: string;
};

/**
 * Versões anteriores de um registro, da mais nova para a mais antiga.
 * Ficam só na nuvem: no aplicativo a leitura também vai direto para lá e precisa de internet.
 */
export async function listarVersoes(tabela: TabelaDoProntuario, linhaId: string): Promise<VersaoDoRegistro[]> {
  const { data, error } = await supabase.from('prontuario_versoes')
    .select('id, motivo, versao, autor_nome, criado_em')
    .eq('tabela', tabela)
    .eq('linha_id', linhaId)
    .order('criado_em', { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data ?? []) as VersaoDoRegistro[];
}
