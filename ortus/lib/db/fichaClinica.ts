import { supabase } from '@/lib/supabase';
import { dados as tabelas } from '@/lib/local/consulta';
import { modoDados } from '@/lib/local/cliente';
import { aplicarAlteracoes, type AlteracaoFicha, type ConflitoFicha, type FichaJson } from '@/lib/fichaMescla';
import { bancoDesatualizado } from '@/lib/fraseDeErro';

export type FichaGravada = { ficha: FichaJson; updated_at: string | null; conflitos: ConflitoFicha[] };

const TENTATIVAS = 5;

function frase(texto: string, code = 'P0001') {
  return Object.assign(new Error(texto), { code });
}

/** Só a ficha clínica do paciente, com o carimbo da versão. */
export async function lerFicha(pacienteId: string): Promise<{ ficha: FichaJson; updated_at: string | null }> {
  const { data, error } = await tabelas.from('pacientes').select('ficha_medica, updated_at').eq('id', pacienteId).maybeSingle();
  if (error) throw error;
  if (!data) throw frase('Paciente não encontrado, ou você não tem acesso a esta ficha.');
  return { ficha: (data.ficha_medica as FichaJson | null) || {}, updated_at: (data.updated_at as string | null) ?? null };
}

/**
 * Grava só o que mudou na ficha clínica (ver lib/fichaMescla.ts).
 *
 * No site quem mescla é o banco, com a linha travada. No aplicativo (o banco local não tem
 * função) e no banco que ainda não recebeu `ficha_mesclar`, a mescla é feita aqui: lê a linha,
 * aplica e grava só se ela continua como foi lida; se alguém gravou no meio, lê de novo.
 */
export async function mesclarFicha(pacienteId: string, alteracoes: AlteracaoFicha[]): Promise<FichaGravada> {
  if ((await modoDados()) !== 'local') {
    const { data, error } = await supabase.rpc('ficha_mesclar', { p_paciente: pacienteId, p_alteracoes: alteracoes });
    if (!error) return { conflitos: [], ...(data as Omit<FichaGravada, 'conflitos'>) };
    if (!bancoDesatualizado(error)) throw error;
  }

  let recusada: string | null | undefined;
  for (let i = 0; i < TENTATIVAS; i += 1) {
    const lida = await lerFicha(pacienteId);
    // Ninguém gravou no meio e mesmo assim a linha não mudou: é recusa, não disputa.
    if (i > 0 && lida.updated_at === recusada) throw frase('Você não pode alterar esta ficha.', '42501');
    const { ficha, conflitos, mudou } = aplicarAlteracoes(lida.ficha, alteracoes);
    if (!mudou) return { ...lida, conflitos };
    let gravar = tabelas.from('pacientes').update({ ficha_medica: ficha }).eq('id', pacienteId);
    gravar = lida.updated_at ? gravar.eq('updated_at', lida.updated_at) : gravar.is('updated_at', null);
    const { data, error } = await gravar.select('id, updated_at');
    if (error) throw error;
    const linha = (data as Array<{ updated_at?: string | null }> | null)?.[0];
    if (linha) return { ficha, updated_at: linha.updated_at ?? null, conflitos };
    recusada = lida.updated_at;
  }
  // Passa sozinho: a tela tenta de novo sem a pessoa pedir.
  throw Object.assign(frase('Outra pessoa está mudando esta ficha agora. O Ortus tenta de novo em instantes.'), { passageiro: true });
}
