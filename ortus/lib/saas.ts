import { ehModoConsulta, fraseDeErro } from '@/lib/fraseDeErro';

/**
 * Painel SaaS — tipos, regras puras e formatadores.
 *
 * Todas as informações vêm das RPCs `saas_*`, que exigem `is_super_admin()`
 * no banco. Nada aqui deve ser usado como fonte de autorização: a checagem
 * de acesso é feita na página e, de novo, em cada função do Supabase.
 */

export type StatusFinanceiroSaaS =
  | 'em_dia'
  | 'em_aberto'
  | 'inadimplente'
  | 'suspensa'
  | 'sem_fatura';

export type StatusFaturaSaaS = 'aberta' | 'paga' | 'cancelada' | 'estornada' | 'contestada';

export type StatusConviteSaaS = 'pendente' | 'aceito' | 'recusado' | 'cancelado' | 'expirado';

export type RedeSaaS = {
  id: string;
  nome: string;
  plano: string | null;
  ativa: boolean;
  valor_mensal_centavos: number;
  dia_vencimento: number;
  cnpj: string | null;
  contato_nome: string | null;
  contato_email: string | null;
  contato_telefone: string | null;
  observacao: string | null;
  created_at: string | null;
  status_financeiro: StatusFinanceiroSaaS;
  clinicas: number;
  profissionais: number;
  faturas_abertas: number;
  vencido_centavos: number;
  proximo_vencimento: string | null;
  armazenamento_bytes: number;
};

export type TotaisSaaS = {
  redes: number;
  redes_ativas: number;
  redes_inadimplentes: number;
  clinicas: number;
  clinicas_sem_rede: number;
  profissionais: number;
  vinculos: number;
  faturas_abertas: number;
  vencido_centavos: number;
  recebido_centavos: number;
};

export type ClinicaSemRedeSaaS = {
  id: number;
  nome: string;
  is_matriz: boolean | null;
};

export type VisaoGeralSaaS = {
  redes: RedeSaaS[];
  totais: TotaisSaaS;
  sem_rede: ClinicaSemRedeSaaS[];
};

export type ReferenciaClinicaSaaS = {
  id: number;
  nome: string;
  is_matriz?: boolean | null;
  /** Só em `clinicas_rede`: a pessoa entrou nesta unidade por convite de outra rede. */
  convidado?: boolean | null;
};
export type ReferenciaRedeSaaS = { id: string; nome: string };

export type ClinicaDaRedeSaaS = {
  id: number;
  nome: string;
  is_matriz: boolean | null;
  cidade: string | null;
  uf: string | null;
  email: string | null;
  telefone: string | null;
  cep: string | null;
  rua: string | null;
  numero: string | null;
  complemento: string | null;
  bairro: string | null;
  logo_url: string | null;
  limite_armazenamento_mb: number | null;
  armazenamento_bytes: number;
  profissionais: number;
  pacientes: number;
};

export type ProfissionalDaRedeSaaS = {
  id: number;
  user_id: string | null;
  nome: string;
  cargo: string | null;
  nivel_acesso: string | null;
  is_super_admin: boolean | null;
  ativo: boolean | null;
  /** Quando a pessoa pediu a exclusão da própria conta. */
  exclusao_solicitada_em?: string | null;
  email: string | null;
  telefone: string | null;
  created_at: string | null;
  clinicas_rede: ReferenciaClinicaSaaS[];
  outras_redes: ReferenciaRedeSaaS[];
  clinicas_fora_da_rede: ReferenciaClinicaSaaS[];
};

export type FaturaSaaS = {
  id: number;
  competencia: string;
  vencimento: string;
  valor_centavos: number;
  status: StatusFaturaSaaS;
  pago_em: string | null;
  metodo: string | null;
  observacao: string | null;
  /** manual = lançada no painel; automatica = rotina do mês; checkout = 1ª mensalidade da assinatura. */
  origem?: 'manual' | 'automatica' | 'checkout' | null;
  pagamento_status?: 'pendente' | 'aprovado' | 'recusado' | 'estornado' | 'contestado' | 'cancelado' | null;
  pagamento_detalhe?: string | null;
  pagamento_em?: string | null;
  estornado_em?: string | null;
  contestado_em?: string | null;
  tem_link?: boolean;
};

/** Estado da assinatura de uma rede, como o banco calcula (assinatura_estado). */
export type EstadoAssinaturaSaaS = 'sem_cobranca' | 'ativa' | 'em_atraso' | 'bloqueada' | 'suspensa' | 'cancelada';

