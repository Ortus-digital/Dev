'use client';

/**
 * Financeiro: o caixa do período, o que está a receber e as comissões. Nenhuma conta é feita aqui: o
 * caixa vem de lib/caixa.ts, o que falta receber de lib/aReceber.ts e as comissões, do banco.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle, ArrowDownCircle, ArrowUpCircle, Ban, CheckCircle, Clock as ClockIcon, Download, Filter, Plus, Search, Trash2,
} from 'lucide-react';
import { getClinicLabel, useClinica } from '@/app/context/ClinicaContext';
import AReceber from '@/components/financeiro/AReceber';
import Comissoes from '@/components/financeiro/Comissoes';
import ModalLancamento, { type LancamentoInicial } from '@/components/financeiro/ModalLancamento';
import ModalMotivo from '@/components/financeiro/ModalMotivo';
import ModalPagar from '@/components/financeiro/ModalPagar';
import { useLeitura } from '@/components/financeiro/useLeitura';
import CartaoMeta from '@/components/metas/CartaoMeta';
import Aviso from '@/components/ui/Aviso';
import CampoData from '@/components/ui/CampoData';
import CustomSelect from '@/components/ui/CustomSelect';
import MenuPontos from '@/components/ui/MenuPontos';
import SegmentedControl from '@/components/ui/SegmentedControl';
import { useCustomAlert } from '@/components/ui/CustomAlert';
import { listarAReceber, resumoAReceber } from '@/lib/aReceber';
import { carregarCaixa, listarAPagar, listarCancelados, type DebitoCancelado } from '@/lib/caixa';
import { estornarRecebimento } from '@/lib/debitosPaciente';
import { centavos, diaDe, lerDinheiro, nomeDoPaciente, nomeEmbutido, numero, origemDoLancamento, type LancamentoDinheiro, type LinhaCaixa, type OrigemDoCaixa } from '@/lib/dinheiro';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { hojeNoFuso } from '@/lib/fuso';
import { cancelarLancamento, excluirLancamento, lerLancamento, restaurarLancamento } from '@/lib/lancamentos';
import { formatarDia, formatarDinheiro } from '@/lib/orcamentos';
import { palavrasDaBusca, semAcento } from '@/lib/textoBusca';

const cardShell = 'rounded-xl border border-neutral-200 bg-white';
const campo = 'box-border h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none focus:border-neutral-900';
const rotulo = 'mb-1.5 block text-xs font-medium text-neutral-500';

const ORIGEM_LABEL: Record<OrigemDoCaixa, string> = {
  consulta: 'Consulta', debito: 'Débito do paciente', orcamento: 'Orçamento aprovado', manual: 'Manual', protese: 'Prótese', comissao: 'Comissão', taxa: 'Taxa',
};

type Vista = 'caixa' | 'receber' | 'comissoes';
type Aba = 'extrato' | 'a_pagar' | 'cancelados';

/** Quantas linhas a lista mostra de cada vez: um mês cheio passa de mil. */
const POR_VEZ = 200;
const SEM_FILTRO = { categoria: '', origem: '', forma: '', profissional: '', paciente: '', taxa: '', minimo: '', maximo: '' };

/** Uma linha das listas do caixa: o que já entrou ou saiu, o que vai sair e o que foi cancelado. */
type Movimento = {
  id: string;
  refId: number;
  tabela: LinhaCaixa['tabela'];
  clinicaId: number;
  origem: OrigemDoCaixa;
  tipo: 'entrada' | 'saida';
  dia: string;
  descricao: string;
  pacienteId: string | null;
  paciente: string;
  profissional: string;
  categoria: string;
  valor: number;
  bruto: number;
  forma: string;
  motivo: string | null;
  /** Quem cancelou. */
  por: string | null;
};

const doCaixa = (l: LinhaCaixa): Movimento => ({ ...l, valor: l.liquido, motivo: null, por: null });

const doLancamento = (l: LancamentoDinheiro): Movimento => ({
  id: `man_${l.id}`, refId: Number(l.id), tabela: 'despesas', clinicaId: Number(l.clinica_id), origem: origemDoLancamento(l),
  tipo: l.tipo === 'entrada' ? 'entrada' : 'saida', dia: diaDe(l.data), descricao: l.descricao || '',
  pacienteId: l.paciente_id ?? null, paciente: nomeEmbutido(l.pacientes), profissional: '', categoria: l.categoria || 'Geral',
  valor: centavos(numero(l.valor)), bruto: centavos(numero(l.valor)), forma: l.forma_pagamento || 'Não informada', motivo: l.motivo_cancelamento ?? null, por: null,
});

