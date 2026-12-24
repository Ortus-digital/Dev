'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, ReactNode } from 'react';
import { supabase } from '@/lib/supabase';
import { dados as tabelas } from '@/lib/local/consulta';
import { modoDados } from '@/lib/local/cliente';
import { prepararSessaoLocal } from '@/lib/local/sessaoNavegador';

export type ClinicRecord = {
  id: string;
  nome: string;
  endereco?: string | null;
  rede_id?: string | null;
  redes?: { id: string; nome: string } | { id: string; nome: string }[] | null;
  /** Nome da rede quando o objeto não traz o embed `redes`. */
  rede_nome?: string | null;
  /** true = entrou nesta clínica por convite de outra rede; nunca é administrador aqui. */
  convidado?: boolean;
};

type ActiveClinic =
  | { id: 'all'; nome: 'Todas as Clínicas'; rede_id: null; redes: null }
  | (ClinicRecord & { id: string });

type ClinicaContextType = {
  loading: boolean;
  /** A última leitura das unidades falhou. Se já havia lista, ela continua valendo. */
  falhaAoCarregar: boolean;
  /**
   * A lista veio do banco agora, mesmo vazia. Falso com o cache do navegador, depois de uma leitura que falhou e
   * no aplicativo enquanto a primeira cópia ainda desce: só com isto verdadeiro "sem unidade" quer dizer sem unidade.
   */
  listaConfirmada: boolean;
  clinics: ClinicRecord[];          // unidades permitidas para o usuário logado
  activeClinic: ActiveClinic | null; // unidade selecionada (ou 'all' para visão consolidada)
  activeClinicId: string | 'all' | null; // valor escalar pronto para queries
  /** O usuário é convidado na clínica ativa (em "todas": é convidado em todas). */
  convidadoAqui: boolean;
  setActiveClinicById: (id: string | 'all') => void;
  refreshClinics: () => Promise<void>;
  // Aliases mantidos por compat com código legado
  selectedClinicaId: string | 'all';
  setSelectedClinicaId: (id: string | 'all') => void;
  clinicaNome: string;
};

const ClinicaContext = createContext<ClinicaContextType | undefined>(undefined);

const STORAGE_KEY = 'ortus_clinica_id';

function pickRede(c?: ClinicRecord | null): { id: string; nome: string } | null {
  if (!c) return null;
  const r = c.redes;
  if (!r) return null;
  return Array.isArray(r) ? (r[0] || null) : r;
}

const CLINICS_CACHE_KEY = 'ortus_clinics_cache';

function readStoredClinicId(): string | 'all' | null {
  if (typeof window === 'undefined') return null;
  const v = localStorage.getItem(STORAGE_KEY);
  if (!v) return null;
  if (v === 'all' || v === 'todas') return 'all';
  return v;
}

function readClinicsCache(): ClinicRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CLINICS_CACHE_KEY);
    if (!raw) return [];
    const lista = JSON.parse(raw) as unknown;
    return Array.isArray(lista) ? (lista as ClinicRecord[]) : [];
  } catch { return []; }
}

