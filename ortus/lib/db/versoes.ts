import { api } from '@/lib/api';
import type { TabelaDoProntuario } from '@/lib/db/cancelamento';
import type { VersaoDoRegistro } from '@/lib/db/types';

export type { VersaoDoRegistro };

/**
 * Versões anteriores de um registro, da mais nova para a mais antiga.
 * Ficam só no servidor: no aplicativo esta leitura também precisa de internet.
 */
export async function listarVersoes(tabela: TabelaDoProntuario, linhaId: string): Promise<VersaoDoRegistro[]> {
  const { data, error } = await api.get<VersaoDoRegistro[]>(`/prontuario/versoes/${tabela}/${linhaId}`);
  if (error) throw error;
  return data;
}