export type ResumoAssinaturaRedeSaaS = {
  estado: EstadoAssinaturaSaaS;
  cobranca_automatica: boolean;
  divida_desde: string | null;
  bloqueio_suspenso_ate: string | null;
  proxima_cobranca: string | null;
  ultimo_pagamento_em: string | null;
};

export type ResumoAssinaturasSaaS = {
  redes: Record<string, ResumoAssinaturaRedeSaaS>;
  totais: {
    cobranca_automatica: number;
    em_atraso: number;
    modo_consulta: number;
    compras_aguardando: number;
    compras_com_erro: number;
    pagamentos_revisar: number;
    avisos_com_erro: number;
    recebido_30d_centavos: number;
  };
};

export type PagamentoEventoSaaS = {
  id: number;
  criado_em: string;
  atualizado_em?: string;
  vezes: number;
  origem?: string;
  pagamento_ref: string;
  referencia?: string | null;
  estado: 'pendente' | 'aprovado' | 'recusado' | 'estornado' | 'contestado' | 'cancelado';
  detalhe: string | null;
  valor_centavos: number | null;
  meio: string | null;
  alvo: 'pedido' | 'fatura' | 'desconhecido';
  pedido_id?: string | null;
  fatura_id: number | null;
  rede_id?: string | null;
  rede_nome?: string | null;
  resultado?: 'aplicado' | 'ignorado' | 'revisar';
  motivo: string | null;
  resolvido_em?: string | null;
  resolucao?: string | null;
};

export type AvisoCobrancaSaaS = {
  id: number;
  criado_em: string;
  tipo: 'fatura_gerada' | 'fatura_atrasada' | 'acesso_bloqueado' | 'acesso_reaberto';
  rede_id?: string;
  rede_nome?: string | null;
  fatura_id?: number | null;
  enviado_em?: string | null;
  destinatarios?: number | null;
  tentativas: number;
  erro: string | null;
};

export type PedidoAssinaturaSaaS = {
  id: string;
  criado_em: string;
  status: 'aguardando_pagamento' | 'pago' | 'provisionado' | 'expirado' | 'estornado' | 'contestado' | 'cancelado';
  plano_nome: string;
  valor_centavos: number;
  clinica_nome?: string;
  responsavel_nome: string;
  email: string;
  pagamento_status?: string | null;
  pagamento_detalhe?: string | null;
  pagamento_meio: string | null;
  pagamento_em: string | null;
  rede_id?: string | null;
  provisionado_em: string | null;
  provisionamento_erro?: string | null;
  provisionamento_tentativas?: number;
  email_acesso_em: string | null;
  email_acesso_erro: string | null;
};

/**
 * O que houve com um e-mail de cobrança, em palavras. O que a rotina dispensou fecha sem ter sido enviado: a
 * linha diz isso e por quê, para ninguém responder à clínica que ela foi avisada.
 */
export function situacaoDoAviso(aviso: Pick<AvisoCobrancaSaaS, 'enviado_em' | 'destinatarios' | 'tentativas' | 'erro'>): { texto: string; falhou: boolean } {
  const dispensa = /^dispensado: (.+)$/.exec(aviso.erro ?? '')?.[1];
  if (aviso.enviado_em && dispensa) return { texto: `não enviado: ${dispensa}`, falhou: false };
  if (aviso.enviado_em) {
    return { texto: `enviado em ${formatarDataHora(aviso.enviado_em)}${aviso.destinatarios ? ` para ${aviso.destinatarios}` : ''}`, falhou: false };
  }
  if (aviso.tentativas > 0) return { texto: `não saiu (${aviso.tentativas}×): ${motivoLegivel(aviso.erro) || 'motivo desconhecido'}`, falhou: true };
  return { texto: 'na fila', falhou: false };
}

/** O que cada aviso de cobrança diz ao cliente (assinatura_avisos.tipo). */
export const ROTULO_AVISO_COBRANCA: Record<AvisoCobrancaSaaS['tipo'], string> = {
  fatura_gerada: 'Fatura do mês',
  fatura_atrasada: 'Fatura em atraso',
  acesso_bloqueado: 'Modo de consulta',
  acesso_reaberto: 'Liberado de novo',
};

