/**
 * Regras de dinheiro, sem banco: o que é entrada e saída do caixa, o que está a receber, como um
 * recebimento se divide em formas e taxas e como um valor vira parcelas.
 *
 * Financeiro, Relatórios, Meta e Início usam estas contas; nenhuma tela soma por conta própria.
 * O que vale em todas:
 * - o dinheiro entra (ou sai) no dia em que foi pago, no horário de Brasília, e pelo líquido;
 * - a consulta guarda o próprio dinheiro quando foi paga inteira; paga em parte, parcelada ou com a
 *   cobrança cancelada, o valor mora em paciente_debitos e a consulta fica com zero recebido;
 * - o que o orçamento aprovado cobra não é cobrado de novo na consulta (nela o valor é zero).
 */
import { FUSO_PADRAO, instanteLocal } from '@/lib/fuso';
import { centavos, numero, somarDias } from '@/lib/orcamentos';
import { calcularValorLiquido, type TaxaMaquininha } from '@/lib/configDefaults';

/** Recusa escrita para a pessoa: o código P0001 faz fraseDeErro mostrar o texto como está. */
export function recusa(mensagem: string, causa?: unknown): Error {
  return Object.assign(new Error(mensagem, causa === undefined ? undefined : { cause: causa }), { code: 'P0001' });
}

// ---------------------------------------------------------------- dias e valores

const FORMATO_DIA = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO_PADRAO, year: 'numeric', month: '2-digit', day: '2-digit' });

