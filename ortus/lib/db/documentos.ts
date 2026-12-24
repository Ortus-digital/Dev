import { logoDaClinica } from '@/lib/cabecalhoClinica';
import { dados as tabelas } from '@/lib/local/consulta';
import { rowToDocumento, type DocumentoPaciente } from '@/lib/db/types';
import { cancelarRegistro, MudouEmOutraTela } from '@/lib/db/cancelamento';
import { incluir } from '@/lib/db/inclusao';
import { inserir, listar, modoDados, remover } from '@/lib/local/cliente';

export type TipoEmitido = 'receita' | 'atestado' | 'contrato' | 'outro';

/** Receita, atestado ou contrato emitido pela ficha: a cópia fiel do que foi impresso. */
export type DocumentoEmitido = {
  tipo: TipoEmitido;
  titulo: string;
  texto: string;
  paciente_nome: string;
  paciente_cpf: string;
  profissional_id: number | null;
  profissional_nome: string;
  profissional_registro: string;
  clinica_nome: string;
  /** CNPJ, telefone, endereço e cabeçalho das Configurações, como saíram no papel. */
  clinica_linhas: string[];
  rodape: string;
  /** Logo que saiu no papel. Documento de antes dela não tem, e a segunda via sai como a primeira. */
  clinica_logo?: string;
  /** Nome do modelo usado, se houve. */
  modelo: string;
  emitido_em: string;
  /** Quem estava na conta. No site quem preenche é o banco. */
  emitido_por: string;
};

/** `tipo` da linha de um documento emitido: não é tipo de arquivo, e não há arquivo para abrir. */
const TIPO_EMITIDO = /^ortus\/(receita|atestado|contrato|outro)$/;

export type DocumentoMeta = {
  isImg?: boolean;
  isPdf?: boolean;
  dataUrl?: string;
  tamanho?: number;
  /** A imagem tem uma cópia pequena guardada ao lado (ver `caminhoDaMiniatura`). */
  temMiniatura?: boolean;
  [key: string]: unknown;
};

/** A cópia pequena mora ao lado da imagem: o caminho sai sempre do dela, nunca do que está escrito na linha. */
export const caminhoDaMiniatura = (caminho: string) => `${caminho}.mini.jpg`;

export type DocumentoPacienteUI = DocumentoPaciente & DocumentoMeta & {
  storagePath?: string | null;
  emitido?: DocumentoEmitido;
};

/** Campo a campo e só texto: a linha é gravável por quem tem a ficha, e isto vai para a impressão (que escapa tudo). */
function lerEmitido(tipo: string | null | undefined, meta: Record<string, unknown>, criadoEm?: string): DocumentoEmitido | undefined {
  const partes = String(tipo || '').match(TIPO_EMITIDO);
  if (!partes) return undefined;
  const t = (chave: string) => (typeof meta[chave] === 'string' ? (meta[chave] as string) : '');
  const logo = logoDaClinica(meta.clinica_logo);
  return {
    tipo: partes[1] as TipoEmitido,
    titulo: t('titulo'),
    texto: t('texto'),
    paciente_nome: t('paciente_nome'),
    paciente_cpf: t('paciente_cpf'),
    profissional_id: Number.isFinite(Number(meta.profissional_id)) && meta.profissional_id != null ? Number(meta.profissional_id) : null,
    profissional_nome: t('profissional_nome'),
    profissional_registro: t('profissional_registro'),
    clinica_nome: t('clinica_nome'),
    clinica_linhas: Array.isArray(meta.clinica_linhas) ? meta.clinica_linhas.filter((l): l is string => typeof l === 'string') : [],
    rodape: t('rodape'),
    ...(logo ? { clinica_logo: logo } : {}),
    modelo: t('modelo'),
    emitido_em: t('emitido_em') || criadoEm || '',
    emitido_por: t('emitido_por'),
  };
}