function writeClinicsCache(list: ClinicRecord[]) {
  if (typeof window === 'undefined') return;
  try { localStorage.setItem(CLINICS_CACHE_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

/** Voltar para a aba só relê as unidades depois deste tempo. */
const VALIDADE_MS = 5 * 60_000;
/** Depois de uma leitura que falhou, tenta de novo com estas esperas (e na hora em que a internet voltar). */
const ESPERAS_MS = [3_000, 10_000, 30_000, 60_000];

type ErroDeLeitura = { message?: string; code?: string; details?: string; hint?: string };

/** Erro de leitura sobe: lista vazia só quando o banco disse que a pessoa não tem unidade nenhuma. */
function exigir(etapa: string, error: ErroDeLeitura | null) {
  if (!error) return;
  console.error(`[ClinicaContext] Falha em "${etapa}": ${error.message} (${error.code})`, error);
  throw new Error(error.message || 'Falha ao ler as unidades.');
}

/**
 * Unidades da pessoa, em 3 etapas (mais resiliente ao RLS do que um único SELECT com nested embed e
 * filtro em coluna aninhada): o profissional do login, os vínculos dele e as clínicas desses vínculos.
 */
async function lerUnidades(userId: string): Promise<ClinicRecord[]> {
  const { data: prof, error: profErr } = await tabelas.from('profissionais')
    .select('id, is_super_admin')
    .eq('user_id', userId)
    .maybeSingle();
  exigir('profissionais.select', profErr);

  if (prof?.is_super_admin) {
    // Super admin: vê todas as clínicas (bypass intencional para o backoffice).
    const { data, error } = await tabelas.from('clinicas')
      .select('id, nome, endereco, rede_id, redes(id, nome)')
      .order('nome');
    exigir('clinicas.select (super admin)', error);
    return (data || []) as ClinicRecord[];
  }
  if (!prof?.id) return [];

  let { data: vinculos, error: vincErr } = await tabelas.from('profissionais_clinicas')
    .select('clinica_id, convidado')
    .eq('profissional_id', prof.id);
  // Banco sem a coluna `convidado` (antes da 20261121_seguranca_reforco): ninguém é convidado.
  if (vincErr?.code === '42703') {
    ({ data: vinculos, error: vincErr } = await tabelas.from('profissionais_clinicas')
      .select('clinica_id')
      .eq('profissional_id', prof.id));
  }
  exigir('profissionais_clinicas.select', vincErr);
  const linhas = (vinculos || []) as { clinica_id: number | string | null; convidado?: boolean | null }[];
  const convidadoEm = new Set(linhas.filter((v) => v.convidado === true).map((v) => String(v.clinica_id)));
  const ids = Array.from(new Set(linhas.map((v) => v.clinica_id))).filter((x) => x !== null && x !== undefined);
  if (ids.length === 0) return [];

  const { data: clins, error: clErr } = await tabelas.from('clinicas')
    .select('id, nome, endereco, rede_id, redes(id, nome)')
    .in('id', ids)
    .order('nome');
  exigir('clinicas.select (in ids)', clErr);
  return ((clins || []) as ClinicRecord[]).map((c) => ({ ...c, convidado: convidadoEm.has(String(c.id)) }));
}

export function ClinicaProvider({ children }: { children: ReactNode }) {
  // Bootstrap síncrono do cache — sem esperar queries
  const [clinics, setClinics] = useState<ClinicRecord[]>(readClinicsCache);
  // Bootstrap imediato do id — evita flash/carregando nas páginas dependentes
  const [activeId, setActiveId] = useState<string | 'all' | null>(readStoredClinicId);
  /** A unidade desta aba. O navegador guarda a última escolhida em qualquer uma: a releitura não troca a daqui. */
  const ativaRef = useRef(activeId);
  useEffect(() => { ativaRef.current = activeId; }, [activeId]);
  // Se já temos cache, não bloquear as páginas (otimista; valida em background)
  const [loading, setLoading] = useState(() => readClinicsCache().length === 0);
  const [falhaAoCarregar, setFalhaAoCarregar] = useState(false);
  const [listaConfirmada, setListaConfirmada] = useState(false);
  // De quem é a lista que está valendo e quando ela foi lida.
  const ultima = useRef<{ userId: string; em: number } | null>(null);
  const cargaRef = useRef(0);
  /** Leitura em curso: o id de quem está sendo lido, ou true enquanto a sessão ainda não respondeu. */
  const emCurso = useRef<string | boolean>(false);
  const tentativaRef = useRef<{ timer: number | null; vez: number }>({ timer: null, vez: 0 });
  const recarregarRef = useRef<((opts?: { silent?: boolean }) => Promise<void>) | null>(null);

  const loadClinics = useCallback(async (opts?: { silent?: boolean }) => {
    const carga = ++cargaRef.current;
    const atual = () => carga === cargaRef.current;
    const espera = tentativaRef.current;
    if (espera.timer !== null) window.clearTimeout(espera.timer);
    espera.timer = null;
    const tentarDepois = () => {
      const vez = Math.min(espera.vez, ESPERAS_MS.length - 1);
      espera.vez += 1;
      espera.timer = window.setTimeout(() => { void recarregarRef.current?.({ silent: true }); }, ESPERAS_MS[vez]);
    };
    emCurso.current = true;
    if (!opts?.silent) setLoading(true);
    try {
      // No aplicativo o login fica no computador: sem repor antes de ler, a primeira abertura dizia "sem login".
      const local = (await modoDados()) === 'local';
      if (local) await prepararSessaoLocal();
      const { data: { session }, error: erroDaSessao } = await supabase.auth.getSession();
      if (!atual()) return;
      // Token vencido com a internet fora: não é "saiu", é leitura que falhou.
      if (!session && erroDaSessao) throw erroDaSessao;
      if (!session) {
        ultima.current = null;
        setClinics([]);
        setActiveId(null);
        setFalhaAoCarregar(false);
        setListaConfirmada(false);
        return;
      }

      emCurso.current = session.user.id;
      if (ultima.current && ultima.current.userId !== session.user.id) {
        // Entrou outra pessoa: as unidades da anterior saem já, e não voltam se esta leitura falhar.
        ultima.current = null;
        setClinics([]);
        setActiveId(null);
      }
      const lista = await lerUnidades(session.user.id);
      if (!atual()) return;
      ultima.current = { userId: session.user.id, em: Date.now() };
      setFalhaAoCarregar(false);
      // Primeiro acesso no aplicativo: o banco do computador ainda está descendo. Confere de novo até a unidade aparecer.
      const aindaDescendo = local && lista.length === 0;
      if (aindaDescendo) tentarDepois();
      else espera.vez = 0;
      setListaConfirmada(!aindaDescendo);
      // Lista igual continua sendo a mesma: quem depende dela não recarrega à toa.
      setClinics((anterior) => (JSON.stringify(anterior) === JSON.stringify(lista) ? anterior : lista));
      writeClinicsCache(lista);

      // Resolve a clínica ativa — cada início de sessão deve escolher novamente se houver múltiplas
      const stored = ativaRef.current ?? (typeof window !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null);
      let nextId: string | 'all' | null = null;

      if (lista.length === 1) {
        nextId = String(lista[0].id);
        if (typeof window !== 'undefined') {
          localStorage.setItem(STORAGE_KEY, nextId);
        }
      } else if (lista.length > 1) {
        if (stored === 'all' || stored === 'todas') {
          nextId = 'all';
        } else if (stored && lista.some((c) => String(c.id) === stored)) {
          nextId = stored; // respeita escolha feita durante a sessão
        } else {
          nextId = null; // sem seleção válida → tela /selecao
        }
      } else {
        nextId = null;
      }

      setActiveId(nextId);
    } catch (erro) {
      if (!atual()) return;
      // A rede falhou: a lista e a unidade escolhida ficam como estão, e a leitura é refeita sozinha.
      console.error('[ClinicaContext] unidades não lidas:', erro);
      setFalhaAoCarregar(true);
      setListaConfirmada(false);
      tentarDepois();
    } finally {
      if (atual()) {
        emCurso.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    recarregarRef.current = loadClinics;
    void loadClinics();
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        if (typeof window !== 'undefined') {
          localStorage.removeItem(STORAGE_KEY);
          localStorage.removeItem(CLINICS_CACHE_KEY);
        }
        ultima.current = null;
        setClinics([]);
        setActiveId(null);
        void loadClinics();
      }
      if (event === 'SIGNED_IN') {
        // O Supabase também avisa SIGNED_IN a cada volta para a aba e ao abrir a página. Leitura em curso, ou a
        // mesma pessoa com a lista recente: nada a fazer.
        const lida = ultima.current;
        if (emCurso.current === true || (emCurso.current && emCurso.current === session?.user.id)) return;
        if (!lida || lida.userId !== session?.user.id) void loadClinics();
        else if (Date.now() - lida.em > VALIDADE_MS) void loadClinics({ silent: true });
      }
      if (event === 'TOKEN_REFRESHED') {
        void loadClinics({ silent: true });
      }
    });
    const aoVoltarInternet = () => { if (tentativaRef.current.vez > 0) void loadClinics({ silent: true }); };
    window.addEventListener('online', aoVoltarInternet);
    const espera = tentativaRef.current;
    return () => {
      sub.subscription.unsubscribe();
      window.removeEventListener('online', aoVoltarInternet);
      if (espera.timer !== null) window.clearTimeout(espera.timer);
    };
  }, [loadClinics]);

  const setActiveClinicById = useCallback((id: string | 'all') => {
    setActiveId(id);
    if (typeof window !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, id === 'all' ? 'all' : String(id));
      window.dispatchEvent(new CustomEvent('ortus:active-clinic-changed', { detail: { id } }));
    }
  }, []);

  const activeClinic = useMemo<ActiveClinic | null>(() => {
    if (activeId === 'all') return { id: 'all', nome: 'Todas as Clínicas', rede_id: null, redes: null };
    if (!activeId) return null;
    const found = clinics.find((c) => String(c.id) === String(activeId));
    return found ? (found as ActiveClinic) : null;
  }, [activeId, clinics]);

  const convidadoAqui = useMemo(() => {
    if (activeId === 'all') return clinics.length > 0 && clinics.every((c) => c.convidado === true);
    return clinics.find((c) => String(c.id) === String(activeId))?.convidado === true;
  }, [activeId, clinics]);

  const value = useMemo<ClinicaContextType>(() => ({
    loading,
    falhaAoCarregar,
    listaConfirmada,
    clinics,
    activeClinic,
    activeClinicId: activeId,
    convidadoAqui,
    setActiveClinicById,
    refreshClinics: loadClinics,
    // Aliases legacy
    selectedClinicaId: (activeId ?? 'all') as string | 'all',
    setSelectedClinicaId: setActiveClinicById,
    clinicaNome: activeClinic?.nome || 'Todas as Clínicas',
  }), [loading, falhaAoCarregar, listaConfirmada, clinics, activeClinic, activeId, convidadoAqui, setActiveClinicById, loadClinics]);

  return <ClinicaContext.Provider value={value}>{children}</ClinicaContext.Provider>;
}

export function useClinica() {
  const ctx = useContext(ClinicaContext);
  if (!ctx) throw new Error('useClinica deve ser usado dentro de um ClinicaProvider');
  return ctx;
}

function mesmoNome(a: string, b: string) {
  return a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }) === 0;
}

/** Nome da clínica. Se a unidade tem outro nome (filial), os dois aparecem. Nomes iguais não se repetem. */
export function rotuloUnidade(nome?: string | null, nomeRede?: string | null) {
  const unidade = (nome || '').trim();
  const rede = (nomeRede || '').trim();
  if (!rede || !unidade || mesmoNome(rede, unidade)) return unidade || rede || 'Sem unidade';
  return `${rede} · ${unidade}`;
}

/** Nome da rede para acompanhar o da unidade. Vazio quando não há rede ou os dois são iguais. */
export function redeDaUnidade(clinic: ClinicRecord): string {
  const rede = (pickRede(clinic)?.nome || clinic.rede_nome || '').trim();
  return mesmoNome(rede, (clinic.nome || '').trim()) ? '' : rede;
}

export function getClinicLabel(clinic?: (ClinicRecord & { rede_nome?: string | null }) | ActiveClinic | null) {
  if (!clinic) return 'Sem unidade';
  if ((clinic as ActiveClinic).id === 'all') return 'Todas as Clínicas';
  const unidade = clinic as ClinicRecord;
  const rede = pickRede(unidade);
  return rotuloUnidade(unidade.nome, rede?.nome || unidade.rede_nome);
}
