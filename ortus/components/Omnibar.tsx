'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useClinica } from '@/app/context/ClinicaContext';
import { usePatientSlideOver } from '@/components/PatientSlideOver';
import { usePatientActionModal } from '@/components/PatientActionModal';
import Modal from '@/components/ui/Modal';
import {
  Search,
  User,
  UserPlus,
  CalendarPlus,
  AlertCircle,
  Clock,
  FileText,
  X,
} from 'lucide-react';
import ModalNovoAgendamento, { type AberturaAgendamento } from '@/components/agenda/ModalNovoAgendamento';
import Aviso from '@/components/ui/Aviso';
import { useBuscaPaciente } from '@/lib/buscaPaciente';
import { semAcento } from '@/lib/textoBusca';
import type { ModuleName } from '@/lib/types/permissions';

type OmniResult = {
  id: string;
  label: string;
  sublabel?: string;
  icon: ReactNode;
  action: () => void;
  category: 'paciente' | 'navegacao' | 'comando';
  /** Aparece para quem tem algum destes módulos, como no banco. */
  modulos?: ModuleName[];
};

type OmnibarProps = {
  moduleAccess: Record<ModuleName, boolean>;
  isAdmin: boolean;
};

const LIMITE_PACIENTES = 6;

export default function Omnibar({ moduleAccess, isAdmin }: OmnibarProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<OmniResult[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [agenda, setAgenda] = useState<AberturaAgendamento | null>(null);
  const [aviso, setAviso] = useState('');
  const [alturaTeclado, setAlturaTeclado] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const { openPatient } = usePatientSlideOver();
  const { openQuickCapture } = usePatientActionModal();
  const { activeClinicId, clinics } = useClinica();
  const clinicIds = useMemo(() => {
    if (activeClinicId && activeClinicId !== 'all') return [Number(activeClinicId)];
    return clinics.map((c) => Number(c.id)).filter((n) => Number.isFinite(n));
  }, [activeClinicId, clinics]);
  const { lista: pacientes, buscando, falhou } = useBuscaPaciente(query, clinicIds, { ativo: open, limite: LIMITE_PACIENTES });

  const canAccessModule = useCallback(
    (modulos?: ModuleName[]) => !modulos || isAdmin || modulos.some((modulo) => !!moduleAccess[modulo]),
    [isAdmin, moduleAccess],
  );

  const navItems = useMemo<OmniResult[]>(() => {
    const filtrarPacientes = (filtro: 'debito' | 'sem30') => {
      router.push(`/pacientes?filtro=${filtro}`);
      // Já em Pacientes, com este mesmo endereço, a tela não percebe que o atalho foi escolhido de novo.
      window.dispatchEvent(new CustomEvent('ortus:filtrar-pacientes', { detail: filtro }));
    };
    const base: OmniResult[] = [
      {
        id: 'atalho_agenda',
        label: 'Novo agendamento',
        sublabel: 'Marcar consulta sem sair da tela',
        icon: <CalendarPlus size={18} strokeWidth={1.75} />,
        action: () => setAgenda({}),
        category: 'navegacao',
        modulos: ['agenda', 'ficha_paciente'],
      },
      {
        id: 'atalho_paciente',
        label: 'Novo paciente',
        sublabel: 'Cadastro rápido',
        icon: <UserPlus size={18} strokeWidth={1.75} />,
        action: () => openQuickCapture(null),
        category: 'navegacao',
        modulos: ['ficha_paciente', 'agenda', 'orcamentos', 'controle_protese'],
      },
      {
        id: 'atalho_orcamentos',
        label: 'Orçamentos e funil',
        sublabel: 'Quem ligar hoje e oportunidades',
        icon: <FileText size={18} strokeWidth={1.75} />,
        action: () => router.push('/orcamentos'),
        category: 'navegacao',
        modulos: ['orcamentos'],
      },
      {
        id: 'atalho_debito',
        label: 'Pacientes com débito',
        sublabel: 'Quem ainda está em aberto',
        icon: <AlertCircle size={18} strokeWidth={1.75} />,
        action: () => filtrarPacientes('debito'),
        category: 'navegacao',
        modulos: ['ficha_paciente'],
      },
      {
        id: 'atalho_retorno',
        label: 'Sem consulta há 30 dias',
        sublabel: 'Pacientes para retorno',
        icon: <Clock size={18} strokeWidth={1.75} />,
        action: () => filtrarPacientes('sem30'),
        category: 'navegacao',
        modulos: ['ficha_paciente'],
      },
    ];
    return base.filter((item) => canAccessModule(item.modulos));
  }, [router, canAccessModule, openQuickCapture]);

  useEffect(() => {
    function abrir(evento: Event) {
      setOpen(false);
      setAgenda((evento as CustomEvent<AberturaAgendamento>).detail || {});
    }
    window.addEventListener('ortus:novo-agendamento', abrir);
    return () => window.removeEventListener('ortus:novo-agendamento', abrir);
  }, []);

  useEffect(() => {
    if (!aviso) return;
    const timer = window.setTimeout(() => setAviso(''), Math.max(2400, aviso.length * 60));
    return () => window.clearTimeout(timer);
  }, [aviso]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Celular: o teclado cobre o fim da lista sem encolher a tela. O respiro do tamanho dele
  // deixa rolar até o último resultado.
  useEffect(() => {
    if (!open) return;
    const visor = window.visualViewport;
    if (!visor) return;
    const medir = () => {
      const celular = window.matchMedia('(max-width: 639px)').matches;
      setAlturaTeclado(celular ? Math.max(0, Math.round(window.innerHeight - visor.height - visor.offsetTop)) : 0);
    };
    medir();
    visor.addEventListener('resize', medir);
    visor.addEventListener('scroll', medir);
    return () => {
      visor.removeEventListener('resize', medir);
      visor.removeEventListener('scroll', medir);
      setAlturaTeclado(0);
    };
  }, [open]);

  // Zera a busca só quando ela abre.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    setTimeout(() => inputRef.current?.focus(), 40);
  }, [open]);

  const search = useCallback(
    (q: string) => {
      const term = semAcento(q).trim();
      if (!term) {
        setResults(navItems);
        setActiveIdx(0);
        return;
      }

      const matched: OmniResult[] = [];
      pacientes
        .forEach((p) => {
          matched.push({
            id: `pac_${p.id}`,
            label: p.nome,
            sublabel: p.telefone || p.cpf || '',
            icon: <User size={18} strokeWidth={1.75} />,
            action: () => {
              openPatient(p.id);
              setOpen(false);
            },
            category: 'paciente',
          });
        });

      matched.push(
        ...navItems.filter(
          (n) =>
            semAcento(n.label).includes(term) || semAcento(n.sublabel).includes(term),
        ),
      );

      setResults(matched.slice(0, 12));
      setActiveIdx(0);
    },
    [pacientes, navItems, openPatient],
  );

  useEffect(() => {
    if (open) search(query);
  }, [query, search, open]);

  function handleKeyNav(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((prev) => Math.min(prev + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && results[activeIdx]) {
      e.preventDefault();
      results[activeIdx].action();
      setOpen(false);
    }
  }

  const grouped = {
    paciente: results.filter((r) => r.category === 'paciente'),
    navegacao: results.filter((r) => r.category === 'navegacao'),
  };

  // Enquanto o servidor não responde ao termo de agora, "Nenhum resultado." (ou só o atalho
  // "Novo paciente") levaria a cadastrar de novo um paciente que existe.
  const avisoBusca = falhou
    ? 'Não foi possível buscar os pacientes. Tente de novo.'
    : buscando && grouped.paciente.length === 0
      ? 'Buscando pacientes…'
      : results.length === 0 && query
        ? 'Nenhum resultado.'
        : '';

  let flatIdx = 0;

  function renderRow(r: OmniResult) {
    const idx = flatIdx++;
    const active = idx === activeIdx;
    return (
      <button
        key={r.id}
        type="button"
        onClick={() => {
          r.action();
          setOpen(false);
        }}
        onMouseEnter={() => setActiveIdx(idx)}
        className={`flex min-h-[44px] w-full items-center gap-3 rounded-md px-3 py-2 text-left sm:min-h-0 ${
          active ? 'bg-neutral-900 text-white' : 'text-neutral-900 hover:bg-neutral-50'
        }`}
      >
        <span className={`shrink-0 ${active ? 'text-white' : 'text-neutral-400'}`}>{r.icon}</span>
        <span className="min-w-0 flex-1">
          {/* Celular: o nome do paciente quebra a linha em vez de ser cortado. */}
          <span className={`block break-words text-sm font-medium sm:truncate ${active ? 'text-white' : 'text-neutral-900'}`}>
            {r.label}
          </span>
          {r.sublabel && (
            <span className={`block truncate text-xs ${active ? 'text-neutral-300' : 'text-neutral-500'}`}>
              {r.sublabel}
            </span>
          )}
        </span>
      </button>
    );
  }

  return (
    <>
    <Aviso mensagem={aviso || null} />
    <ModalNovoAgendamento
      open={!!agenda}
      {...(agenda ?? {})}
      onClose={() => setAgenda(null)}
      onSaved={setAviso}
    />
    {/* Celular: a busca ocupa a tela a partir do topo, com o campo em cima e os resultados logo abaixo.
        Presa embaixo, como os outros popups, o teclado cobria os resultados. */}
    {open && <Modal
      open={open}
      onClose={() => setOpen(false)}
      zIndex={100}
      maxWidth="lg"
      hideCloseButton
      perguntarAoFechar={false}
      className="max-sm:items-start max-sm:p-0"
      panelClassName="flex max-h-[85vh] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:rounded-none max-sm:border-0"
    >
      <div className="hidden shrink-0 items-start justify-between gap-3 border-b border-black/5 px-5 py-4 sm:flex sm:px-6">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">Busca</h2>
          <p className="mt-0.5 text-xs font-medium text-neutral-400">Pacientes e atalhos da clínica.</p>
        </div>
        <button type="button" onClick={() => setOpen(false)} className="rounded-full p-2 text-neutral-400 hover:bg-neutral-100" aria-label="Fechar">
          <X size={18} />
        </button>
      </div>

      <div className="shrink-0 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-6 sm:pt-4">
        <label className="mb-1.5 hidden text-xs font-medium text-neutral-500 sm:block">Buscar</label>
        <div className="flex items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyNav}
              placeholder="Nome, telefone ou atalho"
              aria-label="Buscar paciente ou atalho"
              data-busca-ortus=""
              enterKeyHint="search"
              className="box-border h-11 w-full rounded-md border border-neutral-200 bg-white pl-9 pr-3 text-sm text-neutral-900 outline-none focus:border-neutral-900 sm:h-10"
            />
          </div>
          <button type="button" onClick={() => setOpen(false)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 sm:hidden" aria-label="Fechar busca">
            <X size={20} />
          </button>
        </div>
      </div>

      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 sm:px-4"
        style={alturaTeclado > 0 ? { paddingBottom: alturaTeclado + 12 } : undefined}
      >
        {avisoBusca ? (
          <p className={`px-2 text-sm text-neutral-500 ${results.length === 0 ? 'py-6' : 'pb-3'}`}>{avisoBusca}</p>
        ) : null}

        {grouped.paciente.length > 0 && (
          <div className="mb-2">
            <p className="px-2 pb-1 text-xs font-medium text-neutral-500">Pacientes</p>
            <div className="space-y-0.5">{grouped.paciente.map((r) => renderRow(r))}</div>
          </div>
        )}

        {grouped.navegacao.length > 0 && (
          <div>
            <p className="px-2 pb-1 text-xs font-medium text-neutral-500">Atalhos</p>
            <div className="space-y-0.5">{grouped.navegacao.map((r) => renderRow(r))}</div>
          </div>
        )}
      </div>
    </Modal>}
    </>
  );
}
