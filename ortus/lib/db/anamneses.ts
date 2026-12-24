import { supabase } from '@/lib/supabase';
import { avisarMudancaNaAssinatura } from '@/lib/assinaturaCliente';
import { dados as tabelas } from '@/lib/local/consulta';
import { rowToAnamnese, type AnamnesePaciente } from '@/lib/db/types';
import { cancelarRegistro, jaEstaAssim, MudouEmOutraTela } from '@/lib/db/cancelamento';
import { incluir } from '@/lib/db/inclusao';
import { inserir, listar, modoDados } from '@/lib/local/cliente';
import { meuProfissionalId } from '@/lib/meuProfissional';

export async function listarAnamneses(pacienteId: string): Promise<AnamnesePaciente[]> {
  const modo = await modoDados();
  if (modo === 'local') {
    const linhas = await listar<Record<string, unknown>>('paciente_anamneses', {
      filtros: [{ col: 'paciente_id', op: 'eq', valor: pacienteId }],
      ordem: [
        { col: 'data', asc: false },
        { col: 'criado_em', asc: false },
      ],
    });
    return linhas.map(rowToAnamnese);
  }

  const { data, error } = await tabelas.from('paciente_anamneses')
    .select('*')
    .eq('paciente_id', pacienteId)
    .order('data', { ascending: false, nullsFirst: false })
    .order('criado_em', { ascending: false });

  if (error) throw error;
  return (data || []).map(rowToAnamnese);
}

export async function criarAnamnese(
  pacienteId: string,
  input: Pick<AnamnesePaciente, 'modelo_id' | 'modelo_nome' | 'data' | 'preenchido_por' | 'respostas' | 'perguntas_snapshot'>,
  quem: string | null,
): Promise<AnamnesePaciente> {
  const payload = {
    paciente_id: pacienteId,
    modelo_id: input.modelo_id || null,
    modelo_nome: input.modelo_nome || null,
    data: input.data || null,
    preenchido_por: input.preenchido_por || 'profissional',
    respostas: input.respostas || {},
    perguntas_snapshot: input.perguntas_snapshot || null,
  };

  const modo = await modoDados();
  if (modo === 'local') {
    // Sem internet, quem preencheu vai na linha: outra pessoa pode ser quem envia depois. No site quem assina é o banco.
    const salva = await inserir<Record<string, unknown>>('paciente_anamneses', {
      ...payload, legacy_id: Date.now().toString(), profissional_id: await meuProfissionalId(), profissional_nome: quem,
    });
    return rowToAnamnese(salva);
  }
  return rowToAnamnese(await incluir('paciente_anamneses', payload));
}

/**
 * Corrige as respostas e a data. O modelo, as perguntas e quem respondeu não mudam: a anamnese é o
 * retrato daquele dia. Vale só sobre a versão que a pessoa abriu; o banco guarda a anterior.
 */
export async function atualizarAnamnese(
  anamnese: Pick<AnamnesePaciente, 'id' | 'updated_at' | 'data' | 'respostas'>,
  input: { data: string | null; respostas: Record<string, unknown> },
  quem: string | null,
  tentativas = 3,
): Promise<AnamnesePaciente> {
  const local = (await modoDados()) === 'local';
  let consulta = tabelas.from('paciente_anamneses')
    .update({
      data: input.data || null,
      respostas: input.respostas,
      atualizado_em: new Date().toISOString(),
      // No site o nome é do banco; o banco local não tem gatilho.
      ...(local ? { editado_por_nome: quem } : {}),
    })
    .eq('id', anamnese.id);
  if (anamnese.updated_at) consulta = consulta.eq('updated_at', anamnese.updated_at);
  const { data, error } = await consulta.select('*');
  if (error) throw error;
  const linha = (data as Record<string, unknown>[] | null)?.[0]
    ?? await jaEstaAssim('paciente_anamneses', anamnese.id, { data: input.data || null, respostas: input.respostas });
  if (!linha && tentativas > 1) {
    // O carimbo muda sozinho quando a anamnese sobe para a nuvem. Só é de outra pessoa se o conteúdo não é mais o que esta tela mostrava.
    const comoAbriu = await jaEstaAssim('paciente_anamneses', anamnese.id, { data: anamnese.data || null, respostas: anamnese.respostas, cancelado_em: null });
    if (comoAbriu && comoAbriu.updated_at !== anamnese.updated_at) {
      return atualizarAnamnese({ ...anamnese, updated_at: rowToAnamnese(comoAbriu).updated_at }, input, quem, tentativas - 1);
    }
  }
  if (!linha) throw new MudouEmOutraTela('Outra pessoa mudou esta anamnese depois que você abriu, e a sua correção não foi salva. Feche, abra de novo e confira.');
  return rowToAnamnese(linha);
}

/** Anamnese não se apaga: cancela com motivo, e continua na lista. */
export async function cancelarAnamnese(id: string, motivo: string, quem: string | null): Promise<AnamnesePaciente> {
  return rowToAnamnese(await cancelarRegistro('paciente_anamneses', id, motivo, quem));
}

export async function gerarLinkAnamnesePaciente(
  pacienteId: string,
  modeloId: string,
  clinicaId?: number | string | null,
): Promise<{ url: string; expires_at: string }> {
  // Frase escrita para a pessoa: o código P0001 faz fraseDeErro mostrar o texto como está.
  const recusa = (texto: string) => Object.assign(new Error(texto), { code: 'P0001' });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw recusa('Gerar o link precisa de internet. A anamnese pode ser preenchida aqui mesmo, pelo profissional.');
  }

  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw recusa('Sessão expirada. Faça login novamente.');

  const res = await fetch('/api/anamnese/gerar-link', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({
      paciente_id: pacienteId,
      modelo_id: modeloId,
      clinica_id: clinicaId ?? null,
    }),
  });

  const body = await res.json().catch(() => ({}));
  // 402 = modo de consulta: a faixa de assinatura confere de novo e aparece na hora.
  if (res.status === 402) avisarMudancaNaAssinatura();
  if (!res.ok) throw recusa(body.error || 'Não foi possível gerar o link agora. Tente de novo.');
  return { url: body.url, expires_at: body.expires_at };
}
