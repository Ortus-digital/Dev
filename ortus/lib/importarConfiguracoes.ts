/**
 * Configurações > Backup > Exportar e Importar configurações: o formato do arquivo e o que entra na clínica.
 *
 * O arquivo é conferido inteiro antes de gravar: configuração fora do formato, uma vez gravada na clínica, derruba a
 * tela de Configurações e o Financeiro. Por isso é tudo ou nada.
 */
import type { ModeloAnamnese, PerguntaAnamnese } from '@/lib/anamnese';
import type { CategoriaFinanceira, TaxaMaquininha, TemplateComunicacao } from '@/lib/configDefaults';
import type { ModeloDocumento } from '@/lib/modelosDocumento';

/** O que a tela mostra e muda. Outras chaves gravadas por versões antigas continuam no banco, sem uso. */
export const PREFS_PADRAO = {
  nome_clinica: '',
  slogan: '',
  cnpj: '',
  cabecalho_documentos: '',
  rodape_documentos: 'Documento gerado pelo Sistema ORTUS',
  duracao_consulta_padrao: 60,
};
export type Preferencias = typeof PREFS_PADRAO;

export const TAMANHO_MAX_IMPORTACAO = 2 * 1024 * 1024;

type Registro = Record<string, unknown>;

export type ConfigImportada = {
  /** Só o que veio no arquivo. */
  preferencias?: Partial<Preferencias>;
  categorias_financeiro?: CategoriaFinanceira[];
  templates_comunicacao?: TemplateComunicacao[];
  taxas_maquininha?: TaxaMaquininha[];
  modelos_anamnese?: ModeloAnamnese[];
  modelos_documentos?: ModeloDocumento[];
};

function ehRegistro(v: unknown): v is Registro {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Lê a lista inteira ou nada: um item fora do formato invalida a seção. */
function lerLista<T>(v: unknown, lerItem: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(v)) return null;
  const itens: T[] = [];
  for (const bruto of v) {
    const item = lerItem(bruto);
    if (item === null) return null;
    itens.push(item);
  }
  return itens;
}

/** Só entram as chaves que a tela conhece, e com o tipo do padrão. */
function lerPreferencias(v: unknown): Partial<Preferencias> | null {
  if (!ehRegistro(v)) return null;
  const conhecidas = Object.entries(PREFS_PADRAO).filter(([chave, padrao]) => typeof v[chave] === typeof padrao);
  return Object.fromEntries(conhecidas.map(([chave]) => [chave, v[chave]]));
}

/** O que identifica a unidade nos impressos. */
const DA_UNIDADE = ['nome_clinica', 'cnpj', 'cabecalho_documentos', 'rodape_documentos'] as const;

/**
 * As preferências da unidade depois da importação. O que o arquivo não traz fica como está. Arquivo de outra unidade
 * também não muda o nome, o CNPJ, o cabeçalho nem o rodapé: a receita da filial sairia com os dados da matriz.
 */
export function juntarPreferencias<T extends Preferencias>(atuais: T, doArquivo: Partial<Preferencias>, mesmaUnidade: boolean): T {
  const juntas = { ...atuais, ...doArquivo };
  if (!mesmaUnidade) for (const campo of DA_UNIDADE) juntas[campo] = atuais[campo];
  return juntas;
}

