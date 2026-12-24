'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { dados as tabelas, usuarioDaSessao } from '@/lib/local/consulta';
import { clinicScope, readRouteCache, writeRouteCache } from '@/lib/routeListCache';
import { useClinica } from '@/app/context/ClinicaContext';
import { PROFILE_PATCH_EVENT, readProfileSession } from '@/lib/profileSession';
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
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  RefreshCw,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { BotaoChamar } from '@/components/chamadas/BotaoChamar';
import { useInboxCounts } from '@/hooks/useInboxCounts';
import { useFotoPaciente } from '@/hooks/useFotoPaciente';
import PillMeter from '@/components/bento/PillMeter';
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

function isoLocal(d: Date) {
  const mes = String(d.getMonth() + 1).padStart(2, '0');
  const dia = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mes}-${dia}`;
}

function limitesDia(iso: string) {
  const [ano, mes, dia] = iso.split('-').map(Number);
  return {
    inicio: new Date(ano, mes - 1, dia, 0, 0, 0, 0).toISOString(),
    fim: new Date(ano, mes - 1, dia, 23, 59, 59, 999).toISOString(),
  };
}

function gradeMes(ano: number, mes: number) {
  const primeiro = new Date(ano, mes, 1);
  const inicio = (primeiro.getDay() + 6) % 7;
  const total = new Date(ano, mes + 1, 0).getDate();
  const celulas: (number | null)[] = Array.from({ length: inicio }, () => null);
  for (let dia = 1; dia <= total; dia += 1) celulas.push(dia);
  while (celulas.length % 7 !== 0) celulas.push(null);
  return celulas;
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

function saudacaoAgora() {
  const horaAtual = new Date().getHours();
  if (horaAtual < 12) return 'Bom dia';
  if (horaAtual < 18) return 'Boa tarde';
  return 'Boa noite';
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
    <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold ${grande ? 'h-12 w-12 text-sm' : 'h-8 w-8 text-[10px]'} ${claro ? 'bg-neutral-100 text-neutral-500 lg:bg-white/10 lg:text-white' : 'bg-neutral-100 text-neutral-500'}`}>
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

