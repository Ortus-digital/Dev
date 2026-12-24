'use client';
import { useState, useEffect, useCallback, cloneElement, type ReactElement, type PointerEvent as ReactPointerEvent } from 'react';
import { Search, Plus, LayoutGrid, List as ListIcon, Phone, ChevronRight, Filter, AlertCircle, Calendar, X, Smile, ArrowUpDown, Check } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { usePatientActionModal } from '@/components/PatientActionModal';
import { useClinica, getClinicLabel } from '@/app/context/ClinicaContext';
import { modoDados } from '@/lib/local/cliente';
import { useListaPacientes } from '@/lib/listaPacientes';
import type { FiltrosPacientes, SituacaoPaciente } from '@/lib/filtroPacientes';
import { useAoVoltar } from '@/components/ui/useAoVoltar';
import CustomSelect from '@/components/ui/CustomSelect';
import { opcoesDeClinica } from '@/components/ui/opcoesDeClinica';
import Aviso from '@/components/ui/Aviso';
import ModalPedidoProtese from '@/components/proteses/ModalPedidoProtese';
import SegmentedControl from '@/components/ui/SegmentedControl';
import Modal from '@/components/ui/Modal';
import PatientContactButtons from '@/components/PatientContactButtons';
import FotoPaciente from '@/components/FotoPaciente';
import { buildDocumentoContexto } from '@/lib/documentVariables';

function DicaAcao({ label, children }: { label: string; children: ReactElement<{ onPointerDown?: (e: ReactPointerEvent) => void }> }) {
  const [visivel, setVisivel] = useState(false);
  return (
    // Em tela de toque o navegador simula o "mouse em cima" depois do toque e a dica ficava presa na tela.
    <span className="relative inline-flex" onMouseEnter={() => setVisivel(window.matchMedia('(hover: hover)').matches)} onMouseLeave={() => setVisivel(false)}>
      {cloneElement(children, {
        onPointerDown: (e: ReactPointerEvent) => {
          setVisivel(false);
          children.props.onPointerDown?.(e);
        },
      })}
      {visivel && (
        <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md bg-neutral-900 px-2 py-1 text-[11px] font-medium text-white">
          {label}
        </span>
      )}
    </span>
  );
}

