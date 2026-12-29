'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { dados as tabelas } from '@/lib/local/consulta';
import { clinicScope, readRouteCache, writeRouteCache } from '@/lib/routeListCache';
import { useClinica } from '@/app/context/ClinicaContext';
import { calcularValorLiquido, type TaxaMaquininha } from '@/lib/configDefaults';
import CustomSelect from '@/components/ui/CustomSelect';
import Modal from '@/components/ui/Modal';
import ContasDoPaciente from '@/components/financeiro/ContasDoPaciente';
import ModalConcluirAtendimento from '@/components/financeiro/ModalConcluirAtendimento';
import ModalReceber from '@/components/financeiro/ModalReceber';
import { useLeitura } from '@/components/financeiro/useLeitura';
import { conversaNoOrtus, enderecoDaConversa } from '@/components/orcamentos/conversa';
import { usePatientSlideOver } from '@/components/PatientSlideOver';
import ModalNovoAgendamento from '@/components/agenda/ModalNovoAgendamento';
import { lerPessoaDaAgenda } from '@/components/agenda/pessoaDaAgenda';
import {
  ArrowUpRight,
  Check,
  FileText,
  X,
} from 'lucide-react';
import {
  IconAdjustmentsHorizontal,
  IconBell,
  IconCalculator,
  IconCalendarCheck,
  IconChecklist,
  IconSearch,
} from '@tabler/icons-react';
import { BotaoChamar } from '@/components/chamadas/BotaoChamar';
import { useInboxCounts } from '@/hooks/useInboxCounts';
import { useFotoPaciente } from '@/hooks/useFotoPaciente';
import s from './Painel.module.css';
import PlayerWeb from './PlayerWeb';
import AgendaPainel, { CartaoConsulta, isoLocal } from './AgendaPainel';
import Aviso from '@/components/ui/Aviso';
import BentoClinicSwitcher from '@/components/dashboard/BentoClinicSwitcher';
import PlayerClinica from '@/components/dashboard/PlayerClinica';
import type { ReactNode } from 'react';
import { avisoDeOutraUnidade, listarAReceber, type ContaAReceber } from '@/lib/aReceber';
import { podeAbrir } from '@/lib/acessoModulos';
import { apareceNaAgenda, escopoDaAgenda } from '@/lib/agendaAcesso';
import { textoDeAlergia, type AnamneseParaAlerta } from '@/lib/alertasClinicos';
import { montarMensagemEvento } from '@/lib/comunicacao';
import { centavos, consultaEmAberto, ehDebitoAntigo, lerDinheiro, nomeEmbutido, numero, opcoesDeForma } from '@/lib/dinheiro';
import { buildDocumentoContexto } from '@/lib/documentVariables';
import { fraseDeErro } from '@/lib/fraseDeErro';
import { NO_APLICATIVO } from '@/lib/local/renovacao';
import { lerTudo } from '@/lib/paginar';
import { carregarTaxasAtivas } from '@/lib/recebimentoAgendamento';
import { useModulos } from '@/lib/useModulos';
import { situacaoWhatsapp } from '@/lib/whatsappCliente';
import { linkWhatsappDoAparelho } from '@/lib/whatsappTelefone';

function DicaBotao({ texto, children }: { texto: string; children: ReactNode }) {
  const ancora = useRef<HTMLSpanElement>(null);
  const [caixa, setCaixa] = useState<{ top: number; left: number; abaixo: boolean } | null>(null);
  function mostrar() {
    // Em tela de toque o navegador simula o "mouse em cima" depois do toque e a dica ficava presa na tela.
    if (!window.matchMedia('(hover: hover)').matches) return;
    const rect = ancora.current?.getBoundingClientRect();
    if (!rect) return;
    const abaixo = rect.top < 48;
    setCaixa({ top: abaixo ? rect.bottom + 6 : rect.top - 6, left: rect.left + rect.width / 2, abaixo });
  }
  return (
    <span
      ref={ancora}
      className="relative inline-flex"
      onMouseEnter={mostrar}
      onMouseLeave={() => setCaixa(null)}
      onPointerDown={() => setCaixa(null)}
    >
      {children}
      {caixa && typeof document !== 'undefined' && createPortal(
        <span
          className="pointer-events-none fixed z-[120] -translate-x-1/2 whitespace-nowrap rounded-md bg-neutral-900 px-2 py-1 text-[11px] font-medium text-white"
          style={{ top: caixa.top, left: caixa.left, transform: `translate(-50%, ${caixa.abaixo ? '0' : '-100%'})` }}
        >
          {texto}
        </span>,
        document.body,
      )}
    </span>
  );
}

type AgendaItem = {
  id: string;
  clinica_id?: number | string | null;
  data_hora: string;
  procedimento?: string | null;
  status?: string | null;
  valor_final?: number | null;
  observacoes?: string | null;
  tipo_registro?: string | null;
  profissional_id?: string | number | null;
  profissionais?: { nome?: string | null } | { nome?: string | null }[] | null;
  pacientes?: {
    id?: string;
    nome?: string;
    telefone?: string | null;
    data_nascimento?: string | null;
    foto_url?: string | null;
    planos?: { nome?: string; tipo?: string } | null;
  } | null;
};

const DASH_CACHE_KEY = 'ortus:dashboard:v4';

/** O que já estava na tela: vale até a leitura chegar, se ainda for o mesmo dia. */
type DashSnap = { dia: string; agendaHoje: AgendaItem[] };

function iniciais(nome?: string | null) {
  const partes = (nome || '').trim().split(/\s+/).filter(Boolean);
  return ((partes[0]?.[0] || '') + (partes[1]?.[0] || '')).toUpperCase() || '—';
}

function idade(nasc?: string | null) {
  if (!nasc) return null;
  const d = new Date(nasc + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return null;
  const hoje = new Date();
  let n = hoje.getFullYear() - d.getFullYear();
  const m = hoje.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && hoje.getDate() < d.getDate())) n -= 1;
  return n;
}

