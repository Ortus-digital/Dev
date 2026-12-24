import type { DocumentoEmitido } from '@/lib/db/documentos';
import type { Cancelamento } from '@/lib/db/types';
import { escapePrintHtml, printSignatureBlock, type BuildPrintDocumentOptions } from '@/lib/printDocument';

export const TITULO_EMITIDO: Record<DocumentoEmitido['tipo'], string> = {
  receita: 'Receituário',
  atestado: 'Atestado odontológico',
  contrato: 'Contrato',
  outro: 'Documento',
};

/** Campos do modelo que ficaram sem valor ("【CNPJ da clínica】", "{{valor_total}}"): sairiam assim no papel. */
export function camposSemValor(texto: string): string[] {
  const achados = [...texto.matchAll(/【\s*([^】]+?)\s*】|\{\{\s*([\w ]+?)\s*\}\}/g)].map((m) => (m[1] || m[2]).replace(/_/g, ' '));
  return [...new Set(achados)];
}

/**
 * A impressão sai só da cópia guardada, nunca do cadastro de hoje: a segunda via é igual à primeira
 * mesmo que o paciente ou a clínica tenham mudado de nome ou endereço.
 */
export function impressaoDoEmitido(doc: DocumentoEmitido, opcoes: { segundaVia?: boolean; cancelamento?: Cancelamento | null } = {}): BuildPrintDocumentOptions {
  const { cancelamento } = opcoes;
  const quando = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
  const assina = [doc.profissional_nome, doc.profissional_registro].filter(Boolean).join(' · ');
  return {
    title: doc.titulo || TITULO_EMITIDO[doc.tipo],
    documentTitle: `${TITULO_EMITIDO[doc.tipo]} — ${doc.paciente_nome || 'Paciente'}`,
    toolbarLabel: `${TITULO_EMITIDO[doc.tipo]} — ${doc.paciente_nome}`,
    accentColor: '#0f172a',
    clinicName: doc.clinica_nome || undefined,
    clinicLines: doc.clinica_linhas,
    clinicLogo: doc.clinica_logo,
    emitidoEm: new Date(doc.emitido_em),
    subtitle: opcoes.segundaVia ? `Segunda via impressa em ${quando(new Date().toISOString())}` : undefined,
    tarja: cancelamento?.cancelado_em
      ? `Documento cancelado em ${quando(cancelamento.cancelado_em)}${cancelamento.cancelado_por_nome ? ` por ${cancelamento.cancelado_por_nome}` : ''}. Motivo: ${cancelamento.cancelado_motivo || 'não informado'}`
      : undefined,
    meta: [
      { label: 'Paciente', value: doc.paciente_nome || '—' },
      { label: 'CPF', value: doc.paciente_cpf || '—' },
      ...(doc.profissional_nome ? [{ label: 'Profissional', value: assina }] : []),
    ],
    bodyHtml: `<div class="ortus-prose ortus-prose-serif">${escapePrintHtml(doc.texto)}</div>${printSignatureBlock([assina || 'Assinatura e carimbo do profissional'])}`,
    // Receita e atestado só valem assinados: o rodapé padrão da impressão diz o contrário.
    footerNote: [doc.rodape, doc.tipo === 'receita' || doc.tipo === 'atestado' ? 'Válido com a assinatura do profissional.' : ''].filter(Boolean).join(' · ') || 'Emitido pelo Sistema ORTUS.',
  };
}