export default function Dashboard() {
  const [concluindoId, setConcluindoId] = useState<number | null>(null);
  const [recebendo, setRecebendo] = useState<{ pacienteId: string; nome: string; clinicaId: number | null; conta: ContaAReceber | null } | null>(null);
  // Passa de "próxima" para "em atendimento" sozinho, na hora marcada, e vira o dia com a tela aberta.
  const [agora, setAgora] = useState(() => Date.now());
  const { activeClinicId, activeClinic, clinics, loading: clinicLoading } = useClinica();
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
  const [mesCursor, setMesCursor] = useState(() => {
    const data = new Date();
    return { ano: data.getFullYear(), mes: data.getMonth() };
  });
  const [selId, setSelId] = useState<string | null>(null);
  const [appDesktop, setAppDesktop] = useState(false);
  const [calcValor, setCalcValor] = useState('');
  const [calcGrupo, setCalcGrupo] = useState('a_vista');
  const [nomeUsuario, setNomeUsuario] = useState(() => readProfileSession()?.nome || '');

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

  useEffect(() => {
    let ativo = true;
    fetch('/api/local/status', { cache: 'no-store' })
      .then((resposta) => (resposta.ok ? resposta.json() : null))
      .then((info: { desktop?: boolean } | null) => {
        if (ativo && info?.desktop) setAppDesktop(true);
      })
      .catch(() => undefined);
    return () => {
      ativo = false;
    };
  }, []);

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

  useEffect(() => {
    const aplicar = () => setNomeUsuario(readProfileSession()?.nome || '');
    window.addEventListener(PROFILE_PATCH_EVENT, aplicar);
    if (nomeUsuario) return () => window.removeEventListener(PROFILE_PATCH_EVENT, aplicar);
    let ativo = true;
    void usuarioDaSessao().then(async (user) => {
      if (!ativo || !user) return;
      const meta = user.user_metadata?.nome as string | undefined;
      if (meta) {
        setNomeUsuario(meta);
        return;
      }
      const { data: prof } = await tabelas.from('profissionais').select('nome').eq('user_id', user.id).maybeSingle();
      if (ativo && prof?.nome) setNomeUsuario(prof.nome);
    });
    return () => {
      ativo = false;
      window.removeEventListener(PROFILE_PATCH_EVENT, aplicar);
    };
  }, [nomeUsuario]);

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

  const clinicaNome = activeClinic && activeClinic.id !== 'all' ? (activeClinic as { nome?: string }).nome : 'Todas as clínicas';
  const primeiroNome = nomeUsuario.trim().split(/\s+/)[0] || '';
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
  const { dados: detalheAtual, recarregar: relerDetalhe } = useLeitura(pacienteSelId, () => lerDetalhe(pacienteSelId), 'Não foi possível ler o paciente.', hojeLido.dados);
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
  const celulas = gradeMes(mesCursor.ano, mesCursor.mes);
  const rotuloMes = new Date(mesCursor.ano, mesCursor.mes, 1).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
  const rotuloLinha = new Date(`${diaISO}T12:00:00`).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
  const card = 'min-h-0 rounded-[1.35rem] bg-white';

  function mudarMes(delta: number) {
    setMesCursor((atual) => {
      const proximo = new Date(atual.ano, atual.mes + delta, 1);
      return { ano: proximo.getFullYear(), mes: proximo.getMonth() };
    });
  }

  function alternarPaciente(id: string) {
    setSelId(selecionado?.id === id ? '' : id);
  }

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
    const data = new Date(`${iso}T12:00:00`);
    setMesCursor({ ano: data.getFullYear(), mes: data.getMonth() });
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
  const listaRef = useRef<HTMLUListElement>(null);
  const [recorte, setRecorte] = useState(0);

  useLayoutEffect(() => {
    const el = listaRef.current;
    if (!el) return;
    const medir = () => {
      const desktop = window.matchMedia('(min-width: 1024px)').matches;
      if (!desktop || listaDia.length <= 2) {
        setRecorte((atual) => (atual === 0 ? atual : 0));
        return;
      }
      const botao = el.querySelector<HTMLElement>('li[data-aberto="0"] button');
      const altura = botao?.offsetHeight || 52;
      const gap = parseFloat(getComputedStyle(el).rowGap || '8') || 8;
      const proximo = Math.round(el.clientHeight - altura - gap - 32);
      setRecorte((atual) => (atual === proximo ? atual : Math.max(proximo, 0)));
    };
    medir();
    const obs = new ResizeObserver(medir);
    obs.observe(el);
    return () => obs.disconnect();
  }, [listaDia.length, selecionado?.id, carregandoDia]);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto px-2.5 py-2.5 sm:px-3 sm:py-3 md:px-4 md:py-3.5 lg:overflow-hidden">
      <Aviso mensagem={aviso?.texto ?? null} />
      <div className="grid gap-2.5 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_17.75rem] lg:grid-rows-[auto_auto_minmax(0,1fr)] lg:gap-3">
        <div className="relative order-1 -mx-2.5 -mt-2.5 flex flex-col gap-3 overflow-hidden rounded-b-[2rem] bg-[#141816] px-3 pb-3 pt-[max(2rem,calc(env(safe-area-inset-top)+1.25rem))] sm:-mx-3 sm:-mt-3 md:-mx-4 md:-mt-3.5 lg:contents">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_60%_0%,rgba(190,220,90,0.32),transparent_60%)] lg:hidden" />
        <header className="relative order-1 flex shrink-0 items-center justify-between gap-3 max-lg:flex-col max-lg:gap-5 lg:col-start-1 lg:row-start-1">
          <div className="min-w-0 max-lg:text-center">
            <h1 className="text-2xl font-semibold leading-none tracking-tight text-neutral-900 max-lg:text-white md:text-[2rem]">
              <span className={primeiroNome ? 'max-lg:block max-lg:text-sm max-lg:font-medium max-lg:tracking-normal max-lg:text-white/60' : ''}>
                {saudacaoAgora()}{primeiroNome ? ',' : ''}
              </span>
              {primeiroNome && (
                <span className="max-lg:mt-2 max-lg:block max-lg:text-[1.75rem]">
                  <span className="max-lg:hidden"> </span>
                  {primeiroNome}
                </span>
              )}
              <span className="text-neutral-400 max-lg:hidden"> · {clinicaNome}</span>
            </h1>
          </div>
          <BentoClinicSwitcher variant="sidebar" className="w-full lg:hidden" />
          <div className="flex shrink-0 items-center gap-1.5 max-lg:hidden">
            <DicaBotao texto="Mensagens e notificações">
              <Link
                href="/mensagens"
                aria-label="Mensagens e notificações"
                className="relative flex h-9 w-9 items-center justify-center rounded-full border border-black/10 bg-white text-neutral-700 hover:bg-neutral-50"
              >
                <Bell size={15} />
                {(mensagensCount + notificacoesCount) > 0 && (
                  <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-500 ring-2 ring-white" aria-hidden />
                )}
              </Link>
            </DicaBotao>
            {podeAbrir(acesso, '/configuracoes') && (
              <DicaBotao texto="Configurações">
                <Link
                  href="/configuracoes"
                  aria-label="Configurações"
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-black/10 bg-white text-neutral-700 hover:bg-neutral-50"
                >
                  <Settings size={15} />
                </Link>
              </DicaBotao>
            )}
            <DicaBotao texto="Buscar">
              <button
                type="button"
                onClick={abrirBusca}
                aria-label="Buscar"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-black/10 bg-white text-neutral-700 hover:bg-neutral-50"
              >
                <Search size={15} />
              </button>
            </DicaBotao>
          </div>
        </header>

        <section className="relative order-2 flex min-h-[8.5rem] flex-col justify-between overflow-hidden rounded-[1.35rem] bg-white p-4 text-neutral-900 shadow-[0_8px_24px_rgba(0,0,0,0.18)] lg:col-start-1 lg:row-start-2 lg:bg-[#141816] lg:text-white lg:shadow-none">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_60%_0%,rgba(190,220,90,0.32),transparent_60%)] max-lg:hidden" />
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
                  <p className="text-sm text-neutral-500 lg:text-neutral-300">Em atendimento · {hora(emAtendimento.data_hora)}</p>
                  {/* Celular: nome e procedimento quebram a linha em vez de cortar com reticências. */}
                  <h2 className="mt-1 break-words text-xl font-semibold text-neutral-900 lg:truncate lg:text-white">{pacienteCurso?.nome || 'Paciente'}</h2>
                  <p className="mt-0.5 break-words text-sm text-neutral-500 lg:truncate lg:text-neutral-300">
                    {emAtendimento.procedimento || 'Consulta'}
                    {anosCurso != null ? ` · ${anosCurso} anos` : ''}
                  </p>
                </>
              ) : listaHoje === null ? (
                <>
                  <p className="text-sm text-neutral-500 lg:text-neutral-300">Agenda de hoje</p>
                  <h2 className="mt-1 break-words text-xl font-semibold text-neutral-900 lg:text-white">{erroHoje ? 'Não deu para carregar' : 'Carregando…'}</h2>
                </>
              ) : (
                <>
                  <p className="text-sm text-neutral-500 lg:text-neutral-300">Nenhum atendimento agora</p>
                  <h2 className="mt-1 break-words text-xl font-semibold text-neutral-900 lg:truncate lg:text-white">
                    {proximoAgendamento?.pacientes?.nome || 'Nenhum paciente em curso'}
                  </h2>
                  <p className="mt-0.5 text-sm text-neutral-500 lg:text-neutral-300">
                    {proximoAgendamento
                      ? `Próxima consulta · ${hora(proximoAgendamento.data_hora)} · ${proximoAgendamento.procedimento || 'Consulta'}`
                      : abreAgenda ? 'Abra a agenda e encaixe o próximo paciente.' : 'Não há mais consultas para hoje.'}
                  </p>
                </>
              )}
            </div>
          </div>
          <div className="relative z-[1] mt-3 flex flex-wrap gap-2">
            {emAtendimento ? (
              <>
                {podeConcluir(emAtendimento.clinica_id) && (
                  <button
                    type="button"
                    onClick={() => setConcluindoId(Number(emAtendimento.id))}
                    className="inline-flex h-11 items-center gap-1.5 rounded-full bg-neutral-900 px-5 text-sm font-medium text-white lg:h-9 lg:bg-white lg:px-4 lg:text-neutral-900"
                  >
                    <Check size={15} />
                    Concluir
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openPatient(pacienteCurso?.id)}
                  className="inline-flex h-11 items-center gap-1.5 rounded-full border border-neutral-200 px-5 text-sm font-medium text-neutral-900 lg:h-9 lg:border-white/25 lg:px-4 lg:text-white"
                >
                  <FileText size={15} />
                  Ficha
                </button>
                <BotaoChamar
                  clinicaId={emAtendimento.clinica_id ? Number(emAtendimento.clinica_id) : null}
                  agendamentoId={Number(emAtendimento.id)}
                  className="inline-flex h-11 items-center gap-1.5 rounded-full border border-neutral-200 px-5 text-sm font-medium text-neutral-900 disabled:opacity-60 lg:h-9 lg:border-white/25 lg:px-4 lg:text-white"
                />
              </>
            ) : (
              <>
                {abreAgenda && (
                  <Link href="/agenda" className="inline-flex h-11 items-center rounded-full bg-neutral-900 px-5 text-sm font-medium text-white lg:h-9 lg:bg-white lg:px-4 lg:text-neutral-900">
                    Ver agenda
                  </Link>
                )}
                {proximoAgendamento && (
                  <BotaoChamar
                    clinicaId={proximoAgendamento.clinica_id ? Number(proximoAgendamento.clinica_id) : null}
                    agendamentoId={Number(proximoAgendamento.id)}
                    className="inline-flex h-11 items-center gap-1.5 rounded-full border border-neutral-200 px-5 text-sm font-medium text-neutral-900 disabled:opacity-60 lg:h-9 lg:border-white/25 lg:px-4 lg:text-white"
                  />
                )}
              </>
            )}
          </div>
        </section>
        </div>

        <aside className="order-3 flex flex-col lg:col-start-2 lg:row-span-3 lg:row-start-1 lg:min-h-0">
          <div className="flex items-center justify-between gap-1">
            <button type="button" aria-label="Mês anterior" onClick={() => mudarMes(-1)} className="alvo-toque flex h-10 w-10 items-center justify-center rounded-full text-neutral-500 hover:bg-white lg:h-8 lg:w-8">
              <ChevronLeft size={16} />
            </button>
            <span className="inline-block rounded-full bg-neutral-100 px-3 py-1 text-xs font-medium text-neutral-900 first-letter:uppercase">{rotuloMes}</span>
            <button type="button" aria-label="Próximo mês" onClick={() => mudarMes(1)} className="alvo-toque flex h-10 w-10 items-center justify-center rounded-full text-neutral-500 hover:bg-white lg:h-8 lg:w-8">
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="mt-1.5 grid grid-cols-7 text-center text-[10px] font-medium uppercase tracking-wide text-neutral-400">
            {['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map((dia) => (
              <span key={dia}>{dia}</span>
            ))}
          </div>
          {/* Celular: o dia tem 40px e as linhas ficam a 44px uma da outra, para o toque não cair no dia vizinho. */}
          <div className="mt-1 grid grid-cols-7 gap-y-1 lg:gap-y-0.5">
            {celulas.map((dia, indice) => {
              if (!dia) return <span key={`vazio-${indice}`} />;
              const iso = isoLocal(new Date(mesCursor.ano, mesCursor.mes, dia));
              const ehHoje = iso === hojeISO;
              const ehSel = iso === diaISO;
              const temConsulta = marcados.has(iso);
              return (
                <button
                  key={iso}
                  type="button"
                  onClick={() => escolherDia(iso)}
                  aria-pressed={ehSel}
                  className={`alvo-toque relative mx-auto flex h-10 w-10 items-center justify-center rounded-full text-sm lg:h-7 lg:w-7 lg:text-xs ${
                    ehHoje ? 'bg-neutral-900 font-semibold text-white' : ehSel ? 'bg-neutral-200 font-medium text-neutral-900' : 'text-neutral-700 hover:bg-white'
                  }`}
                >
                  {dia}
                  {temConsulta && !ehHoje && <span className="absolute bottom-1.5 h-1 w-1 rounded-full bg-neutral-400 lg:bottom-0.5" />}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            {podeMarcar && (
              <button
                type="button"
                onClick={() => setModalAgenda(true)}
                className="inline-flex h-11 min-w-0 flex-1 items-center justify-center rounded-full bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 lg:h-9"
              >
                Novo agendamento
              </button>
            )}
            <DicaBotao texto="Atualizar">
              <button
                type="button"
                aria-label="Atualizar"
                onClick={atualizar}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-black/10 bg-white text-neutral-600 hover:bg-neutral-50 lg:h-9 lg:w-9"
              >
                <RefreshCw size={15} />
              </button>
            </DicaBotao>
          </div>
          {/* Celular: "Hoje" vira um botão de 40px; no computador continua sendo o link de texto. */}
          <div className="mt-3 flex items-center justify-between gap-2 lg:items-baseline">
            <p className="text-sm font-semibold text-neutral-900 first-letter:uppercase">{rotuloLinha}</p>
            <p className="flex items-center text-xs text-neutral-500 lg:block">
              {diaISO !== hojeISO && (
                <button
                  type="button"
                  onClick={() => escolherDia(hojeISO)}
                  className="mr-2 inline-flex h-10 items-center rounded-full border border-black/10 bg-white px-4 text-sm font-medium text-neutral-700 hover:text-neutral-900 lg:h-auto lg:border-0 lg:bg-transparent lg:px-0 lg:text-xs lg:text-neutral-500"
                >
                  Hoje
                </button>
              )}
              Linha do dia
            </p>
          </div>
          {/* Celular: a lista do dia cresce com a página. Com altura máxima ela virava uma rolagem dentro da outra e espremia o cartão aberto. */}
          <div className="mt-2 flex min-h-0 flex-1 flex-col">
            {erroAgenda && (
              <div className="mb-2 shrink-0 rounded-xl bg-white px-3 py-3 text-sm text-neutral-600" role="alert">
                <p>{erroAgenda}{listaLida ? ' A lista abaixo é da última leitura.' : ''}</p>
                <button type="button" onClick={atualizar} className="mt-2 inline-flex h-10 items-center rounded-full border border-black/10 px-4 font-medium text-neutral-700 lg:h-8">Tentar de novo</button>
              </div>
            )}
            {carregandoDia ? (
              <div className="space-y-2">
                <div className="h-12 animate-pulse rounded-xl bg-white" />
                <div className="h-12 animate-pulse rounded-xl bg-white" />
              </div>
            ) : listaLida === null ? null : listaDia.length === 0 ? (
              <p className="rounded-xl bg-white px-3 py-3 text-sm text-neutral-400">Nenhuma consulta neste dia.</p>
            ) : (
              <ul ref={listaRef} className="flex min-h-0 flex-1 flex-col gap-2 lg:overflow-y-auto lg:overscroll-contain">
                {listaDia.map((ag) => {
                  const aberto = selecionado?.id === ag.id;
                  const ehAtual = emAtendimento?.id === ag.id;
                  const paciente = ag.pacientes;
                  const anosPaciente = idade(paciente?.data_nascimento);
                  const temAlergia = aberto && Boolean(alergias);
                  const profissional = variosProfissionais ? nomeEmbutido(ag.profissionais) : '';
                  const comecou = consultaEmAberto(ag.status) && new Date(ag.data_hora).getTime() <= agora;
                  const noOrtus = aberto && conversa?.noOrtus && paciente?.id
                    ? enderecoDaConversa({ telefone: paciente.telefone || '', clinicaId: clinicaSel, pacienteId: paciente.id, nome: paciente.nome, texto: conversa.texto }) : null;
                  const zap = noOrtus ?? linkWhatsappDoAparelho(paciente?.telefone, aberto ? conversa?.texto : null);
                  const contexto = ehAtual ? 'Em atendimento' : diaISO === hojeISO && proximoAgendamento?.id === ag.id ? 'Próximo' : rotuloStatus(ag.status);
                  return (
                    <li
                      key={ag.id}
                      data-aberto={aberto ? '1' : '0'}
                      style={recorte > 0 ? { minHeight: aberto ? recorte : 0 } : undefined}
                      className={`flex flex-col transition-[min-height] duration-300 ease-out ${aberto && recorte === 0 ? 'min-h-0 flex-1' : 'shrink-0'}`}
                    >
                      <div className={`flex min-h-0 flex-col rounded-xl bg-white ${aberto ? 'h-full shadow-sm ring-1 ring-black/5' : ''}`}>
                        <button type="button" onClick={() => alternarPaciente(ag.id)} className="flex w-full shrink-0 items-center gap-2.5 px-3 py-2 text-left">
                          <span className="w-11 shrink-0 text-sm font-semibold tabular-nums text-neutral-900">{hora(ag.data_hora)}</span>
                          <FotoPaciente pacienteId={paciente?.id} nome={paciente?.nome} url={paciente?.foto_url} />
                          <span className="min-w-0 flex-1">
                            <span className={`block break-words text-sm text-neutral-900 lg:truncate ${aberto ? 'font-semibold' : 'font-medium'}`}>{paciente?.nome || 'Consulta'}</span>
                            <span className="block break-words text-xs text-neutral-500 lg:truncate">
                              {aberto
                                ? `${contexto}${anosPaciente != null ? ` · ${anosPaciente} anos` : ''} · ${planoNome(paciente?.planos)}`
                                : [ag.procedimento || 'Consulta', profissional].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                        </button>
                        <div className={`grid transition-[grid-template-rows] duration-300 ease-out ${aberto ? 'min-h-0 flex-1 grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
                          <div className="overflow-hidden" inert={aberto ? undefined : true}>
                            <div className="flex h-full min-h-0 flex-col px-3 pb-3">
                              <dl className="space-y-1.5 border-t border-black/5 pt-2 text-xs">
                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <dt className="text-neutral-400">Procedimento</dt>
                                    <dd className="text-neutral-800">{ag.procedimento || 'Consulta'}</dd>
                                  </div>
                                  <div>
                                    <dt className="text-neutral-400">Status</dt>
                                    <dd className="text-neutral-800">{rotuloStatus(ag.status)}</dd>
                                  </div>
                                </div>
                                {profissional && (
                                  <div>
                                    <dt className="text-neutral-400">Profissional</dt>
                                    <dd className="text-neutral-800">{profissional}</dd>
                                  </div>
                                )}
                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <dt className="text-neutral-400">Telefone</dt>
                                    <dd className="break-words text-neutral-800 lg:truncate">{paciente?.telefone || '—'}</dd>
                                  </div>
                                  <div>
                                    <dt className="text-neutral-400">Valor</dt>
                                    <dd className="text-neutral-800">{ag.valor_final != null && vePreco(ag.clinica_id) ? moeda(numero(ag.valor_final)) : '—'}</dd>
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <dt className="text-neutral-400">Última visita</dt>
                                    <dd className="text-neutral-800">{detalheAtual?.ultima || '—'}</dd>
                                  </div>
                                  {vePagamentos(ag.clinica_id) && (
                                    <div>
                                      <dt className="text-neutral-400">Em aberto</dt>
                                      <dd className={(detalheAtual?.saldo ?? 0) > 0 ? 'font-medium text-red-600' : 'text-neutral-800'}>
                                        {detalheAtual?.saldo != null ? moeda(detalheAtual.saldo) : '—'}
                                      </dd>
                                    </div>
                                  )}
                                </div>
                                <div>
                                  <dt className="text-neutral-400">Alergias</dt>
                                  <dd className={`line-clamp-2 ${temAlergia ? 'font-medium text-amber-700' : 'text-neutral-800'}`}>{alergias === null ? '—' : alergias || 'Nenhuma registrada'}</dd>
                                </div>
                                {ag.observacoes ? (
                                  <div>
                                    <dt className="text-neutral-400">Observações</dt>
                                    <dd className="line-clamp-3 text-neutral-600">{ag.observacoes}</dd>
                                  </div>
                                ) : null}
                              </dl>
                              {/* Celular: os botões dividem a largura do cartão e têm 44px de altura. */}
                              <div className="mt-auto flex flex-wrap gap-2 pt-3 lg:gap-1.5">
                                {comecou && podeConcluir(ag.clinica_id) && (
                                  <button
                                    type="button"
                                    onClick={() => setConcluindoId(Number(ag.id))}
                                    className="inline-flex h-11 flex-1 items-center justify-center gap-1 rounded-full bg-neutral-900 px-3 text-sm font-medium text-white lg:h-8 lg:flex-none lg:text-xs"
                                  >
                                    <Check size={12} />
                                    Concluir
                                  </button>
                                )}
                                {paciente?.id && (
                                  <button
                                    type="button"
                                    onClick={() => openPatient(paciente.id)}
                                    className="inline-flex h-11 flex-1 items-center justify-center gap-1 rounded-full border border-black/10 px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 lg:h-8 lg:flex-none lg:text-xs"
                                  >
                                    <FileText size={12} />
                                    Ficha
                                  </button>
                                )}
                                {zap && (
                                  <Link
                                    href={zap}
                                    target={noOrtus ? undefined : '_blank'}
                                    rel="noreferrer"
                                    prefetch={false}
                                    className="inline-flex h-11 flex-1 items-center justify-center rounded-full border border-black/10 px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-50 lg:h-8 lg:flex-none lg:text-xs"
                                  >
                                    WhatsApp
                                  </Link>
                                )}
                                {(detalheAtual?.saldo ?? 0) > 0 && paciente?.id && podeReceber(ag.clinica_id) && (
                                  <button
                                    type="button"
                                    onClick={() => abrirRecebimento({ id: paciente.id ?? '', nome: paciente.nome })}
                                    className="inline-flex h-11 flex-1 items-center justify-center rounded-full bg-neutral-900 px-3 text-sm font-medium text-white lg:h-8 lg:flex-none lg:text-xs"
                                  >
                                    Receber
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {abreAgenda && (
            <Link
              href="/agenda"
              className="mt-2 inline-flex h-11 shrink-0 items-center justify-center rounded-full bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800 lg:h-9"
            >
              Ver agenda
            </Link>
          )}
        </aside>

        <div className="order-4 grid gap-2.5 sm:grid-cols-2 lg:col-start-1 lg:row-start-3 lg:min-h-0 lg:gap-3">
          <div className="flex h-full min-h-0 flex-col gap-2.5 lg:gap-3">
            <section className={`${card} shrink-0 p-4`}>
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium text-neutral-500">Consultas do dia</p>
                {carregandoDia ? (
                  <span className="h-5 w-20 animate-pulse rounded-full bg-neutral-100" />
                ) : listaLida === null ? null : (
                  <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-xs font-medium text-neutral-600">{concluidasDia} {concluidasDia === 1 ? 'concluída' : 'concluídas'}</span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-end gap-x-4 gap-y-2">
                {carregandoDia ? (
                  <div className="h-10 w-20 animate-pulse rounded-xl bg-neutral-100" />
                ) : listaLida === null ? (
                  <p className="text-4xl font-semibold leading-none tracking-tight text-neutral-300">—</p>
                ) : (
                  <p className="text-4xl font-semibold leading-none tracking-tight text-neutral-900">
                    {concluidasDia}
                    <span className="text-neutral-300">/{consultasDia}</span>
                  </p>
                )}
                <PillMeter ratio={ratioConsultas} accent="lime" />
              </div>
            </section>

            {appDesktop ? (
              <PlayerClinica className={`${card} flex h-full min-h-[17rem] flex-1 flex-col overflow-hidden p-4 lg:min-h-0`} />
            ) : (
              <section className={`${card} flex flex-col p-4 sm:min-h-[14rem] lg:min-h-0 lg:flex-1`}>
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-neutral-900">Tarefas</h2>
                  {abreTarefas && (
                    <Link href="/tarefas" className="relative -my-2 -mr-2 inline-flex h-10 items-center px-2 text-xs font-medium text-neutral-500 hover:text-neutral-900 lg:m-0 lg:h-auto lg:px-0">
                      Ver todas
                    </Link>
                  )}
                </div>
                <p className="shrink-0 text-xs text-neutral-500">Hoje e próximas a vencer</p>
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
                        <li key={tarefa.id} className="flex items-center gap-2 rounded-xl px-1.5 hover:bg-neutral-50 lg:items-start lg:py-1.5">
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

          <div className="flex flex-col gap-2.5 lg:min-h-0 lg:gap-3">
            <section className={`${card} flex flex-col overflow-hidden p-4 sm:min-h-[20rem] lg:min-h-0 lg:flex-[1.6]`}>
              <h2 className="shrink-0 text-base font-semibold text-neutral-900">Calculadora de taxas</h2>
              {unidadeDasTaxas && <p className="shrink-0 text-xs text-neutral-500">Taxas de {unidadeDasTaxas}</p>}
              {/* Celular: um campo por linha; lado a lado o nome da taxa escolhida ficava cortado. */}
              <div className="mt-2 grid shrink-0 grid-cols-1 items-end gap-2 lg:grid-cols-2">
                <div>
                  <label className={rotulo}>Valor</label>
                  <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-neutral-400">R$</span>
                  <input
                    value={calcValor}
                    onChange={(ev) => setCalcValor(ev.target.value)}
                    inputMode="decimal"
                    aria-label="Valor"
                    placeholder="0,00"
                    className="h-10 w-full rounded-md border border-neutral-200 bg-white pl-9 pr-3 text-sm text-neutral-900 outline-none focus:border-neutral-900"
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
                  />
                </div>
              </div>
              {/* Celular: quatro colunas não cabem em 375px (a forma sobrava com 53px). Cada forma vira duas linhas:
                  nome e quanto você recebe em cima; parcela e quanto cobrar embaixo. */}
              <div className="mt-2 grid shrink-0 grid-cols-[minmax(0,1fr)_auto] gap-1.5 border-b border-black/5 px-1 pb-1 text-[11px] font-medium text-neutral-400 lg:grid-cols-[minmax(0,1fr)_4.75rem_5.25rem_5.25rem]">
                <span>Forma</span>
                <span className="hidden text-right lg:block">Parcela</span>
                <span className="text-right">Você recebe</span>
                <span className="hidden text-right lg:block">Cobrar</span>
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
                      <li key={taxa.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 border-b border-black/[0.03] px-1 py-2 text-xs tabular-nums lg:grid-cols-[minmax(0,1fr)_4.75rem_5.25rem_5.25rem] lg:items-center lg:gap-1.5 lg:py-1.5">
                        <span className="min-w-0 break-words text-sm text-neutral-800 lg:truncate lg:text-xs">
                          {taxa.nome}
                          <span className="text-neutral-400"> · {taxa.taxa.toLocaleString('pt-BR')}%</span>
                        </span>
                        <span className={`col-start-1 row-start-2 text-neutral-500 lg:col-start-auto lg:row-start-auto lg:text-right ${taxa.parcelas > 1 ? '' : 'max-lg:hidden'}`}>
                          {taxa.parcelas > 1 ? (
                            <>
                              <span className="lg:hidden">Parcela de </span>
                              {moeda(valorCalc / taxa.parcelas)}
                            </>
                          ) : '—'}
                        </span>
                        <span className="col-start-2 row-start-1 text-right text-sm font-semibold text-neutral-900 lg:col-start-auto lg:row-start-auto lg:text-xs lg:font-medium">{moeda(recebe)}</span>
                        <span className="col-start-2 row-start-2 text-right text-neutral-500 lg:col-start-auto lg:row-start-auto">
                          <span className="lg:hidden">Cobrar </span>
                          {moeda(cobrar)}
                        </span>
                      </li>
                    );
                  })
                )}
              </ul>
            </section>
            <section className={`${card} hidden lg:block lg:flex-1`} aria-hidden />
          </div>
        </div>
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
      <ModalNovoAgendamento open={modalAgenda} onClose={() => setModalAgenda(false)} onSaved={() => avisar('Agendamento salvo.')} />
    </div>
  );
}
