'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dados as tabelas } from '@/lib/local/consulta';
import { clinicScope, readRouteCache, writeRouteCache } from '@/lib/routeListCache';
import CustomSelect from '@/components/ui/CustomSelect';
import CampoData from '@/components/ui/CampoData';
import { useAoVoltar } from '@/components/ui/useAoVoltar';
import { useCabecalho } from '@/components/financeiro/useCabecalho';
import { useClinica, getClinicLabel } from '@/app/context/ClinicaContext';
import { printDocument, printTable, escapePrintHtml } from '@/lib/printDocument';
import { AlertCircle, ArrowLeft, ChevronRight, Printer } from 'lucide-react';
import { listarAReceber, resumoAReceber, type ContaAReceber } from '@/lib/aReceber';
import { fonteDePacientes, vistaAusente } from '@/lib/buscaPaciente';
import { carregarCaixa, listarAPagar } from '@/lib/caixa';
import { listarComissoes, type Comissao } from '@/lib/comissoes';
import {
    CAIXA_VAZIO, abrirResultado, centavos, consultaEmAberto, diaDe, diasEntre, ehDebitoAntigo, inicioDoDia, nomeDoPaciente, numero, porForma, recortarCaixa, somarDias, totalizarCaixa, valorDaConsulta,
    type Caixa, type LancamentoDinheiro,
} from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { lerTudo } from '@/lib/paginar';
import { ROTULO_STATUS_ORCAMENTO, formatarDia, statusEfetivo, type StatusOrcamento } from '@/lib/orcamentos';
import { hojeNoFuso } from '@/lib/fuso';
import { calcularAprovado, inicioDoMes, proximoMes, resumirMeta, rotuloDoMes, type MetaVendas } from '@/lib/metas';
import { duracaoValida } from '@/lib/regrasHorario';

const cardShell = 'rounded-xl border border-neutral-200 bg-white';
const REL_CACHE_KEY = 'ortus:relatorios:v4';
const DIA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'] as const;

type ReportId =
    | 'painel' | 'comparecimento' | 'ocupacao' | 'producao' | 'procedimentos'
    | 'novos' | 'resultado' | 'fluxo' | 'inadimplencia' | 'pagamentos'
    | 'convenio' | 'inativos' | 'planos' | 'proteses' | 'comissoes' | 'carga'
    | 'funil' | 'metas';

type OrcRel = {
    id: string;
    clinica_id: number;
    status: StatusOrcamento;
    validade?: string | null;
    valor_total?: number | string | null;
    profissional_id?: number | null;
    comercial_id?: number | null;
    created_at: string;
    aprovado_em?: string | null;
    recusado_em?: string | null;
    motivo_recusa?: string | null;
};

type Ag = {
    id: string | number;
    data_hora: string;
    duracao_minutos?: number | null;
    procedimento?: string | null;
    status?: string | null;
    valor?: number | null;
    desconto?: number | string | null;
    valor_final?: number | null;
    paciente_id?: string | null;
    profissional_id?: number | null;
    tipo_registro?: string | null;
    observacoes?: string | null;
    pacientes?: { nome?: string } | { nome?: string }[] | null;
    profissionais?: { nome?: string } | { nome?: string }[] | null;
};

type Pac = { id: string; nome: string; created_at?: string | null; plano_id?: string | number | null };
type Plano = { id: string | number; nome: string; tipo?: string | null };
type CardLab = {
    id: number;
    paciente_nome?: string | null;
    descricao?: string | null;
    tipo_protese?: string | null;
    data_entrega?: string | null;
    valor?: number | string | null;
    coluna_id?: number | null;
};
type Coluna = { id: number; titulo: string };
type Horario = {
    profissional_id: number;
    inicio?: string | null;
    fim?: string | null;
    dias_semana?: Record<string, boolean> | null;
};
type Visita = { paciente_id: string; data_hora: string };
type Prof = { id: number; nome: string };

type Snap = {
    /** Do período anterior até o fim do período (no mês, trimestre e ano, até o fim do mês: o que está marcado entra na previsão). */
    agendamentos: Ag[];
    /** Do primeiro dia do mês do período anterior ao último do mês do período: serve às comparações e às metas. */
    caixa: Caixa;
    contas: ContaAReceber[];
    aPagar: LancamentoDinheiro[];
    pacientes: Pac[];
    planos: Plano[];
    /** Consultas atendidas desde 90 dias antes do período (taxa de retorno). */
    visitas: Visita[];
    /** Última consulta atendida de cada paciente, de qualquer data. */
    ultimas: Visita[];
    cards: CardLab[];
    colunas: Coluna[];
    comissoes: Comissao[];
    horarios: Horario[];
    profissionais: Prof[];
    orcamentos: OrcRel[];
    metasVendas: MetaVendas[];
    /** A segunda leva (planos, laboratório, comissões, orçamentos) já chegou. */
    completo: boolean;
};

const VAZIO: Snap = {
    agendamentos: [], caixa: CAIXA_VAZIO, contas: [], aPagar: [], pacientes: [], planos: [], visitas: [], ultimas: [],
    cards: [], colunas: [], comissoes: [], horarios: [], profissionais: [], orcamentos: [], metasVendas: [], completo: false,
};

type Atalho = 'hoje' | '7d' | 'mes' | 'trimestre' | 'ano';
type Modo = 'atalho' | 'intervalo';
/**
 * `principal` e `destaque` só valem no celular, onde cada linha vira um item de duas linhas:
 * a coluna principal é o título (padrão: a primeira) e a de destaque fica à direita (padrão: a última).
 */
type Secao = { titulo: string; nota?: string; colunas: string[]; linhas: string[][]; principal?: number; destaque?: number };
type Kpi = { id: ReportId; titulo: string; valor: string; detalhe: string; antes: string; delta: string };

const NOMES: Record<Exclude<ReportId, 'painel'>, string> = {
    comparecimento: 'Comparecimento',
    ocupacao: 'Ocupação',
    producao: 'Produção por profissional',
    procedimentos: 'Procedimentos',
    novos: 'Pacientes novos',
    resultado: 'Faturamento',
    fluxo: 'Fluxo do caixa',
    inadimplencia: 'Inadimplência',
    pagamentos: 'Formas de pagamento',
    convenio: 'Particular e convênio',
    inativos: 'Quem não volta',
    planos: 'Planos',
    proteses: 'Próteses',
    comissoes: 'Comissões',
    carga: 'Carga da agenda',
    funil: 'Funil de orçamentos',
    metas: 'Metas de vendas',
};

const GRUPOS: { titulo: string; itens: Exclude<ReportId, 'painel'>[] }[] = [
    { titulo: 'Dinheiro', itens: ['resultado', 'inadimplencia', 'pagamentos', 'fluxo', 'comissoes'] },
    { titulo: 'Agenda', itens: ['comparecimento', 'ocupacao', 'producao', 'procedimentos', 'carga'] },
    { titulo: 'Pacientes', itens: ['novos', 'inativos', 'convenio', 'planos'] },
    { titulo: 'Laboratório', itens: ['proteses'] },
    { titulo: 'Comercial', itens: ['funil', 'metas'] },
];

const USA_PROF = new Set<ReportId>(['comparecimento', 'ocupacao', 'producao', 'procedimentos', 'carga', 'novos']);

/** Relatórios que dependem da segunda leva de leituras. */
const SEGUNDA_LEVA = new Set<ReportId>(['novos', 'convenio', 'inativos', 'planos', 'proteses', 'comissoes', 'funil', 'metas']);

/**
 * Primeiro e último dia (AAAA-MM-DD, os dois incluídos), no calendário de Brasília como o Financeiro. No mês, no
 * trimestre e no ano a agenda conta até hoje, mas o dinheiro vai até o fim do mês (`ateDinheiro`): é o mesmo mês do
 * Financeiro, com o lançamento de data adiante, e o número tem de ser igual.
 */
function resolverPeriodo(modo: Modo, atalho: Atalho, ini: string, fim: string): { de: string; ate: string; ateDinheiro: string; label: string } {
    if (modo === 'intervalo') return { de: ini, ate: fim, ateDinheiro: fim, label: ini && fim ? `${formatarDia(ini)} – ${formatarDia(fim)}` : 'Intervalo' };
    const hoje = hojeNoFuso();
    const [ano, mes] = hoje.split('-').map(Number);
    const primeiro = (m: number) => `${ano}-${String(m).padStart(2, '0')}-01`;
    if (atalho === '7d') return { de: somarDias(hoje, -6), ate: hoje, ateDinheiro: hoje, label: 'Últimos 7 dias' };
    const ateDinheiro = fimDoMes(hoje.slice(0, 7));
    if (atalho === 'mes') return { de: primeiro(mes), ate: hoje, ateDinheiro, label: 'Este mês' };
    if (atalho === 'trimestre') return { de: primeiro(Math.floor((mes - 1) / 3) * 3 + 1), ate: hoje, ateDinheiro, label: 'Este trimestre' };
    if (atalho === 'ano') return { de: primeiro(1), ate: hoje, ateDinheiro, label: 'Este ano' };
    return { de: hoje, ate: hoje, ateDinheiro: hoje, label: 'Hoje' };
}