export default function Pacientes() {
  const { activeClinicId, activeClinic, loading: clinicLoading, clinics, falhaAoCarregar, listaConfirmada, refreshClinics } = useClinica();
  const [modoLocal, setModoLocal] = useState(false);
  useEffect(() => { void modoDados().then((modo) => setModoLocal(modo === 'local')); }, []);
  const [visualizacao, setVisualizacao] = useState('lista');
  const [busca, setBusca] = useState('');

  // Filtros
  const [filtroClinica, setFiltroClinica] = useState(() =>
    activeClinicId ? (activeClinicId === 'all' ? 'todas' : activeClinicId) : 'todas'
  );
  const [filtroStatus, setFiltroStatus] = useState<'todos' | SituacaoPaciente>('todos');
  const [filtroDebito, setFiltroDebito] = useState(false);
  const [filtroSemConsulta, setFiltroSemConsulta] = useState<number | null>(null);
  const [filtroProcedimento, setFiltroProcedimento] = useState('');
  const [showFiltros, setShowFiltros] = useState(false);
  const [folhaFiltros, setFolhaFiltros] = useState(false);
  const [ordenacao, setOrdenacao] = useState<FiltrosPacientes['ordem']>({ campo: 'nome', dir: 'asc' });

  const router = useRouter();
  const { openQuickCapture } = usePatientActionModal();
  const [protese, setProtese] = useState<{ id: string; nome: string; clinica_id: number | null } | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  // No aplicativo a lista abre mesmo sem unidade resolvida: o banco do computador só tem as da pessoa.
  const lista = useListaPacientes(
    clinics.map((c) => String(c.id)),
    { termo: busca, clinica: String(filtroClinica), situacao: filtroStatus, comDebito: filtroDebito, semConsultaDias: filtroSemConsulta, procedimento: filtroProcedimento, ordem: ordenacao },
    modoLocal || (!clinicLoading && !!activeClinicId && clinics.length > 0),
  );
  const { recarregar } = lista;

  // Sincroniza filtro de clínica com contexto global
  useEffect(() => {
      if (activeClinicId) setFiltroClinica(activeClinicId === 'all' ? 'todas' : activeClinicId);
  }, [activeClinicId]);

  /** Atalho da busca do topo ("Pacientes com débito"): a lista fica só com ele, como quando se chega de outra tela. */
  const aplicarAtalho = useCallback((filtro: string | null) => {
      if (filtro !== 'debito' && filtro !== 'sem30') return;
      setBusca(''); setFiltroStatus('todos'); setFiltroProcedimento('');
      setFiltroDebito(filtro === 'debito');
      setFiltroSemConsulta(filtro === 'sem30' ? 30 : null);
      setShowFiltros(true);
  }, []);
  // Com a tela já aberta só o endereço muda, e ela não é montada de novo.
  const filtroDoEndereco = useSearchParams().get('filtro');
  useEffect(() => { aplicarAtalho(filtroDoEndereco); }, [filtroDoEndereco, aplicarAtalho]);
  // O mesmo atalho outra vez (depois de limpar os filtros) não muda nem o endereço: a busca avisa.
  useEffect(() => {
      const ouvir = (evento: Event) => aplicarAtalho((evento as CustomEvent<string>).detail);
      window.addEventListener('ortus:filtrar-pacientes', ouvir);
      return () => window.removeEventListener('ortus:filtrar-pacientes', ouvir);
  }, [aplicarAtalho]);

  // Cadastro, consulta marcada ou situação mudada em outro lugar (busca do topo, popup de agendamento).
  useEffect(() => {
      window.addEventListener('ortus:paciente-changed', recarregar);
      window.addEventListener('ortus:agenda-changed', recarregar);
      return () => {
          window.removeEventListener('ortus:paciente-changed', recarregar);
          window.removeEventListener('ortus:agenda-changed', recarregar);
      };
  }, [recarregar]);
  useAoVoltar(recarregar, 5 * 60_000);

  function novoPaciente() {
      // Quick Capture: abre o modal de cadastro rápido. Se houver filtro de clínica ativo,
      // pré-seleciona-o para o INSERT. Após cadastrar, a UI desliza para o Hub de Ações.
      openQuickCapture(filtroClinica !== 'todas' ? filtroClinica : null);
  }

  function alternarOrdem(campo: 'nome' | 'plano' | 'status') {
      setOrdenacao((atual) => atual.campo === campo
          ? { campo, dir: atual.dir === 'asc' ? 'desc' : 'asc' }
          : { campo, dir: 'asc' });
  }

  const filtrosAtivos = filtroStatus !== 'todos' || filtroDebito || filtroSemConsulta !== null || filtroProcedimento || filtroClinica !== (activeClinicId === 'all' ? 'todas' : activeClinicId || 'todas');

  const clinicaAtivaId = !activeClinicId || activeClinicId === 'all' ? 'todas' : String(activeClinicId);
  const clinicaDivergente = filtroClinica !== clinicaAtivaId;

  function limparFiltros() {
      setFiltroStatus('todos'); setFiltroDebito(false); setFiltroSemConsulta(null); setFiltroProcedimento('');
  }

  function stopRowClick(e: React.MouseEvent) {
      e.stopPropagation();
  }

  function alternarFiltros() {
    // No celular os filtros abrem numa folha: embutidos, os cinco campos empurravam a lista para fora da tela.
    if (window.matchMedia('(max-width: 767px)').matches) setFolhaFiltros(true);
    else setShowFiltros((atual) => !atual);
  }

  /** Os mesmos campos servem ao painel embutido (computador) e à folha de filtros (celular). */
  function camposFiltro(classeRotulo: string) {
    return (
      <>
        <div className="min-w-0">
          <label className={classeRotulo}>Clínica</label>
          <CustomSelect value={filtroClinica} onChange={setFiltroClinica} options={[{ value: 'todas', label: 'Todas as clínicas' }, ...opcoesDeClinica(clinics)]} size="sm" />
        </div>
        <div className="min-w-0">
          <label className={classeRotulo}>Status</label>
          <CustomSelect value={filtroStatus} onChange={(v) => setFiltroStatus(v as typeof filtroStatus)} options={[{ value: 'todos', label: 'Todos' }, { value: 'ativo', label: 'Ativo' }, { value: 'agendado', label: 'Agendado' }, { value: 'novo', label: 'Novo' }]} size="sm" />
        </div>
        <div className="min-w-0">
          <label className={classeRotulo}>Sem consulta há</label>
          <CustomSelect value={String(filtroSemConsulta ?? '')} onChange={(v) => setFiltroSemConsulta(v ? Number(v) : null)} options={[{ value: '', label: 'Qualquer período' }, { value: '30', label: '30 dias' }, { value: '60', label: '60 dias' }, { value: '90', label: '90 dias' }, { value: '180', label: '6 meses' }, { value: '365', label: '1 ano' }]} size="sm" />
        </div>
        <div className="min-w-0">
          <label className={classeRotulo}>Procedimento pendente</label>
          <input placeholder="Ex: canal" value={filtroProcedimento} onChange={(e) => setFiltroProcedimento(e.target.value)} className="h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900" />
        </div>
      </>
    );
  }

  function botaoDebito(tamanho: string) {
    return (
      <button
        type="button"
        onClick={() => setFiltroDebito((atual) => !atual)}
        aria-pressed={filtroDebito}
        className={`inline-flex items-center gap-2 rounded-md border px-3 text-sm font-medium transition-colors ${tamanho} ${filtroDebito ? 'border-red-200 bg-red-50 text-neutral-900' : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'}`}
      >
        <span className={`flex h-4 w-4 items-center justify-center rounded-md border ${filtroDebito ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-300 bg-white'}`}>
          {filtroDebito && <Check size={11} strokeWidth={3} />}
        </span>
        <AlertCircle size={15} className="text-red-500" />
        Com débito
      </button>
    );
  }

  function limparTudo() {
    limparFiltros();
    setFiltroClinica(clinicaAtivaId);
  }

  const card = 'rounded-xl bg-white';
  // Sem saber as unidades não há o que buscar: dizer "nenhum paciente" levaria a cadastrar todo mundo de novo.
  const semUnidades = !modoLocal && !clinicLoading && clinics.length === 0;
  const vazia = lista.itens.length === 0;
  const naoCarregou = vazia && (lista.falhou || (semUnidades && falhaAoCarregar));
  const carregandoTudo = vazia && lista.atualizando && !naoCarregou && !(semUnidades && listaConfirmada);
  const conteudoVazio = naoCarregou ? (
    <span role="alert">
      {lista.falhou ? 'Não foi possível carregar os pacientes.' : 'Não foi possível carregar as unidades.'} Confira a internet.{' '}
      <button type="button" onClick={() => (lista.falhou ? recarregar() : void refreshClinics())} className="alvo-toque font-medium text-neutral-900 underline underline-offset-2">Tentar de novo</button>
    </span>
  ) : semUnidades
    ? 'Seu acesso ainda não tem nenhuma clínica.'
    : modoLocal && !listaConfirmada
    ? 'Os pacientes ainda estão chegando a este computador.'
    : busca.trim() || filtrosAtivos ? 'Nenhum paciente encontrado com essa busca ou filtro.' : 'Nenhum paciente cadastrado.';
  const contagem = naoCarregou || carregandoTudo ? 'pacientes' : `${lista.total.toLocaleString('pt-BR')} ${lista.total === 1 ? 'paciente' : 'pacientes'}`;
  // Banco sem a atualização da lista: a busca e a clínica funcionam, os outros filtros não.
  const filtroParado = lista.semFiltros && (filtroStatus !== 'todos' || filtroDebito || filtroSemConsulta !== null || !!filtroProcedimento.trim());
  // Celular: botão com rótulo e 40px de altura. No computador volta a ser o ícone redondo de antes.
  const acaoCartao = 'inline-flex h-10 items-center gap-1.5 rounded-full border border-black/10 px-3 text-sm font-medium text-neutral-700 hover:bg-white hover:text-neutral-900 md:h-auto md:border-0 md:p-2 md:text-neutral-500';

  return (
    <div className="flex w-full flex-col gap-3 px-2.5 py-2.5 font-poppins sm:px-3 sm:py-3 md:px-4 md:py-3.5">
      <Aviso mensagem={aviso} />
      {/* Celular: os filtros abrem numa folha que cabe na tela e a lista continua visível ao fechar. */}
      <Modal
        open={folhaFiltros}
        onClose={() => setFolhaFiltros(false)}
        maxWidth="lg"
        hideCloseButton
        perguntarAoFechar={false}
        className="max-sm:p-0"
        panelClassName="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:max-h-[92dvh] max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:border-x-0 max-sm:border-b-0"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-black/5 py-2 pl-4 pr-2">
          <h2 className="text-base font-semibold text-neutral-900">Filtros</h2>
          <button type="button" onClick={() => setFolhaFiltros(false)} aria-label="Fechar" className="flex h-10 w-10 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-100 hover:text-neutral-800">
            <X size={18} />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4">
          {camposFiltro('mb-1.5 block text-xs font-medium text-neutral-500')}
          {botaoDebito('h-11 w-full')}
        </div>
        <div className="flex shrink-0 items-center gap-2 border-t border-black/5 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
          <button type="button" onClick={limparTudo} disabled={!filtrosAtivos} className="inline-flex h-11 shrink-0 items-center rounded-md px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-50 disabled:opacity-40">
            Limpar
          </button>
          <button type="button" onClick={() => setFolhaFiltros(false)} className="inline-flex h-11 min-w-0 flex-1 items-center justify-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800">
            Ver {contagem}
          </button>
        </div>
      </Modal>
      <ModalPedidoProtese
        open={!!protese}
        onClose={() => setProtese(null)}
        clinicId={protese?.clinica_id ? String(protese.clinica_id) : (!activeClinicId || activeClinicId === 'all' ? null : String(activeClinicId))}
        pacienteInicial={protese}
        onAviso={(_tipo, mensagem) => {
          setAviso(mensagem);
          window.setTimeout(() => setAviso(null), Math.max(2400, mensagem.length * 60));
        }}
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 md:text-[2rem]">
              Pacientes
              <span className="hidden text-neutral-400 md:inline"> · {activeClinic ? getClinicLabel(activeClinic) : 'Todas as clínicas'}</span>
            </h1>
            <p className="mt-1 text-sm text-neutral-500 sm:text-base" aria-live="polite">{carregandoTudo ? 'Carregando…' : naoCarregou ? 'Lista não carregada' : contagem}</p>
          </div>
          <div className="flex w-full gap-2 sm:w-auto">
              <button onClick={novoPaciente} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800 sm:h-10 sm:flex-none"><Plus size={16}/> Novo paciente</button>
          </div>
      </div>

      {/* Celular: a busca fica presa no topo enquanto a lista rola. A faixa na cor do fundo cobre o que passa por trás;
          as margens negativas devolvem o espaço que ela ocupa (por isso a página usa gap, e não space-y, que as anularia). */}
      <div className="sticky top-0 z-20 -mx-2.5 -my-1.5 bg-[#f3f4f1] px-2.5 py-1.5 sm:-mx-3 sm:px-3 md:static md:z-auto md:m-0 md:bg-transparent md:p-0">
      <div className={`${card} flex flex-col gap-2 p-3 sm:p-4`}>
          <div className="flex flex-col gap-2 md:flex-row md:items-center">
              <div className="relative min-w-0 flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" size={18}/>
                  <input type="text" placeholder="Buscar nome, CPF ou telefone…" aria-label="Buscar paciente" className="h-10 w-full rounded-md border border-neutral-200 bg-white py-2 pl-10 pr-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900" value={busca} onChange={e => setBusca(e.target.value)} />
              </div>

              <div className="flex shrink-0 items-center gap-2">
              <button onClick={alternarFiltros} className={`inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-md border px-4 text-sm font-medium transition-colors md:h-10 md:flex-none ${showFiltros || filtrosAtivos ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`}>
                  <Filter size={15}/> Filtros
                  {filtrosAtivos && <span className="h-1.5 w-1.5 rounded-full bg-[#c8f053]"></span>}
              </button>

              {/* Celular: cada lado do alternador tem 40x42px (era 34x34). O trilho perde a folga interna e o ícone ganha uma caixa de 24px. */}
              <SegmentedControl
                  value={(visualizacao === 'cards' ? 'cards' : 'lista') as 'lista' | 'cards'}
                  onChange={(v) => setVisualizacao(v)}
                  className="w-fit shrink-0 max-md:h-11 max-md:p-0"
                  options={[
                      { value: 'lista', label: <span className="flex w-6 justify-center md:w-auto"><ListIcon size={18} /></span>, ariaLabel: 'Lista' },
                      { value: 'cards', label: <span className="flex w-6 justify-center md:w-auto"><LayoutGrid size={18} /></span>, ariaLabel: 'Grade' },
                  ]}
              />
              </div>
          </div>

          {showFiltros && (
              <div className="hidden items-end gap-2 border-t border-black/5 pt-3 md:grid md:grid-cols-2 xl:grid-cols-[minmax(0,1.15fr)_8.5rem_11.5rem_minmax(0,1fr)_auto]">
                  {camposFiltro('mb-1 block text-[10px] font-medium uppercase tracking-wide text-neutral-400')}
                  <div className="flex items-center gap-2">
                  {botaoDebito('h-10 shrink-0')}
                  {filtrosAtivos && (
                      <button onClick={limparTudo} className="inline-flex h-10 shrink-0 items-center gap-1 text-sm font-medium text-neutral-500 hover:text-neutral-900"><X size={14}/> Limpar</button>
                  )}
                  </div>
              </div>
          )}
      </div>
      </div>

      {clinicaDivergente && (
          <p className="rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-600">
              O filtro está em outra unidade.
          </p>
      )}

      {filtroParado && (
          <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Os filtros de status, débito, retorno e procedimento voltam quando o banco receber a atualização. A busca funciona.
          </p>
      )}
      {lista.falhou && lista.itens.length > 0 && (
          <p role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              A lista pode estar desatualizada: a última leitura falhou.
              <button type="button" onClick={recarregar} className="alvo-toque font-medium underline underline-offset-2">Tentar de novo</button>
          </p>
      )}

      {/* Sem spinner bloqueante — skeletons inline se não há dados ainda */}
      {carregandoTudo ? (
        <div className={`${card} shrink-0 overflow-hidden`}>
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 border-b border-black/5 px-4 py-3 last:border-0 md:px-5">
              <div className="h-9 w-9 animate-pulse rounded-full bg-neutral-100 sm:h-10 sm:w-10" />
              <div className="flex-1 space-y-1.5">
                <div className="h-4 w-36 animate-pulse rounded-lg bg-neutral-100" />
                <div className="h-3 w-24 animate-pulse rounded-lg bg-neutral-50" />
              </div>
              <div className="h-5 w-14 animate-pulse rounded-full bg-neutral-100" />
            </div>
          ))}
        </div>
      ) : visualizacao === 'lista' ? (
        <div className={`${card} shrink-0 overflow-hidden`}>
          <div className="flex items-center justify-between border-b border-black/5 px-4 py-3 md:px-5">
            <h2 className="flex items-center gap-1.5 text-base font-semibold text-neutral-900">
              Lista
              <AlertCircle size={14} className="text-neutral-300" />
            </h2>
          </div>
          <div className="hidden grid-cols-[minmax(0,1.6fr)_minmax(8rem,0.7fr)_minmax(7rem,0.6fr)_9.5rem] items-center gap-3 px-5 pb-2 pt-2 text-xs font-medium text-neutral-400 md:grid">
            {(['nome', 'plano', 'status'] as const).map((campo) => (
              <button key={campo} type="button" onClick={() => alternarOrdem(campo)} className="inline-flex items-center gap-1 capitalize text-left hover:text-neutral-900">
                {campo}
                <ArrowUpDown size={12} className={ordenacao.campo === campo ? 'text-neutral-900' : 'text-neutral-300'} />
              </button>
            ))}
            <span className="text-right">Ações</span>
          </div>
          <ul>
            {lista.itens.length === 0 && (
              <li className="border-t border-black/[0.05] px-4 py-10 text-center text-sm text-neutral-400">{conteudoVazio}</li>
            )}
            {lista.itens.map((p) => {
              const partes = String(p.nome || '').trim().split(/\s+/);
              const iniciais = ((partes[0]?.[0] || '') + (partes[1]?.[0] || '')).toUpperCase() || '?';
              const tel = (p.telefone || '').replace(/\D/g, '');
              const telFmt = tel.length >= 11 ? `(${tel.slice(0, 2)}) ${tel.slice(2, 7)}-${tel.slice(7, 11)}` : (p.telefone || 'Sem telefone');
              const plano = p.plano_rotulo;
              return (
                <li key={p.id}>
                  <div
                    onClick={(e) => {
                      // O nome é um link de verdade: sem este desvio o toque nele abriria o prontuário duas vezes.
                      if (e.target instanceof Element && e.target.closest('a')) return;
                      router.push(`/pacientes/${p.id}`);
                    }}
                    className="grid cursor-pointer grid-cols-1 items-center gap-2 border-t border-black/[0.05] transition-colors hover:bg-[#f8f8f6] md:grid-cols-[minmax(0,1.6fr)_minmax(8rem,0.7fr)_minmax(7rem,0.6fr)_9.5rem] md:px-5 md:py-3"
                  >
                    {/* Celular: a linha inteira é este link (56px no mínimo). No computador ele ocupa só a célula do nome. */}
                    <Link href={`/pacientes/${p.id}`} prefetch={false} className="flex min-h-[56px] min-w-0 items-center gap-2 px-4 py-3 md:min-h-0 md:p-0">
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-3">
                          <FotoPaciente pacienteId={p.id} fotoUrl={p.foto_url} className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#f5f5f7] text-[11px] font-semibold text-[#6e6e73]">{iniciais}</FotoPaciente>
                          <div className="min-w-0">
                            <p className="break-words text-[14px] font-medium text-[#1d1d1f] md:truncate">{p.nome}</p>
                            <p className="truncate text-[12px] text-[#aeaeb2]">Paciente · {telFmt}</p>
                          </div>
                        </div>
                        <p className="mt-2 pl-12 text-sm font-medium text-neutral-800 md:hidden">{plano}</p>
                      </div>
                      <ChevronRight size={18} className="shrink-0 text-neutral-300 md:hidden" aria-hidden />
                    </Link>
                    <span className="hidden text-sm font-medium text-neutral-800 md:block">{plano}</span>
                    <span className="hidden text-sm capitalize text-neutral-800 md:block">{p.situacao ?? '—'}</span>
                    <div className="hidden items-center justify-end gap-1 md:flex" onClick={stopRowClick}>
                      <PatientContactButtons
                        variant="icons"
                        channels={['whatsapp']}
                        telefone={p.telefone}
                        email={p.email}
                        nome={p.nome}
                        pacienteId={p.id}
                        clinicaId={p.clinica_id}
                        contexto={buildDocumentoContexto({
                          paciente_nome: p.nome?.split(' ')[0],
                          clinica_nome: p.clinica_nome ?? undefined,
                        })}
                      />
                      <DicaAcao label="Agendar consulta"><button type="button" aria-label="Agendar consulta" onClick={() => window.dispatchEvent(new CustomEvent('ortus:novo-agendamento', { detail: { pacienteId: String(p.id), pacienteNome: p.nome, clinicaId: p.clinica_id ? String(p.clinica_id) : undefined } }))} className="alvo-toque rounded-full p-2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"><Calendar size={15}/></button></DicaAcao>
                      <DicaAcao label="Nova prótese"><button type="button" aria-label="Nova prótese" onClick={() => setProtese(p)} className="alvo-toque rounded-full p-2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"><Smile size={15}/></button></DicaAcao>
                      <ChevronRight size={16} className="text-neutral-300" />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
       ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {lista.itens.length === 0 && (
            <p className={`${card} col-span-full px-4 py-10 text-center text-sm text-neutral-400`}>{conteudoVazio}</p>
          )}
          {lista.itens.map((p) => {
            const partes = String(p.nome || '').trim().split(/\s+/);
            const iniciais = ((partes[0]?.[0] || '') + (partes[1]?.[0] || '')).toUpperCase() || '?';
            return (
            // Celular: o cartão é uma grade de duas colunas e as ações descem para o pé (order-last), com rótulo e 40px.
            // No topo, ao lado do nome, elas deixavam 141px para ele. No computador a grade repete a linha de antes.
            <div key={p.id} onClick={() => router.push(`/pacientes/${p.id}`)} className={`${card} grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 p-4 transition-colors hover:bg-[#f8f8f6] sm:p-5 md:grid-cols-[auto_minmax(0,1fr)_auto]`}>
                <FotoPaciente pacienteId={p.id} fotoUrl={p.foto_url} className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-neutral-100 text-sm font-semibold text-neutral-900">{iniciais}</FotoPaciente>
                <div className="min-w-0">
                    <h3 className="break-words text-base font-semibold text-neutral-900 md:truncate">{p.nome}</h3>
                    <p className="truncate text-xs font-medium text-neutral-500">{p.clinica_nome || 'Sem clínica'}</p>
                </div>
                <div className="order-last col-span-2 mt-3 flex items-center gap-2 border-t border-black/5 pt-3 md:order-none md:col-span-1 md:mt-0 md:gap-1 md:border-0 md:pt-0" onClick={stopRowClick}>
                    {/* O botão do WhatsApp tem 38px no componente; a folga extra leva a 40px só no celular. */}
                    <PatientContactButtons variant="icons" channels={['whatsapp']} className="max-md:[&_button]:p-[11px]" telefone={p.telefone} email={p.email} nome={p.nome} pacienteId={p.id} clinicaId={p.clinica_id} contexto={buildDocumentoContexto({ paciente_nome: p.nome?.split(' ')[0], clinica_nome: p.clinica_nome ?? undefined })} />
                    <DicaAcao label="Agendar consulta"><button type="button" aria-label="Agendar consulta" onClick={() => window.dispatchEvent(new CustomEvent('ortus:novo-agendamento', { detail: { pacienteId: String(p.id), pacienteNome: p.nome, clinicaId: p.clinica_id ? String(p.clinica_id) : undefined } }))} className={acaoCartao}><Calendar size={16}/><span className="md:hidden">Agendar</span></button></DicaAcao>
                    <DicaAcao label="Nova prótese"><button type="button" aria-label="Nova prótese" onClick={() => setProtese(p)} className={acaoCartao}><Smile size={16}/><span className="md:hidden">Prótese</span></button></DicaAcao>
                </div>
                <div className="col-span-2 mt-4 space-y-2 md:col-span-3">
                    <div className="flex items-center gap-2 text-sm text-neutral-600"><Phone size={14}/> {p.telefone || 'Sem telefone'}</div>
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-700">{p.plano_rotulo}</span>
                        <span className="rounded-md border border-neutral-200 px-2 py-0.5 text-xs font-medium capitalize text-neutral-600">{p.situacao ?? '—'}</span>
                    </div>
                </div>
            </div>
            );
          })}
        </div>
       )}
      {lista.temMais && (
        <button type="button" onClick={lista.carregarMais} disabled={lista.carregando} className={`${card} h-11 w-full text-sm font-medium text-neutral-700 hover:bg-[#f8f8f6] disabled:opacity-60`}>
          {lista.carregando ? 'Carregando…' : `Mostrar mais (${lista.itens.length.toLocaleString('pt-BR')} de ${lista.total.toLocaleString('pt-BR')})`}
        </button>
      )}
    </div>
  );
}