/**
 * Modelos de documento de uma clínica (Configurações > Docs), usados em Emitir,
 * na ficha do paciente.
 *
 * Os de fábrica não trazem remédio, dose nem CID: o que vai na receita e no
 * atestado é de quem assina. As linhas em branco são para preencher na hora.
 */

export type ModeloDocumento = { id: string; tipo: 'contrato' | 'receita' | 'atestado' | 'outro'; nome: string; conteudo: string };

export const MODELOS_DOCUMENTO_PADRAO: ModeloDocumento[] = [
  { id: 'doc_contrato_1', tipo: 'contrato', nome: 'Contrato de Prestação de Serviços Odontológicos', conteudo: 'CONTRATO DE PRESTAÇÃO DE SERVIÇOS ODONTOLÓGICOS\n\nPelo presente instrumento, de um lado {{clinica_nome}}, inscrita no CNPJ {{clinica_cnpj}}, doravante denominada CONTRATADA, e de outro lado {{paciente_nome}}, CPF {{paciente_cpf}}, doravante denominado(a) CONTRATANTE, têm entre si justo e contratado o seguinte:\n\nCLÁUSULA 1 - DO OBJETO\nA CONTRATADA prestará serviços odontológicos ao CONTRATANTE conforme plano de tratamento previamente apresentado.\n\nCLÁUSULA 2 - DO VALOR\nO valor total do tratamento é de {{valor_total}}, a ser pago da seguinte forma: ____.\n\nCLÁUSULA 3 - DAS RESPONSABILIDADES\nO paciente compromete-se a comparecer às consultas e seguir as orientações do profissional.\n\n{{data_extenso}}.\n\n___________________\nCONTRATADA\n\n___________________\nCONTRATANTE' },
  { id: 'doc_receita_1', tipo: 'receita', nome: 'Receituário Padrão', conteudo: 'RECEITUÁRIO\n\nPaciente: {{paciente_nome}}\nCPF: {{paciente_cpf}}\nData: {{data}}\n\nUSO __________:\n\n1. ______________________________ ____ caixa(s)\n   ______________________________________________\n\n2. ______________________________ ____ caixa(s)\n   ______________________________________________' },
  { id: 'doc_atestado_1', tipo: 'atestado', nome: 'Atestado de Comparecimento', conteudo: 'ATESTADO ODONTOLÓGICO\n\nAtesto para os devidos fins que o(a) Sr(a) {{paciente_nome}}, inscrito(a) no CPF {{paciente_cpf}}, esteve sob meus cuidados profissionais nesta data ({{data}}).\n\nNecessita de _____ dias de repouso por motivo de tratamento odontológico.\n\n{{data_extenso}}.' },
  { id: 'doc_termo_1', tipo: 'outro', nome: 'Termo de Consentimento Livre e Esclarecido', conteudo: 'TERMO DE CONSENTIMENTO LIVRE E ESCLARECIDO\n\nEu, {{paciente_nome}}, declaro que fui devidamente informado(a) pelo profissional sobre o tratamento odontológico a ser realizado, seus riscos, benefícios, alternativas e prognóstico.\n\nEstou ciente de que ____________________________.\n\nAutorizo a realização do procedimento.\n\n{{data_extenso}}.\n\n____________________\nAssinatura do Paciente' },
];

/** Trechos dos modelos de fábrica antigos. Quem salvou qualquer modelo guardou junto os outros, sem ter mexido neles. */
const DE_FABRICA_ANTIGO: Record<string, string> = {
  doc_receita_1: 'USO ORAL:\n\n1. Amoxicilina 500mg ----------------------- 1 caixa\n   Tomar 1 comprimido de 8 em 8 horas por 7 dias.\n\n2. Dipirona Sódica 500mg ------------------ 1 caixa\n   Tomar 1 comprimido em caso de dor ou febre (6/6h).\n\n___________________\nProfissional responsável',
  doc_atestado_1: 'Necessita de _____ dias de repouso por motivo de tratamento odontológico.\n\nCID: K08.8\n\n{{data_extenso}}.\n\n___________________\nAssinatura e Carimbo',
};

/**
 * O que a clínica tem, a partir do valor guardado. Nunca salvou: os de fábrica.
 * Salvou uma lista vazia: apagou todos de propósito, e não volta nenhum.
 */
export function modelosDaClinica(valor: unknown): ModeloDocumento[] {
  if (!Array.isArray(valor)) return MODELOS_DOCUMENTO_PADRAO;
  return (valor as ModeloDocumento[]).map((m) => {
    const antigo = DE_FABRICA_ANTIGO[m?.id];
    const novo = antigo && typeof m.conteudo === 'string' && m.conteudo.endsWith(antigo)
      ? MODELOS_DOCUMENTO_PADRAO.find((p) => p.id === m.id) : undefined;
    return novo ? { ...m, conteudo: novo.conteudo } : m;
  });
}