export type AssinaturaRedeSaaS = {
  estado: EstadoAssinaturaSaaS;
  plano: string | null;
  plano_nome: string | null;
  valor_centavos: number;
  dia_vencimento: number;
  ativa: boolean;
  cobranca_automatica: boolean;
  inicio: string | null;
  divida_desde: string | null;
  bloqueio_em: string | null;
  bloqueada_em: string | null;
  bloqueio_suspenso_ate: string | null;
  cancelada_em: string | null;
  cancelamento_motivo: string | null;
  tolerancia_dias: number;
  proxima_cobranca: string | null;
  hoje: string;
  planos: { codigo: string; nome: string; valor_centavos: number; publico: boolean }[];
  pagamentos: PagamentoEventoSaaS[];
  avisos: AvisoCobrancaSaaS[];
  pedido: PedidoAssinaturaSaaS | null;
};

export type PendenciasAssinaturaSaaS = {
  pedidos: PedidoAssinaturaSaaS[];
  revisar: PagamentoEventoSaaS[];
  avisos_com_erro: AvisoCobrancaSaaS[];
};

/** Por que um pagamento ficou para conferência humana (pagamento_aplicar). */
export const MOTIVO_REVISAR: Record<string, string> = {
  valor_divergente: 'Valor pago diferente do cobrado',
  duplicado: 'Pagamento em duplicidade',
  sem_alvo: 'Pagamento sem compra ou fatura correspondente',
  fatura_cancelada: 'Pago depois de a fatura ser cancelada',
  estorno_parcial: 'Estorno parcial',
  // O e-mail ganhou conta por outro caminho (convite, outra compra) antes do pagamento: não nasce outra conta.
  email_em_uso: 'E-mail da compra já tinha conta: estornar o pagamento',
  contestacao_atualizada: 'Contestação mudou de fase: conferir no Mercado Pago',
  pagamento_de_teste: 'Pagamento de teste no servidor de produção: conferir a credencial do Mercado Pago',
  assinatura_encerrada: 'Fatura paga por clínica com a assinatura encerrada ou suspensa: reative em Cobrança ou fale com ela',
};

/** Por que a conta de uma compra paga não foi criada (assinatura_pedidos.provisionamento_erro). */
export const MOTIVO_CONTA_NAO_CRIADA: Record<string, string> = {
  email_em_uso: 'o e-mail da compra já tem conta no Ortus',
  falha_no_login: 'o serviço de login não criou o usuário',
  falha_ao_criar_clinica: 'o banco não criou a rede e a clínica',
  erro_inesperado: 'erro inesperado no servidor (ver Operação → falhas)',
};

export type ConviteSaaS = {
  id: number;
  email: string | null;
  status: StatusConviteSaaS;
  criado_em: string | null;
  convidante: string | null;
  clinica_ids: number[] | null;
};

export type RedeComercialSaaS = {
  id: string;
  nome: string;
  plano: string | null;
  ativa: boolean;
  valor_mensal_centavos: number;
  dia_vencimento: number;
  cnpj: string | null;
  contato_nome: string | null;
  contato_email: string | null;
  contato_telefone: string | null;
  observacao: string | null;
  created_at: string | null;
  status_financeiro: StatusFinanceiroSaaS;
};

export type RedeDetalheSaaS = {
  rede: RedeComercialSaaS;
  clinicas: ClinicaDaRedeSaaS[];
  profissionais: ProfissionalDaRedeSaaS[];
  faturas: FaturaSaaS[];
  convites: ConviteSaaS[];
};

/** O que `saas_rede_salvar` aceita. O que não vai no pedido fica como está no banco. */
export type DadosRedeSaaS = Partial<{
  nome: string;
  plano: string;
  ativa: boolean;
  valor_mensal_centavos: number;
  dia_vencimento: number;
  cnpj: string | null;
  contato_nome: string | null;
  contato_email: string | null;
  contato_telefone: string | null;
  observacao: string | null;
}>;

export type OrdenacaoSaaS =
  | 'nome_asc'
  | 'nome_desc'
  | 'clinicas_desc'
  | 'vencido_desc'
  | 'vencimento_asc'
  | 'recentes';

type MetaStatus = {
  label: string;
  chip: string;
  ponto: string;
};