function lerCategoria(v: unknown): CategoriaFinanceira | null {
  if (!ehRegistro(v)) return null;
  const { id, nome, tipo, cor, ativo } = v;
  if (typeof id !== 'string' || !id || typeof nome !== 'string' || !nome.trim()) return null;
  if (tipo !== 'receita' && tipo !== 'despesa') return null;
  return { id, nome: nome.trim(), tipo, cor: typeof cor === 'string' && /^#[0-9a-f]{6}$/i.test(cor) ? cor : '#64748b', ativo: ativo !== false };
}

function lerTemplate(v: unknown): TemplateComunicacao | null {
  if (!ehRegistro(v)) return null;
  const { id, canal, nome, assunto, corpo, ativo } = v;
  if (typeof id !== 'string' || !id || typeof nome !== 'string' || typeof corpo !== 'string') return null;
  if (canal !== 'whatsapp' && canal !== 'email' && canal !== 'sms') return null;
  return { id, canal, nome, ...(typeof assunto === 'string' ? { assunto } : {}), corpo, ativo: ativo !== false };
}

function lerTaxa(v: unknown): TaxaMaquininha | null {
  if (!ehRegistro(v)) return null;
  const { id, nome, bandeira, tipo, parcela, taxa_percentual: taxa, prazo_recebimento_dias: prazo, ativo } = v;
  if (typeof id !== 'string' || !id || typeof nome !== 'string' || typeof bandeira !== 'string') return null;
  if (tipo !== 'debito' && tipo !== 'credito_vista' && tipo !== 'credito_parcelado' && tipo !== 'pix') return null;
  if (typeof taxa !== 'number' || taxa < 0 || taxa > 100 || typeof prazo !== 'number' || prazo < 0) return null;
  if (parcela != null && (typeof parcela !== 'number' || parcela < 1)) return null;
  return { id, nome, bandeira, tipo, ...(typeof parcela === 'number' ? { parcela } : {}), taxa_percentual: taxa, prazo_recebimento_dias: prazo, ativo: ativo !== false };
}

function lerPergunta(v: unknown): PerguntaAnamnese | null {
  if (!ehRegistro(v)) return null;
  const { id, label, tipo, opcoes } = v;
  if (typeof id !== 'string' || !id || typeof label !== 'string') return null;
  if (tipo !== 'texto' && tipo !== 'sim_nao' && tipo !== 'sim_nao_texto' && tipo !== 'multipla') return null;
  if (opcoes == null) return { id, label, tipo };
  const lista = lerLista(opcoes, (opcao) => (typeof opcao === 'string' ? opcao : null));
  return lista ? { id, label, tipo, opcoes: lista } : null;
}

function lerModeloAnamnese(v: unknown): ModeloAnamnese | null {
  if (!ehRegistro(v)) return null;
  const { id, nome, descricao, padrao } = v;
  if (typeof id !== 'string' || !id || typeof nome !== 'string' || !nome.trim()) return null;
  const perguntas = lerLista(v.perguntas, lerPergunta);
  if (!perguntas || perguntas.length === 0) return null;
  return { id, nome, ...(typeof descricao === 'string' ? { descricao } : {}), perguntas, ...(padrao === true ? { padrao: true } : {}) };
}

function lerModeloDocumento(v: unknown): ModeloDocumento | null {
  if (!ehRegistro(v)) return null;
  const { id, tipo, nome, conteudo } = v;
  if (typeof id !== 'string' || !id || typeof nome !== 'string' || typeof conteudo !== 'string') return null;
  if (tipo !== 'contrato' && tipo !== 'receita' && tipo !== 'atestado' && tipo !== 'outro') return null;
  return { id, tipo, nome, conteudo };
}

/** `unidade`: de qual unidade o arquivo saiu. null nos arquivos antigos, que não diziam. */
export function lerConfigImportada(conteudo: unknown): { config: ConfigImportada; partes: string[]; unidade: string | null } | { erro: string } {
  if (!ehRegistro(conteudo)) return { erro: 'O conteúdo precisa ser um objeto de configurações do Ortus, não uma lista nem um valor solto.' };
  const config: ConfigImportada = {};
  const partes: string[] = [];
  const foraDoFormato = (parte: string) => ({ erro: `A parte de ${parte} do arquivo não está no formato do Ortus.` });

  if (conteudo.preferencias !== undefined) {
    const lido = lerPreferencias(conteudo.preferencias);
    if (!lido) return foraDoFormato('preferências');
    config.preferencias = lido;
    partes.push('preferências');
  }
  if (conteudo.categorias_financeiro !== undefined) {
    const lido = lerLista(conteudo.categorias_financeiro, lerCategoria);
    if (!lido) return foraDoFormato('categorias financeiras');
    if (lido.length) { config.categorias_financeiro = lido; partes.push('categorias financeiras'); }
  }
  if (conteudo.templates_comunicacao !== undefined) {
    const lido = lerLista(conteudo.templates_comunicacao, lerTemplate);
    if (!lido) return foraDoFormato('modelos de mensagem');
    if (lido.length) { config.templates_comunicacao = lido; partes.push('modelos de mensagem'); }
  }
  if (conteudo.taxas_maquininha !== undefined) {
    const lido = lerLista(conteudo.taxas_maquininha, lerTaxa);
    if (!lido) return foraDoFormato('taxas');
    if (lido.length) { config.taxas_maquininha = lido; partes.push('taxas'); }
  }
  if (conteudo.modelos_anamnese !== undefined) {
    const lido = lerLista(conteudo.modelos_anamnese, lerModeloAnamnese);
    if (!lido) return foraDoFormato('modelos de anamnese');
    if (lido.length) { config.modelos_anamnese = lido; partes.push('modelos de anamnese'); }
  }
  if (conteudo.modelos_documentos !== undefined) {
    const lido = lerLista(conteudo.modelos_documentos, lerModeloDocumento);
    if (!lido) return foraDoFormato('modelos de documentos');
    if (lido.length) { config.modelos_documentos = lido; partes.push('modelos de documentos'); }
  }
  if (partes.length === 0) return { erro: 'O arquivo não traz nenhuma configuração do Ortus.' };
  const origem = ehRegistro(conteudo.unidade) ? conteudo.unidade.id : null;
  return { config, partes, unidade: origem == null ? null : String(origem) };
}
