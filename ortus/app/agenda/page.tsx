'use client';
import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'next/navigation';
import { dados as tabelas } from '@/lib/local/consulta';
import { getClinicLabel, useClinica } from '@/app/context/ClinicaContext';
import { fetchUserEquipe } from '@/lib/clinicScoped';
import { escopoDaAgenda, profissionaisDaAgenda, type PessoaDaAgenda } from '@/lib/agendaAcesso';
import { lerPessoaDaAgenda } from '@/components/agenda/pessoaDaAgenda';
import AvisoDeFuso from '@/components/agenda/AvisoDeFuso';
import LinhaDeLembrete from '@/components/agenda/LinhaDeLembrete';
import { anotarToque, canalTocado, lerTocados, type CanalDoLembrete, type LembretesTocados } from '@/components/agenda/lembretesTocados';
import {
  lerSessaoCacheUI,
  listar,
  modoDados,
  type FiltroLocal,
} from '@/lib/local/cliente';

import { Plus, X, Bell, ChevronDown, ChevronLeft, ChevronRight, Search, Calendar, CalendarDays, LayoutGrid, Clock, List, Users, SlidersHorizontal } from 'lucide-react';
import { BotaoSenha } from '@/components/chamadas/BotaoChamar';
import { AvisoGoogleAgenda } from '@/components/google/AvisoGoogleAgenda';
import { bloqueiosNoPeriodo } from '@/lib/googleBloqueios';
import Aviso from '@/components/ui/Aviso';
import { useFecharComEsc } from '@/components/ui/popup';
import { useAoVoltar } from '@/components/ui/useAoVoltar';
import SegmentedControl from '@/components/ui/SegmentedControl';
import ModalNovoAgendamento, { type AberturaAgendamento, type ConsultaExistente } from '@/components/agenda/ModalNovoAgendamento';
import {
  buscarAgendamentosLembrete24h,
  filtrarPendentesLembrete,
  marcarLembreteEnviado,
  type LembreteAgendamento,
} from '@/lib/lembretesAgenda';
import { duracaoValida, horaDe, ocupaHorario } from '@/lib/regrasHorario';
import { semAcento } from '@/lib/textoBusca';
import { fraseDeErro } from '@/lib/fraseDeErro';

type Visao = 'mes' | 'semana' | 'dia' | 'lista' | 'profissionais';

type PacienteAgenda = { id: string; nome: string };

type AgendamentoLocal = {
  id: number;
  paciente_id: string | null;
  clinica_id: number | null;
  profissional_id: number | null;
  data_hora: string;
  procedimento: string;
  cor: string | null;
  valor: number | null;
  desconto: number | null;
  valor_final: number | null;
  status: string;
  observacoes: string | null;
  duracao_minutos: number | null;
  tipo_registro?: string | null;
  encaixe?: boolean | null;
};

/** Horário ocupado no Google Agenda de um profissional (sem título). */
type OcupadoGoogle = { chave: string; profissional_id: number; inicio: string; fim: string };

type ProfissionalDaAgenda = { id: number | string; nome: string; foto_url?: string | null; clinicas: string[] };

/** Um pedaço da agenda que a pessoa vê: clínicas inteiras (`profissional` nulo) ou só as consultas dela. */
type Recorte = { clinicas: string[]; profissional: string | null };

/** Linha de `agendamentos` como chega da nuvem, com o paciente e o profissional embutidos. */
type RegistroAgenda = ConsultaExistente & {
  tipo_registro?: string | null;
  updated_at?: string | null;
};

type EventoAgenda = {
  id: number | string;
  title: string;
  start: string;
  end: string;
  extendedProps: RegistroAgenda;
  backgroundColor: string;
  borderColor: string;
};

/** Período carregado: `data_hora >= inicio` e `data_hora < fim`, em ISO. */
type JanelaAgenda = { inicio: string; fim: string };

const DIAS_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const LETRAS_DIA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
// A mesma consulta que o Tailwind gera para `max-md:`, para o JS e o CSS concordarem sobre o que é celular.
const CONSULTA_CELULAR = 'not all and (min-width: 768px)';
// Abaixo de lg a barra flutuante da casca (MobileAppChrome) cobre o fim da tela: 4.5rem, o mesmo desconto do MenuPontos.
const BARRA_CELULAR = 72;
// O PostgREST corta a resposta em 1000 linhas: a agenda é lida em blocos.
const BLOCO_AGENDA = 1000;
const MAX_BLOCOS_AGENDA = 20;
// O SQLite do desktop recusa lista com mais de 900 itens no filtro "in".
const BLOCO_IDS_LOCAL = 500;
const UMA_HORA = 3_600_000;
const STATUS_OPCOES = [
  { value: 'todos', label: 'Todas' },
  { value: 'agendado', label: 'Agendado' },
  { value: 'concluido', label: 'Concluído' },
  { value: 'fiado', label: 'Fiado' },
  // "Faltou" alimenta o funil de oportunidades (paciente que faltou e não remarcou).
  { value: 'faltou', label: 'Faltou' },
  { value: 'cancelado', label: 'Cancelado' },
];

function inicioDoDia(data: Date) {
  return new Date(data.getFullYear(), data.getMonth(), data.getDate());
}

function inicioSemana(data: Date) {
  const dia = inicioDoDia(data);
  dia.setDate(dia.getDate() - dia.getDay());
  return dia;
}

function somarDias(data: Date, dias: number) {
  const proxima = new Date(data);
  proxima.setDate(proxima.getDate() + dias);
  return proxima;
}

function mesmoDia(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Traço da hora atual, contínuo por todas as colunas da linha. */
function LinhaAgora({ minutos }: { minutos: number }) {
  return (
    <div data-agora="" className="pointer-events-none absolute inset-x-0 z-20" style={{ top: `${(minutos / 60) * 100}%` }}>
      <span className="absolute left-[3.25rem] h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-500" />
      <span className="absolute left-[3.25rem] right-0 h-0.5 -translate-y-1/2 bg-red-500" />
    </div>
  );
}

function chaveLocal(data: Date) {
  const mes = String(data.getMonth() + 1).padStart(2, '0');
  const dia = String(data.getDate()).padStart(2, '0');
  return `${data.getFullYear()}-${mes}-${dia}`;
}

/**
 * Janela de carga da agenda: o mês do cursor com 7 dias de folga de cada lado.
 * A grade do mês tem 6 semanas e pode avançar até 14 dias no mês seguinte,
 * então o fim vai até a última célula dela quando a folga não alcança.
 */
function janelaDoMes(cursor: Date): JanelaAgenda {
  const primeiroDia = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const proximoMes = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
  const fimDaFolga = somarDias(proximoMes, 7);
  const fimDaGrade = somarDias(inicioSemana(primeiroDia), 42);
  const fim = fimDaGrade > fimDaFolga ? fimDaGrade : fimDaFolga;
  return { inicio: somarDias(primeiroDia, -7).toISOString(), fim: fim.toISOString() };
}

const horaDoIso = (iso: string) => horaDe(new Date(iso).getTime());

/** Quando a consulta termina, pela duração gravada nela. */
function fimDaConsulta(registro: { data_hora: string; duracao_minutos?: number | null }) {
  return new Date(new Date(registro.data_hora).getTime() + duracaoValida(registro.duracao_minutos) * 60_000).toISOString();
}

function capitalizar(texto: string) {
  return texto ? texto.charAt(0).toUpperCase() + texto.slice(1) : texto;
}

function nomePaciente(props: any) {
  return Array.isArray(props?.pacientes) ? props.pacientes[0]?.nome : props?.pacientes?.nome;
}

/** Sem o nome, o cadastro é de uma unidade da rede em que a pessoa não entra: a consulta é daqui, a ficha é de lá. */
function rotuloPaciente(registro: RegistroAgenda): string {
  return nomePaciente(registro) || (registro.paciente_id ? 'Paciente de outra unidade' : 'Paciente');
}

function nomeProfissional(props: any): string | undefined {
  return Array.isArray(props?.profissionais) ? props.profissionais[0]?.nome : props?.profissionais?.nome;
}

function corStatus(status?: string) {
  if (status === 'concluido') return 'bg-emerald-500';
  if (status === 'fiado') return 'bg-amber-500';
  if (status === 'cancelado') return 'bg-rose-500';
  if (status === 'faltou') return 'bg-orange-400';
  return 'bg-neutral-900';
}

function MenuFiltro({
  rotulo,
  valor,
  opcoes,
  onChange,
  cheio = false,
  alto = false,
}: {
  rotulo: string;
  valor: string;
  opcoes: { value: string; label: string }[];
  onChange: (valor: string) => void;
  cheio?: boolean;
  /** Barra de toque (celular e tablet): botão e opções com 40px de altura. */
  alto?: boolean;
}) {
  const botao = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [aberto, setAberto] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 180, maxHeight: 240 });
  useFecharComEsc(aberto, () => setAberto(false));
  const ativo = valor !== 'todos';
  const titulo = ativo ? (opcoes.find((opcao) => opcao.value === valor)?.label || rotulo) : rotulo;

  function abrir() {
    const rect = botao.current?.getBoundingClientRect();
    if (!rect) return;
    // O menu para acima da barra flutuante do celular: atrás dela, o toque na última opção caía na navegação.
    const fim = window.innerHeight - (window.innerWidth < 1024 ? BARRA_CELULAR : 0);
    const abaixo = fim - rect.bottom;
    const acima = rect.top;
    const abreAbaixo = abaixo >= 160 || abaixo >= acima;
    const maxHeight = Math.max(120, Math.min(240, (abreAbaixo ? abaixo : acima) - 12));
    const width = Math.max(rect.width, 180);
    setPos({
      top: abreAbaixo ? rect.bottom + 4 : Math.max(8, rect.top - maxHeight - 4),
      // Em tela estreita o menu é mais largo que o botão: não pode sair pela direita.
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      width,
      maxHeight,
    });
    setAberto((atual) => !atual);
  }

  useEffect(() => {
    if (!aberto) return;
    const fechar = (event: Event) => {
      const alvo = event.target as Node | null;
      if (alvo && menu.current?.contains(alvo)) return;
      setAberto(false);
    };
    window.addEventListener('scroll', fechar, true);
    window.addEventListener('resize', fechar);
    return () => {
      window.removeEventListener('scroll', fechar, true);
      window.removeEventListener('resize', fechar);
    };
  }, [aberto]);

  return (
    <>
      <button
        ref={botao}
        type="button"
        onClick={abrir}
        title={ativo ? titulo : undefined}
        className={`relative inline-flex ${alto ? 'h-10' : 'h-8'} items-center rounded-md border bg-white text-sm text-neutral-700 hover:bg-neutral-50 ${cheio ? 'w-full min-w-0' : ''} ${ativo ? 'border-red-500' : 'border-neutral-200'}`}
      >
        <span className={`invisible inline-flex items-center gap-1.5 px-2.5 ${cheio ? 'min-w-0 overflow-hidden' : ''}`}>
          <ChevronDown size={13} />
          {rotulo}
        </span>
        <span className="absolute inset-0 flex items-center gap-1.5 px-2.5">
          <ChevronDown size={13} className={`shrink-0 text-neutral-500 transition-transform ${aberto ? 'rotate-180' : ''}`} />
          <span className="truncate">{titulo}</span>
        </span>
      </button>
      {aberto && typeof document !== 'undefined' && createPortal(
        <>
          {/* Acima da barra flutuante do celular (z-[110]), como o MenuPontos: tocar nela com o menu aberto só fecha o menu. */}
          <button type="button" aria-label="Fechar filtro" className="fixed inset-0 z-[120] cursor-default" onClick={() => setAberto(false)} />
          <div
            ref={menu}
            className="fixed z-[121] overflow-y-auto overscroll-contain rounded-md border border-neutral-200 bg-white py-1"
            style={{ top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxHeight }}
            onWheel={(event) => event.stopPropagation()}
          >
            {opcoes.map((opcao) => (
              <button
                key={opcao.value}
                type="button"
                onClick={() => { onChange(opcao.value); setAberto(false); }}
                className={`block w-full px-3 ${alto ? 'py-2.5' : 'py-1.5'} text-left text-sm hover:bg-neutral-50 ${valor === opcao.value ? 'font-medium text-neutral-900' : 'text-neutral-600'}`}
              >
                {opcao.label}
              </button>
            ))}
          </div>
        </>,
        document.body,
      )}
    </>
  );
}