export const STATUS_FINANCEIRO_META: Record<StatusFinanceiroSaaS, MetaStatus> = {
  em_dia: {
    label: 'Em dia',
    chip: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    ponto: 'bg-emerald-500',
  },
  em_aberto: {
    label: 'Em aberto',
    chip: 'border-amber-200 bg-amber-50 text-amber-700',
    ponto: 'bg-amber-500',
  },
  inadimplente: {
    label: 'Inadimplente',
    chip: 'border-rose-200 bg-rose-50 text-rose-700',
    ponto: 'bg-rose-500',
  },
  suspensa: {
    label: 'Suspensa',
    chip: 'border-neutral-200 bg-neutral-100 text-neutral-500',
    ponto: 'bg-neutral-400',
  },
  sem_fatura: {
    label: 'Sem fatura',
    chip: 'border-neutral-200 bg-white text-neutral-500',
    ponto: 'bg-neutral-300',
  },
};

export const STATUS_FATURA_META: Record<StatusFaturaSaaS, MetaStatus> = {
  aberta: {
    label: 'Aberta',
    chip: 'border-amber-200 bg-amber-50 text-amber-700',
    ponto: 'bg-amber-500',
  },
  paga: {
    label: 'Paga',
    chip: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    ponto: 'bg-emerald-500',
  },
  cancelada: {
    label: 'Cancelada',
    chip: 'border-neutral-200 bg-neutral-100 text-neutral-500',
    ponto: 'bg-neutral-400',
  },
  estornada: {
    label: 'Estornada',
    chip: 'border-rose-200 bg-rose-50 text-rose-700',
    ponto: 'bg-rose-500',
  },
  contestada: {
    label: 'Contestada',
    chip: 'border-rose-200 bg-rose-50 text-rose-700',
    ponto: 'bg-rose-500',
  },
};

/** Mesmos códigos do catálogo `planos_saas`. Os três primeiros são os da página pública. */
export const PLANOS_SAAS: { value: string; label: string }[] = [
  { value: 'basico', label: 'Básico' },
  { value: 'profissional', label: 'Profissional' },
  { value: 'clinica', label: 'Clínica' },
  { value: 'essencial', label: 'Essencial' },
  { value: 'rede', label: 'Rede multiunidade' },
  { value: 'enterprise', label: 'Enterprise' },
];

const ROTULOS_PLANO: Record<string, string> = Object.fromEntries(
  PLANOS_SAAS.map((plano) => [plano.value, plano.label]),
);

export const OPCOES_ORDENACAO: { value: OrdenacaoSaaS; label: string }[] = [
  { value: 'nome_asc', label: 'Nome (A–Z)' },
  { value: 'nome_desc', label: 'Nome (Z–A)' },
  { value: 'clinicas_desc', label: 'Mais clínicas' },
  { value: 'vencido_desc', label: 'Maior valor vencido' },
  { value: 'vencimento_asc', label: 'Vencimento mais próximo' },
  { value: 'recentes', label: 'Criadas recentemente' },
];

export const OPCOES_DIA_VENCIMENTO: { value: string; label: string }[] = Array.from(
  { length: 28 },
  (_, indice) => ({ value: String(indice + 1), label: `Dia ${indice + 1}` }),
);

export const OPCOES_STATUS_FATURA: { value: StatusFaturaSaaS; label: string }[] = [
  { value: 'aberta', label: 'Aberta' },
  { value: 'paga', label: 'Paga' },
  { value: 'cancelada', label: 'Cancelada' },
];

const MESES_PT = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

export function rotuloPlano(plano?: string | null): string {
  if (!plano) return 'Sem plano';
  return ROTULOS_PLANO[plano] ?? plano.charAt(0).toUpperCase() + plano.slice(1);
}

export function rotuloNivelAcesso(nivel?: string | null): string {
  if (!nivel) return 'Colaborador';
  const mapa: Record<string, string> = {
    admin: 'Administrador',
    usuario: 'Usuário',
    user: 'Usuário',
    recepcao: 'Recepção',
    dentista: 'Dentista',
  };
  return mapa[nivel] ?? nivel.charAt(0).toUpperCase() + nivel.slice(1).replace(/_/g, ' ');
}

export function pluralizar(valor: number, singular: string, plural: string): string {
  return `${valor} ${valor === 1 ? singular : plural}`;
}

