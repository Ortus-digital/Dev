/** Tipos do prontuário relacional (Fase 2). */

/** Registro do prontuário não se apaga: fica cancelado, com quem, quando e por quê. */
export type Cancelamento = {
  cancelado_em?: string | null;
  cancelado_por_nome?: string | null;
  cancelado_motivo?: string | null;
};

/** Como um registro do prontuário estava antes de uma mudança. */
export type VersaoDoRegistro = {
  id: string;
  motivo: 'edicao' | 'cancelamento' | 'exclusao';
  /** A linha como estava antes da mudança. */
  versao: Record<string, unknown>;
  /** Quem mudou (não quem escreveu a versão guardada). */
  autor_nome: string | null;
  criado_em: string;
};

export type TratamentoPaciente = {
  id: string;
  paciente_id?: string;
  clinica_id?: number | null;
  procedimento: string;
  dente?: string | null;
  valor: number;
  status: string;
  data?: string | null;
  observacoes?: string | null;
  criado_em?: string;
  /** Quem executou (ou vai executar). É para essa pessoa que vai a comissão. */
  profissional_id?: number | null;
  /** Veio de um orçamento aprovado: o valor já está no débito do orçamento. */
  orcamento_id?: string | null;
};

export type AnamnesePaciente = Cancelamento & {
  id: string;
  modelo_id?: string | null;
  modelo_nome?: string | null;
  data?: string | null;
  preenchido_por?: string | null;
  respostas: Record<string, unknown>;
  perguntas_snapshot?: unknown[] | null;
  criado_em?: string;
  atualizado_em?: string;
  /** Carimbo da versão lida: a edição só vale sobre ela. */
  updated_at?: string | null;
  /** Quem preencheu, quando foi alguém da equipe. */
  profissional_nome?: string | null;
  /** Quem mudou as respostas depois de salvas. */
  editado_por_nome?: string | null;
};

export type DocumentoPaciente = Cancelamento & {
  id: string;
  nome: string;
  tipo?: string | null;
  storage_path?: string | null;
  criado_em?: string;
};

export type EvolucaoPaciente = Cancelamento & {
  id: string;
  texto: string;
  data?: string | null;
  profissional?: string | null;
  criado_em?: string;
  /** Hora em que chegou ao banco. Bem depois de `criado_em` = foi escrita sem internet. */
  registrado_em?: string | null;
  /** Complemento de outra evolução: o texto original não muda. */
  complemento_de?: string | null;
};

export type ProntuarioPaciente = {
  tratamentos: TratamentoPaciente[];
  anamneses: AnamnesePaciente[];
  documentos: DocumentoPaciente[];
  evolucoes: EvolucaoPaciente[];
};

function cancelamentoDa(r: Record<string, unknown>): Cancelamento {
  return {
    cancelado_em: r.cancelado_em ? String(r.cancelado_em) : null,
    cancelado_por_nome: (r.cancelado_por_nome as string) || null,
    cancelado_motivo: (r.cancelado_motivo as string) || null,
  };
}

function rowToTratamento(r: Record<string, unknown>): TratamentoPaciente {
  return {
    id: String(r.id),
    paciente_id: r.paciente_id ? String(r.paciente_id) : undefined,
    clinica_id: r.clinica_id as number | null,
    procedimento: String(r.procedimento || ''),
    dente: (r.dente as string) || null,
    valor: Number(r.valor ?? 0),
    status: String(r.status || 'planejado'),
    data: r.data ? String(r.data).slice(0, 10) : null,
    observacoes: (r.observacoes as string) || null,
    criado_em: r.criado_em ? String(r.criado_em) : undefined,
    profissional_id: r.profissional_id == null ? null : Number(r.profissional_id),
    orcamento_id: r.orcamento_id ? String(r.orcamento_id) : null,
  };
}

