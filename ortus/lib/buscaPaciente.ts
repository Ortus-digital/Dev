'use client';

/**
 * Busca de paciente no banco: por nome, telefone ou CPF, com limite. Nenhuma tela carrega a lista
 * inteira: o PostgREST corta em 1000 linhas sem avisar, e quem ficava de fora era cadastrado de novo.
 *
 * No site lê a vista v_pacientes_lista (migration 20261226), que ignora acento e guarda telefone e CPF
 * só com os números. No aplicativo, e enquanto o banco não recebeu a vista, lê a tabela.
 */
import { useEffect, useMemo, useState } from 'react';
import { dados as tabelas } from '@/lib/local/consulta';
import { modoDados } from '@/lib/local/cliente';
import { digitosDaBusca, pacienteCombina, padraoContem, palavrasDaBusca, semAcento } from '@/lib/textoBusca';

export type PacienteBusca = {
  id: string;
  nome: string;
  telefone: string | null;
  cpf: string | null;
  clinica_id: number | null;
  plano_id: string | null;
};

const VISTA = 'v_pacientes_lista';
const COLUNAS = 'id, nome, telefone, cpf, clinica_id, plano_id';
const LIMITE = 20;

export type FontePacientes = 'v_pacientes_lista' | 'pacientes';
type Consulta = ReturnType<typeof tabelas.from>;

/** O banco deste site ainda não tem a vista: vale até recarregar a página. */
let semVista = false;

export async function fonteDePacientes(): Promise<FontePacientes> {
  return semVista || (await modoDados()) === 'local' ? 'pacientes' : VISTA;
}

/** Erro de "essa vista não existe". Anota, para as próximas buscas irem direto à tabela. */
export function vistaAusente(erro: { code?: string } | null): boolean {
  if (erro?.code !== 'PGRST205' && erro?.code !== '42P01') return false;
  semVista = true;
  return true;
}

/** Põe na consulta o que foi digitado. O texto nunca entra num .or(): lá só vão dígitos. */
export function filtrarPorTermo(consulta: Consulta, termo: string, fonte: FontePacientes): Consulta {
  const digitos = digitosDaBusca(termo);
  if (digitos) {
    if (fonte === VISTA) return consulta.or(`telefone_digitos.ilike.%${digitos}%,cpf_digitos.ilike.%${digitos}%`);
    // Na tabela, telefone e CPF têm máscara: aceita qualquer sinal entre um número e outro.
    const padrao = `%${digitos.split('').join('%')}%`;
    return consulta.or(`telefone.ilike.${padrao},cpf.ilike.${padrao}`);
  }
  return palavrasDaBusca(termo).reduce(
    (q, palavra) => (fonte === VISTA ? q.ilike('nome_busca', padraoContem(semAcento(palavra))) : q.ilike('nome', padraoContem(palavra))),
    consulta,
  );
}

function paraPaciente(linha: Record<string, unknown>): PacienteBusca {
  return {
    id: String(linha.id),
    nome: String(linha.nome || 'Paciente'),
    telefone: (linha.telefone as string | null) ?? null,
    cpf: (linha.cpf as string | null) ?? null,
    clinica_id: linha.clinica_id == null ? null : Number(linha.clinica_id),
    plano_id: (linha.plano_id as string | null) ?? null,
  };
}

/** Lança quando a consulta falha: lista vazia quer dizer que não há paciente com aquele termo. */
export async function buscarPacientes({ termo, clinicaIds, limite = LIMITE, comTelefone = false }: {
  termo: string;
  clinicaIds: Array<string | number>;
  limite?: number;
  /** Só quem tem telefone gravado (mensagens). */
  comTelefone?: boolean;
}): Promise<PacienteBusca[]> {
  const ids = clinicaIds.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (ids.length === 0) return [];
  const fonte = await fonteDePacientes();
  // Pelos dígitos da tabela vêm também números em que eles não estão juntos, e o certo pode estar no fim da lista:
  // pede todos (na nuvem o banco para em 1000) e confere abaixo.
  const quantos = fonte === 'pacientes' && digitosDaBusca(termo) ? 5000 : limite;

  let consulta: Consulta = tabelas.from(fonte).select(COLUNAS).in('clinica_id', ids);
  if (comTelefone) consulta = consulta.not('telefone', 'is', null).neq('telefone', '');
  const { data, error } = await filtrarPorTermo(consulta, termo, fonte)
    .order(fonte === VISTA ? 'nome_busca' : 'nome')
    .order('id')
    .limit(quantos);
  if (error) {
    if (fonte === VISTA && vistaAusente(error)) return buscarPacientes({ termo, clinicaIds, limite, comTelefone });
    throw error;
  }
  return ((data || []) as Record<string, unknown>[])
    .map(paraPaciente)
    .filter((p) => pacienteCombina(p, termo))
    .slice(0, limite);
}

/** Um paciente pelo id (o que já estava escolhido). null quando ele não existe ou não é visível. */
export async function carregarPaciente(id: string): Promise<PacienteBusca | null> {
  const { data, error } = await tabelas.from('pacientes').select(COLUNAS).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? paraPaciente(data as Record<string, unknown>) : null;
}

/**
 * A busca enquanto a pessoa digita. `buscando` fica ligado até o banco responder ao termo de agora:
 * antes disso ninguém pode dizer "não achei", senão a pessoa cadastra de novo quem já existe.
 */
export function useBuscaPaciente(
  termo: string,
  clinicaIds: Array<string | number>,
  { ativo = true, limite = LIMITE, semTermo = false }: { ativo?: boolean; limite?: number; /** Com o campo vazio, traz os primeiros. */ semTermo?: boolean } = {},
): { lista: PacienteBusca[]; buscando: boolean; falhou: boolean } {
  const [resposta, setResposta] = useState<{ escopo: string; termo: string; lista: PacienteBusca[]; falhou: boolean }>({ escopo: '', termo: '', lista: [], falhou: false });
  const escopo = clinicaIds.map(String).join(',');
  const limpo = termo.trim();
  const procura = ativo && !!escopo && (!!limpo || semTermo);

  useEffect(() => {
    if (!procura) return;
    let vale = true;
    const timer = window.setTimeout(() => {
      buscarPacientes({ termo: limpo, clinicaIds: escopo.split(','), limite })
        .then((lista) => ({ lista, falhou: false }), () => ({ lista: [] as PacienteBusca[], falhou: true }))
        .then((r) => { if (vale) setResposta({ escopo, termo: limpo, ...r }); });
    }, limpo ? 250 : 0);
    return () => { vale = false; window.clearTimeout(timer); };
  }, [procura, escopo, limpo, limite]);

  const emDia = resposta.escopo === escopo && resposta.termo === limpo;
  // Até a resposta nova chegar vale a anterior das mesmas clínicas, só com quem bate com o termo de agora.
  const lista = useMemo(
    () => (procura && resposta.escopo === escopo ? resposta.lista.filter((p) => pacienteCombina(p, limpo)) : []),
    [procura, resposta, escopo, limpo],
  );
  return { lista, buscando: procura && !emDia, falhou: procura && emDia && resposta.falhou };
}