export function rowToDocumentoUI(r: Record<string, unknown>): DocumentoPacienteUI {
  const base = rowToDocumento(r);
  const meta = (r.meta as DocumentoMeta) || {};
  return {
    ...base,
    // O meta é gravado por qualquer pessoa da clínica: só os campos abaixo entram na tela, um a um.
    storagePath: base.storage_path || (meta.storagePath as string) || null,
    dataUrl: meta.dataUrl as string | undefined,
    isImg: meta.isImg as boolean | undefined,
    isPdf: (meta.isPdf as boolean | undefined) ?? (Boolean(base.nome?.toLowerCase().endsWith('.pdf')) || base.tipo === 'application/pdf'),
    tamanho: meta.tamanho as number | undefined,
    temMiniatura: meta.temMiniatura === true && Boolean(base.storage_path),
    emitido: lerEmitido(base.tipo, meta, base.criado_em),
  };
}

export async function listarDocumentos(pacienteId: string): Promise<DocumentoPacienteUI[]> {
  const modo = await modoDados();
  if (modo === 'local') {
    const linhas = await listar<Record<string, unknown>>('paciente_documentos', {
      filtros: [{ col: 'paciente_id', op: 'eq', valor: pacienteId }],
      ordem: [{ col: 'criado_em', asc: false }],
    });
    return linhas.map(rowToDocumentoUI);
  }

  const { data, error } = await tabelas.from('paciente_documentos')
    .select('*')
    .eq('paciente_id', pacienteId)
    .order('criado_em', { ascending: false });

  if (error) throw error;
  return (data || []).map(rowToDocumentoUI);
}

export async function criarDocumento(
  pacienteId: string,
  input: {
    nome: string;
    tipo?: string | null;
    storage_path?: string | null;
    meta?: DocumentoMeta;
  },
  /** O que identifica a tentativa (ver lib/db/inclusao). */
  conteudo?: unknown,
): Promise<DocumentoPacienteUI> {
  const payload = {
    paciente_id: pacienteId,
    nome: input.nome,
    tipo: input.tipo || null,
    storage_path: input.storage_path || null,
    meta: input.meta || {},
  };

  const modo = await modoDados();
  if (modo === 'local') {
    const salvo = await inserir<Record<string, unknown>>('paciente_documentos', { ...payload, legacy_id: Date.now().toString() });
    return rowToDocumentoUI(salvo);
  }
  return rowToDocumentoUI(await incluir('paciente_documentos', payload, conteudo));
}

export async function excluirDocumento(id: string): Promise<{ storage_path: string | null }> {
  const modo = await modoDados();
  if (modo === 'local') {
    const linhas = await listar<Record<string, unknown>>('paciente_documentos', {
      filtros: [{ col: 'id', op: 'eq', valor: id }],
      limite: 1,
    });
    await remover('paciente_documentos', id);
    return { storage_path: (linhas[0]?.storage_path as string) || null };
  }

  const { data, error } = await tabelas.from('paciente_documentos')
    .delete()
    .eq('id', id)
    .select('storage_path')
    .maybeSingle();

  if (error) throw error;
  // Exclusão que a regra de acesso barra não dá erro: sem a linha de volta, o registro continua lá e o arquivo não pode sair.
  if (!data) throw new MudouEmOutraTela('Você não pode excluir este documento, ou ele já foi excluído por outra pessoa.');
  return { storage_path: (data.storage_path as string) || null };
}

/** Guarda a cópia do documento emitido. Só depois disso ele é impresso. */
export async function guardarEmitido(pacienteId: string, doc: DocumentoEmitido): Promise<DocumentoPacienteUI> {
  return criarDocumento(pacienteId, { nome: doc.titulo, tipo: `ortus/${doc.tipo}`, meta: { ...doc, emitido: true } }, [pacienteId, { ...doc, emitido_em: '' }]);
}

/** Documento emitido não se apaga: cancela com motivo, e a cópia continua no prontuário. */
export async function cancelarDocumento(id: string, motivo: string, quem: string | null): Promise<DocumentoPacienteUI> {
  return rowToDocumentoUI(await cancelarRegistro('paciente_documentos', id, motivo, quem));
}