/** AAAA-MM-DD de uma data pura ou de um instante visto em Brasília. Vazio quando não é data. */
export function diaDe(valor: string | null | undefined): string {
  const texto = String(valor || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto;
  const data = new Date(texto);
  return Number.isNaN(data.getTime()) ? '' : FORMATO_DIA.format(data);
}

/** Primeiro instante do dia AAAA-MM-DD em Brasília, em UTC (somado de dias). */
export function inicioDoDia(dia: string, dias = 0): string {
  const [ano, mes, d] = dia.split('-').map(Number);
  return instanteLocal(ano, mes, d + dias, 0, 0, FUSO_PADRAO).toISOString();
}

/** Instante gravado quando a pessoa escolhe o dia do pagamento: agora, se for hoje; senão, o meio-dia daquele dia. */
export function instanteDoPagamento(dia: string, hoje: string, agora: Date = new Date()): string {
  if (!dia || dia === hoje) return agora.toISOString();
  const [ano, mes, d] = dia.split('-').map(Number);
  return instanteLocal(ano, mes, d, 12, 0, FUSO_PADRAO).toISOString();
}

export function diasEntre(de: string, ate: string): number {
  const a = Date.parse(`${de}T12:00:00Z`);
  const b = Date.parse(`${ate}T12:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86_400_000) : 0;
}

/** Mesmo dia do mês seguinte (31/01 vai para 28/02, e a conta parte sempre da primeira data). */
export function somarMeses(dia: string, meses: number): string {
  const [ano, mes, d] = dia.split('-').map(Number);
  const alvo = new Date(Date.UTC(ano, mes - 1 + meses, 1, 12));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(Math.min(d, ultimo));
  return alvo.toISOString().slice(0, 10);
}

/** Valor digitado do jeito brasileiro: "1.234,56", "1.500", "350,9" e "350.90" (campo numérico). */
export function lerDinheiro(texto: string | number | null | undefined): number {
  if (typeof texto === 'number') return Number.isFinite(texto) ? centavos(texto) : 0;
  const limpo = String(texto ?? '').replace(/[^\d,.-]/g, '');
  const normal = limpo.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(limpo) ? limpo.replace(/\./g, '').replace(',', '.') : limpo;
  const n = Number(normal);
  return Number.isFinite(n) ? centavos(n) : 0;
}

/** "1250", "1.250", "1.250,50", "350,9" e "350.90": as formas em que o número lido é com certeza o que a pessoa vê. */
const VALOR_BEM_ESCRITO = /^((\d{1,3}(\.\d{3})+|\d*)(,\d{0,2})?|\d+\.\d{1,2})$/;

/**
 * Por que o valor escrito não serve; vazio quando está certo (em branco também). Letra, ponto fora do lugar ou um número
 * emendado no outro ("500,0010.000") seriam gravados como zero, ou como outro valor, sem ninguém ver.
 */
export function erroDoValor(texto: string, campo: string): string {
  const limpo = texto.replace(/R\$|\s/g, '');
  if (!limpo) return '';
  if (/^-\s*[\d,.]*\d/.test(limpo)) return `Confira ${campo}: não pode ser negativo.`;
  return /\d/.test(limpo) && VALOR_BEM_ESCRITO.test(limpo) ? '' : `Confira ${campo}: escreva só o valor, como 1.250,50.`;
}

/** O valor do jeito que a pessoa digita, para começar um campo; zero fica em branco (o campo mostra 0,00 apagado). */
export function paraCampo(valor: number): string {
  return valor > 0 ? valor.toFixed(2).replace('.', ',') : '';
}

// ---------------------------------------------------------------- formas de pagamento

export type TipoForma = 'dinheiro' | 'pix' | 'debito' | 'credito' | 'convenio' | 'boleto' | 'outro';

/** Uma forma dentro de um recebimento, como fica gravada em `formas` (agendamentos e paciente_debitos). */
export type FormaPaga = {
  tipo: TipoForma;
  nome: string;
  bandeira: string | null;
  parcelas: number;
  taxa_id: string | null;
  taxa_percentual: number;
  /** Quanto o paciente pagou nesta forma. */
  valor: number;
  /** Quanto fica para a clínica depois da taxa. */
  valor_liquido: number;
  /** Recebimento de uma versão antiga guardava o nome da forma aqui, no lugar de `nome`. */
  taxa_nome?: string | null;
};

export type OpcaoDeForma = {
  value: string;
  label: string;
  tipo: TipoForma;
  bandeira: string | null;
  /** Só no crédito: as parcelas que a clínica aceita, com a taxa de cada uma. */
  parcelas: { n: number; taxa: TaxaMaquininha }[];
  taxa: TaxaMaquininha | null;
};

/** As formas que a clínica aceita, a partir das taxas ligadas em Configurações. */
export function opcoesDeForma(taxas: TaxaMaquininha[]): OpcaoDeForma[] {
  const ativas = taxas.filter((t) => t.ativo !== false);
  const pix = ativas.find((t) => t.tipo === 'pix') ?? null;
  const saida: OpcaoDeForma[] = [
    { value: 'pix', label: 'PIX', tipo: 'pix', bandeira: null, parcelas: [], taxa: pix },
    { value: 'dinheiro', label: 'Dinheiro', tipo: 'dinheiro', bandeira: null, parcelas: [], taxa: null },
  ];
  const bandeiras = [...new Set(ativas.filter((t) => t.tipo !== 'pix').map((t) => t.bandeira))];
  for (const bandeira of bandeiras) {
    const debito = ativas.find((t) => t.tipo === 'debito' && t.bandeira === bandeira);
    if (debito) saida.push({ value: `debito:${bandeira}`, label: `Débito · ${bandeira}`, tipo: 'debito', bandeira, parcelas: [], taxa: debito });
    const parcelas = ativas
      .filter((t) => t.tipo !== 'debito' && t.tipo !== 'pix' && t.bandeira === bandeira)
      .map((t) => ({ n: t.parcela ?? 1, taxa: t }))
      .sort((a, b) => a.n - b.n);
    if (parcelas.length) saida.push({ value: `credito:${bandeira}`, label: `Crédito · ${bandeira}`, tipo: 'credito', bandeira, parcelas, taxa: null });
  }
  saida.push({ value: 'outro', label: 'Outra forma', tipo: 'outro', bandeira: null, parcelas: [], taxa: null });
  return saida;
}

export type ParteDoPagamento = { opcao: OpcaoDeForma; parcelas: number; valor: number };

export type Recebimento = {
  /** Quanto da dívida foi quitado. */
  quitado: number;
  /** Quanto o paciente pagou (maior que o quitado quando a taxa é repassada). */
  bruto: number;
  /** Quanto entra no caixa. */
  liquido: number;
  taxaId: string | null;
  taxaNome: string;
  taxaPercentual: number | null;
  formas: FormaPaga[];
};

/** Junta as formas escolhidas num recebimento só. Com `repassarTaxa`, o paciente paga a taxa e a clínica recebe o valor cheio. */
export function montarRecebimento(partes: ParteDoPagamento[], repassarTaxa: boolean): Recebimento {
  const formas = partes.filter((p) => p.valor > 0).map(({ opcao, parcelas, valor }): FormaPaga => {
    const taxa = opcao.tipo === 'credito' ? (opcao.parcelas.find((p) => p.n === parcelas) ?? opcao.parcelas[0])?.taxa ?? null : opcao.taxa;
    const pct = Number(taxa?.taxa_percentual) || 0;
    const repassa = repassarTaxa && pct > 0 && pct < 100;
    return {
      tipo: opcao.tipo,
      nome: taxa?.nome || opcao.label,
      bandeira: opcao.bandeira,
      parcelas: opcao.tipo === 'credito' ? taxa?.parcela ?? 1 : 1,
      taxa_id: taxa?.id ?? null,
      taxa_percentual: pct,
      valor: repassa ? centavos(valor / (1 - pct / 100)) : centavos(valor),
      valor_liquido: repassa ? centavos(valor) : calcularValorLiquido(valor, pct),
    };
  });
  const unica = formas.length === 1 ? formas[0] : null;
  return {
    quitado: centavos(partes.reduce((s, p) => s + Math.max(0, p.valor), 0)),
    bruto: centavos(formas.reduce((s, f) => s + f.valor, 0)),
    liquido: centavos(formas.reduce((s, f) => s + f.valor_liquido, 0)),
    taxaId: unica?.taxa_id ?? null,
    taxaNome: nomeDasFormas(formas),
    taxaPercentual: unica ? unica.taxa_percentual : null,
    formas,
  };
}

const nomeDaForma = (f: FormaPaga) => f.nome || f.taxa_nome || '';

export function nomeDasFormas(formas: FormaPaga[] | null | undefined): string {
  return Array.isArray(formas) ? formas.map(nomeDaForma).filter(Boolean).join(' + ') : '';
}

/** Divide em parcelas iguais; os centavos que sobram vão para as primeiras, e a soma fecha o valor. */
export function dividirEmParcelas(valor: number, vezes: number, primeiroVencimento: string): { valor: number; vencimento: string }[] {
  const n = Math.max(1, Math.floor(vezes));
  const total = Math.round(valor * 100);
  const base = Math.floor(total / n);
  const sobra = total - base * n;
  return Array.from({ length: n }, (_, i) => ({ valor: (base + (i < sobra ? 1 : 0)) / 100, vencimento: somarMeses(primeiroVencimento, i) }));
}

/** Por que estas parcelas não servem; vazio quando estão certas. A soma fecha em centavos. */
export function erroDasParcelas(parcelas: { valor: number; vencimento: string }[], valor: number): string | null {
  if (parcelas.length < 2) return 'Escolha pelo menos duas parcelas.';
  if (parcelas.some((p) => !(p.valor > 0))) return 'O valor é pequeno demais para tantas parcelas.';
  if (parcelas.some((p) => !p.vencimento)) return 'Informe o primeiro vencimento.';
  if (centavos(parcelas.reduce((s, p) => s + p.valor, 0)) !== centavos(valor)) return 'A soma das parcelas precisa fechar o valor.';
  return null;
}

// ---------------------------------------------------------------- linhas do banco

type Valor = number | string | null | undefined;
type Embutido = { nome?: string | null } | { nome?: string | null }[] | null | undefined;

/** O último recebimento desta conta que alguém desfez (quem preenche o nome é o banco). */
type RecebimentoDesfeito = {
  estornado_em?: string | null;
  estorno_motivo?: string | null;
  estornado_por_nome?: string | null;
};

export type ConsultaDinheiro = RecebimentoDesfeito & {
  id: number | string;
  clinica_id?: number | string | null;
  paciente_id?: string | null;
  profissional_id?: number | string | null;
  data_hora: string;
  data_pagamento?: string | null;
  procedimento?: string | null;
  status: string | null;
  valor?: Valor;
  valor_final?: Valor;
  valor_bruto?: Valor;
  valor_liquido?: Valor;
  taxa_nome?: string | null;
  formas?: FormaPaga[] | null;
  tipo_registro?: string | null;
  observacoes?: string | null;
  pacientes?: Embutido;
  profissionais?: Embutido;
};

export type DebitoDinheiro = RecebimentoDesfeito & {
  id: number | string;
  clinica_id?: number | string | null;
  paciente_id?: string | null;
  profissional_id?: number | string | null;
  descricao?: string | null;
  valor: Valor;
  valor_original?: Valor;
  valor_liquido?: Valor;
  status: string | null;
  created_at?: string | null;
  data_pagamento?: string | null;
  vencimento?: string | null;
  forma_pagamento?: string | null;
  taxa_nome?: string | null;
  formas?: FormaPaga[] | null;
  orcamento_id?: string | null;
  tratamento_id?: string | null;
  agendamento_id?: number | string | null;
  /** Débito de onde esta parte ou parcela saiu. */
  origem_debito_id?: number | string | null;
  parcela?: number | null;
  parcelas?: number | null;
  pacientes?: Embutido;
  profissionais?: Embutido;
};

/** Linha de `despesas`: entrada ou saída lançada à mão. */
export type LancamentoDinheiro = {
  id: number | string;
  clinica_id?: number | string | null;
  paciente_id?: string | null;
  descricao?: string | null;
  valor: Valor;
  valor_liquido?: Valor;
  data?: string | null;
  data_pagamento?: string | null;
  categoria?: string | null;
  tipo: string | null;
  status: string | null;
  status_anterior?: string | null;
  motivo_cancelamento?: string | null;
  cancelado_em?: string | null;
  forma_pagamento?: string | null;
  taxa_id?: string | null;
  taxa_nome?: string | null;
  taxa_percentual?: Valor;
  pacientes?: Embutido;
};

export function nomeEmbutido(v: Embutido): string {
  return (Array.isArray(v) ? v[0]?.nome : v?.nome) || '';
}

/** O nome nas listas de dinheiro. Quem não o lê não acessa a unidade do cadastro: o paciente mudou e a conta ficou na antiga. */
export function nomeDoPaciente(nome: string, pacienteId: unknown): string {
  return nome || (pacienteId ? 'Paciente de outra unidade' : 'Paciente');
}

/** Débito lançado como consulta por uma versão antiga: não é atendimento nem entra em conta nenhuma. */
export function ehDebitoAntigo(c: { tipo_registro?: string | null; observacoes?: string | null }): boolean {
  return c.tipo_registro === 'debito_manual' || c.observacoes === 'Débito manual';
}

/** Quanto a consulta cobra (valor menos desconto, nunca negativo). */
export function valorDaConsulta(c: { valor_final?: Valor; valor?: Valor }): number {
  return Math.max(0, centavos(numero(c.valor_final ?? c.valor)));
}

export type SituacaoLancamento = 'pago' | 'aberto' | 'cancelado';

/** Os textos de `despesas.status` que querem dizer em aberto e pago (o primeiro é o que se grava hoje). */
export const STATUS_DO_LANCAMENTO = { aberto: ['andamento', 'pendente'], pago: ['concluido', 'pago'] };

/** Situação de um lançamento manual. Linha antiga sem status conta como paga, como sempre contou. */
export function situacaoLancamento(status: string | null | undefined): SituacaoLancamento {
  if (status === 'cancelado') return 'cancelado';
  return STATUS_DO_LANCAMENTO.aberto.includes(String(status)) ? 'aberto' : 'pago';
}

const FECHADAS = new Set(['concluido', 'fiado', 'faltou', 'falta', 'cancelado']);

/** A consulta ainda vai acontecer ou está acontecendo: só ela pode ser "concluída" pelo Início. */
export function consultaEmAberto(status: string | null | undefined): boolean {
  return !FECHADAS.has(String(status || ''));
}

// ---------------------------------------------------------------- caixa

export type OrigemDoCaixa = 'consulta' | 'debito' | 'orcamento' | 'manual' | 'protese' | 'comissao' | 'taxa';

export type LinhaCaixa = {
  id: string;
  refId: number;
  tabela: 'agendamentos' | 'paciente_debitos' | 'despesas';
  origem: OrigemDoCaixa;
  tipo: 'entrada' | 'saida';
  clinicaId: number;
  /** Dia em que o dinheiro entrou ou saiu. */
  dia: string;
  descricao: string;
  pacienteId: string | null;
  paciente: string;
  profissionalId: number | null;
  profissional: string;
  categoria: string;
  bruto: number;
  liquido: number;
  forma: string;
  formas: FormaPaga[];
};

export type Caixa = { entradas: number; saidas: number; resultado: number; taxas: number; linhas: LinhaCaixa[] };

export const CAIXA_VAZIO: Caixa = { entradas: 0, saidas: 0, resultado: 0, taxas: 0, linhas: [] };

const idNumero = (v: unknown) => (v == null || v === '' ? null : Number(v));

export function origemDoLancamento(l: { categoria?: string | null; descricao?: string | null }): OrigemDoCaixa {
  const texto = `${l.categoria || ''} ${l.descricao || ''}`;
  if (/pr[oó]tese/i.test(texto)) return 'protese';
  if (/comiss/i.test(texto)) return 'comissao';
  if (/taxa/i.test(texto)) return 'taxa';
  return 'manual';
}

/** O que entrou e o que saiu entre dois dias (AAAA-MM-DD, os dois incluídos). */
export function montarCaixa(
  dados: { consultas: ConsultaDinheiro[]; debitos: DebitoDinheiro[]; lancamentos: LancamentoDinheiro[] },
  inicio: string,
  fim: string,
): Caixa {
  const linhas: LinhaCaixa[] = [];
  const incluir = (linha: Omit<LinhaCaixa, 'bruto' | 'liquido' | 'forma' | 'formas'> & { bruto: number; liquido: number; formas?: FormaPaga[] | null; forma?: string | null }) => {
    if (!linha.dia || linha.dia < inicio || linha.dia > fim) return;
    const liquido = centavos(linha.liquido);
    const bruto = Math.max(liquido, centavos(linha.bruto));
    // Consulta sem valor (coberta por orçamento, retorno) não é movimento de caixa.
    if (liquido === 0 && bruto === 0) return;
    const formas = Array.isArray(linha.formas) ? linha.formas : [];
    linhas.push({ ...linha, bruto, liquido, formas, forma: nomeDasFormas(formas) || linha.forma || 'Não informada' });
  };

  for (const c of dados.consultas) {
    if (c.status !== 'concluido' || ehDebitoAntigo(c)) continue;
    const paciente = nomeEmbutido(c.pacientes);
    incluir({
      id: `ag_${c.id}`, refId: Number(c.id), tabela: 'agendamentos', origem: 'consulta', tipo: 'entrada',
      clinicaId: Number(c.clinica_id), dia: diaDe(c.data_pagamento || c.data_hora),
      descricao: `${nomeDoPaciente(paciente, c.paciente_id)} - ${c.procedimento || 'Atendimento'}`,
      pacienteId: c.paciente_id ?? null, paciente, profissionalId: idNumero(c.profissional_id), profissional: nomeEmbutido(c.profissionais),
      categoria: 'Atendimento',
      bruto: somaDasFormas(c.formas) ?? numero(c.valor_bruto ?? c.valor_final ?? c.valor),
      liquido: Math.max(0, numero(c.valor_liquido ?? c.valor_final ?? c.valor)),
      formas: c.formas, forma: c.taxa_nome,
    });
  }
  for (const d of dados.debitos) {
    if (d.status !== 'pago') continue;
    const paciente = nomeEmbutido(d.pacientes);
    incluir({
      id: `deb_${d.id}`, refId: Number(d.id), tabela: 'paciente_debitos', origem: d.orcamento_id ? 'orcamento' : 'debito', tipo: 'entrada',
      clinicaId: Number(d.clinica_id), dia: diaDe(d.data_pagamento || d.created_at),
      descricao: `${nomeDoPaciente(paciente, d.paciente_id)} - ${d.descricao || 'Débito'}`,
      pacienteId: d.paciente_id ?? null, paciente, profissionalId: idNumero(d.profissional_id), profissional: nomeEmbutido(d.profissionais),
      categoria: 'Débito recebido',
      bruto: somaDasFormas(d.formas) ?? numero(d.valor),
      liquido: numero(d.valor_liquido ?? d.valor),
      formas: d.formas, forma: d.taxa_nome || d.forma_pagamento,
    });
  }
  for (const l of dados.lancamentos) {
    if (situacaoLancamento(l.status) !== 'pago') continue;
    const entrada = l.tipo === 'entrada';
    incluir({
      id: `man_${l.id}`, refId: Number(l.id), tabela: 'despesas', origem: origemDoLancamento(l), tipo: entrada ? 'entrada' : 'saida',
      clinicaId: Number(l.clinica_id), dia: diaDe(l.data_pagamento || l.data),
      descricao: l.descricao || '',
      pacienteId: l.paciente_id ?? null, paciente: nomeEmbutido(l.pacientes), profissionalId: null, profissional: '',
      categoria: l.categoria || 'Geral',
      bruto: numero(l.valor),
      liquido: entrada ? numero(l.valor_liquido ?? l.valor) : numero(l.valor),
      forma: l.forma_pagamento || l.taxa_nome,
    });
  }

  linhas.sort((a, b) => b.dia.localeCompare(a.dia) || b.id.localeCompare(a.id));
  return totalizarCaixa(linhas);
}

/** Refaz os totais para um conjunto de linhas (um mês dentro do período, um profissional). */
export function totalizarCaixa(linhas: LinhaCaixa[]): Caixa {
  const soma = (tipo: 'entrada' | 'saida') => centavos(linhas.filter((l) => l.tipo === tipo).reduce((s, l) => s + l.liquido, 0));
  const entradas = soma('entrada');
  const saidas = soma('saida');
  return {
    entradas, saidas, resultado: centavos(entradas - saidas),
    taxas: centavos(linhas.filter((l) => l.tipo === 'entrada').reduce((s, l) => s + l.bruto - l.liquido, 0)),
    linhas,
  };
}

/** O mesmo caixa, só com os dias pedidos. */
export function recortarCaixa(caixa: Caixa, inicio: string, fim: string): Caixa {
  return totalizarCaixa(caixa.linhas.filter((l) => l.dia >= inicio && l.dia <= fim));
}

function somaDasFormas(formas: FormaPaga[] | null | undefined): number | null {
  if (!Array.isArray(formas) || formas.length === 0) return null;
  return formas.reduce((s, f) => s + numero(f.valor), 0);
}

// ---------------------------------------------------------------- a receber

export type ContaAReceber = {
  id: string;
  refId: number;
  origem: 'consulta' | 'debito' | 'orcamento' | 'manual';
  clinicaId: number;
  pacienteId: string | null;
  paciente: string;
  descricao: string;
  /** Quanto falta pagar. */
  valor: number;
  /** Quanto era antes de receber partes (igual a `valor` quando nada foi pago). */
  valorOriginal: number;
  /** Dia em que a conta nasceu. */
  desde: string;
  /** Dia em que vence; sem data marcada, vence no dia em que nasceu. */
  vencimento: string;
  temVencimento: boolean;
  parcela: number | null;
  parcelas: number | null;
  /** Saiu de outro débito (parte recebida e desfeita, parcela): o valor dela é o que falta no outro. */
  parte: boolean;
  profissionalId: number | null;
  profissional: string;
  orcamentoId: string | null;
  tratamentoId: string | null;
  agendamentoId: number | null;
  /** Já tinha sido recebida e alguém desfez: quando, por quê e quem. */
  desfeito: { dia: string; motivo: string; por: string } | null;
};

const desfeitoDe = (l: RecebimentoDesfeito) => (l.estornado_em
  ? { dia: diaDe(l.estornado_em), motivo: l.estorno_motivo || '', por: l.estornado_por_nome || '' }
  : null);

export function montarContasAReceber(dados: {
  consultas: ConsultaDinheiro[]; debitos: DebitoDinheiro[]; lancamentos?: LancamentoDinheiro[];
}): ContaAReceber[] {
  const contas: ContaAReceber[] = [];
  for (const c of dados.consultas) {
    if (c.status !== 'fiado' || ehDebitoAntigo(c)) continue;
    const valor = valorDaConsulta(c);
    const desde = diaDe(c.data_hora);
    contas.push({
      id: `ag_${c.id}`, refId: Number(c.id), origem: 'consulta', clinicaId: Number(c.clinica_id),
      pacienteId: c.paciente_id ?? null, paciente: nomeEmbutido(c.pacientes), descricao: c.procedimento || 'Atendimento',
      valor, valorOriginal: valor, desde, vencimento: desde, temVencimento: false, parcela: null, parcelas: null, parte: false,
      profissionalId: idNumero(c.profissional_id), profissional: nomeEmbutido(c.profissionais),
      orcamentoId: null, tratamentoId: null, agendamentoId: Number(c.id), desfeito: desfeitoDe(c),
    });
  }
  for (const d of dados.debitos) {
    if (d.status !== 'pendente') continue;
    const valor = centavos(numero(d.valor));
    const desde = diaDe(d.created_at);
    contas.push({
      id: `deb_${d.id}`, refId: Number(d.id), origem: d.orcamento_id ? 'orcamento' : 'debito', clinicaId: Number(d.clinica_id),
      pacienteId: d.paciente_id ?? null, paciente: nomeEmbutido(d.pacientes), descricao: d.descricao || 'Débito',
      valor, valorOriginal: centavos(numero(d.valor_original ?? d.valor)), desde,
      vencimento: diaDe(d.vencimento) || desde, temVencimento: Boolean(d.vencimento), parcela: d.parcela ?? null, parcelas: d.parcelas ?? null,
      parte: d.origem_debito_id != null,
      profissionalId: idNumero(d.profissional_id), profissional: nomeEmbutido(d.profissionais),
      orcamentoId: d.orcamento_id ?? null, tratamentoId: d.tratamento_id ?? null, agendamentoId: idNumero(d.agendamento_id),
      desfeito: desfeitoDe(d),
    });
  }
  for (const l of dados.lancamentos ?? []) {
    if (l.tipo !== 'entrada' || situacaoLancamento(l.status) !== 'aberto') continue;
    const valor = centavos(numero(l.valor));
    const dia = diaDe(l.data);
    contas.push({
      id: `man_${l.id}`, refId: Number(l.id), origem: 'manual', clinicaId: Number(l.clinica_id),
      pacienteId: l.paciente_id ?? null, paciente: nomeEmbutido(l.pacientes), descricao: l.descricao || 'Lançamento',
      valor, valorOriginal: valor, desde: dia, vencimento: dia, temVencimento: true, parcela: null, parcelas: null, parte: false,
      profissionalId: null, profissional: '', orcamentoId: null, tratamentoId: null, agendamentoId: null, desfeito: null,
    });
  }
  return contas.filter((c) => c.valor > 0).sort((a, b) => a.vencimento.localeCompare(b.vencimento) || a.id.localeCompare(b.id));
}

export function estaVencida(conta: Pick<ContaAReceber, 'vencimento'>, hoje: string): boolean {
  return Boolean(conta.vencimento) && conta.vencimento < hoje;
}

export type PacienteDevendo = { chave: string; pacienteId: string | null; paciente: string; total: number; vencido: number; maisAntiga: string; contas: ContaAReceber[] };

export const FAIXAS_DE_ATRASO = [
  { nome: 'A vencer', min: -Infinity, max: 0 },
  { nome: '1 a 30 dias', min: 1, max: 30 },
  { nome: '31 a 60 dias', min: 31, max: 60 },
  { nome: '61 a 90 dias', min: 61, max: 90 },
  { nome: 'Mais de 90 dias', min: 91, max: Infinity },
] as const;

export type ResumoAReceber = {
  total: number;
  vencido: number;
  aVencer: number;
  pacientes: PacienteDevendo[];
  faixas: { nome: string; quantidade: number; valor: number }[];
};

export function resumoAReceber(contas: ContaAReceber[], hoje: string): ResumoAReceber {
  const mapa = new Map<string, PacienteDevendo>();
  for (const conta of contas) {
    const chave = conta.pacienteId || 'sem-paciente';
    const p = mapa.get(chave) ?? { chave, pacienteId: conta.pacienteId, paciente: conta.paciente, total: 0, vencido: 0, maisAntiga: conta.vencimento, contas: [] };
    p.paciente = p.paciente || conta.paciente;
    p.total = centavos(p.total + conta.valor);
    if (estaVencida(conta, hoje)) p.vencido = centavos(p.vencido + conta.valor);
    if (conta.vencimento < p.maisAntiga) p.maisAntiga = conta.vencimento;
    p.contas.push(conta);
    mapa.set(chave, p);
  }
  const total = centavos(contas.reduce((s, c) => s + c.valor, 0));
  const vencido = centavos(contas.filter((c) => estaVencida(c, hoje)).reduce((s, c) => s + c.valor, 0));
  return {
    total, vencido, aVencer: centavos(total - vencido),
    pacientes: [...mapa.values()].sort((a, b) => b.vencido - a.vencido || b.total - a.total),
    faixas: FAIXAS_DE_ATRASO.map((f) => {
      const grupo = contas.filter((c) => { const dias = diasEntre(c.vencimento, hoje); return dias >= f.min && dias <= f.max; });
      return { nome: f.nome, quantidade: grupo.length, valor: centavos(grupo.reduce((s, c) => s + c.valor, 0)) };
    }),
  };
}

// ---------------------------------------------------------------- relatório do período

/** A mesma conta do caixa, aberta em linhas (Relatórios > Faturamento). O resultado é sempre o do Financeiro. */
export function abrirResultado(caixa: Caixa) {
  const entradas = caixa.linhas.filter((l) => l.tipo === 'entrada');
  const bruto = (tabela: LinhaCaixa['tabela']) => centavos(entradas.filter((l) => l.tabela === tabela).reduce((s, l) => s + l.bruto, 0));
  const porCategoria = new Map<string, number>();
  for (const l of caixa.linhas) {
    if (l.tipo === 'saida') porCategoria.set(l.categoria, centavos((porCategoria.get(l.categoria) || 0) + l.liquido));
  }
  return {
    consultas: bruto('agendamentos'),
    debitos: bruto('paciente_debitos'),
    manuais: bruto('despesas'),
    taxas: caixa.taxas,
    entradas: caixa.entradas,
    despesas: caixa.saidas,
    resultado: caixa.resultado,
    despesasPorCategoria: [...porCategoria.entries()].sort((a, b) => b[1] - a[1]),
  };
}

/** Quanto entrou por forma de pagamento. Recebimento dividido conta cada parte na forma dela. */
export function porForma(linhas: LinhaCaixa[]): { nome: string; quantidade: number; bruto: number; liquido: number }[] {
  const mapa = new Map<string, { nome: string; quantidade: number; bruto: number; liquido: number }>();
  const somar = (nome: string, bruto: number, liquido: number) => {
    const linha = mapa.get(nome) ?? { nome, quantidade: 0, bruto: 0, liquido: 0 };
    linha.quantidade += 1;
    linha.bruto = centavos(linha.bruto + bruto);
    linha.liquido = centavos(linha.liquido + liquido);
    mapa.set(nome, linha);
  };
  for (const l of linhas) {
    if (l.tipo !== 'entrada') continue;
    if (l.formas.length) l.formas.forEach((f) => somar(nomeDaForma(f) || 'Não informada', numero(f.valor), numero(f.valor_liquido ?? f.valor)));
    else somar(l.forma, l.bruto, l.liquido);
  }
  return [...mapa.values()].sort((a, b) => b.liquido - a.liquido);
}

export { centavos, numero, somarDias };