function hora(iso: string) {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function limitesDia(iso: string) {
  const [ano, mes, dia] = iso.split('-').map(Number);
  return {
    inicio: new Date(ano, mes - 1, dia, 0, 0, 0, 0).toISOString(),
    fim: new Date(ano, mes - 1, dia, 23, 59, 59, 999).toISOString(),
  };
}

type TarefaDia = {
  id: string;
  titulo: string;
  status: string;
  prioridade?: string | null;
  data_limite: string | null;
  paciente_nome?: string | null;
  responsavel_nome?: string | null;
};

const TAREFAS_CACHE_KEY = 'ortus:tarefas:v1';

function tarefasPendentes(lista: TarefaDia[] | undefined | null) {
  return (lista || [])
    .filter((t) => t.status !== 'concluido' && t.data_limite)
    .sort((a, b) => String(a.data_limite).localeCompare(String(b.data_limite)))
    .slice(0, 12);
}

/** O que a tela Tarefas deixou guardado destas clínicas; vazio quando não há nada. */
function lerTarefasCache(escopo: string): TarefaDia[] | null {
  const guardadas = tarefasPendentes(readRouteCache<{ tarefas: TarefaDia[] }>(TAREFAS_CACHE_KEY, escopo)?.tarefas);
  return guardadas.length > 0 ? guardadas : null;
}

function abrirBusca() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true }));
}

function rotuloStatus(status?: string | null) {
  if (status === 'concluido') return 'Concluído';
  if (status === 'fiado') return 'Fiado';
  if (status === 'faltou' || status === 'falta') return 'Faltou';
  if (status === 'cancelado') return 'Cancelado';
  return 'Agendado';
}

type LinhaTaxa = { id: string; nome: string; taxa: number; parcelas: number };

/** As formas da clínica em grupos para a calculadora: PIX e débito juntos, e cada bandeira de crédito com as parcelas dela. */
function gruposDeTaxa(taxas: TaxaMaquininha[]): { value: string; label: string; linhas: LinhaTaxa[] }[] {
  const formas = opcoesDeForma(taxas);
  const aVista = formas.flatMap((f): LinhaTaxa[] => (f.taxa ? [{ id: f.taxa.id, nome: f.label.replace(' · ', ' '), taxa: numero(f.taxa.taxa_percentual), parcelas: 1 }] : []));
  return [
    { value: 'a_vista', label: 'PIX e débito', linhas: aVista },
    ...formas.filter((f) => f.tipo === 'credito').map((f) => ({
      value: f.value,
      label: f.label.replace(' · ', ' '),
      linhas: f.parcelas.map(({ n, taxa }): LinhaTaxa => ({ id: taxa.id, nome: n === 1 ? 'À vista' : `${n}x`, taxa: numero(taxa.taxa_percentual), parcelas: n })),
    })),
  ].filter((grupo) => grupo.linhas.length > 0);
}