export function moeda(centavos?: number | null): string {
  const valor = typeof centavos === 'number' && Number.isFinite(centavos) ? centavos / 100 : 0;
  return valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function formatarBytes(bytes?: number | null): string {
  const total = typeof bytes === 'number' && Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (total <= 0) return '0 B';
  const unidades = ['B', 'KB', 'MB', 'GB', 'TB'];
  const indice = Math.min(unidades.length - 1, Math.floor(Math.log(total) / Math.log(1024)));
  const valor = total / 1024 ** indice;
  const casas = valor >= 10 || indice === 0 ? 0 : 1;
  return `${valor.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })} ${unidades[indice]}`;
}

/** Data e hora do painel são sempre as de Brasília, as mesmas das cobranças. */
const FUSO = 'America/Sao_Paulo';

export function formatarData(valor?: string | null): string {
  if (!valor) return '—';
  const data = new Date(valor.includes('T') ? valor : `${valor}T12:00:00Z`);
  if (Number.isNaN(data.getTime())) return '—';
  return data.toLocaleDateString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function formatarDataHora(valor?: string | null): string {
  if (!valor) return '—';
  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) return '—';
  return data.toLocaleString('pt-BR', {
    timeZone: FUSO,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatarCompetencia(valor?: string | null): string {
  if (!valor) return '—';
  const partes = valor.slice(0, 10).split('-');
  const ano = Number(partes[0]);
  const mes = Number(partes[1]);
  if (!ano || !mes || mes < 1 || mes > 12) return '—';
  return `${MESES_PT[mes - 1]}/${ano}`;
}

export function iniciais(nome?: string | null): string {
  const partes = (nome ?? '').trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return '—';
  if (partes.length === 1) return partes[0].slice(0, 2).toUpperCase();
  return `${partes[0][0]}${partes[partes.length - 1][0]}`.toUpperCase();
}

export function normalizarBusca(valor?: string | null): string {
  return (valor ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function paraISOData(data: Date): string {
  const mes = String(data.getMonth() + 1).padStart(2, '0');
  const dia = String(data.getDate()).padStart(2, '0');
  return `${data.getFullYear()}-${mes}-${dia}`;
}

let formatoBrasilia: Intl.DateTimeFormat | null = null;

/** Hoje no dia de Brasília (o mesmo `hoje_br()` do banco), seja qual for o fuso do navegador. */
export function hojeISO(): string {
  try {
    formatoBrasilia ??= new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const partes = formatoBrasilia.formatToParts(new Date());
    const parte = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? '';
    const iso = `${parte('year')}-${parte('month')}-${parte('day')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  } catch {
    /* navegador sem o fuso: fica o dia local */
  }
  return paraISOData(new Date());
}

/** Dia do vencimento dentro do mês (AAAA-MM), com pelo menos 5 dias de prazo, como na cobrança automática. */
export function vencimentoNoMes(mes: string, diaVencimento: number, hoje = hojeISO()): string {
  const dia = Number.isFinite(diaVencimento) ? Math.min(28, Math.max(1, Math.floor(diaVencimento))) : 10;
  const alvo = `${mes}-${String(dia).padStart(2, '0')}`;
  const [a, m, d] = hoje.split('-').map(Number);
  const minimo = new Date(Date.UTC(a, m - 1, d + 5)).toISOString().slice(0, 10);
  return alvo < minimo ? minimo : alvo;
}

/**
 * Mês (AAAA-MM) sugerido para a fatura nova: o atual ou o primeiro depois dele que
 * ainda não tem fatura. Só cabe uma por mês, e salvar por cima mudaria a que existe.
 */
export function mesSemFatura(faturas: Pick<FaturaSaaS, 'competencia'>[], hoje = hojeISO()): string {
  const ocupados = new Set(faturas.map((fatura) => fatura.competencia.slice(0, 7)));
  const [ano, mes] = hoje.split('-').map(Number);
  for (let salto = 0; salto < 240; salto += 1) {
    const candidato = new Date(Date.UTC(ano, mes - 1 + salto, 1)).toISOString().slice(0, 7);
    if (!ocupados.has(candidato)) return candidato;
  }
  return hoje.slice(0, 7);
}

const somarDias = (iso: string, dias: number): string => {
  const [a, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
};

/** Fatura do mês corrente ainda nasce até tantos dias depois do vencimento; depois disso a cobrança começa no mês seguinte. */
const DIAS_DO_MES_CORRENTE = 10;

/**
 * A primeira fatura que a cobrança automática vai criar: o mês e o vencimento. É a mesma conta de
 * `assinatura_gerar_competencias` no banco, para a tela dizer antes de ligar o que a clínica vai receber.
 */
export function primeiraFatura(
  faturas: Pick<FaturaSaaS, 'competencia'>[],
  diaVencimento: number,
  hoje = hojeISO(),
): { competencia: string; vencimento: string } | null {
  const ocupados = new Set(faturas.map((fatura) => fatura.competencia.slice(0, 7)));
  const dia = String(Math.min(28, Math.max(1, Math.floor(diaVencimento) || 10))).padStart(2, '0');
  const [ano, mes] = hoje.split('-').map(Number);
  for (let salto = 0; salto < 240; salto += 1) {
    const candidato = new Date(Date.UTC(ano, mes - 1 + salto, 1)).toISOString().slice(0, 7);
    const vencimento = `${candidato}-${dia}`;
    if (ocupados.has(candidato) || (salto === 0 && hoje > somarDias(vencimento, DIAS_DO_MES_CORRENTE))) continue;
    // Nunca nasce vencida nem com menos de 5 dias de prazo.
    const minimo = somarDias(hoje, 5);
    return { competencia: `${candidato}-01`, vencimento: vencimento < minimo ? minimo : vencimento };
  }
  return null;
}

/** Dias desde o vencimento, contados no dia de Brasília (0 se ainda não venceu). */
export function diasAtraso(vencimento?: string | null): number {
  if (!vencimento) return 0;
  const [a, m, d] = vencimento.slice(0, 10).split('-').map(Number);
  const [ha, hm, hd] = hojeISO().split('-').map(Number);
  if (!a || !m || !d) return 0;
  const diferenca = Math.round((Date.UTC(ha, hm - 1, hd) - Date.UTC(a, m - 1, d)) / 86_400_000);
  return diferenca > 0 ? diferenca : 0;
}

/** Em dívida (aberta, estornada ou contestada) e com vencimento antes de hoje. */
export function faturaVencida(fatura: Pick<FaturaSaaS, 'status' | 'vencimento'>): boolean {
  return faturaEmDivida(fatura) && diasAtraso(fatura.vencimento) > 0;
}

/** Fatura que ainda conta como dívida: aberta, estornada ou contestada. */
export function faturaEmDivida(fatura: Pick<FaturaSaaS, 'status'>): boolean {
  return fatura.status === 'aberta' || fatura.status === 'estornada' || fatura.status === 'contestada';
}

export function percentualArmazenamento(
  usadoBytes: number | null | undefined,
  limiteMb: number | null | undefined,
): number | null {
  const usado = typeof usadoBytes === 'number' && Number.isFinite(usadoBytes) ? usadoBytes : 0;
  const limite =
    typeof limiteMb === 'number' && Number.isFinite(limiteMb) ? limiteMb * 1024 * 1024 : 0;
  if (limite <= 0) return null;
  return Math.min(100, Math.max(0, (usado / limite) * 100));
}

export function centavosParaDigitacao(centavos?: number | null): string {
  const valor = typeof centavos === 'number' && Number.isFinite(centavos) ? centavos / 100 : 0;
  return valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function digitarMoeda(texto: string): string {
  const digitos = texto.replace(/\D/g, '').slice(0, 12);
  if (!digitos) return '';
  return centavosParaDigitacao(Number(digitos));
}

export function digitosParaCentavos(texto: string): number {
  const digitos = texto.replace(/\D/g, '');
  if (!digitos) return 0;
  const valor = Number(digitos);
  return Number.isFinite(valor) ? valor : 0;
}

/** Só o que conta no CNPJ. Desde julho de 2026 as 12 primeiras posições podem ter letra. */
export function limparCnpj(valor?: string | null): string {
  return (valor ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 14);
}

export function mascaraCnpj(valor: string): string {
  const c = limparCnpj(valor);
  if (c.length <= 2) return c;
  if (c.length <= 5) return `${c.slice(0, 2)}.${c.slice(2)}`;
  if (c.length <= 8) return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5)}`;
  if (c.length <= 12) return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8)}`;
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`;
}

/** Confere os dois últimos números. A letra vale o código dela menos 48, a regra da Receita para os dois formatos. */
export function cnpjValido(valor: string): boolean {
  const c = limparCnpj(valor);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false;
  const digito = (base: string) => {
    let peso = 2;
    let soma = 0;
    for (let i = base.length - 1; i >= 0; i -= 1) {
      soma += (base.charCodeAt(i) - 48) * peso;
      peso = peso === 9 ? 2 : peso + 1;
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  const primeiro = digito(c.slice(0, 12));
  return primeiro === Number(c[12]) && digito(c.slice(0, 13)) === Number(c[13]);
}

/** A peneira das telas da clínica: texto que o banco escreveu sozinho vira ''. Página de erro em HTML também. */
const soFrase = (mensagem: string) => (/<\/?[a-z!]/i.test(mensagem) ? '' : fraseDeErro({ code: 'P0001', message: mensagem }, ''));

/**
 * Frase para o dono da plataforma. Segue a regra de `fraseDeErro` (só passa o que foi escrito para
 * pessoas) e aceita também o que não traz código: a resposta das rotas e as frases das próprias telas.
 */
export function mensagemDeErro(erro: unknown, padrao: string): string {
  if (typeof erro === 'string') return soFrase(erro.trim()) || padrao;
  if (!erro || typeof erro !== 'object') return padrao;

  const alvo = erro as { message?: unknown; code?: unknown };
  const codigo = typeof alvo.code === 'string' ? alvo.code : '';
  const mensagem = typeof alvo.message === 'string' ? alvo.message.trim() : '';
  if (ehModoConsulta(erro)) return fraseDeErro(erro, padrao);
  if (/session missing|refresh token/i.test(mensagem)) return 'Sua sessão expirou. Entre de novo para continuar.';
  if (codigo === '23503') return 'Há registros ligados a este item. Nada foi alterado.';
  // "Fatura não encontrada.", "Unidade não encontrada."
  if (codigo && codigo !== 'P0002') return fraseDeErro(erro, padrao);

  const frase = soFrase(mensagem);
  // Defeito do navegador ("Cannot read properties…") não é frase, mas a queda de rede chega assim e tem a sua.
  if (frase === mensagem && (erro instanceof TypeError || erro instanceof SyntaxError || erro instanceof ReferenceError)) return padrao;
  return frase || padrao;
}

/** Os nomes que o servidor usa por dentro, em palavras. Todos femininos, para caber em "não configurada". */
const NOMES_INTERNOS: [RegExp, string][] = [
  [/\bRESEND_API_KEY\b/g, 'chave da Resend'],
  [/\bRESEND_FROM_EMAIL não configurado\b/g, 'conta de e-mail do remetente não configurada'],
  [/\bRESEND_FROM_EMAIL\b/g, 'conta de e-mail do remetente'],
  [/\b(?:NEXT_PUBLIC_)?APP_URL\b/g, 'URL do site'],
  [/\bORTUS_CHAVE_CIFRA\b/g, 'chave que protege os segredos'],
  [/\bCRON_SECRET\b/g, 'senha das rotinas'],
  [/\bALERTA_EMAILS\b/g, 'lista de e-mails de alerta'],
  [/ ?\(ou defina MERCADOPAGO_[A-Z_]+\)/g, ''],
  [/ ou, só em homologação, MERCADOPAGO_ACEITAR_TESTE=1/g, ''],
  [/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, 'configuração do servidor'],
];

/** Motivo que o servidor guardou (e-mail que não saiu, conta que não nasceu) sem os nomes internos dele. */
export function motivoLegivel(texto?: string | null): string {
  let saida = (texto ?? '').trim();
  for (const [nome, palavras] of NOMES_INTERNOS) saida = saida.replace(nome, palavras);
  saida = soFrase(saida);
  return saida.charAt(0).toUpperCase() + saida.slice(1);
}

// ------------------------------------------------------------------ cobrança

export type SituacaoCobranca = {
  id: 'cancelada' | 'suspensa' | 'bloqueada' | 'em_atraso' | 'sem_valor' | 'automatica' | 'manual_vencida' | 'manual' | 'nao_cobrada';
  rotulo: string;
  chip: string;
  ponto: string;
};

const CINZA = { chip: 'border-neutral-300 bg-neutral-100 text-neutral-600', ponto: 'bg-neutral-500' };
const VERDE = { chip: 'border-emerald-200 bg-emerald-50 text-emerald-700', ponto: 'bg-emerald-500' };
const AMBAR = { chip: 'border-amber-200 bg-amber-50 text-amber-800', ponto: 'bg-amber-500' };
const ROSA = { chip: 'border-rose-200 bg-rose-50 text-rose-700', ponto: 'bg-rose-500' };

/** Como esta clínica é cobrada, numa etiqueta. null = o resumo de assinaturas não veio, então não se afirma nada. */
export function situacaoDaCobranca(
  rede: Pick<RedeSaaS, 'valor_mensal_centavos' | 'status_financeiro'>,
  estado: ResumoAssinaturaRedeSaaS | null | undefined,
): SituacaoCobranca | null {
  if (!estado) return null;
  if (estado.estado === 'cancelada') return { id: 'cancelada', rotulo: 'Cancelada', ...CINZA };
  if (estado.estado === 'suspensa') return { id: 'suspensa', rotulo: 'Suspensa', ...CINZA };
  if (estado.estado === 'bloqueada') return { id: 'bloqueada', rotulo: 'Modo de consulta', ...ROSA };
  if (estado.estado === 'em_atraso') return { id: 'em_atraso', rotulo: 'Em atraso', ...AMBAR };
  const valor = Number(rede.valor_mensal_centavos) || 0;
  if (estado.cobranca_automatica) {
    return valor > 0
      ? { id: 'automatica', rotulo: 'Cobrança automática', ...VERDE }
      : { id: 'sem_valor', rotulo: 'Automática sem valor', ...ROSA };
  }
  if (rede.status_financeiro === 'inadimplente') return { id: 'manual_vencida', rotulo: 'Fatura vencida', ...ROSA };
  if (valor > 0) return { id: 'manual', rotulo: 'Cobrança manual', ...AMBAR };
  return { id: 'nao_cobrada', rotulo: 'Não é cobrada', ...AMBAR };
}

/** Não entra dinheiro sozinho: ninguém cobra, ou depende de alguém lançar a fatura. */
export function semCobrancaAutomatica(situacao: SituacaoCobranca | null): boolean {
  return situacao !== null && ['nao_cobrada', 'manual', 'manual_vencida', 'sem_valor'].includes(situacao.id);
}

export function comAtraso(situacao: SituacaoCobranca | null): boolean {
  return situacao !== null && ['em_atraso', 'bloqueada', 'manual_vencida'].includes(situacao.id);
}

/** Entra nesta clínica só como convidado de outra rede: nunca administra aqui, seja qual for o nível dele em casa. */
export function soConvidado(pessoa: Pick<ProfissionalDaRedeSaaS, 'clinicas_rede'>): boolean {
  return pessoa.clinicas_rede.length > 0 && pessoa.clinicas_rede.every((c) => c.convidado === true);
}

/** A unidade principal: a marcada como raiz ou, sem marca, a mais antiga (a mesma conta de `rede_matriz` no banco). */
export function unidadeRaiz<T extends { id: number; is_matriz?: boolean | null }>(clinicas: T[]): T | null {
  const ordenadas = [...clinicas].sort((a, b) => a.id - b.id);
  return ordenadas.find((c) => c.is_matriz === true) ?? ordenadas[0] ?? null;
}

/**
 * Quem responde pela unidade raiz: administrador da casa, ativo. É quem passa a entrar
 * numa filial nova. Vínculo sem a informação `convidado` (banco antigo) não conta.
 */
export function administradoresDaRaiz(detalhe: Pick<RedeDetalheSaaS, 'clinicas' | 'profissionais'>): ProfissionalDaRedeSaaS[] {
  const raiz = unidadeRaiz(detalhe.clinicas);
  if (!raiz) return [];
  return detalhe.profissionais.filter((p) =>
    p.nivel_acesso === 'admin' && p.is_super_admin !== true && p.ativo !== false
    && p.clinicas_rede.some((c) => c.id === raiz.id && c.convidado === false));
}

/**
 * Para quem vão a fatura e os avisos de cobrança: o contato e quem administra a unidade principal, que é quem
 * vê os valores e paga. Administrador só de filial não recebe (a mesma regra de `assinatura_destinatarios`).
 */
export function destinatariosDaCobranca(detalhe: Pick<RedeDetalheSaaS, 'rede' | 'clinicas' | 'profissionais'>): string[] {
  const raiz = unidadeRaiz(detalhe.clinicas);
  const emails = [
    detalhe.rede.contato_email,
    ...detalhe.profissionais
      .filter((p) => p.nivel_acesso === 'admin' && p.ativo !== false && p.clinicas_rede.some((c) => c.id === raiz?.id && c.convidado === false))
      .map((p) => p.email),
  ];
  return [...new Set(emails.map((e) => (e ?? '').trim().toLowerCase()).filter((e) => e.includes('@')))];
}