function rowToAnamnese(r: Record<string, unknown>): AnamnesePaciente {
  return {
    id: String(r.id),
    modelo_id: (r.modelo_id as string) || null,
    modelo_nome: (r.modelo_nome as string) || null,
    data: r.data ? String(r.data).slice(0, 10) : null,
    preenchido_por: (r.preenchido_por as string) || null,
    respostas: (r.respostas as Record<string, unknown>) || {},
    perguntas_snapshot: (r.perguntas_snapshot as unknown[]) || null,
    criado_em: r.criado_em ? String(r.criado_em) : undefined,
    atualizado_em: r.atualizado_em ? String(r.atualizado_em) : undefined,
    updated_at: r.updated_at ? String(r.updated_at) : null,
    profissional_nome: (r.profissional_nome as string) || null,
    editado_por_nome: (r.editado_por_nome as string) || null,
    ...cancelamentoDa(r),
  };
}

function rowToDocumento(r: Record<string, unknown>): DocumentoPaciente {
  return {
    id: String(r.id),
    nome: String(r.nome || ''),
    tipo: (r.tipo as string) || null,
    storage_path: (r.storage_path as string) || null,
    criado_em: r.criado_em ? String(r.criado_em) : undefined,
    ...cancelamentoDa(r),
  };
}

function rowToEvolucao(r: Record<string, unknown>): EvolucaoPaciente {
  return {
    id: String(r.id),
    texto: String(r.texto || ''),
    data: r.data ? String(r.data).slice(0, 10) : null,
    profissional: (r.profissional_nome as string) || null,
    criado_em: r.criado_em ? String(r.criado_em) : undefined,
    registrado_em: r.registrado_em ? String(r.registrado_em) : null,
    complemento_de: r.complemento_de ? String(r.complemento_de) : null,
    ...cancelamentoDa(r),
  };
}

/** Mais novo primeiro: pela data do registro e, no mesmo dia, pela hora em que entrou. Sem data vai para o fim. */
export function maisNovoPrimeiro<T extends { data?: string | null; criado_em?: string }>(itens: T[]): T[] {
  return [...itens].sort((a, b) => (b.data || '').localeCompare(a.data || '') || (b.criado_em || '').localeCompare(a.criado_em || ''));
}

/** Converte linhas legadas do JSON para tipos UI. */
export function legacyJsonToProntuario(ficha: Record<string, unknown> | null | undefined): ProntuarioPaciente {
  const fm = ficha || {};
  return {
    tratamentos: ((fm.tratamentos as unknown[]) || []).map((t, i) => ({
      id: String((t as any)?.id || i),
      procedimento: String((t as any)?.procedimento || ''),
      dente: (t as any)?.dente || null,
      valor: Number((t as any)?.valor ?? 0),
      status: String((t as any)?.status || 'planejado'),
      data: (t as any)?.data || null,
      observacoes: (t as any)?.observacoes || null,
      criado_em: (t as any)?.criado_em,
    })),
    anamneses: ((fm.anamneses as unknown[]) || []).map((a, i) => ({
      id: String((a as any)?.id || i),
      modelo_id: (a as any)?.modelo_id,
      modelo_nome: (a as any)?.modelo_nome,
      data: (a as any)?.data,
      preenchido_por: (a as any)?.preenchido_por,
      respostas: (a as any)?.respostas || {},
      perguntas_snapshot: (a as any)?.perguntas_snapshot,
      criado_em: (a as any)?.criado_em,
    })),
    documentos: ((fm.documentos as unknown[]) || []).map((d, i) => ({
      id: String((d as any)?.id || i),
      nome: String((d as any)?.nome || ''),
      tipo: (d as any)?.tipo,
      storage_path: (d as any)?.storage_path,
      criado_em: (d as any)?.criado_em,
    })),
    evolucoes: ((fm.evolucoes as unknown[]) || []).map((e, i) => ({
      id: String((e as any)?.id || i),
      texto: String((e as any)?.texto || ''),
      data: (e as any)?.data,
      profissional: (e as any)?.profissional || (e as any)?.profissional_nome,
      criado_em: (e as any)?.criado_em,
    })),
  };
}

export { rowToTratamento, rowToAnamnese, rowToDocumento, rowToEvolucao };