const doDebitoCancelado = (d: DebitoCancelado): Movimento => ({
  id: `deb_${d.id}`, refId: Number(d.id), tabela: 'paciente_debitos', clinicaId: Number(d.clinica_id), origem: d.orcamento_id ? 'orcamento' : 'debito',
  tipo: 'entrada', dia: diaDe(d.cancelado_em), descricao: `${nomeDoPaciente(nomeEmbutido(d.pacientes), d.paciente_id)} - ${d.descricao || 'Débito'}`,
  pacienteId: d.paciente_id ?? null, paciente: nomeEmbutido(d.pacientes), profissional: nomeEmbutido(d.profissionais), categoria: 'Cobrança cancelada',
  valor: centavos(numero(d.valor)), bruto: centavos(numero(d.valor)), forma: 'Não informada', motivo: d.cancelado_motivo, por: d.cancelado_por_nome,
});

/** Primeiro e último dia do mês AAAA-MM. */
function limitesDoMes(mes: string): [string, string] {
  const [ano, m] = mes.split('-').map(Number);
  return [`${mes}-01`, `${mes}-${String(new Date(ano, m, 0).getDate()).padStart(2, '0')}`];
}

export default function Financeiro() {
  const { activeClinicId, activeClinic, clinics, loading: clinicLoading } = useClinica();
  const { showAlert, showConfirm } = useCustomAlert();
  const hoje = hojeNoFuso();

  const [vista, setVista] = useState<Vista>('caixa');
  const [modoData, setModoData] = useState<'mes' | 'periodo'>('mes');
  const [mesSelecionado, setMesSelecionado] = useState(() => hojeNoFuso().slice(0, 7));
  const [dataInicio, setDataInicio] = useState(() => limitesDoMes(hojeNoFuso().slice(0, 7))[0]);
  const [dataFim, setDataFim] = useState(() => limitesDoMes(hojeNoFuso().slice(0, 7))[1]);
  const [aba, setAba] = useState<Aba>('extrato');
  const [tipoFiltro, setTipoFiltro] = useState<'todos' | 'entrada' | 'saida'>('todos');
  const [busca, setBusca] = useState('');
  const [showFiltros, setShowFiltros] = useState(false);
  const [filtros, setFiltros] = useState(SEM_FILTRO);
  const [mostrando, setMostrando] = useState({ lista: '', linhas: POR_VEZ });

  const [lancar, setLancar] = useState<{ clinicaId: number; lancamento?: LancamentoDinheiro; inicial?: LancamentoInicial } | null>(null);
  const [pagar, setPagar] = useState<Movimento | null>(null);
  const [cancelar, setCancelar] = useState<{ id: number; situacao: 'concluido' | 'andamento'; assunto: string } | null>(null);
  const [estornar, setEstornar] = useState<Movimento | null>(null);

  const [aviso, setAviso] = useState<{ texto: string } | null>(null);
  const avisar = (texto: string) => setAviso({ texto });
  useEffect(() => {
    if (!aviso) return;
    // Mensagem comprida traz valor e comissão: precisa de mais tempo para ler.
    const timer = window.setTimeout(() => setAviso(null), aviso.texto.length > 40 ? 5000 : 2600);
    return () => window.clearTimeout(timer);
  }, [aviso]);

  const clinicaFixa = activeClinicId && activeClinicId !== 'all' ? Number(activeClinicId) : null;
  const clinicaIds = useMemo(
    () => (clinicaFixa ? [clinicaFixa] : clinics.map((c) => Number(c.id)).filter((id) => Number.isFinite(id) && id > 0)),
    [clinicaFixa, clinics],
  );
  const [inicio, fim] = modoData === 'mes' ? limitesDoMes(mesSelecionado) : [dataInicio, dataFim];
  // Data apagada ou fim antes do começo: a tela pede as datas, em vez de somar zero.
  const periodoValido = Boolean(inicio && fim) && inicio <= fim;
  const pronto = !clinicLoading && Boolean(activeClinicId);
  const clinicas = `c:${clinicaIds.join(',')}`;

  const doPeriodo = useLeitura(pronto && periodoValido ? `${clinicas}|${inicio}|${fim}` : '', async () => {
    const [caixa, aPagar, cancelados] = await Promise.all([
      carregarCaixa({ clinicaIds, inicio, fim }),
      listarAPagar({ clinicaIds, ate: fim }),
      listarCancelados({ clinicaIds, inicio, fim }),
    ]);
    return { caixa, aPagar, cancelados };
  }, 'Não foi possível carregar o caixa. Confira a internet e tente de novo.');
  // O que se tem a receber não depende do mês: trocar o período não lê de novo.
  const contas = useLeitura(pronto ? clinicas : '', () => listarAReceber({ clinicaIds, comManuais: true }), 'Não foi possível carregar as contas a receber. Confira a internet e tente de novo.');

  const dados = doPeriodo.dados;
  const receber = useMemo(() => resumoAReceber(contas.dados ?? [], hoje), [contas.dados, hoje]);
  const totalAPagar = centavos((dados?.aPagar ?? []).reduce((s, l) => s + numero(l.valor), 0));
  function recarregar() { doPeriodo.recarregar(); contas.recarregar(); }
  function mudou(mensagem: string) { avisar(mensagem); recarregar(); }
  const nomeDaClinica = (id: number) => (clinicaFixa ? '' : clinics.find((c) => Number(c.id) === id)?.nome ?? '');

  const listas = useMemo<Record<Aba, Movimento[]>>(() => ({
    extrato: (dados?.caixa.linhas ?? []).map(doCaixa),
    a_pagar: (dados?.aPagar ?? []).map(doLancamento),
    cancelados: dados ? [...dados.cancelados.lancamentos.map(doLancamento), ...dados.cancelados.debitos.map(doDebitoCancelado)].sort((a, b) => b.dia.localeCompare(a.dia)) : [],
  }), [dados]);

  const visiveis = useMemo(() => {
    const palavras = palavrasDaBusca(busca).map(semAcento);
    return listas[aba].filter((t) => {
      if (aba !== 'a_pagar' && tipoFiltro !== 'todos' && t.tipo !== tipoFiltro) return false;
      if (filtros.categoria && t.categoria !== filtros.categoria) return false;
      if (filtros.origem && t.origem !== filtros.origem) return false;
      if (filtros.forma && t.forma !== filtros.forma) return false;
      if (filtros.profissional && t.profissional !== filtros.profissional) return false;
      if (filtros.paciente && t.pacienteId !== filtros.paciente) return false;
      if (filtros.taxa && (t.bruto > t.valor) !== (filtros.taxa === 'com')) return false;
      if (filtros.minimo && t.valor < lerDinheiro(filtros.minimo)) return false;
      if (filtros.maximo && t.valor > lerDinheiro(filtros.maximo)) return false;
      return palavras.every((p) => semAcento(`${t.descricao} ${t.paciente} ${t.categoria} ${t.profissional}`).includes(p));
    });
  }, [listas, aba, tipoFiltro, filtros, busca]);
  const lista = `${aba}|${inicio}|${fim}`;
  const linhasNaTela = mostrando.lista === lista ? mostrando.linhas : POR_VEZ;
  const filtrosLigados = Object.values(filtros).filter(Boolean).length;

  const opcoes = useMemo(() => {
    const todos = [...listas.extrato, ...listas.a_pagar, ...listas.cancelados];
    const unicos = (valores: string[]) => [...new Set(valores.filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((v) => ({ value: v, label: v }));
    const pacientes = new Map(todos.filter((t) => t.pacienteId && t.paciente).map((t) => [t.pacienteId as string, t.paciente]));
    return {
      categoria: unicos(todos.map((t) => t.categoria)), forma: unicos(todos.map((t) => t.forma)), profissional: unicos(todos.map((t) => t.profissional)),
      paciente: [...pacientes].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
    };
  }, [listas]);

  function exportarCsv() {
    const cab = ['Data', 'Descrição', 'Paciente', 'Categoria', 'Origem', 'Forma', 'Bruto', 'Taxa', 'Líquido', 'Situação', ...(clinicaFixa ? [] : ['Clínica'])];
    const n = (v: number) => v.toFixed(2).replace('.', ',');
    // Texto que começa com = + - @ a planilha leria como fórmula.
    const texto = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
    const situacao = { extrato: 'Pago', a_pagar: 'A pagar', cancelados: 'Cancelado' }[aba];
    const linhas = visiveis.map((t) => [
      formatarDia(t.dia), texto(t.descricao), texto(t.paciente), texto(t.categoria), ORIGEM_LABEL[t.origem], texto(t.forma), n(t.bruto), n(centavos(t.bruto - t.valor)), n(t.valor),
      aba === 'extrato' && t.tipo === 'entrada' ? 'Recebido' : situacao, ...(clinicaFixa ? [] : [texto(nomeDaClinica(t.clinicaId))]),
    ]);
    const csv = [cab, ...linhas].map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `financeiro-${modoData === 'mes' ? mesSelecionado : `${inicio}-a-${fim}`}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function abrirNovo(inicial?: LancamentoInicial) {
    if (!clinicaFixa) { void showAlert('Selecione uma clínica específica no menu antes de lançar.', { type: 'warning' }); return; }
    setLancar({ clinicaId: clinicaFixa, inicial });
  }

  async function abrirEdicao(id: number) {
    try {
      const lancamento = await lerLancamento(id);
      if (!lancamento) { mudou('Este lançamento não existe mais.'); return; }
      setLancar({ clinicaId: Number(lancamento.clinica_id), lancamento });
    } catch (erro) {
      void showAlert(fraseDeErro(erro, 'Não foi possível abrir o lançamento. Tente de novo.'), { type: 'error' });
    }
  }

  async function restaurar(t: Movimento) {
    if (!(await showConfirm('Restaurar este lançamento?', { title: 'Restaurar', type: 'info', confirmLabel: 'Restaurar' }))) return;
    try {
      const situacao = await restaurarLancamento(t.refId);
      mudou(situacao === 'concluido' ? 'Lançamento restaurado.' : 'Lançamento restaurado em aberto.');
    } catch (erro) {
      void showAlert(fraseDeErro(erro, 'Não foi possível restaurar o lançamento. Tente de novo.'), { type: 'error' });
      recarregar();
    }
  }

  async function excluir(t: Movimento) {
    if (!(await showConfirm('Excluir definitivamente? Esta ação não pode ser desfeita.', { title: 'Excluir', type: 'error', confirmLabel: 'Excluir' }))) return;
    try {
      await excluirLancamento(t.refId);
      mudou('Lançamento excluído.');
    } catch (erro) {
      void showAlert(fraseDeErro(erro, 'Não foi possível excluir o lançamento. Tente de novo.'), { type: 'error' });
      recarregar();
    }
  }

  async function comissaoPaga(pago: { nomes: string; total: number; dia: string }) {
    if (pago.total <= 0) return;
    const lancarAgora = await showConfirm(`Lançar também a despesa de ${formatarDinheiro(pago.total)} no caixa?`, { title: 'Comissão paga', type: 'info', confirmLabel: 'Lançar despesa', cancelLabel: 'Agora não' });
    if (lancarAgora) abrirNovo({ tipo: 'saida', descricao: `Comissão de ${pago.nomes}`, valor: pago.total, categoria: 'Comissões', pagoEm: pago.dia });
  }

  function mudarMes(delta: number) {
    const [ano, mes] = mesSelecionado.split('-').map(Number);
    const data = new Date(ano, mes - 1 + delta, 1);
    setMesSelecionado(`${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}`);
  }
  const rotuloMes = (() => {
    const [ano, mes] = mesSelecionado.split('-').map(Number);
    const nome = new Date(ano, mes - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    return nome.charAt(0).toUpperCase() + nome.slice(1);
  })();

  const pill = (ativo: boolean) =>
    `inline-flex h-10 items-center rounded-md px-3 text-sm font-medium transition-colors ${ativo ? 'bg-neutral-900 text-white' : 'border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'}`;
  const abas = [
    { id: 'extrato', label: 'Extrato', Icon: CheckCircle },
    { id: 'a_pagar', label: 'A pagar', Icon: ClockIcon },
    { id: 'cancelados', label: 'Cancelados', Icon: Trash2 },
  ] as const;

  /** A ação principal fica escrita na linha; o resto vai para o menu. */
  function acoesDe(t: Movimento) {
    if (aba === 'cancelados') {
      return t.tabela === 'despesas'
        ? { principal: { label: 'Restaurar', onClick: () => { void restaurar(t); } }, menu: [{ id: 'excluir', label: 'Excluir', perigo: true, onClick: () => { void excluir(t); } }] }
        : { principal: null, menu: [] };
    }
    if (t.tabela !== 'despesas') return { principal: null, menu: [{ id: 'estornar', label: 'Desfazer recebimento', perigo: true, onClick: () => setEstornar(t) }] };
    return {
      principal: aba === 'a_pagar' ? { label: 'Marcar como paga', onClick: () => setPagar(t) } : null,
      menu: [
        { id: 'editar', label: 'Editar', onClick: () => { void abrirEdicao(t.refId); } },
        { id: 'cancelar', label: 'Cancelar lançamento', perigo: true, onClick: () => setCancelar({ id: t.refId, situacao: aba === 'a_pagar' ? 'andamento' : 'concluido', assunto: `${t.descricao} · ${formatarDinheiro(t.bruto)}` }) },
      ],
    };
  }

  const linha = (t: Movimento) => {
    const cancelado = aba === 'cancelados';
    const aPagar = aba === 'a_pagar';
    const vencida = aPagar && t.dia < hoje;
    const { principal, menu } = acoesDe(t);
    const Icone = cancelado ? Ban : aPagar ? ClockIcon : t.tipo === 'entrada' ? ArrowUpCircle : ArrowDownCircle;
    const cor = cancelado ? 'text-neutral-400' : aPagar ? 'text-amber-700' : t.tipo === 'entrada' ? 'text-emerald-700' : 'text-red-600';
    return (
      <li key={t.id} className={`flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 sm:flex-nowrap sm:px-4 ${cancelado ? 'bg-neutral-50/80' : 'hover:bg-neutral-50'}`}>
        <span className={`hidden h-9 w-9 shrink-0 items-center justify-center rounded-md border border-neutral-200 bg-white sm:flex ${cor}`}><Icone size={16} /></span>
        <div className="min-w-0 flex-1 basis-full sm:basis-auto">
          <p className={`break-words text-sm font-medium sm:truncate ${cancelado ? 'text-neutral-400 line-through' : 'text-neutral-900'}`}>{t.descricao}</p>
          <p className="mt-0.5 break-words text-xs text-neutral-500">
            <span className={vencida ? 'font-medium text-red-600' : ''}>{aPagar ? `${vencida ? 'Venceu' : 'Vence'} em ${formatarDia(t.dia)}` : formatarDia(t.dia)}</span>
            {[' ', t.categoria, ORIGEM_LABEL[t.origem], aPagar ? '' : t.forma, t.profissional, nomeDaClinica(t.clinicaId)].filter(Boolean).join(' · ')}
          </p>
          {t.bruto > t.valor && <p className="mt-0.5 text-xs text-neutral-400">Pago {formatarDinheiro(t.bruto)} · taxa {formatarDinheiro(centavos(t.bruto - t.valor))}</p>}
          {cancelado && (t.motivo || t.por) && <p className="mt-1 break-words text-xs text-red-700">{t.motivo ? `Motivo: ${t.motivo}` : 'Cancelada'}{t.por ? ` · por ${t.por}` : ''}</p>}
        </div>
        <span className={`mr-auto shrink-0 whitespace-nowrap text-base font-semibold tabular-nums sm:mr-0 ${cancelado ? 'text-neutral-400 line-through' : t.tipo === 'entrada' ? 'text-emerald-700' : 'text-red-600'}`}>
          {t.tipo === 'entrada' ? '+' : '-'} {formatarDinheiro(t.valor)}
        </span>
        {principal && (
          <button type="button" onClick={principal.onClick} className="inline-flex h-10 shrink-0 items-center rounded-md border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-800 hover:bg-neutral-50 sm:h-8 sm:px-2.5">{principal.label}</button>
        )}
        {menu.length > 0 && <MenuPontos itens={menu} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 sm:h-8 sm:w-8" />}
      </li>
    );
  };

  const numeroGrande = (titulo: string, leitura: { dados: unknown; erro: string | null }, valor: number, detalhe: string, cor = 'text-neutral-900', aoTocar?: () => void) => {
    const miolo = (
      <>
        <p className="text-xs font-medium text-neutral-500">{titulo}</p>
        {leitura.dados ? <p className={`mt-1 text-xl font-semibold tabular-nums ${cor}`}>{formatarDinheiro(valor)}</p>
          : leitura.erro || !periodoValido ? <p className="mt-1 text-xl font-semibold text-neutral-300">—</p>
            : <div className="mt-2 h-7 w-28 animate-pulse rounded-md bg-neutral-100" />}
        <p className="mt-0.5 text-xs text-neutral-400">{leitura.dados ? detalhe : ''}</p>
      </>
    );
    return aoTocar
      ? <button key={titulo} type="button" onClick={aoTocar} className={`${cardShell} p-3 text-left hover:border-neutral-300 sm:p-4`}>{miolo}</button>
      : <section key={titulo} className={`${cardShell} p-3 sm:p-4`}>{miolo}</section>;
  };

  const seletor = (nome: 'categoria' | 'origem' | 'forma' | 'profissional' | 'paciente' | 'taxa', titulo: string, vazio: string, itens: { value: string; label: string }[], comBusca = false) => (
    <label className="col-span-2 min-w-0 sm:col-span-1">
      <span className={rotulo}>{titulo}</span>
      <CustomSelect value={filtros[nome]} onChange={(v) => setFiltros((f) => ({ ...f, [nome]: v }))} options={[{ value: '', label: vazio }, ...itens]} searchable={comBusca} size="md" />
    </label>
  );

  return (
    <div className="flex w-full flex-col gap-3 px-2.5 py-2.5 font-poppins sm:px-3 sm:py-3 md:px-4 md:py-3.5">
      <Aviso mensagem={aviso?.texto ?? null} />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">
            Financeiro
            <span className="hidden text-neutral-400 md:inline"> · {activeClinic ? getClinicLabel(activeClinic) : 'Todas as clínicas'}</span>
          </h1>
          <p className="mt-1 text-sm text-neutral-500 sm:text-base">Caixa, contas a receber e comissões</p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:justify-end">
          {vista === 'caixa' && (
            <button type="button" onClick={exportarCsv} disabled={!dados} className="inline-flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-md border border-neutral-200 bg-white text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-40 sm:h-10 sm:w-auto sm:px-4" title="Baixar a lista filtrada em CSV" aria-label="Baixar a lista filtrada em CSV">
              <Download size={16} /> <span className="hidden sm:inline">CSV</span>
            </button>
          )}
          <button type="button" onClick={() => abrirNovo()} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 sm:h-10 sm:flex-none">
            <Plus size={16} /> Novo lançamento
          </button>
        </div>
      </div>

      <SegmentedControl
        value={vista}
        onChange={setVista}
        className="!h-[46px] sm:!h-10 sm:w-[24rem]"
        options={[{ value: 'caixa', label: 'Caixa' }, { value: 'receber', label: 'A receber' }, { value: 'comissoes', label: 'Comissões' }]}
      />

      {activeClinicId === 'all' && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>Aqui estão somadas todas as suas clínicas. Selecione uma unidade no menu para ver uma só.</span>
        </div>
      )}

      {vista !== 'receber' && (
        <div className="flex flex-col gap-2 md:flex-row md:items-center">
          <div className="grid grid-cols-2 gap-2 md:flex">
            <button type="button" onClick={() => setModoData('mes')} aria-pressed={modoData === 'mes'} className={`${pill(modoData === 'mes')} justify-center`}>Mês</button>
            <button type="button" onClick={() => setModoData('periodo')} aria-pressed={modoData === 'periodo'} className={`${pill(modoData === 'periodo')} justify-center`}>Intervalo</button>
          </div>
          {modoData === 'mes' ? (
            <div className="flex h-11 items-center rounded-md border border-neutral-200 bg-white px-0.5 md:h-10">
              <button type="button" onClick={() => mudarMes(-1)} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-xl leading-none text-neutral-500 hover:bg-neutral-50 md:h-8 md:w-8 md:text-base" aria-label="Mês anterior">‹</button>
              <span className="min-w-0 flex-1 text-center text-sm font-medium text-neutral-900 md:min-w-[9.5rem] md:px-1">{rotuloMes}</span>
              <button type="button" onClick={() => mudarMes(1)} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-xl leading-none text-neutral-500 hover:bg-neutral-50 md:h-8 md:w-8 md:text-base" aria-label="Próximo mês">›</button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 md:w-[26rem]">
              <label className="min-w-0 md:flex md:items-center md:gap-2">
                <span className={`${rotulo} md:mb-0`}>De</span>
                <CampoData value={dataInicio} onChange={setDataInicio} className="min-w-0 flex-1" />
              </label>
              <label className="min-w-0 md:flex md:items-center md:gap-2">
                <span className={`${rotulo} md:mb-0`}>Até</span>
                <CampoData value={dataFim} onChange={setDataFim} className="min-w-0 flex-1" />
              </label>
            </div>
          )}
        </div>
      )}

      {vista !== 'receber' && !periodoValido && (
        <p className={`${cardShell} p-4 text-sm text-neutral-700`} role="alert">Escolha as duas datas, com o fim depois do começo.</p>
      )}

      {vista === 'caixa' && [doPeriodo, contas].map((leitura, i) => leitura.erro && (
        <div key={i} className={`${cardShell} flex flex-wrap items-center gap-3 p-3 text-sm text-neutral-700 sm:p-4`} role="alert">
          <span className="min-w-0 flex-1">{leitura.erro}{leitura.dados ? ' Os números abaixo são da última leitura.' : ''}</span>
          <button type="button" onClick={leitura.recarregar} className="inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 sm:h-9">Tentar de novo</button>
        </div>
      ))}

      {vista === 'receber' && (
        <AReceber contas={contas.dados} erro={contas.erro} hoje={hoje} nomeDaClinica={nomeDaClinica} onTentarDeNovo={recarregar} onMudou={mudou} onEditarManual={(c) => { void abrirEdicao(c.refId); }} />
      )}

      {vista === 'comissoes' && pronto && periodoValido && (
        <Comissoes clinicaIds={clinicaIds} clinicaFixa={clinicaFixa} inicio={inicio} fim={fim} onAviso={avisar} onPagou={(p) => { void comissaoPaga(p); }} />
      )}

      {vista === 'caixa' && (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 md:grid-cols-4">
            {numeroGrande('Entradas', doPeriodo, dados?.caixa.entradas ?? 0, 'Já entrou, sem a taxa do cartão')}
            {numeroGrande('Saídas', doPeriodo, dados?.caixa.saidas ?? 0, totalAPagar > 0 ? `Já pagas · a pagar ${formatarDinheiro(totalAPagar)}` : 'Já pagas')}
            {numeroGrande('Resultado', doPeriodo, dados?.caixa.resultado ?? 0, 'Entradas − saídas', (dados?.caixa.resultado ?? 0) < 0 ? 'text-red-600' : 'text-neutral-900')}
            {numeroGrande('A receber', contas, receber.total, receber.vencido > 0 ? `${formatarDinheiro(receber.vencido)} vencido` : 'Nada vencido', 'text-neutral-900', () => setVista('receber'))}
          </div>

          {modoData === 'mes' && pronto && <CartaoMeta clinicaIds={clinicaIds} clinicaFixa={clinicaFixa} mes={mesSelecionado} caixa={dados?.caixa.entradas ?? null} />}

          <div role="tablist" aria-label="Listas do caixa" className="grid grid-cols-3 gap-1 rounded-xl border border-neutral-200 bg-white p-1 md:flex md:w-fit">
            {abas.map(({ id, label, Icon }) => (
              <button key={id} type="button" role="tab" aria-selected={aba === id} onClick={() => setAba(id)} className={`flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 text-[13px] font-medium md:h-9 md:px-3 md:text-sm ${aba === id ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-neutral-50'}`}>
                <Icon size={15} className="hidden md:block" />
                <span className="truncate">{label}</span>
                {listas[id].length > 0 && <span className={`tabular-nums ${aba === id ? 'text-white/70' : 'text-neutral-400'}`}>{listas[id].length}</span>}
              </button>
            ))}
          </div>

          <div className={`${cardShell} overflow-hidden`}>
            <div className="flex flex-col gap-2 border-b border-black/5 p-3 sm:flex-row sm:items-center sm:p-4">
              {aba !== 'a_pagar' && (
                <SegmentedControl value={tipoFiltro} onChange={setTipoFiltro} className="shrink-0 !h-[46px] sm:!h-10 sm:w-[17rem]" options={[{ value: 'todos', label: 'Todos' }, { value: 'entrada', label: 'Entradas' }, { value: 'saida', label: 'Saídas' }]} />
              )}
              <div className="flex min-w-0 flex-1 gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
                  <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar lançamento" aria-label="Buscar por descrição, paciente ou categoria" className="h-10 w-full rounded-md border border-neutral-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-neutral-900" />
                </div>
                <button type="button" onClick={() => setShowFiltros((v) => !v)} aria-expanded={showFiltros} className={`${pill(showFiltros)} shrink-0 gap-1.5`}><Filter size={14} /> Filtros{filtrosLigados > 0 ? ` (${filtrosLigados})` : ''}</button>
              </div>
            </div>
            {showFiltros && (
              <div className="grid grid-cols-2 gap-3 border-b border-black/5 p-3 sm:p-4 lg:grid-cols-4">
                {seletor('categoria', 'Categoria', 'Todas', opcoes.categoria)}
                {seletor('origem', 'Origem', 'Todas', Object.entries(ORIGEM_LABEL).map(([value, label]) => ({ value, label })))}
                {seletor('forma', 'Forma', 'Todas', opcoes.forma)}
                {seletor('profissional', 'Profissional', 'Todos', opcoes.profissional)}
                {seletor('paciente', 'Paciente', 'Todos', opcoes.paciente, true)}
                {seletor('taxa', 'Taxa de cartão', 'Com e sem taxa', [{ value: 'com', label: 'Com taxa' }, { value: 'sem', label: 'Sem taxa' }])}
                {(['minimo', 'maximo'] as const).map((nome) => (
                  <label key={nome} className="min-w-0">
                    <span className={rotulo}>{nome === 'minimo' ? 'Valor mínimo' : 'Valor máximo'}</span>
                    <input inputMode="decimal" value={filtros[nome]} onChange={(e) => setFiltros((f) => ({ ...f, [nome]: e.target.value }))} className={campo} placeholder="0,00" />
                  </label>
                ))}
              </div>
            )}
            {!dados ? (
              doPeriodo.erro || !periodoValido ? <p className="p-10 text-center text-sm text-neutral-400">—</p>
                : <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <div key={i} className="h-14 animate-pulse rounded-md bg-neutral-50" />)}</div>
            ) : visiveis.length === 0 ? (
              <div className="p-10 text-center text-sm text-neutral-400">
                <p>{listas[aba].length > 0 ? 'Nada com esse filtro.' : aba === 'a_pagar' ? 'Nenhuma conta a pagar até o fim deste período.' : aba === 'cancelados' ? 'Nada foi cancelado neste período.' : 'Nada entrou nem saiu neste período.'}</p>
                {listas[aba].length > 0 && (
                  <button type="button" onClick={() => { setFiltros(SEM_FILTRO); setTipoFiltro('todos'); setBusca(''); }} className="mt-2 inline-flex h-10 items-center rounded-md border border-neutral-200 px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 sm:h-9">Limpar os filtros</button>
                )}
              </div>
            ) : (
              <>
                <p className="border-b border-black/5 px-3 py-2 text-xs font-medium text-neutral-400 sm:px-4">{visiveis.length} {visiveis.length === 1 ? 'movimentação' : 'movimentações'}</p>
                <ul className="divide-y divide-black/5">{visiveis.slice(0, linhasNaTela).map(linha)}</ul>
                {visiveis.length > linhasNaTela && (
                  <button type="button" onClick={() => setMostrando({ lista, linhas: linhasNaTela + POR_VEZ })} className="flex h-11 w-full items-center justify-center border-t border-black/5 text-sm font-medium text-neutral-700 hover:bg-neutral-50">Mostrar mais ({visiveis.length - linhasNaTela})</button>
                )}
              </>
            )}
          </div>
        </>
      )}

      {lancar && <ModalLancamento clinicaId={lancar.clinicaId} lancamento={lancar.lancamento} inicial={lancar.inicial} onClose={() => setLancar(null)} onSalvo={mudou} onFalhou={recarregar} />}
      {pagar && <ModalPagar conta={{ id: pagar.refId, descricao: pagar.descricao, valor: pagar.valor }} onClose={() => setPagar(null)} onPago={mudou} onFalhou={recarregar} />}
      {cancelar && (
        <ModalMotivo
          titulo="Cancelar lançamento"
          assunto={cancelar.assunto}
          explicacao="O lançamento sai do caixa e fica em Cancelados, com o motivo. Dá para restaurar."
          exemplo="Ex.: lançado em dobro, compra desfeita"
          confirmar="Cancelar lançamento"
          falha="Não foi possível cancelar o lançamento. Tente de novo."
          onFalhou={recarregar}
          onClose={() => setCancelar(null)}
          onConfirmar={async (motivo) => { await cancelarLancamento(cancelar.id, cancelar.situacao, motivo); mudou('Lançamento cancelado.'); }}
        />
      )}
      {estornar && (
        <ModalMotivo
          titulo="Desfazer recebimento"
          assunto={`${estornar.descricao} · ${formatarDinheiro(estornar.bruto)}`}
          explicacao={'O valor sai do caixa e volta para A receber. Use quando o recebimento foi registrado por engano.\nSe o dinheiro foi devolvido ao paciente, não desfaça: lance uma despesa.'}
          exemplo="Ex.: marcado no paciente errado, cartão recusado"
          confirmar="Desfazer recebimento"
          falha="Não foi possível desfazer o recebimento. Tente de novo."
          onFalhou={recarregar}
          onClose={() => setEstornar(null)}
          onConfirmar={async (motivo) => {
            await estornarRecebimento({ tabela: estornar.tabela === 'agendamentos' ? 'agendamentos' : 'paciente_debitos', id: estornar.refId }, motivo);
            mudou('Recebimento desfeito. O valor voltou para A receber.');
          }}
        />
      )}
    </div>
  );
}