function FotoPaciente({ pacienteId, nome, url, claro = false, grande = false }: { pacienteId?: string | null; nome?: string | null; url?: string | null; claro?: boolean; grande?: boolean }) {
  // A foto é privada: vem pela rota autenticada, nunca direto de `foto_url`.
  const foto = useFotoPaciente(pacienteId, url);
  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold ${grande ? 'h-12 w-12 text-sm' : 'h-8 w-8 text-[10px]'} ${claro ? 'bg-neutral-100 text-neutral-600 lg:bg-white/10 lg:text-white' : 'bg-neutral-100 text-neutral-600'}`}>
      {foto ? <img src={foto} alt="" className="h-full w-full object-cover" /> : iniciais(nome)}
    </span>
  );
}

const SELECT_AGENDA = 'id, clinica_id, data_hora, procedimento, status, valor_final, observacoes, tipo_registro, profissional_id, profissionais(nome), pacientes(id, nome, telefone, data_nascimento, foto_url, planos(nome, tipo))';

/** As consultas de um dia, sem as canceladas. Lança quando a leitura falha: "nenhuma consulta" seria mentira. */
async function lerDia(clinicaIds: number[], dia: string): Promise<AgendaItem[]> {
  const { inicio, fim } = limitesDia(dia);
  const linhas = await lerTudo<AgendaItem>((de, ate) => tabelas.from('agendamentos').select(SELECT_AGENDA)
    .in('clinica_id', clinicaIds).gte('data_hora', inicio).lte('data_hora', fim)
    .order('data_hora').order('id').range(de, ate));
  return linhas.filter((a) => a.status !== 'cancelado' && !ehDebitoAntigo(a));
}

function moeda(valor: number) {
  return valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function planoNome(planos?: { nome?: string; tipo?: string } | null) {
  if (!planos) return 'Particular';
  if (planos.tipo === 'particular') return 'Particular';
  return planos.nome || 'Particular';
}

/** Só os dias: a bolinha do calendário. */
type MarcaDoMes = Pick<AgendaItem, 'data_hora' | 'clinica_id' | 'profissional_id'>;

async function lerMarcasDoMes(clinicaIds: number[], ano: number, mes: number): Promise<MarcaDoMes[]> {
  const inicio = new Date(ano, mes, 1, 0, 0, 0, 0).toISOString();
  const fim = new Date(ano, mes + 1, 0, 23, 59, 59, 999).toISOString();
  const linhas = await lerTudo<AgendaItem>((de, ate) => tabelas.from('agendamentos')
    .select('data_hora, clinica_id, profissional_id, status, tipo_registro, observacoes')
    .in('clinica_id', clinicaIds).gte('data_hora', inicio).lte('data_hora', fim)
    .order('data_hora').order('id').range(de, ate));
  return linhas.filter((a) => a.status !== 'cancelado' && !ehDebitoAntigo(a));
}

/** O que o cartão aberto mostra do paciente. O que falhou fica vazio: a tela mostra "—", nunca zero nem "nenhuma". */
async function lerDetalhe(pacienteId: string) {
  const [historico, paciente, anamneses, contas] = await Promise.all([
    tabelas.from('agendamentos').select('data_hora').eq('paciente_id', pacienteId).in('status', ['concluido', 'fiado']).order('data_hora', { ascending: false }).limit(1),
    tabelas.from('pacientes').select('clinica_id, ficha_medica').eq('id', pacienteId).maybeSingle(),
    tabelas.from('paciente_anamneses').select('*').eq('paciente_id', pacienteId),
    listarAReceber({ clinicaIds: [], pacienteId }).catch(() => null),
  ]);
  const ultima = (historico.data as { data_hora: string }[] | null)?.[0]?.data_hora;
  const ficha = paciente.data as { clinica_id?: number | string | null; ficha_medica?: unknown } | null;
  const leuAlergias = !paciente.error && !anamneses.error && ficha !== null;
  return {
    ultima: ultima ? new Date(ultima).toLocaleDateString('pt-BR') : null,
    clinicaId: ficha?.clinica_id == null ? null : Number(ficha.clinica_id),
    contas,
    saldo: contas ? centavos(contas.reduce((s, c) => s + c.valor, 0)) : null,
    /** null = não deu para ler; '' = nenhuma registrada. */
    alergia: leuAlergias ? textoDeAlergia(ficha?.ficha_medica, (anamneses.data as AnamneseParaAlerta[] | null) ?? []) ?? '' : null,
  };
}

function GradePainel({ children }: { children: ReactNode }) {
  const posicao = 'order-4 min-w-0 lg:col-start-1 lg:row-start-2 lg:min-h-0';
  if (NO_APLICATIVO) {
    return <div className={`${posicao} grid gap-2.5 sm:grid-cols-2 lg:gap-3`}>{children}</div>;
  }
  return (
    <div className={`${posicao} ${s.area}`}>
      <div className={s.bento}>{children}</div>
    </div>
  );
}

export default function Dashboard() {
  const [concluindoId, setConcluindoId] = useState<number | null>(null);
  const [recebendo, setRecebendo] = useState<{ pacienteId: string; nome: string; clinicaId: number | null; conta: ContaAReceber | null } | null>(null);
  // Passa de "próxima" para "em atendimento" sozinho, na hora marcada, e vira o dia com a tela aberta.
  const [agora, setAgora] = useState(() => Date.now());
  const { activeClinicId, clinics, loading: clinicLoading } = useClinica();
  const { openPatient } = usePatientSlideOver();
  const { mensagensCount, notificacoesCount } = useInboxCounts();
  const acesso = useModulos();
  const { pode } = acesso;
  const [modalAgenda, setModalAgenda] = useState(false);
  const [aviso, setAviso] = useState<{ texto: string } | null>(null);
  const hojeISO = isoLocal(new Date(agora));
  /** Vazio = hoje, seja qual for o dia. */
  const [diaEscolhido, setDiaEscolhido] = useState<string | null>(null);
  const diaISO = diaEscolhido ?? hojeISO;
  const dataSelecionada = new Date(diaISO + 'T12:00:00');
  const mesCursor = { ano: dataSelecionada.getFullYear(), mes: dataSelecionada.getMonth() };
  const [selId, setSelId] = useState<string | null>(null);
  const [calcValor, setCalcValor] = useState('');
  const [calcGrupo, setCalcGrupo] = useState('a_vista');

  const avisar = (texto: string) => setAviso({ texto });
  useEffect(() => {
    if (!aviso) return;
    // Mensagem de recebimento traz valor e comissão: precisa de mais tempo para ler.
    const timer = window.setTimeout(() => setAviso(null), aviso.texto.length > 40 ? 5000 : 2600);
    return () => window.clearTimeout(timer);
  }, [aviso]);

  const idsClinica = useMemo(() => {
    if (activeClinicId && activeClinicId !== 'all') return [Number(activeClinicId)];
    return clinics.map((c) => Number(c.id)).filter((n) => Number.isFinite(n));
  }, [activeClinicId, clinics]);

  useEffect(() => {
    const timer = window.setInterval(() => setAgora(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // De quem é a agenda que aparece, com a mesma regra da Agenda: quem não atende vê a de todos; quem atende, a sua.
  const quem = useLeitura('eu', lerPessoaDaAgenda, 'Não foi possível abrir a agenda. Confira a internet e tente de novo.');
  const eu = quem.dados;
  const escopo = useMemo(
    () => (eu ? escopoDaAgenda(eu, idsClinica.map((id) => clinics.find((c) => Number(c.id) === id) ?? { id })) : null),
    [eu, idsClinica, clinics],
  );
  const daPessoa = <T extends MarcaDoMes>(lista: T[]): T[] => (eu && escopo ? lista.filter((a) => apareceNaAgenda(eu, escopo, a.clinica_id, a.profissional_id)) : []);

  const clinicas = clinicLoading || idsClinica.length === 0 ? '' : idsClinica.join(',');
  const hojeLido = useLeitura(clinicas && `${clinicas}|${hojeISO}`, () => lerDia(idsClinica, hojeISO), 'Não foi possível carregar a agenda de hoje. Confira a internet e tente de novo.');
  const diaLido = useLeitura(clinicas && diaEscolhido ? `${clinicas}|${diaEscolhido}` : '', () => lerDia(idsClinica, diaISO), 'Não foi possível carregar as consultas deste dia. Confira a internet e tente de novo.');
  const mesLido = useLeitura(clinicas && `${clinicas}|${mesCursor.ano}-${mesCursor.mes}`, () => lerMarcasDoMes(idsClinica, mesCursor.ano, mesCursor.mes), 'Não foi possível ler o calendário.');
  const marcados = new Set(daPessoa(mesLido.dados ?? []).map((item) => isoLocal(new Date(item.data_hora))));

  // Enquanto a leitura não chega vale o que estava na tela da última vez, se for do mesmo dia e das mesmas clínicas.
  const [guardada, setGuardada] = useState<AgendaItem[] | null>(null);
  const [tarefasGuardadas, setTarefasGuardadas] = useState<TarefaDia[] | null>(null);
  const escopoCache = clinicScope(activeClinicId);
  useEffect(() => {
    const antes = readRouteCache<DashSnap>(DASH_CACHE_KEY, escopoCache);
    setGuardada(antes?.dia === hojeISO ? antes.agendaHoje : null);
    setTarefasGuardadas(lerTarefasCache(escopoCache));
  }, [escopoCache, hojeISO]);
  const lidaHoje = hojeLido.dados && escopo ? daPessoa(hojeLido.dados) : null;
  const listaHoje = clinicLoading || clinicas ? lidaHoje ?? guardada : [];
  const agendaHoje = listaHoje ?? [];
  useEffect(() => {
    if (lidaHoje) writeRouteCache<DashSnap>(DASH_CACHE_KEY, escopoCache, { dia: hojeISO, agendaHoje: lidaHoje });
    // A lista filtrada muda com a leitura e com quem está usando.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hojeLido.dados, escopo]);

  const erroHoje = quem.erro ?? hojeLido.erro;
  const { recarregar: relerQuem } = quem;
  const { recarregar: relerHoje } = hojeLido;
  const { recarregar: relerDia } = diaLido;
  const { recarregar: relerMes } = mesLido;
  function atualizar() {
    if (!eu) relerQuem();
    relerHoje();
    relerDia();
    relerMes();
  }
  // Marcar, concluir, receber e excluir avisam por este evento, venham do Início, da busca do topo ou do cartão do paciente.
  useEffect(() => {
    const aoMudar = () => { relerHoje(); relerDia(); relerMes(); };
    window.addEventListener('ortus:agenda-changed', aoMudar);
    return () => window.removeEventListener('ortus:agenda-changed', aoMudar);
  }, [relerHoje, relerDia, relerMes]);

  const [concluidas, setConcluidas] = useState<string[]>([]);
  const tarefasLidas = useLeitura(clinicas, async () => {
    const { data, error } = await tabelas.from('v_tarefas_completo')
      .select('id, titulo, status, prioridade, data_limite, paciente_nome, responsavel_nome')
      .in('clinica_id', idsClinica)
      .neq('status', 'concluido')
      .not('data_limite', 'is', null)
      .order('data_limite', { ascending: true })
      .limit(12);
    if (error) throw error;
    return tarefasPendentes(data as TarefaDia[]);
  }, 'Não foi possível carregar as tarefas. Confira a internet e tente de novo.');
  const tarefas = clinicLoading || clinicas ? tarefasLidas.dados ?? tarefasGuardadas : [];
  const tarefasDia = (tarefas ?? []).filter((t) => !concluidas.includes(t.id));

  // As taxas são de cada clínica: em "Todas as clínicas" vale a primeira, com o nome dela na tela.
  const clinicaDasTaxas = clinicLoading ? null : idsClinica[0] ?? null;
  const taxasLidas = useLeitura(clinicaDasTaxas === null ? '' : String(clinicaDasTaxas), () => carregarTaxasAtivas(clinicaDasTaxas ?? 0), 'Não foi possível carregar as taxas. Confira a internet e tente de novo.');

  async function concluirTarefa(id: string) {
    setConcluidas((ids) => [...ids, id]);
    const { data, error } = await tabelas.from('tarefas').update({ status: 'concluido' }).eq('id', id).neq('status', 'concluido').select('id');
    if (error) {
      setConcluidas((ids) => ids.filter((outro) => outro !== id));
      avisar(fraseDeErro(error, 'Não foi possível concluir a tarefa. Tente de novo.'));
      return;
    }
    // Sem linha: outra pessoa já concluiu ou apagou. Some do mesmo jeito.
    avisar(Array.isArray(data) && data.length > 0 ? 'Tarefa concluída.' : 'Esta tarefa já tinha sido concluída ou não existe mais.');
    tarefasLidas.recarregar();
  }

  // Só a consulta que ainda não foi fechada (concluída, fiada, faltou) pode ser concluída por aqui.
  const abertas = agendaHoje.filter((a) => consultaEmAberto(a.status));
  const emAtendimento = abertas.find((a) => new Date(a.data_hora).getTime() <= agora) ?? null;
  const proximoAgendamento = abertas.find((a) => new Date(a.data_hora).getTime() > agora) ?? null;

  type Clinica = number | string | null | undefined;
  const podeConcluir = (clinica: Clinica) => pode(['agenda', 'ficha_paciente', 'financeiro'], clinica);
  const vePagamentos = (clinica: Clinica) => pode(['ficha_paciente', 'financeiro', 'orcamentos'], clinica);
  const podeReceber = (clinica: Clinica) => pode(['ficha_paciente', 'financeiro'], clinica);
  const vePreco = (clinica: Clinica) => pode(['agenda', 'ficha_paciente', 'financeiro', 'orcamentos', 'inteligencia'], clinica);
  const podeMarcar = idsClinica.some((id) => pode(['agenda', 'ficha_paciente'], id));
  const abreAgenda = podeAbrir(acesso, '/agenda');
  const abreTarefas = podeAbrir(acesso, '/tarefas');

  const pacienteCurso = emAtendimento?.pacientes;
  const anosCurso = idade(pacienteCurso?.data_nascimento);
  const listaLida = diaEscolhido === null ? listaHoje : diaLido.dados && escopo ? daPessoa(diaLido.dados) : clinicLoading || clinicas ? null : [];
  const listaDia = listaLida ?? [];
  const erroAgenda = diaEscolhido === null ? erroHoje : quem.erro ?? diaLido.erro;
  const carregandoDia = listaLida === null && !erroAgenda;
  // Com mais de um profissional na lista, cada consulta diz de quem é.
  const variosProfissionais = new Set(listaDia.map((a) => String(a.profissional_id ?? ''))).size > 1;
  const padraoId = diaISO === hojeISO ? (emAtendimento?.id || proximoAgendamento?.id || null) : null;
  const selecionado = selId === ''
    ? null
    : listaDia.find((item) => item.id === selId) || listaDia.find((item) => item.id === padraoId) || listaDia[0] || null;
  const pacienteSel = selecionado?.pacientes;
  const pacienteSelId = pacienteSel?.id || '';

  // Relê quando a agenda relê: receber, concluir e marcar mudam o saldo e a última visita.
  const { dados: detalheAtual, erro: erroDetalhe, recarregar: relerDetalhe } = useLeitura(pacienteSelId, () => lerDetalhe(pacienteSelId), 'Não foi possível ler o paciente.', diaEscolhido === null ? hojeLido.dados : diaLido.dados);
  // O WhatsApp da consulta aberta sai pelo número da clínica, dentro do Ortus, quando ele está conectado; senão, pelo do
  // aparelho. Lido ao abrir o cartão: depois do toque, esperar a resposta faria o navegador bloquear a outra janela.
  const clinicaSel = selecionado?.clinica_id == null ? 0 : Number(selecionado.clinica_id);
  const { dados: conversa } = useLeitura(pacienteSelId && clinicaSel && pacienteSel?.telefone ? `${clinicaSel}|${pacienteSelId}` : '', async () => {
    const contexto = buildDocumentoContexto({ paciente_nome: pacienteSel?.nome?.trim().split(/\s+/)[0], clinica_nome: clinics.find((c) => Number(c.id) === clinicaSel)?.nome });
    const [situacao, texto] = await Promise.all([
      conversaNoOrtus(acesso, clinicaSel) ? situacaoWhatsapp(clinicaSel) : null,
      montarMensagemEvento(clinicaSel, 'generico', 'whatsapp', contexto).then((m) => m.mensagem, () => ''),
    ]);
    return { noOrtus: Boolean(situacao?.conectado && situacao.podeConversar), texto };
  }, '', acesso.pronto);
  // A anamnese só é lida por quem tem a ficha: sem ela o banco devolve vazio, e "nenhuma registrada" seria perigoso.
  const alergias = detalheAtual?.alergia == null || !pode('ficha_paciente', detalheAtual.clinicaId) ? null : detalheAtual.alergia;
  const card = `${s.card} min-h-0`;

  function abrirRecebimento(paciente: { id: string; nome?: string | null }) {
    const contas = detalheAtual?.contas ?? [];
    setRecebendo({ pacienteId: paciente.id, nome: paciente.nome || 'Paciente', clinicaId: detalheAtual?.clinicaId ?? null, conta: contas.length === 1 ? contas[0] : null });
  }

  function recebeu(mensagem: string) {
    avisar(mensagem);
    atualizar();
    relerDetalhe();
  }

  function escolherDia(iso: string) {
    setDiaEscolhido(iso === hojeISO ? null : iso);
    setSelId(null);
  }

  const consultasDia = listaDia.length;
  const concluidasDia = listaDia.filter((item) => item.status === 'concluido' || item.status === 'fiado').length;
  const ratioConsultas = consultasDia > 0 ? concluidasDia / consultasDia : 0;
  const valorCalc = lerDinheiro(calcValor);
  const gruposTaxa = gruposDeTaxa(taxasLidas.dados ?? []);
  const grupoCalc = gruposTaxa.find((grupo) => grupo.value === calcGrupo) ?? gruposTaxa[0] ?? null;
  const formasCalc = grupoCalc?.linhas ?? [];
  const unidadeDasTaxas = idsClinica.length > 1 ? clinics.find((c) => Number(c.id) === clinicaDasTaxas)?.nome ?? null : null;
  const rotulo = 'mb-1.5 block text-xs font-medium text-neutral-500';

  return (
    <div className={`${s.painel} flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto px-2.5 py-2.5 sm:px-3 sm:py-3 md:px-4 md:py-3.5 lg:overflow-hidden`}>
      <Aviso mensagem={aviso?.texto ?? null} />
      <div className={`${s.gradePrincipal} grid gap-2.5 lg:min-h-0 lg:flex-1 lg:grid-rows-[auto_minmax(0,1fr)] lg:gap-3`}>
        <div className={`${s.topo} relative order-1 min-w-0 max-lg:-mx-2.5 max-lg:-mt-2.5 max-lg:overflow-hidden max-lg:rounded-b-[2rem] max-lg:bg-[var(--painel-noite)] max-lg:px-3 max-lg:pb-3 max-lg:pt-[calc(env(safe-area-inset-top)+1rem)] sm:max-lg:-mx-3 sm:max-lg:-mt-3 md:max-lg:-mx-4 md:max-lg:-mt-3.5`}>
          <div className={`${s.reflexo} lg:hidden`} aria-hidden />
          <section className="relative min-w-0 flex min-h-[8.5rem] flex-col justify-between overflow-hidden rounded-[1.35rem] bg-white p-4 text-neutral-900 shadow-[0_8px_24px_rgba(0,0,0,0.18)] lg:bg-[var(--painel-noite)] lg:text-white lg:shadow-none">
            <div className={`${s.reflexo} max-lg:hidden`} aria-hidden />
            <div className="relative z-[1] flex items-center gap-3">
              {(emAtendimento || proximoAgendamento) && (
                <FotoPaciente
                  pacienteId={(emAtendimento ? pacienteCurso : proximoAgendamento?.pacientes)?.id}
                  nome={(emAtendimento ? pacienteCurso : proximoAgendamento?.pacientes)?.nome}
                  url={(emAtendimento ? pacienteCurso : proximoAgendamento?.pacientes)?.foto_url}
                  claro
                  grande
                />
              )}
              <div className="min-w-0">
                {emAtendimento ? (
                  <>
                    <p className="text-sm text-neutral-600 lg:text-neutral-300">Em atendimento · {hora(emAtendimento.data_hora)}</p>
                    {/* Celular: nome e procedimento quebram a linha em vez de cortar com reticências. */}
                    <h2 className="mt-1 break-words text-xl font-semibold tracking-tight text-neutral-900 lg:truncate lg:text-white">{pacienteCurso?.nome || 'Paciente'}</h2>
                    <p className="mt-0.5 break-words text-sm text-neutral-500 lg:truncate lg:text-neutral-300">
                      {emAtendimento.procedimento || 'Consulta'}
                      {anosCurso != null ? ` · ${anosCurso} anos` : ''}
                    </p>
                  </>
                ) : listaHoje === null ? (
                  <>
                    <p className="text-sm text-neutral-600 lg:text-neutral-300">Agenda de hoje</p>
                    <h2 className="mt-1 break-words text-xl font-semibold tracking-tight text-neutral-900 lg:text-white">{erroHoje ? 'Não deu para carregar' : 'Carregando…'}</h2>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-neutral-600 lg:text-neutral-300">Nenhum atendimento agora</p>
                    <h2 className="mt-1 break-words text-xl font-semibold tracking-tight text-neutral-900 lg:truncate lg:text-white">
                      {proximoAgendamento?.pacientes?.nome || 'Nenhum paciente em curso'}
                    </h2>
                    <p className="mt-0.5 text-sm text-neutral-600 lg:text-neutral-300">
                      {proximoAgendamento
                        ? `Próxima consulta · ${hora(proximoAgendamento.data_hora)} · ${proximoAgendamento.procedimento || 'Consulta'}`
                        : abreAgenda ? 'Abra a agenda e encaixe o próximo paciente.' : 'Não há mais consultas para hoje.'}
                    </p>
                  </>
                )}
              </div>
            </div>
            <div className={`${s.acoes} relative z-[1] mt-3 flex flex-wrap gap-2`}>
              {emAtendimento ? (
                <>
                  {podeConcluir(emAtendimento.clinica_id) && (
                    <button
                      type="button"
                      onClick={() => setConcluindoId(Number(emAtendimento.id))}
                      className={s.principal}
                    >
                      <Check size={15} />
                      Concluir
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openPatient(pacienteCurso?.id)}
                    className={s.secundario}
                  >
                    <FileText size={15} />
                    Ficha
                  </button>
                  <BotaoChamar
                    clinicaId={emAtendimento.clinica_id ? Number(emAtendimento.clinica_id) : null}
                    agendamentoId={Number(emAtendimento.id)}
                    className={s.secundario}
                  />
                </>
              ) : (
                <>
                  {abreAgenda && (
                    <Link href="/agenda" className={s.principal}>
                      Ver agenda
                    </Link>
                  )}
                  {proximoAgendamento && (
                    <BotaoChamar
                      clinicaId={proximoAgendamento.clinica_id ? Number(proximoAgendamento.clinica_id) : null}
                      agendamentoId={Number(proximoAgendamento.id)}
                      className={s.secundario}
                    />
                  )}
                </>
              )}
            </div>
          </section>
          <div className={s.ferramentas} role="group" aria-label="Atalhos do painel">
            <DicaBotao texto="Buscar paciente ou atalho">
              <button
                type="button"
                onClick={abrirBusca}
                aria-label="Buscar"
                aria-haspopup="dialog"
                aria-keyshortcuts="Control+k Meta+k"
                className={s.icone}
              >
                <IconSearch size={19} aria-hidden />
              </button>
            </DicaBotao>
            <DicaBotao texto="Mensagens e notificações">
              <Link
                href="/mensagens"
                aria-label="Mensagens e notificações"
                className={s.icone}
              >
                <IconBell size={19} aria-hidden />
                {(mensagensCount + notificacoesCount) > 0 && (
                  <span className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-red-500 ring-2 ring-white" aria-hidden />
                )}
              </Link>
            </DicaBotao>
            {podeAbrir(acesso, '/configuracoes') && (
              <DicaBotao texto="Configurações">
                <Link
                  href="/configuracoes"
                  aria-label="Configurações"
                  className={s.icone}
                >
                  <IconAdjustmentsHorizontal size={19} aria-hidden />
                </Link>
              </DicaBotao>
            )}
          </div>
          <BentoClinicSwitcher variant="sidebar" className="col-span-2 lg:hidden [&>button]:min-h-11 [&>button]:rounded-xl" />
        </div>

        <AgendaPainel
          dia={diaISO}
          hoje={hojeISO}
          marcados={marcados}
          escolherDia={escolherDia}
          ids={listaDia.map((item) => item.id)}
          selecionado={selecionado?.id}
          selecionar={setSelId}
          carregando={carregandoDia}
          temDados={listaLida !== null}
          erro={erroAgenda}
          falhaMes={Boolean(mesLido.erro)}
          atualizar={atualizar}
          agendar={podeMarcar ? () => setModalAgenda(true) : undefined}
          verAgenda={abreAgenda}
        >
          {(irPara) => listaDia.map((ag) => {
            const aberto = selecionado?.id === ag.id;
            const paciente = ag.pacientes;
            const profissional = variosProfissionais ? nomeEmbutido(ag.profissionais) : '';
            const comecou = consultaEmAberto(ag.status) && new Date(ag.data_hora).getTime() <= agora;
            const noOrtus = aberto && conversa?.noOrtus && paciente?.id
              ? enderecoDaConversa({ telefone: paciente.telefone || '', clinicaId: clinicaSel, pacienteId: paciente.id, nome: paciente.nome, texto: conversa.texto }) : null;
            const contexto = emAtendimento?.id === ag.id ? 'Em atendimento'
              : proximoAgendamento?.id === ag.id ? 'Próxima consulta' : rotuloStatus(ag.status);
            const saldo = detalheAtual?.saldo;
            return (
              <CartaoConsulta
                key={ag.id}
                aberto={aberto}
                alternar={() => irPara(aberto ? '' : ag.id)}
                avatar={<FotoPaciente pacienteId={paciente?.id} nome={paciente?.nome} url={paciente?.foto_url} />}
                nome={paciente?.nome || 'Consulta'}
                horario={hora(ag.data_hora)}
                contexto={contexto}
                procedimento={[ag.procedimento || 'Consulta', profissional].filter(Boolean).join(' · ')}
                detalhes={aberto ? {
                  idade: idade(paciente?.data_nascimento),
                  plano: planoNome(paciente?.planos),
                  telefone: paciente?.telefone,
                  ultima: detalheAtual?.ultima,
                  alergias,
                  observacoes: ag.observacoes,
                  valor: vePreco(ag.clinica_id) ? (ag.valor_final == null ? '—' : moeda(numero(ag.valor_final))) : undefined,
                  saldo: vePagamentos(ag.clinica_id) ? (saldo == null ? '—' : moeda(saldo)) : undefined,
                  emDebito: (saldo ?? 0) > 0,
                  erro: erroDetalhe,
                  recarregar: relerDetalhe,
                } : undefined}
                concluir={comecou && podeConcluir(ag.clinica_id) ? () => {
                  setSelId(ag.id);
                  setConcluindoId(Number(ag.id));
                } : undefined}
                ficha={paciente?.id && pode('ficha_paciente', ag.clinica_id) ? () => openPatient(paciente.id) : undefined}
                receber={aberto && (saldo ?? 0) > 0 && paciente?.id && podeReceber(ag.clinica_id)
                  ? () => abrirRecebimento({ id: paciente.id ?? '', nome: paciente.nome }) : undefined}
                whatsapp={aberto ? noOrtus ?? linkWhatsappDoAparelho(paciente?.telefone, conversa?.texto) : null}
                interno={Boolean(noOrtus)}
              />
            );
          })}
        </AgendaPainel>

        <GradePainel>
          <div className="flex h-full min-h-0 min-w-0 flex-col gap-2.5 lg:gap-3">
            <section className={`${card} ${s.resumo} shrink-0 p-4`}>
              <div className="flex items-center justify-between gap-2">
                <h2 className={s.titulo}><IconCalendarCheck size={18} aria-hidden />Consultas do dia</h2>
                {carregandoDia ? (
                  <span className="h-5 w-20 animate-pulse rounded-full bg-neutral-100" />
                ) : listaLida === null ? null : (
                  <span className={s.contagem}>{concluidasDia} {concluidasDia === 1 ? 'concluída' : 'concluídas'}</span>
                )}
              </div>
              <div className={`${s.marcador} mt-1 flex items-end gap-4`}>
                {listaLida !== null && (
                  <svg className={s.arco} viewBox="0 0 220 140" aria-hidden>
                    {Array.from({ length: 35 }, (_, i) => (
                      <path
                        key={i}
                        d="M110 10v22"
                        transform={`rotate(${(i - 17) * 6} 110 110)`}
                        data-ativo={i < Math.round(ratioConsultas * 35)}
                      />
                    ))}
                  </svg>
                )}
                {carregandoDia ? (
                  <div className="h-10 w-20 animate-pulse rounded-xl bg-neutral-100" />
                ) : listaLida === null ? (
                  <p className="text-4xl font-semibold leading-none tracking-tight text-neutral-300">—</p>
                ) : (
                  <p className="text-4xl font-semibold leading-none tracking-[-.055em] text-neutral-950">
                    {concluidasDia}
                    <span className="font-normal text-neutral-400">/{consultasDia}</span>
                  </p>
                )}
                {listaLida !== null && (
                  <div className={s.progresso}>
                    <div aria-hidden="true">
                      {Array.from({ length: 22 }, (_, i) => (
                        <span key={i} data-ativo={i < Math.round(ratioConsultas * 22)} />
                      ))}
                    </div>
                    {Math.round(ratioConsultas * 100)}%
                  </div>
                )}
              </div>
            </section>

            {NO_APLICATIVO ? (
              <PlayerClinica className={`${card} flex h-full min-h-[17rem] flex-1 flex-col overflow-hidden p-4 lg:min-h-0`} />
            ) : (
              <section className={`${card} ${s.tarefas} flex flex-col p-4 sm:min-h-[14rem] lg:min-h-0 lg:flex-1`}>
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <h2 className={s.titulo}><IconChecklist size={18} aria-hidden />Tarefas</h2>
                  {abreTarefas && (
                    <Link href="/tarefas" className={s.todas}>
                      Ver todas <span><ArrowUpRight size={13} aria-hidden /></span>
                    </Link>
                  )}
                </div>
                <p className="mt-3 shrink-0 px-1 text-xs text-neutral-500">Hoje e próximas a vencer</p>
                <ul className="mt-2 min-h-0 flex-1 space-y-1 lg:overflow-y-auto lg:overscroll-contain">
                  {tarefasLidas.erro && (
                    <li className="py-2 text-sm text-neutral-600" role="alert">
                      {tarefasLidas.erro}{' '}
                      <button type="button" onClick={tarefasLidas.recarregar} className="inline-flex h-10 items-center font-medium text-neutral-900 underline underline-offset-2 lg:h-auto">Tentar de novo</button>
                    </li>
                  )}
                  {tarefas === null ? (!tarefasLidas.erro && (
                    <li className="space-y-2">
                      <div className="h-10 animate-pulse rounded-xl bg-neutral-100" />
                      <div className="h-10 animate-pulse rounded-xl bg-neutral-100" />
                    </li>
                  )) : tarefasDia.length === 0 ? (
                    <li className="py-2 text-sm text-neutral-400">Nenhuma tarefa com prazo.</li>
                  ) : (
                    tarefasDia.map((tarefa) => {
                      const dia = String(tarefa.data_limite).slice(0, 10);
                      const atrasada = dia < hojeISO;
                      const hoje = dia === hojeISO;
                      const quando = atrasada
                        ? 'Atrasada'
                        : hoje
                          ? 'Hoje'
                          : new Date(`${dia}T12:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
                      return (
                        <li key={tarefa.id} className="flex items-center gap-2 rounded-xl px-1.5 hover:bg-[#f6f6f6] lg:items-start lg:py-1.5">
                          <button
                            type="button"
                            aria-label={`Concluir ${tarefa.titulo}`}
                            onClick={() => concluirTarefa(tarefa.id)}
                            className="alvo-toque flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-neutral-300 text-transparent hover:border-neutral-900 hover:text-neutral-900 lg:mt-0.5 lg:h-4 lg:w-4"
                          >
                            <Check size={10} />
                          </button>
                          {(() => {
                            const texto = (
                              <>
                                <p className="break-words text-sm text-neutral-900 lg:truncate">{tarefa.titulo}</p>
                                {(tarefa.paciente_nome || tarefa.responsavel_nome) && (
                                  <p className="break-words text-xs text-neutral-500 lg:truncate">{tarefa.paciente_nome || tarefa.responsavel_nome}</p>
                                )}
                              </>
                            );
                            const classe = 'flex min-h-[44px] min-w-0 flex-1 flex-col justify-center py-1 lg:block lg:min-h-0 lg:py-0';
                            return abreTarefas ? <Link href="/tarefas" className={classe}>{texto}</Link> : <div className={classe}>{texto}</div>;
                          })()}
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              atrasada ? 'bg-red-50 text-red-600' : hoje ? 'bg-neutral-900 text-white' : 'bg-neutral-100 text-neutral-600'
                            }`}
                          >
                            {quando}
                          </span>
                        </li>
                      );
                    })
                  )}
                </ul>
              </section>
            )}
          </div>

          <div className="flex min-w-0 flex-col gap-2.5 lg:min-h-0 lg:gap-3">
            <section className={`${card} ${s.calculadora} flex flex-col overflow-hidden p-4 sm:min-h-[20rem] lg:min-h-0 lg:flex-[1.6]`}>
              <h2 className={s.titulo}><IconCalculator size={18} aria-hidden />Calculadora de taxas</h2>
              {unidadeDasTaxas && <p className="shrink-0 text-xs text-neutral-500">Taxas de {unidadeDasTaxas}</p>}
              {/* Celular: um campo por linha; lado a lado o nome da taxa escolhida ficava cortado. */}
              <div className={`${s.campos} mt-2 grid shrink-0 items-end gap-2`}>
                <div>
                  <label htmlFor="valor-calculadora" className={rotulo}>Valor</label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-neutral-500">R$</span>
                    <input
                      id="valor-calculadora"
                      value={calcValor}
                      onChange={(ev) => setCalcValor(ev.target.value)}
                      inputMode="decimal"
                      aria-label="Valor"
                      placeholder="0,00"
                      className={`${s.campo} pl-9 pr-3`}
                    />
                  </div>
                </div>
                <div>
                  <label className={rotulo}>Taxa</label>
                  <CustomSelect
                    value={grupoCalc?.value ?? ''}
                    onChange={setCalcGrupo}
                    options={gruposTaxa.map(({ value, label }) => ({ value, label }))}
                    placeholder="Taxa"
                    triggerClassName={s.campo}
                  />
                </div>
              </div>
              {/* Celular: quatro colunas não cabem em 375px (a forma sobrava com 53px). Cada forma vira duas linhas:
                  nome e quanto você recebe em cima; parcela e quanto cobrar embaixo. */}
              <div className={`${s.linha} mt-2 shrink-0 border-b border-neutral-100 px-1 pb-1 text-[11px] font-medium text-neutral-500`}>
                <span>Forma</span>
                <span className={s.extra}>Parcela</span>
                <span className="text-right">Você recebe</span>
                <span className={s.extra}>Cobrar</span>
              </div>
              <ul className="min-h-0 flex-1 lg:overflow-y-auto lg:overscroll-contain">
                {taxasLidas.erro && !taxasLidas.dados ? (
                  <li className="px-1 py-2 text-sm text-neutral-600" role="alert">
                    {taxasLidas.erro}{' '}
                    <button type="button" onClick={taxasLidas.recarregar} className="inline-flex h-10 items-center font-medium text-neutral-900 underline underline-offset-2 lg:h-auto">Tentar de novo</button>
                  </li>
                ) : !taxasLidas.dados && clinicaDasTaxas !== null ? (
                  <li className="px-1 py-2"><div className="h-8 animate-pulse rounded-md bg-neutral-100" /></li>
                ) : formasCalc.length === 0 ? (
                  <li className="px-1 py-2 text-sm text-neutral-400">{podeAbrir(acesso, '/configuracoes') ? 'Cadastre as taxas em Configurações.' : 'A clínica ainda não cadastrou as taxas.'}</li>
                ) : (
                  formasCalc.map((taxa) => {
                    const recebe = calcularValorLiquido(valorCalc, taxa.taxa);
                    const cobrar = taxa.taxa < 100 ? centavos(valorCalc / (1 - taxa.taxa / 100)) : valorCalc;
                    return (
                      <li key={taxa.id} className={`${s.linha} items-baseline border-b border-neutral-100 px-1 py-2 text-xs tabular-nums lg:py-1.5 last:border-0`}>
                        <span className="min-w-0 break-words text-sm text-neutral-800 lg:text-xs">
                          {taxa.nome}
                          <span className="text-neutral-500"> · {taxa.taxa.toLocaleString('pt-BR')}%</span>
                        </span>
                        <span className={taxa.parcelas > 1 ? s.parcela : s.extra}>
                          {taxa.parcelas > 1 ? (
                            <>
                              <span className={s.dica}>Parcela de </span>
                              {moeda(valorCalc / taxa.parcelas)}
                            </>
                          ) : '—'}
                        </span>
                        <span className={s.liquido}>{moeda(recebe)}</span>
                        <span className={s.cobrar}>
                          <span className={s.dica}>Cobrar </span>
                          {moeda(cobrar)}
                        </span>
                      </li>
                    );
                  })
                )}
              </ul>
            </section>
            {NO_APLICATIVO && <section className={`${card} hidden lg:block lg:flex-1`} aria-hidden />}
          </div>
          {!NO_APLICATIVO && <PlayerWeb agora={agora} />}
        </GradePainel>
      </div>
      <ModalConcluirAtendimento
        agendamentoId={concluindoId}
        onClose={() => setConcluindoId(null)}
        onConcluido={(mensagem) => { avisar(mensagem); relerDetalhe(); }}
      />
      {recebendo?.conta && (
        <ModalReceber
          conta={recebendo.conta}
          aviso={avisoDeOutraUnidade(recebendo.conta, [recebendo.clinicaId, activeClinicId === 'all' ? null : Number(activeClinicId)], clinics)}
          onClose={() => setRecebendo(null)}
          onRecebido={recebeu}
          onFalhou={() => { atualizar(); relerDetalhe(); }}
        />
      )}
      {recebendo && !recebendo.conta && (
        <Modal open onClose={() => setRecebendo(null)} maxWidth="2xl" zIndex={80} hideCloseButton panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-black/5 px-5 py-4 sm:px-6">
            <h2 className="min-w-0 break-words text-base font-semibold text-neutral-900">{recebendo.nome}</h2>
            <button type="button" onClick={() => setRecebendo(null)} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 sm:h-8 sm:w-8" aria-label="Fechar"><X size={16} /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
            <ContasDoPaciente pacienteId={recebendo.pacienteId} pacienteNome={recebendo.nome} clinicaId={recebendo.clinicaId} onMudou={recebeu} />
          </div>
        </Modal>
      )}
      <ModalNovoAgendamento data={diaISO} aceitaPassado open={modalAgenda} onClose={() => setModalAgenda(false)} onSaved={() => avisar('Agendamento salvo.')} />
    </div>
  );
}