/** A mesma quantidade de dias logo antes. */
function periodoAnterior(de: string, ate: string) {
    return { de: somarDias(de, -(diasEntre(de, ate) + 1)), ate: somarDias(de, -1) };
}

/** Os dois instantes do período, para comparar com data e hora. */
function instantes(de: string, ate: string) {
    return { inicio: new Date(inicioDoDia(de)), fim: new Date(new Date(inicioDoDia(ate, 1)).getTime() - 1) };
}

const fimDoMes = (mes: string) => somarDias(`${proximoMes(mes)}-01`, -1);

function nomeJoin(v?: { nome?: string } | { nome?: string }[] | null) {
    if (!v) return '';
    return Array.isArray(v) ? v[0]?.nome || '' : v.nome || '';
}

function brl(n: number) {
    return (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function num(n: number) {
    return (Number(n) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function pct(n: number) {
    return `${Math.round(Number(n) || 0)}%`;
}

/** dd/mm/aaaa do dia em Brasília. */
function dataBR(iso?: string | null) {
    const dia = diaDe(iso);
    return dia ? formatarDia(dia) : '—';
}

function noIntervalo(iso: string | null | undefined, inicio: Date, fim: Date) {
    if (!iso) return false;
    const t = new Date(iso.length <= 10 ? `${iso}T12:00:00` : iso).getTime();
    return t >= inicio.getTime() && t <= fim.getTime();
}

/** O que os pacientes pagaram (consulta, débito, orçamento), sem as receitas lançadas à mão. */
function recebidoDePacientes(caixa: Caixa) {
    return centavos(caixa.linhas.filter((l) => l.tipo === 'entrada' && l.tabela !== 'despesas').reduce((s, l) => s + l.liquido, 0));
}

function presente(s?: string | null) {
    return s === 'concluido' || s === 'fiado';
}

function minutosFaixa(inicio?: string | null, fim?: string | null) {
    const ler = (s: string) => {
        const [h, m] = s.slice(0, 5).split(':').map(Number);
        return (h || 0) * 60 + (m || 0);
    };
    return Math.max(0, ler(String(fim || '18:00')) - ler(String(inicio || '08:00')));
}

/** Todos os dias (AAAA-MM-DD) do período, os dois incluídos. */
function diasDoPeriodo(de: string, ate: string) {
    return Array.from({ length: Math.max(0, diasEntre(de, ate) + 1) }, (_, i) => somarDias(de, i));
}

const diaDaSemana = (dia: string) => DIA[new Date(`${dia}T12:00:00Z`).getUTCDay()];

function diaAberto(h: Horario | undefined, dia: string) {
    const chave = diaDaSemana(dia);
    if (!h?.dias_semana) return chave !== 'dom' && chave !== 'sab';
    return Boolean(h.dias_semana[chave]);
}

/** Quem atende em duas clínicas tem um horário em cada uma: em "Todas as clínicas" valem os dois. */
function capacidadeMin(horarios: Horario[], profIds: string[], dias: string[]) {
    const ids = profIds.length ? profIds : [...new Set(horarios.map((h) => String(h.profissional_id)))];
    return ids.reduce((total, id) => {
        const doProfissional = horarios.filter((h) => String(h.profissional_id) === id);
        const linhas: (Horario | undefined)[] = doProfissional.length ? doProfissional : [undefined];
        return total + linhas.reduce((s, h) => s + (h ? minutosFaixa(h.inicio, h.fim) : 10 * 60) * dias.filter((dia) => diaAberto(h, dia)).length, 0);
    }, 0);
}

const VISTA = 'v_pacientes_lista';
const VISITA = ['concluido', 'fiado'];

/** Quem foi atendido entre dois instantes (consulta concluída ou fiada). */
async function lerVisitas(ids: number[], desde: string, antesDe: string): Promise<Visita[]> {
    const linhas = await lerTudo<Visita & { tipo_registro?: string | null; observacoes?: string | null }>((a, b) => tabelas.from('agendamentos')
        .select('paciente_id, data_hora, tipo_registro, observacoes').in('status', VISITA).in('clinica_id', ids)
        .gte('data_hora', desde).lt('data_hora', antesDe).order('data_hora').order('id').range(a, b));
    return linhas.filter((v) => v.paciente_id && !ehDebitoAntigo(v)).map(({ paciente_id, data_hora }) => ({ paciente_id, data_hora }));
}

/** A última consulta atendida de cada paciente. No site o banco já entrega a conta feita. */
async function lerUltimas(ids: number[]): Promise<Visita[]> {
    if ((await fonteDePacientes()) === VISTA) {
        try {
            const linhas = await lerTudo<{ id: string; ultima_consulta: string }>((a, b) => tabelas.from(VISTA)
                .select('id, ultima_consulta').in('clinica_id', ids).not('ultima_consulta', 'is', null).order('id').range(a, b));
            return linhas.map((l) => ({ paciente_id: l.id, data_hora: l.ultima_consulta }));
        } catch (erro) {
            if (!vistaAusente(erro as { code?: string })) throw erro;
        }
    }
    const { data, error } = await tabelas.from('agendamentos').select('data_hora').in('clinica_id', ids).order('data_hora').limit(1);
    if (error) throw error;
    const primeira = diaDe((data as { data_hora: string }[] | null)?.[0]?.data_hora);
    const ultimas = new Map<string, string>();
    // De ano em ano: a história inteira de uma rede não cabe numa leitura só.
    for (let ano = Number(hojeNoFuso().slice(0, 4)); primeira && ano >= Number(primeira.slice(0, 4)); ano -= 1) {
        for (const v of (await lerVisitas(ids, inicioDoDia(`${ano}-01-01`), inicioDoDia(`${ano + 1}-01-01`))).reverse()) {
            if (!ultimas.has(v.paciente_id)) ultimas.set(v.paciente_id, v.data_hora);
        }
    }
    return [...ultimas].map(([paciente_id, data_hora]) => ({ paciente_id, data_hora }));
}

function compararTexto(atual: number, anterior: number, formato: (n: number) => string) {
    const diff = atual - anterior;
    const sinal = diff > 0 ? '+' : '';
    const variacao = anterior ? ` · ${sinal}${Math.round((diff / Math.abs(anterior)) * 100)}%` : '';
    return `Antes ${formato(anterior)}${variacao}`;
}

function deltaPct(atual: number, anterior: number) {
    if (!anterior) return '';
    const p = Math.round(((atual - anterior) / Math.abs(anterior)) * 100);
    if (!Number.isFinite(p) || p === 0) return '';
    return `${p > 0 ? '+' : ''}${p}%`;
}

/** Celular: a tabela de até seis colunas não cabe sem rolar para o lado. Cada linha vira título + valor em cima e o resto, com o nome da coluna, embaixo. */
function ListaCelular({ secao }: { secao: Secao }) {
    const principal = secao.principal ?? 0;
    const destaque = secao.colunas.length > 1 ? secao.destaque ?? secao.colunas.length - 1 : -1;
    const resto = secao.colunas.map((_, i) => i).filter((i) => i !== principal && i !== destaque);
    return (
        <div className="md:hidden">
            <div className="flex items-center justify-between gap-3 border-b border-black/5 px-4 py-2 text-xs font-medium text-neutral-400">
                <span className="min-w-0">{secao.colunas[principal]}</span>
                {destaque >= 0 && <span className="shrink-0 text-right">{secao.colunas[destaque]}</span>}
            </div>
            <ul className="divide-y divide-black/5">
                {secao.linhas.map((row, i) => (
                    <li key={i} className="px-4 py-3">
                        <div className="flex items-start justify-between gap-3">
                            <span className="min-w-0 flex-1 break-words text-sm font-medium text-neutral-900">{row[principal]}</span>
                            {destaque >= 0 && (
                                <span className="max-w-[55%] shrink-0 break-words text-right text-sm font-semibold tabular-nums text-neutral-900">{row[destaque]}</span>
                            )}
                        </div>
                        {resto.length > 0 && (
                            <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-neutral-600">
                                {resto.map((j) => (
                                    <span key={j} className="min-w-0 break-words">
                                        <span className="text-neutral-400">{secao.colunas[j]}</span> {row[j]}
                                    </span>
                                ))}
                            </p>
                        )}
                    </li>
                ))}
            </ul>
        </div>
    );
}

export default function Relatorios() {
    const { activeClinicId, activeClinic, clinics, loading: clinicLoading } = useClinica();
    const [modo, setModo] = useState<Modo>('atalho');
    const [atalho, setAtalho] = useState<Atalho>('mes');
    const [dataInicio, setDataInicio] = useState('');
    const [dataFim, setDataFim] = useState('');
    const [comparar, setComparar] = useState(true);
    const [filtroProf, setFiltroProf] = useState('todos');
    const [tipo, setTipo] = useState<ReportId>('painel');
    // O que foi lido vale para uma combinação de clínicas e período. Leitura que falhou não vira zero nem vai para o cache.
    const [lido, setLido] = useState<{ chave: string; snap: Snap } | null>(null);
    const [falha, setFalha] = useState<{ chave: string; frase: string } | null>(null);
    const geracao = useRef(0);
    // Uma clínica escolhida: o PDF sai com o cabeçalho dela. Em "Todas as clínicas" não há de quem ser.
    const umaClinica = activeClinicId && activeClinicId !== 'all' ? Number(activeClinicId) : null;
    const doImpresso = useCabecalho(umaClinica);
    const lendoCabecalho = umaClinica !== null && !doImpresso.dados && !doImpresso.erro;

    const periodo = resolverPeriodo(modo, atalho, dataInicio, dataFim);
    const { de, ate, ateDinheiro } = periodo;
    // Data apagada ou fim antes do começo: a tela pede as datas, em vez de mostrar zero.
    const periodoValido = Boolean(de && ate) && de <= ate;
    const escopo = clinicScope(activeClinicId);
    const idsKey = clinics.map((c) => Number(c.id)).filter((id) => Number.isFinite(id) && id > 0 && (activeClinicId === 'all' || String(id) === String(activeClinicId))).join(',');
    const pronto = !clinicLoading && Boolean(activeClinicId) && periodoValido;
    const chave = pronto ? `${escopo}:${idsKey}|${de}|${ate}|${ateDinheiro}` : '';

    const carregar = useCallback(async () => {
        if (!chave) return;
        const minha = ++geracao.current;
        const vale = () => minha === geracao.current;
        const ids = idsKey.split(',').filter(Boolean).map(Number);
        const antes = periodoAnterior(de, ate);
        const mesAntes = antes.de.slice(0, 7);
        try {
            const [agendamentos, caixa, contas, aPagar, pacientes, horarios, vinculos] = await Promise.all([
                lerTudo<Ag>((a, b) => tabelas.from('agendamentos')
                    .select('id, data_hora, duracao_minutos, procedimento, status, valor, desconto, valor_final, tipo_registro, observacoes, paciente_id, profissional_id, pacientes(nome), profissionais(nome)')
                    .in('clinica_id', ids).gte('data_hora', inicioDoDia(antes.de)).lt('data_hora', inicioDoDia(ateDinheiro, 1)).order('data_hora').order('id').range(a, b)),
                carregarCaixa({ clinicaIds: ids, inicio: `${mesAntes}-01`, fim: fimDoMes(ateDinheiro.slice(0, 7)) }),
                listarAReceber({ clinicaIds: ids, comManuais: true }),
                listarAPagar({ clinicaIds: ids }),
                lerTudo<Pac>((a, b) => tabelas.from('pacientes').select('id, nome, created_at, plano_id').in('clinica_id', ids).order('nome').order('id').range(a, b)),
                lerTudo<Horario>((a, b) => tabelas.from('profissionais_horarios').select('profissional_id, inicio, fim, dias_semana').in('clinica_id', ids).order('profissional_id').order('clinica_id').range(a, b)),
                lerTudo<{ profissionais: Prof | Prof[] | null }>((a, b) => tabelas.from('profissionais_clinicas').select('profissional_id, clinica_id, profissionais(id, nome)').in('clinica_id', ids).order('profissional_id').order('clinica_id').range(a, b)),
            ]);
            if (!vale()) return;
            const profissionaisMap = new Map<string, Prof>();
            vinculos.forEach((row) => {
                const p = Array.isArray(row.profissionais) ? row.profissionais[0] : row.profissionais;
                if (p?.id != null && p.nome) profissionaisMap.set(String(p.id), { id: Number(p.id), nome: p.nome });
            });
            const base: Snap = { ...VAZIO, agendamentos, caixa, contas, aPagar, pacientes, horarios, profissionais: [...profissionaisMap.values()] };
            setLido((atual) => (atual?.chave === chave && atual.snap.completo ? atual : { chave, snap: base }));

            const colunasOrc = 'id, clinica_id, status, validade, valor_total, profissional_id, comercial_id, created_at, aprovado_em, recusado_em, motivo_recusa';
            const [planos, visitas, ultimas, cards, colunas, aPagarComissao, pagasComissao, criados, aprovados, metasVendas] = await Promise.all([
                lerTudo<Plano>((a, b) => tabelas.from('planos').select('id, nome, tipo').in('clinica_id', ids).order('id').range(a, b)),
                lerVisitas(ids, inicioDoDia(de, -90), inicioDoDia(ate, 1)),
                lerUltimas(ids),
                lerTudo<CardLab>((a, b) => tabelas.from('kanban_cartoes').select('id, paciente_nome, descricao, tipo_protese, data_entrega, valor, coluna_id').in('clinica_id', ids).order('id').range(a, b)),
                lerTudo<Coluna>((a, b) => tabelas.from('kanban_colunas').select('id, titulo').in('clinica_id', ids).order('id').range(a, b)),
                listarComissoes({ clinicaIds: ids, status: 'pendente', fim: ateDinheiro }),
                listarComissoes({ clinicaIds: ids, status: 'pago', inicio: de, fim: ateDinheiro }),
                lerTudo<OrcRel>((a, b) => tabelas.from('orcamentos').select(colunasOrc).in('clinica_id', ids).gte('created_at', inicioDoDia(de)).lt('created_at', inicioDoDia(ate, 1)).order('created_at').order('id').range(a, b)),
                // Aprovado no período pode ter sido criado meses antes: a meta conta pela aprovação.
                lerTudo<OrcRel>((a, b) => tabelas.from('orcamentos').select(colunasOrc).in('clinica_id', ids).eq('status', 'aprovado').gte('aprovado_em', inicioDoMes(de.slice(0, 7))).order('aprovado_em').order('id').range(a, b)),
                lerTudo<MetaVendas>((a, b) => tabelas.from('metas_vendas').select('id, clinica_id, mes, profissional_id, valor').in('clinica_id', ids).gte('mes', `${de.slice(0, 7)}-01`).lte('mes', ate).order('mes').order('id').range(a, b)),
            ]);
            if (!vale()) return;
            const snap: Snap = {
                ...base, planos, visitas, ultimas, cards, colunas, metasVendas, completo: true,
                comissoes: [...aPagarComissao, ...pagasComissao],
                orcamentos: [...new Map([...criados, ...aprovados].map((o) => [o.id, o])).values()],
            };
            writeRouteCache(REL_CACHE_KEY, chave, snap);
            setLido({ chave, snap });
            setFalha(null);
        } catch (erro) {
            if (vale()) setFalha({ chave, frase: fraseDeErro(erro, 'Não foi possível carregar os relatórios. Confira a internet e tente de novo.') });
        }
    }, [chave, idsKey, de, ate, ateDinheiro]);

    useEffect(() => {
        if (!chave) return;
        const guardado = readRouteCache<Snap>(REL_CACHE_KEY, chave);
        if (guardado) setLido({ chave, snap: guardado });
        void carregar();
    }, [chave, carregar]);
    useAoVoltar(() => void carregar(), 5 * 60_000);

    const temDados = lido?.chave === chave;
    const dados = temDados ? lido.snap : VAZIO;
    const erroDaVez = falha?.chave === chave ? falha.frase : null;

    const profNome = useMemo(() => {
        const map = new Map<string, string>();
        dados.profissionais.forEach((p) => map.set(String(p.id), p.nome));
        dados.agendamentos.forEach((a) => {
            if (a.profissional_id && !map.has(String(a.profissional_id))) {
                const nome = nomeJoin(a.profissionais);
                if (nome) map.set(String(a.profissional_id), nome);
            }
        });
        return map;
    }, [dados]);

    // Quem estava escolhido pode não ser desta clínica ou deste período: aí valem todos.
    const profEscolhido = profNome.has(filtroProf) ? filtroProf : 'todos';
    const aplicaProf = USA_PROF.has(tipo) ? profEscolhido : 'todos';

    const modelo = useMemo(() => {
        if (!periodoValido) return { kpis: [], secoes: [] };
        const antes = periodoAnterior(de, ate);
        const { inicio, fim } = instantes(de, ate);
        const fimDaPrevisao = instantes(de, ateDinheiro).fim;
        const { inicio: prevInicio, fim: prevFim } = instantes(antes.de, antes.ate);
        const doPeriodo = (a: Ag, ini: Date, ultimo: Date) => !ehDebitoAntigo(a) && noIntervalo(a.data_hora, ini, ultimo) && (aplicaProf === 'todos' || String(a.profissional_id) === aplicaProf);
        const ag = dados.agendamentos.filter((a) => doPeriodo(a, inicio, fim));
        const agPrev = dados.agendamentos.filter((a) => doPeriodo(a, prevInicio, prevFim));
        const caixaDe = (primeiro: string, ultimo: string) => {
            const c = recortarCaixa(dados.caixa, primeiro, ultimo);
            return aplicaProf === 'todos' ? c : totalizarCaixa(c.linhas.filter((l) => String(l.profissionalId) === aplicaProf));
        };
        const caixa = caixaDe(de, ateDinheiro);
        const caixaPrev = caixaDe(antes.de, antes.ate);

        const ticketDe = (c: Caixa, lista: Ag[]) => {
            const atendidas = lista.filter((a) => presente(a.status)).length;
            return atendidas ? recebidoDePacientes(c) / atendidas : 0;
        };
        const presenca = (lista: Ag[]) => {
            const p = lista.filter((a) => presente(a.status)).length;
            const f = lista.filter((a) => a.status === 'faltou' || a.status === 'falta').length;
            const c = lista.filter((a) => a.status === 'cancelado').length;
            const base = p + f + c;
            return { p, f, c, taxa: base ? (p / base) * 100 : 0, total: lista.length };
        };
        const ocupar = (lista: Ag[], primeiro: string, ultimo: string) => {
            const ids = [...new Set(lista.map((a) => a.profissional_id).filter(Boolean).map(String))];
            const cap = capacidadeMin(dados.horarios, aplicaProf !== 'todos' ? [aplicaProf] : ids, diasDoPeriodo(primeiro, ultimo));
            const ocupado = lista.reduce((s, a) => s + (a.status === 'cancelado' ? 0 : duracaoValida(a.duracao_minutos)), 0);
            const taxa = cap > 0 ? Math.min(100, (ocupado / cap) * 100) : 0;
            return { ocupado, cap, taxa, estimada: dados.horarios.length === 0 };
        };
        const novosDe = (ini: Date, ultimo: Date, lista: Ag[]) => {
            const atendidos = new Set(lista.map((a) => String(a.paciente_id)));
            return dados.pacientes.filter((p) => noIntervalo(p.created_at, ini, ultimo) && (aplicaProf === 'todos' || atendidos.has(String(p.id)))).length;
        };

        const ticketAtual = ticketDe(caixa, ag);
        const ticketAntes = ticketDe(caixaPrev, agPrev);
        const compAtual = presenca(ag);
        const compAntes = presenca(agPrev);
        const ocAtual = ocupar(ag, de, ate);
        const ocAntes = ocupar(agPrev, antes.de, antes.ate);
        const novosAtual = novosDe(inicio, fim, ag);
        const novosAntes = novosDe(prevInicio, prevFim, agPrev);
        const receber = resumoAReceber(dados.contas, hojeNoFuso());

        const kpis: Kpi[] = [
            { id: 'resultado', titulo: 'Faturamento', valor: brl(caixa.entradas), detalhe: 'O que entrou no caixa', antes: compararTexto(caixa.entradas, caixaPrev.entradas, brl), delta: deltaPct(caixa.entradas, caixaPrev.entradas) },
            { id: 'producao', titulo: 'Ticket médio', valor: brl(ticketAtual), detalhe: 'Recebido de pacientes por consulta atendida', antes: compararTexto(ticketAtual, ticketAntes, brl), delta: deltaPct(ticketAtual, ticketAntes) },
            { id: 'comparecimento', titulo: 'Comparecimento', valor: pct(compAtual.taxa), detalhe: '', antes: compararTexto(compAtual.taxa, compAntes.taxa, pct), delta: deltaPct(compAtual.taxa, compAntes.taxa) },
            { id: 'inadimplencia', titulo: 'Inadimplência', valor: brl(receber.vencido), detalhe: `Vencido hoje, de ${brl(receber.total)} a receber`, antes: '', delta: '' },
            { id: 'ocupacao', titulo: 'Ocupação', valor: pct(ocAtual.taxa), detalhe: '', antes: compararTexto(ocAtual.taxa, ocAntes.taxa, pct), delta: deltaPct(ocAtual.taxa, ocAntes.taxa) },
            { id: 'novos', titulo: 'Pacientes novos', valor: String(novosAtual), detalhe: '', antes: compararTexto(novosAtual, novosAntes, (n) => String(Math.round(n))), delta: deltaPct(novosAtual, novosAntes) },
        ];

        const secoes = montarSecoes(tipo, {
            ag, caixa, caixaToda: dados.caixa, contas: dados.contas, aPagar: dados.aPagar, pacientes: dados.pacientes, planos: dados.planos,
            marcadas: dados.agendamentos.filter((a) => !ehDebitoAntigo(a) && consultaEmAberto(a.status) && noIntervalo(a.data_hora, inicio, fimDaPrevisao)),
            visitas: dados.visitas, ultimas: dados.ultimas, cards: dados.cards, colunas: dados.colunas, comissoes: dados.comissoes,
            horarios: dados.horarios, orcamentos: dados.orcamentos, metasVendas: dados.metasVendas, clinicaIds: idsKey.split(',').filter(Boolean).map(Number),
            profNome, de, ate, ateDinheiro, inicio, fim, aplicaProf, kpis, ocAtual,
        });

        return { kpis, secoes };
    }, [dados, idsKey, periodoValido, de, ate, ateDinheiro, aplicaProf, tipo, profNome]);

    const kpiLoading = !temDados && !erroDaVez && periodoValido;
    const esperandoResto = temDados && !dados.completo && !erroDaVez && SEGUNDA_LEVA.has(tipo);
    const titulo = tipo === 'painel' ? 'Relatórios' : NOMES[tipo];

    function imprimir() {
        const body = modelo.secoes.map((s) => {
            const nota = s.nota ? `<p>${escapePrintHtml(s.nota)}</p>` : '';
            const tabela = s.linhas.length
                ? printTable(s.colunas, s.linhas.map((row) => row.map((cell) => escapePrintHtml(cell))))
                : '<p>Nada neste recorte.</p>';
            return `<div class="ortus-section-title">${escapePrintHtml(s.titulo)}</div>${nota}${tabela}`;
        }).join('');
        const unidade = activeClinic ? getClinicLabel(activeClinic) : 'Clínicas do usuário';
        const cabecalho = doImpresso.dados;
        printDocument({
            title: titulo,
            documentTitle: `${titulo} — ORTUS`,
            // O nome para documentos pode ser o mesmo em duas unidades: a do relatório vai escrita embaixo dele.
            ...(cabecalho ? { cabecalho, clinicSubtitle: cabecalho.nome === unidade ? undefined : unidade } : { clinicName: unidade }),
            period: periodo.label,
            brandKicker: 'Relatórios · leitura',
            bodyHtml: body || '<p>Nada neste recorte.</p>',
        });
    }

    // 40px de toque no celular; no computador o filtro continua com 36px.
    const pill = (ativo: boolean) =>
        `h-10 rounded-md px-3 text-sm font-medium transition-colors md:h-9 ${ativo ? 'bg-neutral-900 text-white' : 'border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'}`;

    return (
        <div className="w-full space-y-3 px-2.5 py-2.5 font-poppins sm:px-3 sm:py-3 md:px-4 md:py-3.5">
            {/* Em linha desde o celular: o PDF fica ao lado de "voltar" em vez de ocupar uma linha só para ele. */}
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    {tipo !== 'painel' && (
                        <button type="button" onClick={() => setTipo('painel')} className="inline-flex h-10 items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900 md:mb-2 md:h-auto">
                            <ArrowLeft size={16} /> Relatórios
                        </button>
                    )}
                    <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">
                        {titulo}
                        <span className="hidden text-neutral-400 md:inline"> · {activeClinic ? getClinicLabel(activeClinic) : 'Todas as suas clínicas'}</span>
                    </h1>
                    <p className="mt-1 text-sm text-neutral-500 sm:text-base">{periodo.label}</p>
                </div>
                {tipo !== 'painel' && (
                    <button type="button" onClick={imprimir} disabled={!temDados || esperandoResto || lendoCabecalho} aria-label="Imprimir ou salvar em PDF" className="inline-flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-md border border-neutral-200 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 sm:w-auto sm:px-4">
                        <Printer size={16} /> <span className="hidden sm:inline">PDF</span>
                    </button>
                )}
            </div>

            {activeClinicId === 'all' && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                    <AlertCircle size={16} className="mt-0.5 shrink-0" />
                    <span>Estes números somam todas as clínicas da sua conta. Selecione uma unidade no menu para ver só ela.</span>
                </div>
            )}

            <section className={`${cardShell} space-y-3 p-3 sm:p-4`}>
                {/* Celular: seis atalhos em grade de três, para não sobrar um botão sozinho na segunda linha. */}
                <div className="grid grid-cols-3 gap-2 sm:flex sm:flex-wrap">
                    {([
                        ['hoje', 'Hoje'], ['7d', '7 dias'], ['mes', 'Mês'], ['trimestre', 'Trimestre'], ['ano', 'Ano'],
                    ] as const).map(([id, label]) => (
                        <button key={id} type="button" onClick={() => { setModo('atalho'); setAtalho(id); }} aria-pressed={modo === 'atalho' && atalho === id} className={pill(modo === 'atalho' && atalho === id)}>{label}</button>
                    ))}
                    <button
                        type="button"
                        onClick={() => {
                            // Começa do período que já está na tela; a pessoa muda só a data que quer.
                            if (modo === 'atalho' && !dataInicio && !dataFim) { setDataInicio(de); setDataFim(ate); }
                            setModo('intervalo');
                        }}
                        aria-pressed={modo === 'intervalo'}
                        className={pill(modo === 'intervalo')}
                    >
                        Intervalo
                    </button>
                </div>
                {modo === 'intervalo' && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-end sm:gap-3">
                        <label className="min-w-0">
                            <span className="mb-1.5 block text-xs font-medium text-neutral-500">De</span>
                            <CampoData value={dataInicio} onChange={setDataInicio} />
                        </label>
                        <span className="hidden pb-2 text-sm text-neutral-400 sm:block">até</span>
                        <label className="min-w-0">
                            <span className="mb-1.5 block text-xs font-medium text-neutral-500">Até</span>
                            <CampoData value={dataFim} onChange={setDataFim} />
                        </label>
                    </div>
                )}
                {/* A comparação aparece ao lado dos números da lista: dentro de um relatório o botão não mudaria nada. */}
                {tipo === 'painel' && (
                    <button type="button" onClick={() => setComparar((v) => !v)} aria-pressed={comparar} className={pill(comparar)}>
                        Comparar
                    </button>
                )}
                {USA_PROF.has(tipo) && (
                    <div className="min-w-0 sm:w-64">
                        <CustomSelect
                            value={profEscolhido}
                            onChange={setFiltroProf}
                            options={[{ value: 'todos', label: 'Todos os profissionais' }, ...dados.profissionais.map((p) => ({ value: String(p.id), label: p.nome }))]}
                            size="md"
                        />
                    </div>
                )}
            </section>

            {!periodoValido && (
                <p className={`${cardShell} p-4 text-sm text-neutral-700`} role="alert">Escolha as duas datas, com o fim depois do começo.</p>
            )}

            {erroDaVez && (
                <div className={`${cardShell} flex flex-wrap items-center gap-3 p-3 text-sm text-neutral-700 sm:p-4`} role="alert">
                    <span className="min-w-0 flex-1">{erroDaVez}{temDados ? ' Os números abaixo são da última leitura.' : ''}</span>
                    <button type="button" onClick={() => { setFalha(null); void carregar(); }} className="inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 sm:h-9">Tentar de novo</button>
                </div>
            )}

            {tipo === 'painel' ? (
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {GRUPOS.map((grupo) => (
                        <section key={grupo.titulo} className={`${cardShell} overflow-hidden`}>
                            <h2 className="px-4 pb-2 pt-3 text-base font-semibold text-neutral-900 sm:px-5">{grupo.titulo}</h2>
                            <div>
                                {grupo.itens.map((id) => {
                                    const kpi = modelo.kpis.find((k) => k.id === id);
                                    return (
                                        <button
                                            key={id}
                                            type="button"
                                            onClick={() => setTipo(id)}
                                            className="flex min-h-[48px] w-full items-center gap-3 border-t border-black/5 px-4 py-3.5 text-left transition-colors hover:bg-[#f8f8f6] sm:px-5"
                                        >
                                            {/* No celular o nome do relatório quebra em duas linhas em vez de cortar, e a variação desce para baixo do valor. */}
                                            <span className="min-w-0 flex-1 break-words text-sm font-medium text-neutral-900 sm:text-[15px] md:truncate">
                                                {NOMES[id]}
                                                {/* O número ao lado não é o que o nome do relatório diz: sem isto, o ticket médio parecia a produção. */}
                                                {kpi && kpi.titulo !== NOMES[id] && <span className="font-normal text-neutral-400"> · {kpi.titulo.toLowerCase()}</span>}
                                            </span>
                                            {kpi && kpiLoading ? <span className="h-4 w-16 animate-pulse rounded-md bg-neutral-100" /> : null}
                                            {kpi && temDados ? (
                                                <span className="flex shrink-0 flex-col items-end md:flex-row md:items-baseline md:gap-2">
                                                    <span className="text-sm font-semibold tabular-nums text-neutral-900">{kpi.valor}</span>
                                                    {comparar && kpi.delta ? <span className="text-[11px] tabular-nums text-neutral-400">{kpi.delta}</span> : null}
                                                </span>
                                            ) : null}
                                            <ChevronRight size={16} className="shrink-0 text-neutral-300" />
                                        </button>
                                    );
                                })}
                            </div>
                        </section>
                    ))}
                </div>
            ) : (
                <div className="space-y-3">
                    {kpiLoading || esperandoResto ? (
                        <div className={`${cardShell} h-40 animate-pulse bg-neutral-50`} />
                    ) : !temDados || (!dados.completo && SEGUNDA_LEVA.has(tipo)) ? null : modelo.secoes.map((s) => (
                        <section key={s.titulo} className={`${cardShell} overflow-hidden`}>
                            <div className="border-b border-black/5 px-4 py-4 sm:px-5">
                                <h2 className="text-base font-semibold text-neutral-900">{s.titulo}</h2>
                                {s.nota && <p className="mt-1 text-xs text-neutral-500">{s.nota}</p>}
                            </div>
                            {s.linhas.length === 0 ? (
                                <p className="px-4 py-10 text-center text-sm text-neutral-400">Nada neste recorte.</p>
                            ) : (
                                <>
                                <ListaCelular secao={s} />
                                <div className="hidden overflow-x-auto md:block">
                                    <table className="min-w-[640px] w-full text-left text-sm">
                                        <thead>
                                            <tr className="border-b border-black/5 text-xs font-medium text-neutral-400">
                                                {s.colunas.map((c) => <th key={c} className="px-4 py-2 font-medium sm:px-5">{c}</th>)}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {s.linhas.map((row, i) => (
                                                <tr key={i} className="border-b border-black/5 last:border-0">
                                                    {row.map((cell, j) => (
                                                        <td key={j} className={`px-4 py-3 text-neutral-800 sm:px-5 ${j > 0 ? 'tabular-nums' : ''}`}>{cell}</td>
                                                    ))}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                </>
                            )}
                        </section>
                    ))}
                </div>
            )}

        </div>
    );
}

function montarSecoes(tipo: ReportId, ctx: {
    ag: Ag[]; marcadas: Ag[]; caixa: Caixa; caixaToda: Caixa; contas: ContaAReceber[]; aPagar: LancamentoDinheiro[];
    pacientes: Pac[]; planos: Plano[]; visitas: Visita[]; ultimas: Visita[];
    cards: CardLab[]; colunas: Coluna[]; comissoes: Comissao[]; horarios: Horario[]; orcamentos: OrcRel[];
    metasVendas: MetaVendas[]; clinicaIds: number[]; profNome: Map<string, string>; de: string; ate: string; ateDinheiro: string; inicio: Date; fim: Date;
    aplicaProf: string; kpis: Kpi[]; ocAtual: { ocupado: number; cap: number; taxa: number; estimada: boolean };
}): Secao[] {
    const { ag, caixa, profNome } = ctx;
    const nomeProf = (id?: number | null) => (id ? profNome.get(String(id)) || 'Profissional' : 'Sem profissional');
    const nomePac = (a: Ag) => nomeDoPaciente(nomeJoin(a.pacientes), a.paciente_id);

    if (tipo === 'painel') {
        return [{
            titulo: 'Indicadores',
            colunas: ['Indicador', 'Valor', 'Detalhe', 'Comparação'],
            linhas: ctx.kpis.map((k) => [k.titulo, k.valor, k.detalhe, k.antes]),
        }];
    }

    if (tipo === 'comparecimento') {
        const grupos = [
            ['Presentes', ag.filter((a) => presente(a.status)).length],
            ['Faltas', ag.filter((a) => a.status === 'faltou' || a.status === 'falta').length],
            ['Cancelados', ag.filter((a) => a.status === 'cancelado').length],
            ['Ainda previstos', ag.filter((a) => !presente(a.status) && a.status !== 'faltou' && a.status !== 'falta' && a.status !== 'cancelado').length],
        ];
        const lista = [...ag].sort((a, b) => new Date(a.data_hora).getTime() - new Date(b.data_hora).getTime()).slice(0, 120);
        return [
            { titulo: 'Resumo', colunas: ['Situação', 'Quantidade'], linhas: grupos.map(([n, q]) => [String(n), String(q)]) },
            {
                titulo: 'Lista nominal',
                nota: lista.length < ag.length ? `Mostrando ${lista.length} de ${ag.length}.` : undefined,
                colunas: ['Data', 'Paciente', 'Procedimento', 'Profissional', 'Situação'],
                principal: 1,
                linhas: lista.map((a) => [dataBR(a.data_hora), nomePac(a), a.procedimento || '—', nomeProf(a.profissional_id), rotuloStatus(a.status)]),
            },
        ];
    }

    if (tipo === 'ocupacao' || tipo === 'carga') {
        const ids = [...new Set([
            ...ag.map((a) => a.profissional_id).filter(Boolean).map(String),
            ...ctx.horarios.map((h) => String(h.profissional_id)),
        ])].filter((id) => ctx.aplicaProf === 'todos' || id === ctx.aplicaProf);
        const minutos = (lista: Ag[]) => lista.reduce((s, a) => s + duracaoValida(a.duracao_minutos), 0);
        const naoCanceladas = ag.filter((a) => a.status !== 'cancelado');
        const dias = diasDoPeriodo(ctx.de, ctx.ate);
        const linhas = ids.map((id) => {
            const cap = capacidadeMin(ctx.horarios, [id], dias);
            const doProfissional = naoCanceladas.filter((a) => String(a.profissional_id) === id);
            const ocupado = minutos(doProfissional);
            const taxa = cap > 0 ? Math.min(100, (ocupado / cap) * 100) : 0;
            return [nomeProf(Number(id)), String(doProfissional.length), num(ocupado / 60), num(Math.max(0, cap - ocupado) / 60), pct(taxa)];
        });
        const porDiaMapa = new Map<string, Ag[]>();
        naoCanceladas.forEach((a) => {
            const dia = diaDe(a.data_hora);
            porDiaMapa.set(dia, [...(porDiaMapa.get(dia) || []), a]);
        });
        // Período curto mostra todos os dias; no longo, os dias sem consulta só encheriam a lista.
        const diasNaLista = dias.length <= 62 ? dias : dias.filter((dia) => porDiaMapa.has(dia));
        const porDia = diasNaLista.map((dia) => {
            const doDia = porDiaMapa.get(dia) || [];
            return [formatarDia(dia), String(doDia.length), num(minutos(doDia) / 60)];
        });
        return [
            {
                titulo: tipo === 'carga' ? 'Carga por profissional' : 'Ocupação por profissional',
                nota: ctx.ocAtual.estimada ? 'Nenhum horário de atendimento cadastrado. A capacidade assume 10 horas em dias úteis.' : 'Horas livres são a capacidade do horário cadastrado menos as consultas não canceladas.',
                colunas: ['Profissional', 'Consultas', 'Horas marcadas', 'Horas livres', 'Taxa'],
                linhas,
            },
            { titulo: 'Por dia', nota: dias.length > 62 ? 'Só os dias com consulta.' : undefined, colunas: ['Dia', 'Consultas', 'Horas'], linhas: porDia },
        ];
    }

    if (tipo === 'producao') {
        const mapa = new Map<string, { vis: number; faltas: number; recebido: number }>();
        const linhaDe = (id?: number | null) => {
            const chave = String(id || 0);
            const row = mapa.get(chave) || { vis: 0, faltas: 0, recebido: 0 };
            mapa.set(chave, row);
            return row;
        };
        ag.forEach((a) => {
            if (presente(a.status)) linhaDe(a.profissional_id).vis += 1;
            if (a.status === 'faltou' || a.status === 'falta') linhaDe(a.profissional_id).faltas += 1;
        });
        caixa.linhas.forEach((l) => {
            if (l.tipo !== 'entrada' || l.tabela === 'despesas') return;
            const row = linhaDe(l.profissionalId);
            row.recebido = centavos(row.recebido + l.liquido);
        });
        return [{
            titulo: 'Produção',
            nota: 'Recebido é o que entrou no caixa no período, já sem a taxa do cartão, pelo profissional da consulta, do débito ou do orçamento.',
            colunas: ['Profissional', 'Consultas', 'Faltas', 'Recebido', 'Ticket'],
            destaque: 3,
            linhas: [...mapa.entries()].sort((a, b) => b[1].recebido - a[1].recebido).map(([id, r]) => [nomeProf(Number(id) || null), String(r.vis), String(r.faltas), brl(r.recebido), brl(r.vis ? r.recebido / r.vis : 0)]),
        }];
    }

    if (tipo === 'procedimentos') {
        const mapa = new Map<string, { qtd: number; valor: number }>();
        ag.filter((a) => presente(a.status)).forEach((a) => {
            const k = a.procedimento || 'Não especificado';
            const row = mapa.get(k) || { qtd: 0, valor: 0 };
            row.qtd += 1;
            row.valor = centavos(row.valor + valorDaConsulta(a));
            mapa.set(k, row);
        });
        const total = [...mapa.values()].reduce((s, r) => s + r.valor, 0) || 1;
        const linhas = [...mapa.entries()].sort((a, b) => b[1].valor - a[1].valor || b[1].qtd - a[1].qtd).map(([nome, r]) => [
            nome, String(r.qtd), brl(r.valor), brl(r.qtd ? r.valor / r.qtd : 0), pct((r.valor / total) * 100),
        ]);
        return [{
            titulo: 'Ranking',
            nota: 'Valor cobrado em cada consulta atendida. O que é cobrado por orçamento fica com zero aqui e aparece em Faturamento.',
            colunas: ['Procedimento', 'Qtd', 'Valor', 'Ticket', 'Participação'], destaque: 2, linhas,
        }];
    }

    if (tipo === 'novos') {
        const naAgenda = new Set(ag.map((a) => String(a.paciente_id)));
        const novos = ctx.pacientes.filter((p) => noIntervalo(p.created_at, ctx.inicio, ctx.fim) && (ctx.aplicaProf === 'todos' || naAgenda.has(String(p.id))));
        const jaEram = new Set(ctx.pacientes.filter((p) => p.created_at && new Date(p.created_at) < ctx.inicio).map((p) => String(p.id)));
        const retornos = ag.filter((a) => presente(a.status) && jaEram.has(String(a.paciente_id)));
        const porPac = new Map<string, number[]>();
        ctx.visitas.forEach((v) => {
            if (!v.paciente_id) return;
            const arr = porPac.get(v.paciente_id) || [];
            arr.push(new Date(v.data_hora).getTime());
            porPac.set(v.paciente_id, arr);
        });
        // A primeira vez de cada um no período (`ag` vem por data): havia outra nos 90 dias antes dela?
        const primeiraVez = new Map<string, number>();
        ag.forEach((a) => {
            if (presente(a.status) && a.paciente_id && !primeiraVez.has(String(a.paciente_id))) primeiraVez.set(String(a.paciente_id), new Date(a.data_hora).getTime());
        });
        const voltaram = [...primeiraVez].filter(([id, t]) => (porPac.get(id) || []).some((x) => x < t && t - x <= 90 * 86400000)).length;
        const taxa = primeiraVez.size ? (voltaram / primeiraVez.size) * 100 : 0;
        return [
            { titulo: 'Resumo', nota: 'Retorno em 90 dias: o paciente já tinha outra consulta atendida nos 90 dias anteriores.', colunas: ['Medida', 'Valor'], linhas: [
                ['Novos cadastros', String(novos.length)],
                ['Consultas de quem já era paciente', String(retornos.length)],
                ['Taxa de retorno em 90 dias', pct(taxa)],
            ] },
            { titulo: 'Novos', nota: novos.length > 80 ? `Mostrando 80 de ${novos.length}.` : undefined, colunas: ['Paciente', 'Cadastro'], linhas: novos.slice(0, 80).map((p) => [p.nome, dataBR(p.created_at)]) },
        ];
    }

    if (tipo === 'resultado') {
        const r = abrirResultado(caixa);
        const comDesconto = ag.filter((a) => presente(a.status) && numero(a.desconto) > 0);
        const menos = (n: number) => brl(n ? -n : 0);
        return [
            {
                titulo: 'Resultado',
                nota: 'A mesma conta do Financeiro: vale o dia em que o dinheiro entrou ou saiu. Conta em aberto não entra.',
                colunas: ['Conta', 'Valor'],
                linhas: [
                    ['Consultas recebidas', brl(r.consultas)],
                    ['Débitos e orçamentos recebidos', brl(r.debitos)],
                    ['Receitas lançadas à mão', brl(r.manuais)],
                    ['Taxas de cartão', menos(r.taxas)],
                    ['Entrou no caixa', brl(r.entradas)],
                    ['Despesas pagas', menos(r.despesas)],
                    ['Resultado', brl(r.resultado)],
                ],
            },
            { titulo: 'Despesas por grupo', colunas: ['Grupo', 'Valor'], linhas: r.despesasPorCategoria.map(([g, v]) => [g, brl(v)]) },
            {
                titulo: 'Descontos',
                nota: 'Dados nas consultas atendidas no período. Já estão fora dos valores acima.',
                colunas: ['Consultas com desconto', 'Total dos descontos'],
                linhas: comDesconto.length ? [[String(comDesconto.length), brl(comDesconto.reduce((s, a) => s + numero(a.desconto), 0))]] : [],
            },
        ];
    }

    if (tipo === 'fluxo') {
        const curto = diasEntre(ctx.de, ctx.ateDinheiro) <= 45;
        const mapa = new Map<string, { entrou: number; saiu: number }>();
        caixa.linhas.forEach((l) => {
            const k = curto ? l.dia : l.dia.slice(0, 7);
            const row = mapa.get(k) || { entrou: 0, saiu: 0 };
            if (l.tipo === 'entrada') row.entrou = centavos(row.entrou + l.liquido);
            else row.saiu = centavos(row.saiu + l.liquido);
            mapa.set(k, row);
        });
        const noPeriodo = (dia: string) => dia >= ctx.de && dia <= ctx.ateDinheiro;
        const receber = ctx.contas.filter((c) => noPeriodo(c.vencimento));
        const pagar = ctx.aPagar.filter((l) => noPeriodo(diaDe(l.data)));
        return [
            {
                titulo: curto ? 'Por dia' : 'Por mês',
                nota: 'O dia em que o dinheiro entrou ou saiu.',
                colunas: ['Quando', 'Entrou', 'Saiu', 'Resultado'],
                linhas: [...mapa.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, r]) => [curto ? formatarDia(k) : rotuloDoMes(k), brl(r.entrou), brl(r.saiu), brl(centavos(r.entrou - r.saiu))]),
            },
            {
                titulo: 'Ainda em aberto',
                nota: `Contas que vencem até ${formatarDia(ctx.ateDinheiro)} e não foram pagas, e consultas marcadas que ainda não foram concluídas.`,
                colunas: ['Conta', 'Quantidade', 'Valor'],
                linhas: [
                    ['A receber', String(receber.length), brl(receber.reduce((s, c) => s + c.valor, 0))],
                    ['Consultas marcadas', String(ctx.marcadas.length), brl(ctx.marcadas.reduce((s, a) => s + valorDaConsulta(a), 0))],
                    ['A pagar', String(pagar.length), brl(pagar.reduce((s, l) => s + numero(l.valor), 0))],
                ],
            },
        ];
    }

    if (tipo === 'inadimplencia') {
        const r = resumoAReceber(ctx.contas, hojeNoFuso());
        return [
            {
                titulo: 'Por idade',
                nota: 'Tudo o que está em aberto hoje, de qualquer data: consulta sem receber, débito, orçamento aprovado e receita lançada em aberto. Conta sem vencimento vale desde o dia em que nasceu.',
                colunas: ['Faixa', 'Contas', 'Valor'],
                linhas: [...r.faixas.map((f) => [f.nome, String(f.quantidade), brl(f.valor)]), ['Total a receber', String(ctx.contas.length), brl(r.total)]],
            },
            {
                titulo: 'Por paciente',
                nota: r.pacientes.length > 80 ? `Mostrando 80 de ${r.pacientes.length}. A lista inteira está em Financeiro > A receber.` : undefined,
                colunas: ['Paciente', 'Contas', 'Mais antiga', 'Vencido', 'Total'],
                linhas: r.pacientes.slice(0, 80).map((p) => [p.pacienteId ? nomeDoPaciente(p.paciente, p.pacienteId) : 'Outras receitas em aberto', String(p.contas.length), formatarDia(p.maisAntiga), brl(p.vencido), brl(p.total)]),
            },
        ];
    }

    if (tipo === 'pagamentos') {
        const formas = porForma(caixa.linhas);
        const total = formas.reduce((s, f) => s + f.liquido, 0) || 1;
        return [{
            titulo: 'Mix',
            nota: 'Recebimento dividido conta cada parte na forma dela. "Não informada" é o que foi recebido sem dizer a forma.',
            colunas: ['Forma', 'Qtd', 'Bruto', 'Taxa', 'Líquido', 'Participação'],
            destaque: 4,
            linhas: formas.map((f) => [f.nome, String(f.quantidade), brl(f.bruto), brl(centavos(f.bruto - f.liquido)), brl(f.liquido), pct((f.liquido / total) * 100)]),
        }];
    }

    if (tipo === 'convenio') {
        const planos = new Map(ctx.planos.map((p) => [String(p.id), p]));
        const planoDoPaciente = new Map(ctx.pacientes.map((p) => [String(p.id), planos.get(String(p.plano_id))]));
        const mapa = new Map<string, { qtd: number; valor: number }>();
        const linhaDe = (pacienteId?: string | null) => {
            const plano = planoDoPaciente.get(String(pacienteId));
            const k = !plano ? 'Sem plano' : plano.tipo === 'convenio' ? `Convênio · ${plano.nome}` : `Particular · ${plano.nome}`;
            const row = mapa.get(k) || { qtd: 0, valor: 0 };
            mapa.set(k, row);
            return row;
        };
        ag.filter((a) => presente(a.status)).forEach((a) => { linhaDe(a.paciente_id).qtd += 1; });
        caixa.linhas.filter((l) => l.tipo === 'entrada' && l.tabela !== 'despesas').forEach((l) => {
            const row = linhaDe(l.pacienteId);
            row.valor = centavos(row.valor + l.liquido);
        });
        return [{ titulo: 'Por plano do paciente', colunas: ['Origem', 'Consultas', 'Recebido'], linhas: [...mapa.entries()].sort((a, b) => b[1].valor - a[1].valor).map(([n, r]) => [n, String(r.qtd), brl(r.valor)]) }];
    }

    if (tipo === 'inativos') {
        const ultima = new Map(ctx.ultimas.map((v) => [String(v.paciente_id), new Date(v.data_hora).getTime()]));
        const agora = Date.now();
        const linhasPac = ctx.pacientes.map((p) => {
            const t = ultima.get(String(p.id));
            const dias = t ? Math.floor((agora - t) / 86400000) : null;
            return { nome: p.nome, dias, quando: t ? dataBR(new Date(t).toISOString()) : 'Nunca' };
        });
        const faixa = (min: number, max?: number) => linhasPac.filter((p) => p.dias != null && p.dias >= min && (max == null || p.dias <= max)).length;
        // Quem já veio primeiro, do mais sumido para o menos; quem nunca veio, no fim.
        const sumidos = linhasPac.filter((p) => p.dias == null || p.dias >= 90).sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1));
        return [
            { titulo: 'Há quanto tempo não voltam', colunas: ['Faixa', 'Pacientes'], linhas: [
                ['30 a 89 dias', String(faixa(30, 89))],
                ['90 a 179 dias', String(faixa(90, 179))],
                ['180 a 364 dias', String(faixa(180, 364))],
                ['365 dias ou mais', String(faixa(365))],
                ['Nunca consultaram', String(linhasPac.filter((p) => p.dias == null).length)],
            ] },
            {
                titulo: '90 dias ou mais',
                nota: sumidos.length > 80 ? `Mostrando 80 de ${sumidos.length}. A lista inteira está em Pacientes, no filtro "Sem consulta há".` : undefined,
                colunas: ['Paciente', 'Última consulta', 'Dias'],
                linhas: sumidos.slice(0, 80).map((p) => [p.nome, p.quando, p.dias == null ? '—' : String(p.dias)]),
            },
        ];
    }

    if (tipo === 'planos') {
        const mapa = new Map<string, number>();
        ctx.pacientes.forEach((p) => {
            const plano = ctx.planos.find((x) => String(x.id) === String(p.plano_id));
            const k = plano?.nome || 'Sem plano';
            mapa.set(k, (mapa.get(k) || 0) + 1);
        });
        return [{ titulo: 'Carteira', colunas: ['Plano', 'Pacientes'], linhas: [...mapa.entries()].sort((a, b) => b[1] - a[1]).map(([n, q]) => [n, String(q)]) }];
    }

    if (tipo === 'proteses') {
        const tituloCol = (id?: number | null) => ctx.colunas.find((c) => c.id === id)?.titulo || 'Sem etapa';
        const mapa = new Map<string, { qtd: number; valor: number; atraso: number }>();
        const hoje = hojeNoFuso();
        const atrasada = (c: CardLab) => Boolean(c.data_entrega) && String(c.data_entrega).slice(0, 10) < hoje && !/final|entreg/i.test(tituloCol(c.coluna_id));
        ctx.cards.forEach((c) => {
            const etapa = tituloCol(c.coluna_id);
            const row = mapa.get(etapa) || { qtd: 0, valor: 0, atraso: 0 };
            row.qtd += 1;
            row.valor = centavos(row.valor + numero(c.valor));
            if (atrasada(c)) row.atraso += 1;
            mapa.set(etapa, row);
        });
        const atrasados = ctx.cards.filter(atrasada).sort((a, b) => String(a.data_entrega).localeCompare(String(b.data_entrega)));
        return [
            { titulo: 'Por etapa', nota: 'O custo da prótese não fica neste cartão. Aqui entra o valor cobrado e o atraso da entrega.', colunas: ['Etapa', 'Peças', 'Atrasadas', 'Valor cobrado'], linhas: [...mapa.entries()].map(([n, r]) => [n, String(r.qtd), String(r.atraso), brl(r.valor)]) },
            { titulo: 'Atrasadas', nota: atrasados.length > 60 ? `Mostrando 60 de ${atrasados.length}.` : undefined, colunas: ['Paciente', 'Peça', 'Entrega', 'Valor'], linhas: atrasados.slice(0, 60).map((c) => [c.paciente_nome || '—', c.tipo_protese || c.descricao || '—', dataBR(c.data_entrega), brl(Number(c.valor) || 0)]) },
        ];
    }

    if (tipo === 'funil') {
        const hojeIso = hojeNoFuso();
        const doPeriodo = ctx.orcamentos.filter((o) => {
            const t = new Date(o.created_at).getTime();
            return t >= ctx.inicio.getTime() && t <= ctx.fim.getTime();
        });
        const valorDe = (o: OrcRel) => Number(o.valor_total) || 0;
        const situacao = (o: OrcRel) => statusEfetivo({ status: o.status, validade: o.validade ?? null }, hojeIso);
        const ordem: StatusOrcamento[] = ['rascunho', 'enviado', 'em_aberto', 'aprovado', 'recusado', 'expirado'];
        const porStatus = ordem.map((s) => {
            const lista = doPeriodo.filter((o) => situacao(o) === s);
            return [ROTULO_STATUS_ORCAMENTO[s], String(lista.length), brl(lista.reduce((t, o) => t + valorDe(o), 0))];
        });
        const conversao = (lista: OrcRel[]) => {
            const aprov = lista.filter((o) => situacao(o) === 'aprovado').length;
            const decid = lista.filter((o) => ['aprovado', 'recusado', 'expirado'].includes(situacao(o))).length;
            return decid > 0 ? pct((aprov / decid) * 100) : '—';
        };
        const porPessoa = (chave: 'profissional_id' | 'comercial_id') => {
            const mapa = new Map<string, OrcRel[]>();
            doPeriodo.forEach((o) => {
                const id = String(o[chave] ?? 0);
                mapa.set(id, [...(mapa.get(id) || []), o]);
            });
            return [...mapa.entries()]
                .map(([id, lista]) => {
                    const aprovados = lista.filter((o) => situacao(o) === 'aprovado');
                    const nome = Number(id) ? nomeProf(Number(id)) : chave === 'comercial_id' ? 'Sem comercial' : 'Sem profissional';
                    return { nome, valor: aprovados.reduce((t, o) => t + valorDe(o), 0), linha: [nome, String(lista.length), String(aprovados.length), brl(aprovados.reduce((t, o) => t + valorDe(o), 0)), conversao(lista)] };
                })
                .sort((a, b) => b.valor - a.valor)
                .map((r) => r.linha);
        };
        const motivos = new Map<string, number>();
        doPeriodo.filter((o) => situacao(o) === 'recusado').forEach((o) => {
            const m = (o.motivo_recusa || 'Sem motivo informado').trim();
            motivos.set(m, (motivos.get(m) || 0) + 1);
        });
        return [
            { titulo: 'Resumo', nota: `Orçamentos criados no período. Conversão: aprovados ÷ (aprovados + recusados + vencidos) = ${conversao(doPeriodo)}.`, colunas: ['Situação', 'Orçamentos', 'Valor'], linhas: porStatus },
            { titulo: 'Por profissional', colunas: ['Profissional', 'Criados', 'Aprovados', 'Valor aprovado', 'Conversão'], destaque: 3, linhas: porPessoa('profissional_id') },
            { titulo: 'Por comercial', colunas: ['Comercial', 'Criados', 'Aprovados', 'Valor aprovado', 'Conversão'], destaque: 3, linhas: porPessoa('comercial_id') },
            { titulo: 'Motivos de recusa', colunas: ['Motivo', 'Vezes'], linhas: [...motivos.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([m, n]) => [m, String(n)]) },
        ];
    }

    if (tipo === 'metas') {
        const meses: string[] = [];
        let mes = ctx.de.slice(0, 7);
        const ultimo = ctx.ate.slice(0, 7);
        while (mes <= ultimo) { meses.push(mes); mes = proximoMes(mes); }
        const orcs = ctx.orcamentos.map((o) => ({ clinica_id: o.clinica_id, valor_total: o.valor_total ?? 0, profissional_id: o.profissional_id ?? null, aprovado_em: o.aprovado_em ?? null, status: o.status }));
        const metasDe = (m: string) => ctx.metasVendas.filter((x) => String(x.mes).slice(0, 7) === m)
            .map((x) => ({ ...x, clinica_id: Number(x.clinica_id), profissional_id: x.profissional_id == null ? null : Number(x.profissional_id), valor: numero(x.valor) }));
        // A mesma conta do cartão do Financeiro.
        const resumos = meses.map((m) => resumirMeta({ clinicaIds: ctx.clinicaIds, mes: m, hoje: hojeNoFuso(), metas: metasDe(m), orcamentos: orcs }));
        const soAlgumas = resumos.some((r) => r.soAlgumas !== null);
        const porMes = resumos.map((r) => [
            rotuloDoMes(r.mes), r.metaTotal == null ? '—' : brl(r.metaTotal), brl(r.aprovado),
            r.metaTotal ? pct((r.aprovadoNaMeta / r.metaTotal) * 100) : '—',
            brl(recortarCaixa(ctx.caixaToda, `${r.mes}-01`, fimDoMes(r.mes)).entradas),
        ]);
        const metaDoMes = (r: (typeof resumos)[number], prof: number) => r.metasPorProfissional.get(prof) || 0;
        const iniPeriodo = inicioDoMes(meses[0]);
        const fimPeriodo = inicioDoMes(proximoMes(meses[meses.length - 1]));
        const aprovadoProf = calcularAprovado(orcs, iniPeriodo, fimPeriodo).porProfissional;
        const idsProf = new Set<number>([...aprovadoProf.keys(), ...ctx.metasVendas.filter((x) => x.profissional_id != null).map((x) => Number(x.profissional_id))]);
        const porProf = Array.from(idsProf).map((id) => {
            const meta = resumos.reduce((s, r) => s + metaDoMes(r, id), 0);
            const aprovado = aprovadoProf.get(id) || 0;
            return { aprovado, linha: [nomeProf(id), meta ? brl(meta) : '—', brl(aprovado), meta ? pct((aprovado / meta) * 100) : '—'] };
        }).sort((a, b) => b.aprovado - a.aprovado).map((r) => r.linha);
        return [
            { titulo: 'Por mês', nota: `Aprovado: valor final dos orçamentos aprovados no mês. Entrou no caixa: consultas pagas, débitos recebidos e entradas manuais, pela data em que o dinheiro entrou.${soAlgumas ? ' Clínica sem meta entra no aprovado, mas não no atingido.' : ''}`, colunas: ['Mês', 'Meta', 'Aprovado', 'Atingido', 'Entrou no caixa'], destaque: 2, linhas: porMes },
            { titulo: 'Por profissional', colunas: ['Profissional', 'Meta', 'Aprovado', 'Atingido'], destaque: 2, linhas: porProf },
        ];
    }

    if (tipo === 'comissoes') {
        const mapa = new Map<number, { nome: string; agora: number; antes: number; pago: number }>();
        ctx.comissoes.forEach((c) => {
            const row = mapa.get(c.profissionalId) || { nome: c.profissional, agora: 0, antes: 0, pago: 0 };
            if (c.status === 'pago') row.pago = centavos(row.pago + c.valor);
            else if (c.competencia >= ctx.de) row.agora = centavos(row.agora + c.valor);
            else row.antes = centavos(row.antes + c.valor);
            mapa.set(c.profissionalId, row);
        });
        return [{
            titulo: 'Por profissional',
            nota: 'A pagar conta pelo dia do recebimento, da conclusão ou da aprovação; pago, pelo dia do pagamento. Para ver cada lançamento e marcar como pago, use Financeiro > Comissões.',
            colunas: ['Profissional', 'A pagar no período', 'A pagar de antes', 'Pago no período'],
            destaque: 1,
            linhas: [...mapa.values()].sort((a, b) => b.agora - a.agora).map((r) => [r.nome, brl(r.agora), brl(r.antes), brl(r.pago)]),
        }];
    }

    return [];
}

function rotuloStatus(s?: string | null) {
    if (s === 'concluido') return 'Presente';
    if (s === 'fiado') return 'Presente · fiado';
    if (s === 'faltou' || s === 'falta') return 'Falta';
    if (s === 'cancelado') return 'Cancelado';
    return 'Previsto';
}