export default function Agenda() {
  const searchParams = useSearchParams();
  const pacientePreSelecionado = searchParams?.get('paciente');
  const { activeClinicId, loading: clinicLoading, clinicaNome, clinics: clinicasContexto, falhaAoCarregar, listaConfirmada, refreshClinics } = useClinica();
  const clinicaFiltro =
    !activeClinicId || activeClinicId === 'all' ? 'todas' : String(activeClinicId);
  const [events, setEvents] = useState<any[]>([]);
  const [eu, setEu] = useState<PessoaDaAgenda | null>(null);
  const [equipe, setEquipe] = useState<ProfissionalDaAgenda[]>([]);
  // Marcar e editar usam o mesmo popup (components/agenda/ModalNovoAgendamento). null = fechado.
  const [formulario, setFormulario] = useState<AberturaAgendamento | null>(null);
  const [lembretesAbertos, setLembretesAbertos] = useState(true);
  const [modoLocal, setModoLocal] = useState(false);
  const [lembretesPendentes, setLembretesPendentes] = useState<LembreteAgendamento[]>([]);
  const [lembretesLoading, setLembretesLoading] = useState(false);
  const [lembretesFalharam, setLembretesFalharam] = useState(false);
  /** Lembretes em que a pessoa tocou e ainda não disse se mandou. */
  const [tocados, setTocados] = useState<LembretesTocados>({});
  const [visao, setVisao] = useState<Visao>('semana');
  const [cursor, setCursor] = useState(() => new Date());
  const [busca, setBusca] = useState('');
  const [filtroStatus, setFiltroStatus] = useState('todos');
  const [filtroProfissional, setFiltroProfissional] = useState('todos');
  const [agora, setAgora] = useState(() => new Date());
  const gradeHorasRef = useRef<HTMLDivElement>(null);
  const gradeMesRef = useRef<HTMLDivElement>(null);
  /** Quantas linhas cabem em cada dia do mês. */
  const [linhasNoMes, setLinhasNoMes] = useState(3);
  // Celular: busca e filtros ficam recolhidos para a grade do dia caber na tela.
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);
  // Os agendamentos na tela ainda são de outra janela (primeira carga, troca de mês ou de clínica).
  const [carregandoJanela, setCarregandoJanela] = useState(false);
  /** O que não deu para ler, com a frase da tela. Fica até dar certo: uma agenda vazia sem isto parece agenda livre. */
  const [falha, setFalha] = useState<string | null>(null);
  const [equipeFalhou, setEquipeFalhou] = useState(false);
  /** Hora da última leitura que deu certo, quando as conferências de minuto em minuto estão falhando. */
  const [desatualizadaDesde, setDesatualizadaDesde] = useState<string | null>(null);
  const ultimaLeituraRef = useRef(0);
  const [aviso, setAviso] = useState<string | null>(null);
  const avisoTimer = useRef<number | null>(null);
  const montadoRef = useRef(true);
  const cargaEventosRef = useRef(0);
  const janelaCarregadaRef = useRef<string | null>(null);
  const cargaLembretesRef = useRef(0);
  // Clínica (ou "todas") da lista de lembretes na tela.
  const lembretesEscopoRef = useRef<string | null>(null);
  const visaoEscolhida = useRef(false);
  // Quantas consultas a janela tem no banco e a última mudança nela: diz se alguém marcou ou mudou algo.
  const marcaRef = useRef('');

  // A carga só depende do mês do cursor e das clínicas no escopo: trocar de dia dentro do mês não busca de novo.
  const chaveMes = `${cursor.getFullYear()}-${cursor.getMonth()}`;
  const escopoClinicas = clinicaFiltro !== 'todas'
      ? clinicaFiltro
      : clinicasContexto.map((c) => String(c.id)).join(',');
  // De quem é a agenda que aparece, clínica por clínica (lib/agendaAcesso.ts).
  const escopo = useMemo(() => {
      if (!eu) return null;
      if (clinicaFiltro === 'todas') return escopoDaAgenda(eu, clinicasContexto);
      return escopoDaAgenda(eu, [clinicasContexto.find((c) => String(c.id) === clinicaFiltro) ?? { id: clinicaFiltro }]);
  }, [eu, clinicaFiltro, clinicasContexto]);
  const chaveEscopo = escopo ? `${escopo.inteiras.join(',')}|${escopo.soMinhas.join(',')}` : '';
  const profissionais = useMemo(() => (eu && escopo ? profissionaisDaAgenda(equipe, eu, escopo) : []), [equipe, eu, escopo]);

  useEffect(() => {
      montadoRef.current = true;
      return () => { montadoRef.current = false; };
  }, []);

  // No telefone a agenda abre no dia. Roda uma vez, antes da primeira pintura,
  // e nunca passa por cima da visão que a pessoa escolheu.
  useLayoutEffect(() => {
      if (visaoEscolhida.current) return;
      if (!window.matchMedia(CONSULTA_CELULAR).matches) return;
      setVisao('dia');
      setLembretesAbertos(false);
  }, []);

  // Numa janela baixa cabia uma consulta por dia e o "+N" ficava cortado: o dia cheio parecia ter uma só.
  useLayoutEffect(() => {
      const grade = gradeMesRef.current;
      if (visao !== 'mes' || !grade) return;
      // 36px do número do dia com as folgas; 22px por consulta.
      const medir = () => setLinhasNoMes(Math.min(6, Math.max(1, Math.floor((grade.clientHeight / 6 - 36) / 22))));
      medir();
      const observador = new ResizeObserver(medir);
      observador.observe(grade);
      return () => observador.disconnect();
  }, [visao]);

  useEffect(() => {
      if (!clinicLoading) inicializar();
  }, [clinicLoading]);

  useEffect(() => { if (chaveEscopo) carregarEventos(); }, [chaveEscopo, chaveMes]);

  // Filtro de profissional que não atende na clínica escolhida agora esconderia a agenda inteira dela.
  useEffect(() => {
      if (filtroProfissional !== 'todos' && equipe.length > 0 && !profissionais.some((p) => String(p.id) === filtroProfissional)) setFiltroProfissional('todos');
  }, [equipe, profissionais, filtroProfissional]);

  useEffect(() => {
      let ativo = true;
      modoDados().then((modo) => { if (ativo) setModoLocal(modo === 'local'); }).catch(() => undefined);
      return () => { ativo = false; };
  }, []);

  useEffect(() => { if (chaveEscopo) carregarLembretes(); }, [chaveEscopo]);

  async function carregarLembretes() {
      if (!eu || !escopo) return;
      // Só a carga mais recente grava. Na troca de clínica, a da anterior (2 consultas por agendamento, em série)
      // terminava depois da nova e deixava os lembretes da outra clínica na tela.
      const carga = ++cargaLembretesRef.current;
      const atual = () => montadoRef.current && carga === cargaLembretesRef.current;
      // Lista de outra clínica sai já, sem esperar a carga nova.
      if (lembretesEscopoRef.current !== chaveEscopo) {
          lembretesEscopoRef.current = chaveEscopo;
          setLembretesPendentes([]);
      }
      setLembretesLoading(true);
      try {
          const ids = [...escopo.inteiras, ...escopo.soMinhas];
          const [deAmanha, minhas] = await Promise.all([buscarAgendamentosLembrete24h(ids), minhasDeAmanha()]);
          if (!atual()) return;
          const visiveis = deAmanha.filter((ag) => escopo.inteiras.includes(String(ag.clinica_id)) || minhas.has(String(ag.id)));
          const pendentes: LembreteAgendamento[] = [];
          for (const cid of ids) {
              pendentes.push(...await filtrarPendentesLembrete(cid, visiveis));
              if (!atual()) return;
          }
          setLembretesPendentes(pendentes);
          setLembretesFalharam(false);
      } catch (erro) {
          if (!atual()) return;
          console.error('[agenda] lembretes não carregados:', erro);
          setLembretesFalharam(true);
      } finally {
          // A carga que perdeu a vez não mexe no indicador: quem cuida dele é a mais recente.
          if (atual()) setLembretesLoading(false);
      }
  }

  const quemSou = eu?.profissionalId;
  useEffect(() => { if (quemSou !== undefined) setTocados(lerTocados(quemSou)); }, [quemSou]);
  // Na volta da conversa a pergunta fica à vista, também no celular, onde o quadro começa fechado.
  const temPergunta = lembretesPendentes.some((ag) => canalTocado(tocados, ag) !== null);
  useEffect(() => { if (temPergunta) setLembretesAbertos(true); }, [temPergunta]);

  /** Abriu a conversa, o e-mail ou o SMS. Só a pessoa sabe se mandou: a consulta fica na lista até ela dizer. */
  function tocouNoLembrete(ag: LembreteAgendamento, canal: CanalDoLembrete) {
      setTocados(anotarToque(quemSou ?? '', ag.id, { canal, consulta: ag.data_hora }));
  }

  async function mandouLembrete(ag: LembreteAgendamento, canal: CanalDoLembrete) {
      const marcou = await marcarLembreteEnviado(ag.clinica_id, ag.id, canal).catch(() => false);
      if (!marcou) {
          avisar('Não foi possível marcar o lembrete como enviado. Confira a internet e tente de novo.');
          return;
      }
      setTocados(anotarToque(quemSou ?? '', ag.id, null));
      setLembretesPendentes((prev) => prev.filter((x) => x.id !== ag.id));
  }

  /** Onde a pessoa vê só a própria agenda, os lembretes também são só os dela: a lista traz nome e telefone de paciente. */
  async function minhasDeAmanha(): Promise<Set<string>> {
      if (!eu || !escopo?.soMinhas.length) return new Set();
      const amanha = somarDias(inicioDoDia(new Date()), 1);
      const { data, error } = await tabelas.from('agendamentos').select('id')
          .in('clinica_id', escopo.soMinhas).eq('profissional_id', eu.profissionalId)
          .gte('data_hora', amanha.toISOString()).lt('data_hora', somarDias(amanha, 1).toISOString());
      if (error) throw error;
      return new Set(((data || []) as { id: number | string }[]).map((linha) => String(linha.id)));
  }

  const prefillAplicado = useRef(false);

  // Link com ?paciente=: abre o popup uma vez, com o paciente escolhido.
  useEffect(() => {
      if (prefillAplicado.current || !pacientePreSelecionado || clinicLoading) return;
      prefillAplicado.current = true;
      setFormulario({ pacienteId: pacientePreSelecionado });
  }, [pacientePreSelecionado, clinicLoading]);

  // Revalida quando o Action Hub criar/quitar agendamentos in-place.
  // O mês entra nas dependências para o ouvinte recarregar a janela do cursor atual, e não a de quando foi registrado.
  useEffect(() => {
      // Consulta cancelada, remarcada ou marcada para amanhã também muda a lista de lembretes.
      function handle() { if (chaveEscopo) { carregarEventos(); carregarLembretes(); } }
      window.addEventListener('ortus:agenda-changed', handle);
      return () => window.removeEventListener('ortus:agenda-changed', handle);
  }, [chaveEscopo, chaveMes]);

  async function inicializar() {
      void carregarEquipe();
      try {
          const pessoa = await lerPessoaDaAgenda();
          if (!montadoRef.current) return;
          setEu(pessoa);
          setFalha(null);
      } catch (erro) {
          // Sem saber quem está usando, não dá para decidir de quem é a agenda: nada aparece, e a tela diz por quê.
          if (montadoRef.current) setFalha(fraseDeErro(erro, 'Não foi possível abrir a agenda.'));
      }
  }

  /** Equipe das clínicas da pessoa. Se a leitura falhar, fica a que já estava. */
  async function carregarEquipe() {
      try {
          const lista = await fetchUserEquipe({ exigir: true });
          if (!montadoRef.current) return;
          setEquipeFalhou(false);
          setEquipe(lista.filter((p) => p.is_super_admin !== true).map((p) => ({
              id: p.id, nome: p.nome, foto_url: p.foto_url, clinicas: (p.clinicas || []).map((c) => String(c.id)),
          })));
      } catch (erro) {
          console.error('[agenda] equipe não carregada:', erro);
          if (montadoRef.current) setEquipeFalhou(true);
      }
  }

  /** Tentar de novo: o botão do aviso, a volta da internet e a conferência de minuto em minuto. */
  function tentarDeNovo(silencioso = false) {
      if (!silencioso && (falhaAoCarregar || clinicasContexto.length === 0)) void refreshClinics();
      if (!eu) { void inicializar(); return; }
      if (equipeFalhou) void carregarEquipe();
      void carregarEventos({ silencioso });
      if (lembretesFalharam) void carregarLembretes();
  }

  /**
   * Carrega só a janela do mês do cursor. Antes vinha a tabela inteira numa
   * consulta só, e o PostgREST cortava em 1000 linhas sem avisar.
   */
  async function carregarEventos({ silencioso = false }: { silencioso?: boolean } = {}) {
      if (!eu || !escopo) return;
      // Cargas que se sobrepõem (troca rápida de mês, salvar seguido do aviso de mudança): só a mais recente grava o estado.
      const carga = ++cargaEventosRef.current;
      const atual = () => montadoRef.current && carga === cargaEventosRef.current;
      const janela = janelaDoMes(cursor);
      const chaveCarga = `${chaveEscopo}|${janela.inicio}`;
      if (janelaCarregadaRef.current !== chaveCarga) {
          setCarregandoJanela(true);
          // Troca de clínica: as consultas da anterior saem já, para não ficarem tocáveis sob o nome da nova.
          // Na troca de mês, no mesmo escopo, as antigas ficam na tela até a carga nova chegar.
          if (!janelaCarregadaRef.current?.startsWith(`${chaveEscopo}|`)) {
              janelaCarregadaRef.current = null;
              setEvents([]);
          }
      }

      let modo: 'local' | 'nuvem' = 'nuvem';
      try {
          modo = await modoDados();
          if (!atual()) return;
          const lista = modo === 'local'
              ? await buscarEventosLocal(janela)
              : await buscarEventosNuvem(janela, atual);
          if (!lista || !atual()) return;
          janelaCarregadaRef.current = chaveCarga;
          ultimaLeituraRef.current = Date.now();
          setEvents(lista);
          setCarregandoJanela(false);
          setFalha(null);
          setDesatualizadaDesde(null);
      } catch (erro) {
          if (!atual()) return;
          // O que está na tela só fica se for desta mesma janela; de outra, sai para não passar por agenda do período.
          if (janelaCarregadaRef.current !== chaveCarga) {
              janelaCarregadaRef.current = null;
              setEvents([]);
          }
          setCarregandoJanela(false);
          // Releitura que a pessoa não pediu: a agenda que já está na tela continua, sem aviso.
          if (silencioso && janelaCarregadaRef.current === chaveCarga) return;
          // Falha de rede, sessão vencida e recusa do banco viram frase: o texto técnico do erro não chega à tela.
          setFalha(fraseDeErro(erro, modo === 'local' ? 'Não foi possível carregar a agenda deste computador.' : 'Não foi possível carregar a agenda.'));
      }
  }

  const recortes: Recorte[] = [
      { clinicas: escopo?.inteiras ?? [], profissional: null },
      { clinicas: escopo?.soMinhas ?? [], profissional: eu?.profissionalId ?? '' },
  ].filter((recorte) => recorte.clinicas.length > 0);

  /** Os filtros da janela, iguais na carga e na conferência de minuto em minuto. */
  function filtrarJanela(query: any, janela: JanelaAgenda, recorte: Recorte) {
      const q = query.gte('data_hora', janela.inicio).lt('data_hora', janela.fim).in('clinica_id', recorte.clinicas);
      return recorte.profissional === null ? q : q.eq('profissional_id', recorte.profissional);
  }

  /** Nuvem: lê a janela em blocos, até acabar. Devolve null quando outra carga passou na frente. */
  async function buscarEventosNuvem(janela: JanelaAgenda, atual: () => boolean): Promise<EventoAgenda[] | null> {
      const partes = await Promise.all(recortes.map((recorte) => lerRecorteNuvem(janela, recorte, atual)));
      const registros: RegistroAgenda[] = [];
      for (const parte of partes) {
          if (!parte) return null;
          registros.push(...parte.registros);
      }
      marcaRef.current = partes.map((parte) => parte?.marca).join(';');
      return registros
          .filter((e) => e.tipo_registro !== 'debito_manual' && e.observacoes !== 'Débito manual')
          .map((e) => ({
              id: e.id,
              title: `${nomePaciente(e)} - ${e.procedimento}`,
              start: e.data_hora,
              end: fimDaConsulta(e),
              extendedProps: e,
              backgroundColor: 'transparent',
              borderColor: 'transparent'
          }));
  }

  async function lerRecorteNuvem(janela: JanelaAgenda, recorte: Recorte, atual: () => boolean): Promise<{ registros: RegistroAgenda[]; marca: string } | null> {
      // O nome do profissional vem junto: quem saiu da clínica não está na equipe, e a consulta dele continua valendo.
      const colunas = '*, pacientes(nome), clinicas(nome, cor_tema), profissionais(nome)';
      const porId = new Map<string, RegistroAgenda>();
      let recebidas = 0;
      let total: number | null = null;
      let acabou = false;
      for (let bloco = 0; !acabou && bloco < MAX_BLOCOS_AGENDA; bloco += 1) {
          // O total vem junto do primeiro bloco: com ele a parada não depende do teto de linhas do servidor.
          let query = bloco === 0
              ? tabelas.from('agendamentos').select(colunas, { count: 'exact' })
              : tabelas.from('agendamentos').select(colunas);
          query = filtrarJanela(query, janela, recorte);
          // Ordem estável (data e depois id): sem ela a paginação pode repetir ou pular linha.
          const { data, error, count } = await query
              .order('data_hora', { ascending: true })
              .order('id', { ascending: true })
              .range(recebidas, recebidas + BLOCO_AGENDA - 1);
          if (!atual()) return null;
          // Bloco que falha derruba a carga inteira: metade da agenda na tela passaria por agenda completa.
          // O erro sobe inteiro, com o código, para virar frase na tela.
          if (error) throw error;
          if (!Array.isArray(data)) throw new Error('A agenda veio em formato inesperado.');
          if (bloco === 0 && typeof count === 'number') total = count;
          const linhas = data as RegistroAgenda[];
          linhas.forEach((linha) => porId.set(String(linha.id), linha));
          recebidas += linhas.length;
          acabou = linhas.length === 0 || (total !== null ? recebidas >= total : linhas.length < BLOCO_AGENDA);
      }
      if (!acabou) throw Object.assign(new Error('Há consultas demais para mostrar de uma vez. Escolha uma clínica só.'), { code: 'P0001' });

      const registros = Array.from(porId.values());
      const ultima = registros.reduce((maior, r) => (String(r.updated_at || '') > maior ? String(r.updated_at) : maior), '');
      return { registros, marca: `${total ?? registros.length}|${ultima}` };
  }

  /**
   * A recepção deixa a agenda aberta o dia todo. De minuto em minuto, e ao voltar para a aba, uma consulta de uma
   * linha diz se alguém marcou ou mudou algo; a janela só é lida de novo quando mudou. No aplicativo o banco é do
   * próprio computador, e reler é barato.
   */
  async function conferirMudancas() {
      if (document.visibilityState !== 'visible') return;
      const janela = janelaDoMes(cursor);
      // A última leitura falhou: tenta de novo sozinha.
      if (!eu || falha || equipeFalhou) tentarDeNovo(true);
      if (!eu || falha || janelaCarregadaRef.current !== `${chaveEscopo}|${janela.inicio}`) return;
      if (modoLocal) { await carregarEventos({ silencioso: true }); return; }
      const lidas = await Promise.all(recortes.map((recorte) => filtrarJanela(
          tabelas.from('agendamentos').select('id, updated_at', { count: 'exact' }), janela, recorte,
      ).order('updated_at', { ascending: false }).limit(1))) as { data: { updated_at?: string }[] | null; count: number | null; error: unknown }[];
      if (!montadoRef.current) return;
      if (lidas.some((l) => l.error || typeof l.count !== 'number')) {
          // Uma falha solta não diz nada; parada por minutos, a agenda na tela pode estar velha.
          if (Date.now() - ultimaLeituraRef.current > 3 * 60_000) setDesatualizadaDesde(horaDe(ultimaLeituraRef.current));
          return;
      }
      ultimaLeituraRef.current = Date.now();
      setDesatualizadaDesde(null);
      if (lidas.map((l) => `${l.count}|${l.data?.[0]?.updated_at ?? ''}`).join(';') !== marcaRef.current) await carregarEventos({ silencioso: true });
  }
  const conferirRef = useRef(conferirMudancas);
  useEffect(() => { conferirRef.current = conferirMudancas; });
  useEffect(() => {
      const conferir = () => void conferirRef.current();
      const id = window.setInterval(conferir, 60_000);
      window.addEventListener('online', conferir);
      return () => { window.clearInterval(id); window.removeEventListener('online', conferir); };
  }, []);
  useAoVoltar(() => void conferirMudancas());
  useAoVoltar(() => { void carregarLembretes(); void carregarEquipe(); }, 10 * 60_000);

  async function resolverClinicasLocal(): Promise<{ id: string | number; nome: string }[]> {
      if (clinicasContexto.length > 0) {
          return clinicasContexto.map((c) => ({ id: c.id, nome: getClinicLabel(c) }));
      }
      const cache = await lerSessaoCacheUI();
      return (cache?.clinicas || []).map((c) => ({ id: c.id, nome: c.nome }));
  }

  /** Desktop: a mesma janela, lida do SQLite. Quem chama trata o erro e a corrida. */
  async function buscarEventosLocal(janela: JanelaAgenda): Promise<EventoAgenda[]> {
      const clinicasAtivas = await resolverClinicasLocal();
      const agendamentos = (await Promise.all(recortes.map((recorte) => {
          const filtros: FiltroLocal[] = [
              { col: 'clinica_id', op: 'in', valor: recorte.clinicas },
              { col: 'data_hora', op: 'gte', valor: janela.inicio },
              { col: 'data_hora', op: 'lt', valor: janela.fim },
          ];
          if (recorte.profissional !== null) filtros.push({ col: 'profissional_id', op: 'eq', valor: recorte.profissional });
          return listar<AgendamentoLocal>('agendamentos', { filtros, ordem: [{ col: 'data_hora', asc: true }] });
      }))).flat();

      const idsPacientes = Array.from(new Set(
          agendamentos
              .map((a) => a.paciente_id)
              .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ));
      // Em pedaços: com a lista inteira num filtro só, um mês movimentado estourava o limite do SQLite e a agenda não abria.
      const pacientesRelacionados: PacienteAgenda[] = [];
      for (let i = 0; i < idsPacientes.length; i += BLOCO_IDS_LOCAL) {
          pacientesRelacionados.push(...await listar<PacienteAgenda>('pacientes', {
              filtros: [{ col: 'id', op: 'in', valor: idsPacientes.slice(i, i + BLOCO_IDS_LOCAL) }],
          }));
      }
      const mapaPacientes = new Map(pacientesRelacionados.map((p) => [String(p.id), p]));
      const mapaClinicas = new Map(clinicasAtivas.map((c) => [String(c.id), c.nome]));
      const equipeLocal = await listar<{ id: number; nome: string }>('profissionais', {}).catch(() => []);
      const mapaProfissionais = new Map(equipeLocal.map((p) => [String(p.id), p.nome]));

      return agendamentos
        .filter((e) => e.tipo_registro !== 'debito_manual' && e.observacoes !== 'Débito manual')
        .map((e) => {
          const paciente = mapaPacientes.get(String(e.paciente_id));
          const nomeClinica = mapaClinicas.get(String(e.clinica_id)) || clinicaNome;
          return {
            id: e.id,
            title: `${paciente?.nome ?? ''} - ${e.procedimento}`,
            start: e.data_hora,
            end: fimDaConsulta(e),
            extendedProps: {
              ...e,
              clinica_id: e.clinica_id != null ? String(e.clinica_id) : null,
              profissional_id: e.profissional_id != null ? String(e.profissional_id) : null,
              pacientes: paciente ? { nome: paciente.nome } : null,
              clinicas: { nome: nomeClinica, cor_tema: null },
              profissionais: { nome: mapaProfissionais.get(String(e.profissional_id)) },
            },
            backgroundColor: 'transparent',
            borderColor: 'transparent',
          };
        });
  }

  function abrirNoDia(dia: Date, hora = '08:00', profissionalId?: string) {
      // Em "Todas as clínicas", a coluna de quem atende numa unidade só já diz a clínica.
      const atendeEm = profissionalId ? profissionais.find((p) => String(p.id) === profissionalId)?.clinicas || [] : [];
      setFormulario({
          data: chaveLocal(dia),
          hora,
          profissionalId,
          clinicaId: atendeEm.length === 1 ? atendeEm[0] : undefined,
          aceitaPassado: true,
      });
  }

  function abrirEvento(registro: RegistroAgenda) {
      setFormulario({ agendamento: registro });
  }

  function avisar(mensagem: string) {
      setAviso(mensagem);
      if (avisoTimer.current) window.clearTimeout(avisoTimer.current);
      // Frase comprida (recebimento com comissão, por exemplo) fica mais tempo.
      avisoTimer.current = window.setTimeout(() => setAviso(null), Math.max(2600, mensagem.length * 60));
  }

  function abrirNovoAgendamento() {
      setFormulario({});
  }

  // Celular: quem está olhando um dia à frente marca nesse dia; hoje ou dia que já passou seguem abrindo em hoje.
  function abrirNovoNoDiaVisto() {
      const umDiaSo = visao === 'dia' || visao === 'profissionais';
      if (umDiaSo && inicioDoDia(cursor) > inicioDoDia(new Date())) abrirNoDia(cursor);
      else abrirNovoAgendamento();
  }

  function escolherVisao(proxima: Visao) {
      visaoEscolhida.current = true;
      setVisao(proxima);
  }

  const cardShell = 'rounded-xl bg-white';

  const eventosVisiveis = useMemo(() => {
    const termo = semAcento(busca).trim();
    return events.filter((evento) => {
      const props = evento.extendedProps || {};
      if (termo && !semAcento(`${nomePaciente(props) || ''} ${props.procedimento || ''}`).includes(termo)) return false;
      if (filtroStatus !== 'todos' && (props.status || 'agendado') !== filtroStatus) return false;
      if (filtroProfissional !== 'todos' && String(props.profissional_id || '') !== filtroProfissional) return false;
      return true;
    });
  }, [events, busca, filtroStatus, filtroProfissional]);

  const eventosPorDia = useMemo(() => {
    const mapa = new Map<string, any[]>();
    eventosVisiveis.forEach((evento) => {
      const chave = chaveLocal(new Date(evento.start));
      const lista = mapa.get(chave) || [];
      lista.push(evento);
      mapa.set(chave, lista);
    });
    mapa.forEach((lista) => lista.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()));
    return mapa;
  }, [eventosVisiveis]);

  // Compromissos marcados direto no Google Agenda dos profissionais (só início e
  // fim, lidos da nuvem pela rotina do servidor). Aparecem como "ocupado" na
  // grade; sem internet, não aparecem. Lidos para o mês do cursor.
  const [ocupadosGoogle, setOcupadosGoogle] = useState<OcupadoGoogle[]>([]);
  const idsDaEquipe = useMemo(
    () => profissionais.map((p) => Number(p.id)).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b).join(','),
    [profissionais],
  );
  useEffect(() => {
    let vivo = true;
    const carregar = async () => {
      const ids = idsDaEquipe ? idsDaEquipe.split(',').map(Number) : [];
      const [ano, mes] = chaveMes.split('-').map(Number);
      const janela = janelaDoMes(new Date(ano, mes, 1));
      // Falhou: fica o que já estava na grade. Apagar faria o horário parecer livre.
      const lista = await bloqueiosNoPeriodo(ids, new Date(janela.inicio), new Date(janela.fim)).catch(() => null);
      if (vivo && lista) setOcupadosGoogle(lista.map((b, indice) => ({ ...b, chave: `${b.profissional_id}-${b.inicio}-${indice}` })));
    };
    void carregar();
    const recarregar = () => void carregar();
    window.addEventListener('ortus:google-atualizado', recarregar);
    return () => { vivo = false; window.removeEventListener('ortus:google-atualizado', recarregar); };
  }, [chaveMes, idsDaEquipe]);

  // Um compromisso que atravessa a meia-noite (viagem, férias) ocupa todos os dias em que cai.
  const ocupadosPorDia = useMemo(() => {
    const mapa = new Map<string, OcupadoGoogle[]>();
    ocupadosGoogle.forEach((ocupado) => {
      if (filtroProfissional !== 'todos' && String(ocupado.profissional_id) !== filtroProfissional) return;
      const fim = new Date(ocupado.fim);
      for (let dia = inicioDoDia(new Date(ocupado.inicio)); dia < fim; dia = somarDias(dia, 1)) {
        const chave = chaveLocal(dia);
        mapa.set(chave, [...(mapa.get(chave) || []), ocupado]);
      }
    });
    return mapa;
  }, [ocupadosGoogle, filtroProfissional]);
  /** Todas as horas em que o compromisso cai, e não só a do começo: na seguinte o horário parecia livre. */
  const ocupadosNaHora = (dia: Date, hora: number, profissionalId?: string) => {
    const de = inicioDoDia(dia).setHours(hora);
    return (ocupadosPorDia.get(chaveLocal(dia)) || []).filter((ocupado) =>
      new Date(ocupado.inicio).getTime() < de + UMA_HORA && new Date(ocupado.fim).getTime() > de
      && (profissionalId === undefined || String(ocupado.profissional_id) === profissionalId));
  };
  /** Consultas que começaram antes desta hora e ainda ocupam parte dela. */
  const continuamNaHora = (lista: EventoAgenda[], dia: Date, hora: number) => {
    const de = inicioDoDia(dia).setHours(hora);
    return lista.filter((evento) => new Date(evento.start).getTime() < de && new Date(evento.end).getTime() > de && ocupaHorario(evento.extendedProps));
  };

  const gradeMostraAgora = visao === 'semana'
    ? agora >= inicioSemana(cursor) && agora < somarDias(inicioSemana(cursor), 7)
    : (visao === 'dia' || visao === 'profissionais') && mesmoDia(cursor, agora);

  const horasGrade = useMemo(() => {
    let min = 7;
    let max = 20;
    const periodos = [
      ...eventosVisiveis.map((evento) => ({ inicio: new Date(evento.start), fim: new Date(evento.end) })),
      // Compromisso de dia inteiro não abre a grade da meia-noite às 23h: pinta só as horas que ela já mostra.
      ...ocupadosGoogle.map((ocupado) => ({ inicio: new Date(ocupado.inicio), fim: new Date(ocupado.fim) }))
        .filter(({ inicio, fim }) => fim.getTime() - inicio.getTime() < 12 * UMA_HORA),
    ];
    periodos.forEach(({ inicio, fim }) => {
      const hora = inicio.getHours();
      if (Number.isNaN(hora)) return;
      // A última hora em que ainda há consulta também entra.
      const ultimo = new Date(fim.getTime() - 1);
      const ate = mesmoDia(inicio, ultimo) ? ultimo.getHours() : 23;
      if (hora < min) min = hora;
      if (ate > max) max = ate;
    });
    // A hora atual entra na grade mesmo de madrugada ou depois das 20h, senão o traço some.
    if (gradeMostraAgora) {
      const horaAgora = agora.getHours();
      if (horaAgora < min) min = horaAgora;
      if (horaAgora > max) max = horaAgora;
    }
    return Array.from({ length: Math.max(max - min + 1, 1) }, (_, indice) => min + indice);
  }, [eventosVisiveis, ocupadosGoogle, gradeMostraAgora, agora]);

  useEffect(() => {
    const id = window.setInterval(() => setAgora(new Date()), 30000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (visao !== 'semana' && visao !== 'dia' && visao !== 'profissionais') return;
    const grade = gradeHorasRef.current;
    const linha = grade?.querySelector('[data-agora]') as HTMLElement | null;
    if (!grade || !linha) return;
    const gradeRect = grade.getBoundingClientRect();
    const linhaRect = linha.getBoundingClientRect();
    grade.scrollTop += linhaRect.top - gradeRect.top - grade.clientHeight / 2;
    // Também quando a janela termina de carregar: os agendamentos esticam as linhas e tiravam o "agora" do meio da grade.
  }, [visao, cursor, carregandoJanela]);

  const hoje = inicioDoDia(new Date());
  const titulo = visao === 'dia' || visao === 'profissionais'
    ? capitalizar(cursor.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' }))
    : visao === 'semana'
      ? `${inicioSemana(cursor).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })} – ${somarDias(inicioSemana(cursor), 6).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' })}`
      : `${capitalizar(cursor.toLocaleDateString('pt-BR', { month: 'long' }))} ${cursor.getFullYear()}`;

  function mover(direcao: -1 | 1) {
    const proxima = new Date(cursor);
    if (visao === 'dia' || visao === 'profissionais') proxima.setDate(proxima.getDate() + direcao);
    else if (visao === 'semana') proxima.setDate(proxima.getDate() + direcao * 7);
    else {
      // Mês e Lista: o dia fica limitado ao fim do mês de destino. Só com setMonth, 31/01 virava 03/03
      // (pulava fevereiro) e 31/12 voltando um mês virava 01/12 (não saía do mês).
      const dia = proxima.getDate();
      proxima.setDate(1);
      proxima.setMonth(proxima.getMonth() + direcao);
      const ultimoDia = new Date(proxima.getFullYear(), proxima.getMonth() + 1, 0).getDate();
      proxima.setDate(Math.min(dia, ultimoDia));
    }
    setCursor(proxima);
  }

  // Funções, e não componentes: criado dentro da tela, um componente é outro a cada desenho, e o botão era trocado no meio
  // do clique (ou perdia o foco do teclado) sempre que a agenda se atualizava.
  function chipEvento(evento: any) {
    const props = evento.extendedProps || {};
    const periodo = `${horaDoIso(evento.start)}–${horaDoIso(evento.end)}`;
    return (
      <button
        key={evento.id}
        type="button"
        onClick={(event) => { event.stopPropagation(); abrirEvento(props); }}
        title={[periodo, rotuloPaciente(props), props.procedimento, props.encaixe ? 'encaixe' : ''].filter(Boolean).join(' · ')}
        className="flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left text-[11px] text-neutral-700 hover:bg-neutral-100 max-md:min-h-10 max-md:gap-2 max-md:px-2 max-md:py-1.5 max-md:text-sm"
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${corStatus(props.status)}`} />
        {/* No celular o chip só aparece na visão Dia, com a largura toda: o nome quebra a linha em vez de ser cortado. */}
        <span className={`truncate max-md:whitespace-normal max-md:break-words ${props.status === 'cancelado' ? 'line-through text-neutral-400' : ''}`}>
          {/* Na coluna estreita vai só o começo, para caber o nome; o fim está no dia, na lista e ao passar o mouse. */}
          <span className="text-neutral-400">{visao === 'dia' ? periodo : horaDoIso(evento.start)}</span> {rotuloPaciente(props)}
          {props.procedimento ? <span className="text-neutral-500 md:hidden"> · {props.procedimento}</span> : null}
        </span>
      </button>
    );
  }

  /** Hora seguinte ainda tomada por uma consulta que começou antes: sem isto ela parecia livre. */
  function chipContinua(evento: EventoAgenda) {
    return (
      <button
        key={`continua-${evento.id}`}
        type="button"
        onClick={(event) => { event.stopPropagation(); abrirEvento(evento.extendedProps); }}
        className="flex w-full min-w-0 items-center rounded bg-neutral-50 px-1 py-0.5 text-left text-[11px] text-neutral-500 hover:bg-neutral-100 max-md:min-h-10 max-md:px-2 max-md:text-sm"
      >
        <span className="truncate max-md:whitespace-normal">até {horaDoIso(evento.end)} · {rotuloPaciente(evento.extendedProps)}</span>
      </button>
    );
  }

  /** Horário ocupado no Google: só aparece, não abre nada (nem o "novo agendamento" da célula). */
  function chipOcupadoGoogle(ocupado: OcupadoGoogle, comNome: boolean) {
    const nome = comNome ? String(profissionais.find((p) => Number(p.id) === ocupado.profissional_id)?.nome || '').trim().split(/\s+/)[0] : '';
    return (
      <div
        key={ocupado.chave}
        onClick={(event) => event.stopPropagation()}
        title="Compromisso marcado direto no Google Agenda do profissional"
        className="flex w-full min-w-0 cursor-default items-center gap-1 rounded border border-dashed border-neutral-300 bg-neutral-50 px-1 py-0.5 text-[11px] text-neutral-500 max-md:min-h-10 max-md:gap-2 max-md:px-2 max-md:py-1.5 max-md:text-sm"
      >
        <CalendarDays size={11} className="shrink-0" aria-hidden />
        <span className="truncate max-md:whitespace-normal">
          {horaDoIso(ocupado.inicio)}–{horaDoIso(ocupado.fim)} {nome ? `${nome}: ` : ''}ocupado no Google
        </span>
      </div>
    );
  }

  // Celular: uma linha tocável por agendamento, com o nome inteiro e o procedimento embaixo.
  function renderLinhaCelular(evento: EventoAgenda) {
    const props = evento.extendedProps;
    const status = props.status || 'agendado';
    const rotuloStatus = status === 'agendado' ? '' : STATUS_OPCOES.find((opcao) => opcao.value === status)?.label || '';
    return (
      <button
        key={evento.id}
        type="button"
        onClick={() => abrirEvento(props)}
        className="flex min-h-11 w-full items-start gap-3 border-t border-neutral-100 px-3 py-2.5 text-left active:bg-neutral-50"
      >
        <span className="w-11 shrink-0 text-sm tabular-nums text-neutral-500">
          {horaDoIso(evento.start)}
          <span className="block text-xs text-neutral-400">{horaDoIso(evento.end)}</span>
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block break-words text-sm font-medium ${status === 'cancelado' ? 'text-neutral-400 line-through' : 'text-neutral-900'}`}>{rotuloPaciente(props)}</span>
          <span className="block break-words text-xs text-neutral-500">{[props.procedimento, rotuloStatus, props.encaixe ? 'Encaixe' : ''].filter(Boolean).join(' · ')}</span>
        </span>
        <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${corStatus(status)}`} />
      </button>
    );
  }

  // Celular: os agendamentos de um dia sob um cabeçalho que leva à visão Dia e tem o atalho de marcar nesse dia.
  function renderDiaCelular(dia: Date, lista: EventoAgenda[]) {
    const rotuloDia = capitalizar(dia.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }));
    return (
      <section key={chaveLocal(dia)} className="border-b border-neutral-200 last:border-b-0">
        <div className="sticky top-0 z-[1] flex items-center gap-1 bg-neutral-50 pl-3 pr-1">
          <button
            type="button"
            onClick={() => { setCursor(dia); escolherVisao('dia'); }}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium text-neutral-900"
          >
            <span className="min-w-0 break-words">{rotuloDia}</span>
            {mesmoDia(dia, hoje) && <span className="shrink-0 rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-semibold text-white">Hoje</span>}
          </button>
          <button
            type="button"
            aria-label={`Novo agendamento em ${rotuloDia}`}
            onClick={() => abrirNoDia(dia)}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-neutral-600 active:bg-neutral-200"
          >
            <Plus size={18} />
          </button>
        </div>
        {lista.length === 0
          ? <p className="border-t border-neutral-100 px-3 py-3 text-sm text-neutral-400">{listaVazia('Sem agendamentos.')}</p>
          : lista.map((evento) => renderLinhaCelular(evento))}
      </section>
    );
  }

  const diasMes = Array.from({ length: 42 }, (_, indice) => somarDias(inicioSemana(new Date(cursor.getFullYear(), cursor.getMonth(), 1)), indice));
  const diasSemana = Array.from({ length: 7 }, (_, indice) => somarDias(inicioSemana(cursor), indice));
  const visoes: { id: Visao; label: string; Icone: typeof Calendar }[] = [
    { id: 'dia', label: 'Dia', Icone: Clock },
    { id: 'semana', label: 'Semana', Icone: LayoutGrid },
    { id: 'mes', label: 'Mês', Icone: Calendar },
    { id: 'lista', label: 'Lista', Icone: List },
    { id: 'profissionais', label: 'Profissionais', Icone: Users },
  ];

  function dentroDoPeriodo(data: Date) {
    if (visao === 'dia' || visao === 'profissionais') return mesmoDia(data, cursor);
    if (visao === 'semana') {
      const inicio = inicioSemana(cursor);
      return data >= inicio && data < somarDias(inicio, 7);
    }
    return data.getMonth() === cursor.getMonth() && data.getFullYear() === cursor.getFullYear();
  }

  const colunasProfissional = profissionais.filter((profissional) => filtroProfissional === 'todos' || String(profissional.id) === filtroProfissional);

  const eventosLista = eventosVisiveis
    .filter((evento) => dentroDoPeriodo(new Date(evento.start)))
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

  const semUnidades = !clinicLoading && clinicasContexto.length === 0 && !listaConfirmada;
  const recadoDaCarga = falha
    ?? (semUnidades && falhaAoCarregar ? 'Não foi possível carregar as unidades. Confira a internet: o Ortus tenta de novo sozinho.' : null)
    ?? (semUnidades && modoLocal ? 'Os dados da clínica ainda estão chegando a este computador.' : null)
    ?? (desatualizadaDesde ? `Sem conexão: a agenda na tela é das ${desatualizadaDesde} e pode ter mudado.` : null)
    ?? (equipeFalhou && equipe.length === 0 ? 'Não foi possível carregar a equipe. A visão Profissionais e o filtro ficam incompletos.' : null)
    ?? (lembretesFalharam ? 'Não foi possível carregar os lembretes de amanhã.' : null);

  /** Sem a leitura não há "sem agendamentos" para dizer. */
  const listaVazia = (texto: string) => (falha ? 'Agenda não carregada.' : !eu || carregandoJanela ? 'Carregando…' : texto);

  const temFiltroAtivo = busca.trim() !== '' || filtroStatus !== 'todos' || filtroProfissional !== 'todos';

  const campoBusca = (
    <div className="relative">
      <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
      <input
        value={busca}
        onChange={(event) => setBusca(event.target.value)}
        placeholder="Buscar paciente ou procedimento..."
        aria-label="Buscar paciente ou procedimento"
        className="h-10 w-full rounded-md border border-neutral-200 bg-white pl-9 pr-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
      />
    </div>
  );

  // Celular, visões de um dia só: a semana do cursor num toque. Substitui o cabeçalho de um dia.
  const faixaSemana = (
    <div className="grid shrink-0 grid-cols-7 border-b border-neutral-200 md:hidden">
      {diasSemana.map((dia) => {
        const selecionado = mesmoDia(dia, cursor);
        const ehHoje = mesmoDia(dia, hoje);
        const temAgendamento = (eventosPorDia.get(chaveLocal(dia)) || []).length > 0;
        const rotuloDia = capitalizar(dia.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }));
        return (
          <button
            key={chaveLocal(dia)}
            type="button"
            onClick={() => setCursor(dia)}
            aria-pressed={selecionado}
            aria-current={ehHoje ? 'date' : undefined}
            aria-label={`${rotuloDia}${ehHoje ? ', hoje' : ''}${temAgendamento ? ', com agendamentos' : ''}`}
            className="flex min-h-[3.75rem] min-w-0 flex-col items-center justify-center gap-0.5 py-1"
          >
            <span className={`text-[11px] font-medium ${ehHoje ? 'text-amber-600' : 'text-neutral-400'}`}>{LETRAS_DIA[dia.getDay()]}</span>
            <span
              className={`flex h-8 w-8 items-center justify-center rounded-full text-sm ${
                selecionado
                  ? `font-semibold text-white ${ehHoje ? 'bg-amber-500' : 'bg-neutral-900'}`
                  : ehHoje
                    ? 'font-semibold text-amber-600 ring-1 ring-inset ring-amber-500'
                    : 'text-neutral-800'
              }`}
            >
              {dia.getDate()}
            </span>
            <span className={`h-1 w-1 rounded-full ${temAgendamento ? 'bg-neutral-500' : 'bg-transparent'}`} />
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-x-hidden overflow-y-hidden px-2.5 py-2.5 font-poppins sm:px-3 sm:py-3 md:px-4 md:py-3.5 max-md:overflow-y-auto">
      <Aviso mensagem={aviso} />
      <header className="relative mb-2 shrink-0 space-y-2 md:mb-3 md:space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">
          {titulo}
          <span className="hidden text-neutral-400 md:inline"> · {clinicaNome}</span>
        </h1>

        <div className="max-md:hidden">{campoBusca}</div>

        {/* Barra de toque (celular e tablet): tudo com 40px de altura. */}
        <div className="flex flex-wrap items-center gap-2 lg:hidden">
          <div className="inline-flex shrink-0 items-center gap-1">
            <button type="button" aria-label="Anterior" onClick={() => mover(-1)} className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50">
              <ChevronLeft size={16} />
            </button>
            <button type="button" onClick={() => setCursor(new Date())} className="h-10 rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-700 hover:bg-neutral-50">
              Hoje
            </button>
            <button type="button" aria-label="Próximo" onClick={() => mover(1)} className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50">
              <ChevronRight size={16} />
            </button>
          </div>
          {/* Celular: busca e filtros abrem por este botão, para a grade do dia ficar com a altura da tela. */}
          <div className="ml-auto inline-flex shrink-0 items-center gap-2 md:hidden">
            <button
              type="button"
              onClick={() => setFiltrosAbertos((aberto) => !aberto)}
              aria-expanded={filtrosAbertos}
              aria-label={temFiltroAtivo ? 'Busca e filtros (há filtro ativo)' : 'Busca e filtros'}
              className={`relative inline-flex h-10 w-10 items-center justify-center rounded-md border bg-white ${filtrosAbertos ? 'border-neutral-900 text-neutral-900' : 'border-neutral-200 text-neutral-600'}`}
            >
              <SlidersHorizontal size={16} />
              {temFiltroAtivo && <span aria-hidden className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-500" />}
            </button>
            {clinicaFiltro !== 'todas' && <BotaoSenha clinicaId={Number(clinicaFiltro)} />}
            <button
              type="button"
              onClick={abrirNovoNoDiaVisto}
              aria-label="Novo agendamento"
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800"
            >
              <Plus size={16} className="shrink-0" />
              Novo
            </button>
          </div>
          {/* No celular ocupa a linha inteira (cinco opções ao lado das setas ficavam com menos de 40px); no tablet divide a linha com as setas. */}
          <SegmentedControl
            size="md"
            className="w-full bg-white [&>button]:alvo-toque md:w-auto md:min-w-0 md:flex-1"
            value={visao}
            onChange={escolherVisao}
            options={visoes.map(({ id, label, Icone }) => ({
              value: id,
              ariaLabel: label,
              label: (
                <>
                  <Icone size={14} className="shrink-0 max-sm:h-4 max-sm:w-4" />
                  <span className="hidden truncate text-xs sm:inline">{label}</span>
                </>
              ),
            }))}
          />
          {filtrosAbertos && <div className="w-full md:hidden">{campoBusca}</div>}
          <div className={`flex w-full items-center gap-2 ${filtrosAbertos ? '' : 'max-md:hidden'}`}>
            {(filtroStatus !== 'todos' || filtroProfissional !== 'todos') && (
              <button
                type="button"
                aria-label="Limpar filtros"
                onClick={() => { setFiltroStatus('todos'); setFiltroProfissional('todos'); }}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-red-200 bg-white text-red-500"
              >
                <X size={16} />
              </button>
            )}
            <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_minmax(0,1fr)]">
              <MenuFiltro cheio alto rotulo="Status" valor={filtroStatus} onChange={setFiltroStatus} opcoes={STATUS_OPCOES} />
              <MenuFiltro
                cheio
                alto
                rotulo="Profissional"
                valor={filtroProfissional}
                onChange={setFiltroProfissional}
                opcoes={[{ value: 'todos', label: 'Todos' }, ...profissionais.map((profissional) => ({ value: String(profissional.id), label: profissional.nome }))]}
              />
              <button
                type="button"
                onClick={abrirNovoAgendamento}
                className="inline-flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-2 text-sm font-medium text-white hover:bg-neutral-800 max-md:hidden"
              >
                <Plus size={14} className="shrink-0" />
                <span className="truncate">Novo</span>
              </button>
            </div>
            {clinicaFiltro !== 'todas' && (
              <BotaoSenha clinicaId={Number(clinicaFiltro)} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-40 max-md:hidden" />
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 max-lg:hidden">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1">
              <button type="button" aria-label="Anterior" onClick={() => mover(-1)} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50">
                <ChevronLeft size={16} />
              </button>
              <button type="button" onClick={() => setCursor(new Date())} className="h-8 rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-700 hover:bg-neutral-50">
                Hoje
              </button>
              <button type="button" aria-label="Próximo" onClick={() => mover(1)} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50">
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(filtroStatus !== 'todos' || filtroProfissional !== 'todos') && (
              <button
                type="button"
                aria-label="Limpar filtros"
                onClick={() => { setFiltroStatus('todos'); setFiltroProfissional('todos'); }}
                className="inline-flex h-8 w-8 items-center justify-center text-red-500"
              >
                <X size={16} />
              </button>
            )}
            <MenuFiltro rotulo="Status" valor={filtroStatus} onChange={setFiltroStatus} opcoes={STATUS_OPCOES} />
            <MenuFiltro
              rotulo="Profissional"
              valor={filtroProfissional}
              onChange={setFiltroProfissional}
              opcoes={[{ value: 'todos', label: 'Todos' }, ...profissionais.map((profissional) => ({ value: String(profissional.id), label: profissional.nome }))]}
            />
            <SegmentedControl
              fit
              className="shrink-0 bg-white"
              value={visao}
              onChange={escolherVisao}
              options={visoes.map(({ id, label, Icone }) => ({
                value: id,
                ariaLabel: label,
                label: (
                  <>
                    <Icone size={14} />
                    <span className="hidden sm:inline">{label}</span>
                  </>
                ),
              }))}
            />
            {clinicaFiltro !== 'todas' && (
              <BotaoSenha clinicaId={Number(clinicaFiltro)} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-40" />
            )}
            <button
              type="button"
              onClick={abrirNovoAgendamento}
                className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-neutral-900 bg-neutral-900 px-3 text-sm font-medium text-white hover:bg-neutral-800"
            >
              <Plus size={14} />
              Novo agendamento
            </button>
          </div>
        </div>

        {lembretesPendentes.length > 0 && (
          <section className={`${cardShell} border border-amber-200/80 bg-amber-50/80 p-3 sm:p-4`}>
            <button
              type="button"
              onClick={() => setLembretesAbertos((v) => !v)}
              aria-expanded={lembretesAbertos}
              className="flex w-full items-center justify-between gap-2 text-left max-md:min-h-10"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-amber-700">
                  <Bell size={18} />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-amber-950">Lembretes 24h</p>
                  <p className="truncate text-xs text-amber-800/90">
                    {`${lembretesPendentes.length} consulta(s) amanhã`}
                  </p>
                </div>
              </div>
              <ChevronDown size={18} className={`shrink-0 text-amber-800 transition-transform ${lembretesAbertos ? 'rotate-180' : ''}`} />
            </button>
            {lembretesAbertos && !lembretesLoading && lembretesPendentes.length > 0 && (
              <div className="mt-3 max-h-36 space-y-2 overflow-y-auto">
                {lembretesPendentes.map((ag) => {
                  const canal = canalTocado(tocados, ag);
                  return (
                    <LinhaDeLembrete
                      key={ag.id}
                      lembrete={ag}
                      pergunta={canal !== null}
                      onTocar={(aberto) => tocouNoLembrete(ag, aberto)}
                      onMandou={async () => { if (canal) await mandouLembrete(ag, canal); }}
                      onAindaNao={() => setTocados(anotarToque(quemSou ?? '', ag.id, null))}
                    />
                  );
                })}
              </div>
            )}
          </section>
        )}

        {recadoDaCarga && (
          <p role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {recadoDaCarga}
            <button type="button" onClick={() => tentarDeNovo()} className="alvo-toque font-medium underline underline-offset-2">Tentar de novo</button>
          </p>
        )}

        <AvisoGoogleAgenda clinicaIds={escopoClinicas} />
        {eu && !eu.donoPlataforma && <AvisoDeFuso clinicaIds={escopoClinicas} agora={agora} />}

        {/* Sem bloquear a tela: só avisa que os agendamentos do período ainda estão chegando. */}
        {carregandoJanela && (
          <span role="status" aria-label="Carregando agendamentos" className="pointer-events-none absolute inset-x-0 -bottom-1.5 h-0.5 animate-pulse rounded-full bg-neutral-400 md:-bottom-2" />
        )}
      </header>

      {visao === 'mes' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-md:min-h-[20rem]">
          <div className="grid shrink-0 grid-cols-7 border-b border-neutral-200">
            {DIAS_CURTOS.map((dia) => (
              <div key={dia} className="py-2 text-center text-xs font-medium text-neutral-500">{dia}</div>
            ))}
          </div>
          <div ref={gradeMesRef} className="grid min-h-[280px] w-full min-w-0 flex-1 grid-cols-7 grid-rows-6">
            {diasMes.map((dia, indice) => {
              const lista = eventosPorDia.get(chaveLocal(dia)) || [];
              const fora = dia.getMonth() !== cursor.getMonth();
              // Se não cabem todas, a última linha é a que diz quantas faltam.
              const cabem = lista.length <= linhasNoMes ? lista.length : linhasNoMes - 1;
              return (
                <div
                  key={`${chaveLocal(dia)}-${indice}`}
                  onClick={() => {
                    // Celular: a célula só tem espaço para pontos; o toque leva ao dia, onde os nomes cabem.
                    if (window.matchMedia(CONSULTA_CELULAR).matches) {
                      setCursor(dia);
                      escolherVisao('dia');
                      return;
                    }
                    abrirNoDia(dia);
                  }}
                  className={`flex min-h-0 min-w-0 cursor-pointer flex-col overflow-hidden p-1 text-left hover:bg-neutral-50 max-md:items-center md:p-1.5 ${indice % 7 !== 6 ? 'border-r border-neutral-200' : ''} ${indice < 35 ? 'border-b border-neutral-200' : ''}`}
                >
                  <span className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs md:text-sm ${mesmoDia(dia, hoje) ? 'bg-amber-500 font-semibold text-white' : fora ? 'text-neutral-300' : 'text-neutral-700'}`}>{dia.getDate()}</span>
                  <div className="mt-0.5 min-h-0 space-y-0.5 overflow-hidden max-md:hidden">
                    {lista.slice(0, cabem).map((evento) => chipEvento(evento))}
                    {lista.length > cabem && (
                      <button
                        type="button"
                        aria-label={`Ver as ${lista.length} consultas do dia ${dia.getDate()}`}
                        onClick={(event) => { event.stopPropagation(); setCursor(dia); escolherVisao('dia'); }}
                        className={`rounded px-1 text-[11px] hover:bg-neutral-100 hover:text-neutral-900 ${cabem === 0 ? 'text-neutral-700' : 'text-neutral-400'}`}
                      >
                        {cabem === 0 ? `${lista.length} consultas` : `+${lista.length - cabem}`}
                      </button>
                    )}
                  </div>
                  {lista.length > 0 && (
                    <div className="mt-1 flex flex-wrap justify-center gap-0.5 md:hidden">
                      {lista.slice(0, 3).map((evento) => (
                        <span key={evento.id} className={`h-1.5 w-1.5 rounded-full ${corStatus(evento.extendedProps?.status)}`} />
                      ))}
                      {lista.length > 3 && <span className="text-[9px] leading-none text-neutral-400">+{lista.length - 3}</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Celular: a semana vira lista por dia. Sete colunas só cabiam rolando para o lado e cortando os nomes. */}
      {visao === 'semana' && (
        <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-neutral-200 bg-white max-md:min-h-[15rem] md:hidden">
          {diasSemana.map((dia) => renderDiaCelular(dia, eventosPorDia.get(chaveLocal(dia)) || []))}
        </div>
      )}

      {(visao === 'semana' || visao === 'dia') && (
        <div className={`flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white ${visao === 'semana' ? 'max-md:hidden' : 'max-md:min-h-[15rem]'}`}>
          {visao === 'dia' && faixaSemana}
          <div ref={gradeHorasRef} className="relative min-h-0 w-full min-w-0 flex-1 overflow-x-clip overflow-y-auto [scrollbar-gutter:stable]">
            <div className={`sticky top-0 z-10 grid w-full min-w-0 border-b border-neutral-200 bg-white ${visao === 'dia' ? 'grid-cols-[3.25rem_minmax(0,1fr)] max-md:hidden' : 'grid-cols-[3.25rem_repeat(7,minmax(0,1fr))]'}`}>
              <div />
              {(visao === 'dia' ? [inicioDoDia(cursor)] : diasSemana).map((dia) => (
                <div key={chaveLocal(dia)} className="min-w-0 py-2 text-center">
                  <div className="text-[11px] text-neutral-400">{DIAS_CURTOS[dia.getDay()]}</div>
                  <div className={`mx-auto flex h-6 w-6 items-center justify-center rounded-full text-sm ${mesmoDia(dia, hoje) ? 'bg-amber-500 font-semibold text-white' : 'text-neutral-800'}`}>{dia.getDate()}</div>
                </div>
              ))}
            </div>
            {horasGrade.map((hora) => {
              const dias = visao === 'dia' ? [inicioDoDia(cursor)] : diasSemana;
              const rotulo = `${String(hora).padStart(2, '0')}:00`;
              const mostraAgora = gradeMostraAgora && agora.getHours() === hora;
              return (
                <div key={hora} className="relative min-h-12 w-full min-w-0 border-b border-neutral-100 last:border-b-0">
                  <div className={`grid min-h-12 w-full min-w-0 ${visao === 'dia' ? 'grid-cols-[3.25rem_minmax(0,1fr)]' : 'grid-cols-[3.25rem_repeat(7,minmax(0,1fr))]'}`}>
                  <div className="px-1 pt-1 text-right text-[11px] text-neutral-400">{rotulo}</div>
                  {dias.map((dia) => {
                    const lista = (eventosPorDia.get(chaveLocal(dia)) || []).filter((evento) => new Date(evento.start).getHours() === hora);
                    return (
                      <div
                        key={`${chaveLocal(dia)}-${hora}`}
                        onClick={() => abrirNoDia(dia, rotulo)}
                        className="relative min-h-12 min-w-0 cursor-pointer overflow-hidden border-l border-neutral-100 p-0.5 hover:bg-neutral-50"
                      >
                        {ocupadosNaHora(dia, hora).map((ocupado) => chipOcupadoGoogle(ocupado, filtroProfissional === 'todos'))}
                        {continuamNaHora(eventosPorDia.get(chaveLocal(dia)) || [], dia, hora).map((evento) => chipContinua(evento))}
                        {lista.map((evento) => chipEvento(evento))}
                      </div>
                    );
                  })}
                  </div>
                  {mostraAgora && <LinhaAgora minutos={agora.getMinutes()} />}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {visao === 'profissionais' && (() => {
        const dia = inicioDoDia(cursor);
        const doDia = eventosPorDia.get(chaveLocal(dia)) || [];
        const temSemProfissional = doDia.some((evento) => !evento.extendedProps?.profissional_id);
        // Quem saiu da clínica (ou não é da equipe) e ainda tem consulta no dia ganha uma coluna, senão ela sumia da visão.
        // Antes de a equipe chegar não dá para dizer que alguém é de fora.
        const equipePronta = equipe.length > 0;
        const foraDaEquipe = new Map<string, { id: string; nome: string; foto_url: null; fora: boolean }>();
        doDia.forEach((evento) => {
          const id = String(evento.extendedProps?.profissional_id || '');
          if (!id || foraDaEquipe.has(id) || colunasProfissional.some((p) => String(p.id) === id)) return;
          foraDaEquipe.set(id, { id, nome: nomeProfissional(evento.extendedProps) || (equipePronta ? 'Fora da equipe' : 'Profissional'), foto_url: null, fora: equipePronta });
        });
        const colunas: any[] = [
          ...colunasProfissional,
          ...foraDaEquipe.values(),
          ...(temSemProfissional ? [{ id: '', nome: 'Sem profissional', foto_url: null }] : []),
        ];
        const grade = `3.25rem repeat(${Math.max(colunas.length, 1)}, minmax(8.5rem, 1fr))`;
        return (
          <>
          {/* Celular: um bloco por profissional com os agendamentos do dia. As colunas lado a lado só cabiam rolando para o lado. */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-md:min-h-[15rem] md:hidden">
            {faixaSemana}
            <div className="min-h-0 flex-1 overflow-y-auto">
              {colunas.length === 0 ? (
                <p className="px-4 py-10 text-center text-sm text-neutral-400">Nenhum profissional nesta clínica.</p>
              ) : colunas.map((profissional) => {
                const nome = profissional.nome || 'Profissional';
                const lista: EventoAgenda[] = doDia.filter((evento) => String(evento.extendedProps?.profissional_id || '') === String(profissional.id || ''));
                return (
                  <section key={profissional.id || 'sem'} className="border-b border-neutral-200 last:border-b-0">
                    <div className="sticky top-0 z-[1] flex items-center gap-1 bg-neutral-50 pl-3 pr-1">
                      <p className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-sm font-medium text-neutral-900">
                        <span className="min-w-0 break-words">{nome}</span>
                        <span className="shrink-0 text-xs font-normal tabular-nums text-neutral-400">{lista.length}</span>
                        {profissional.fora && <span className="shrink-0 text-xs font-normal text-amber-700">fora da equipe</span>}
                      </p>
                      {!profissional.fora && <button
                        type="button"
                        aria-label={profissional.id ? `Novo agendamento para ${nome}` : 'Novo agendamento sem profissional'}
                        onClick={() => abrirNoDia(dia, '08:00', profissional.id ? String(profissional.id) : undefined)}
                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-neutral-600 active:bg-neutral-200"
                      >
                        <Plus size={18} />
                      </button>}
                    </div>
                    {lista.length === 0
                      ? <p className="border-t border-neutral-100 px-3 py-3 text-sm text-neutral-400">{listaVazia('Sem agendamentos.')}</p>
                      : lista.map((evento) => renderLinhaCelular(evento))}
                    {profissional.id && (ocupadosPorDia.get(chaveLocal(dia)) || [])
                      .filter((ocupado) => String(ocupado.profissional_id) === String(profissional.id))
                      .map((ocupado) => (
                        <div key={ocupado.chave} className="border-t border-neutral-100 px-3 py-1.5">
                          {chipOcupadoGoogle(ocupado, false)}
                        </div>
                      ))}
                  </section>
                );
              })}
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-md:hidden">
            <div className="min-h-0 flex-1 overflow-auto">
              <div className="min-w-max">
                <div className="grid shrink-0 border-b border-neutral-200" style={{ gridTemplateColumns: grade }}>
                  <div className="sticky left-0 z-[5] bg-white" />
                  {colunas.length === 0 ? (
                    <div className="px-3 py-4 text-center text-sm text-neutral-400">Nenhum profissional nesta clínica.</div>
                  ) : colunas.map((profissional: any) => {
                    const nome = profissional.nome || 'Profissional';
                    const partes = nome.trim().split(/\s+/);
                    const iniciais = ((partes[0]?.[0] || '') + (partes[1]?.[0] || '')).toUpperCase();
                    return (
                      <div key={profissional.id || 'sem'} className="flex min-w-[8.5rem] flex-col items-center gap-1 px-2 py-2">
                        <span className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-full bg-neutral-100 text-[10px] font-semibold text-neutral-500">
                          {profissional.foto_url ? <img src={profissional.foto_url} alt="" className="h-full w-full object-cover" /> : iniciais || '—'}
                        </span>
                        <span className="w-full truncate text-center text-xs font-medium text-neutral-800">{nome}</span>
                        {profissional.fora && <span className="text-[11px] text-amber-700">fora da equipe</span>}
                      </div>
                    );
                  })}
                </div>
                <div ref={gradeHorasRef}>
                  {horasGrade.map((hora) => {
                    const rotulo = `${String(hora).padStart(2, '0')}:00`;
                    const mostraAgora = gradeMostraAgora && agora.getHours() === hora;
                    return (
                      <div key={hora} className="relative min-h-12 border-b border-neutral-100 last:border-b-0">
                        <div className="grid min-h-12" style={{ gridTemplateColumns: grade }}>
                        <div className="sticky left-0 z-[5] bg-white px-1 pt-1 text-right text-[11px] text-neutral-400">{rotulo}</div>
                        {(colunas.length ? colunas : [null]).map((profissional: any, indice: number) => {
                          const daColuna = profissional
                            ? doDia.filter((evento) => String(evento.extendedProps?.profissional_id || '') === String(profissional.id || ''))
                            : [];
                          const lista = daColuna.filter((evento) => new Date(evento.start).getHours() === hora);
                          return (
                            <div
                              key={profissional?.id || indice}
                              onClick={() => profissional && !profissional.fora && abrirNoDia(dia, rotulo, profissional.id ? String(profissional.id) : undefined)}
                              className="relative min-h-12 min-w-[8.5rem] cursor-pointer border-l border-neutral-100 p-0.5 hover:bg-neutral-50"
                            >
                              {profissional?.id ? ocupadosNaHora(dia, hora, String(profissional.id)).map((ocupado) => chipOcupadoGoogle(ocupado, false)) : null}
                              {continuamNaHora(daColuna, dia, hora).map((evento) => chipContinua(evento))}
                              {lista.map((evento) => chipEvento(evento))}
                            </div>
                          );
                        })}
                        </div>
                        {mostraAgora && <LinhaAgora minutos={agora.getMinutes()} />}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
          </>
        );
      })()}

      {visao === 'lista' && (
        <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-neutral-200 bg-white max-md:min-h-[15rem]">
          {eventosLista.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-neutral-400">{listaVazia('Nenhum agendamento neste período.')}</p>
          ) : (
            <>
              {/* Celular: agrupado por dia, com o nome inteiro. A linha única cortava o nome e escondia o procedimento. */}
              <div className="md:hidden">
                {eventosLista
                  .reduce<{ dia: Date; lista: EventoAgenda[] }[]>((grupos, evento) => {
                    const dia = inicioDoDia(new Date(evento.start));
                    const ultimo = grupos[grupos.length - 1];
                    if (ultimo && mesmoDia(ultimo.dia, dia)) ultimo.lista.push(evento);
                    else grupos.push({ dia, lista: [evento] });
                    return grupos;
                  }, [])
                  .map(({ dia, lista }) => renderDiaCelular(dia, lista))}
              </div>
              {eventosLista.map((evento) => {
                const props = evento.extendedProps || {};
                const data = new Date(evento.start);
                return (
                  <button
                    key={evento.id}
                    type="button"
                    onClick={() => abrirEvento(props)}
                    className="flex w-full items-center gap-3 border-b border-neutral-100 px-4 py-2.5 text-left last:border-b-0 hover:bg-neutral-50 max-md:hidden"
                  >
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${corStatus(props.status)}`} />
                    <span className="w-40 shrink-0 text-sm tabular-nums text-neutral-500">{data.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })} · {horaDoIso(evento.start)}–{horaDoIso(evento.end)}</span>
                    <span className={`min-w-0 truncate text-sm text-neutral-900 ${props.status === 'cancelado' ? 'line-through text-neutral-400' : ''}`}>{rotuloPaciente(props)}</span>
                    <span className="hidden min-w-0 truncate text-sm text-neutral-500 sm:block">{[props.procedimento, props.encaixe ? 'Encaixe' : ''].filter(Boolean).join(' · ')}</span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      )}

      <ModalNovoAgendamento
        open={formulario !== null}
        {...(formulario ?? {})}
        onClose={() => setFormulario(null)}
        onSaved={avisar}
      />
    </div>
  );
}