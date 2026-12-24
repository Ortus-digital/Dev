import { igual } from '@/lib/fichaMescla';
import { dados as tabelas } from '@/lib/local/consulta';

export type TabelaDoProntuario = 'paciente_evolucoes' | 'paciente_anamneses' | 'paciente_documentos';

/**
 * A linha não está mais como a tela mostrava: outra pessoa mudou, cancelou ou excluiu, ou o acesso não deixa.
 * A frase aparece como está (P0001), e quem recebe este erro relê as listas da ficha.
 */
export class MudouEmOutraTela extends Error {
  code = 'P0001';
}

/**
 * A mudança não pegou nenhuma linha. Se o banco já está como a pessoa quer, foi a tentativa de antes que entrou sem a
 * resposta chegar: devolve a linha como está. Senão, `null`.
 */
export async function jaEstaAssim(tabela: string, id: string, mudancas: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const { data, error } = await tabelas.from(tabela).select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  const linha = data as Record<string, unknown> | null;
  return linha && Object.entries(mudancas).every(([campo, valor]) => igual(linha[campo], valor)) ? linha : null;
}

/**
 * Cancela um registro do prontuário. Ele não some: fica na lista, riscado, com quem, quando e por quê.
 * No site, quem e quando são do banco; no aplicativo vão daqui, e o banco confere na sincronização.
 */
export async function cancelarRegistro(
  tabela: TabelaDoProntuario,
  id: string,
  motivo: string,
  quem: string | null,
): Promise<Record<string, unknown>> {
  const { data, error } = await tabelas.from(tabela)
    .update({ cancelado_em: new Date().toISOString(), cancelado_por_nome: quem, cancelado_motivo: motivo.trim() })
    .eq('id', id)
    .is('cancelado_em', null)
    .select('*');
  if (error) throw error;
  const linha = (data as Record<string, unknown>[] | null)?.[0];
  if (!linha) throw new MudouEmOutraTela('Este registro já estava cancelado, ou você não pode cancelar. Feche e confira a lista.');
  return linha;
}
