'use client';

/**
 * A lista de Pacientes em páginas de 50, buscada, filtrada e ordenada no banco (vista v_pacientes_lista,
 * migration 20261226). Antes vinha a tabela inteira, cortada em 1000, com a ficha médica de todo mundo junto.
 *
 * No aplicativo o banco é do computador: lê tudo uma vez e filtra na tela, com as mesmas regras.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { dados as tabelas } from '@/lib/local/consulta';
import { listar, modoDados } from '@/lib/local/cliente';
import { filtrarPorTermo, fonteDePacientes, vistaAusente } from '@/lib/buscaPaciente';
import {
  corteSemConsulta,
  filtrarPacientes,
  resumirPaciente,
  type ConsultaDoPaciente,
  type FiltrosPacientes,
  type PacienteDaLista,
  type PacienteLocal,
  type SituacaoPaciente,
} from '@/lib/filtroPacientes';
import { padraoContem, semAcento } from '@/lib/textoBusca';
import { readRouteCache, writeRouteCache } from '@/lib/routeListCache';

const POR_PAGINA = 50;
/** O PostgREST não devolve mais do que isto por pedido. */
const MAXIMO_POR_PEDIDO = 1000;
const CACHE = 'ortus:pacientes';
const VISTOS = 'ortus:pacientes-vistos';

/**
 * O que a lista já sabe de um paciente, para a ficha pintar o cabeçalho na hora em que a pessoa toca no nome. Só o que
 * está na tela da lista: nada de ficha médica. Some com a sessão (lib/sessao.ts limpa o sessionStorage).
 */
export function pacienteDaLista(id: string): Pick<PacienteDaLista, 'id' | 'nome' | 'telefone' | 'foto_url' | 'clinica_id'> | null {
  if (!id || typeof sessionStorage === 'undefined') return null;
  try {
    const vistos = JSON.parse(sessionStorage.getItem(VISTOS) || '[]') as PacienteDaLista[];
    return vistos.find((p) => p.id === id) ?? null;
  } catch {
    return null;
  }
}

function guardarVistos(itens: PacienteDaLista[]) {
  try {
    sessionStorage.setItem(VISTOS, JSON.stringify(
      itens.slice(0, MAXIMO_POR_PEDIDO).map(({ id, nome, telefone, foto_url, clinica_id }) => ({ id, nome, telefone, foto_url, clinica_id })),
    ));
  } catch { /* navegador sem armazenamento: a ficha abre pelo esqueleto */ }
}

type Pagina = {
  itens: PacienteDaLista[];
  total: number;
  /** O banco ainda não tem a vista: só a busca e a clínica valem. */
  semFiltros: boolean;
};

const COLUNA_DA_ORDEM = { nome: 'nome_busca', plano: 'plano_rotulo', status: 'situacao' } as const;

const texto = (v: unknown) => (v == null || v === '' ? null : String(v));
const primeiro = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);
const rotuloDoPlano = (plano: { nome?: string | null; tipo?: string | null } | null) => (
  !plano || plano.tipo === 'particular' ? 'Particular' : plano.nome || 'Convênio'
);

function comum(p: Record<string, unknown>) {
  return {
    id: String(p.id),
    nome: String(p.nome || 'Paciente'),
    telefone: texto(p.telefone),
    email: texto(p.email),
    cpf: texto(p.cpf),
    foto_url: texto(p.foto_url),
    clinica_id: p.clinica_id == null ? null : Number(p.clinica_id),
    plano_id: texto(p.plano_id),
  };
}

async function daNuvem(ids: string[], f: FiltrosPacientes, de: number, quantos: number): Promise<Pagina> {
  const fonte = await fonteDePacientes();
  const comVista = fonte === 'v_pacientes_lista';
  let q = tabelas.from(fonte).select(
    `id, nome, telefone, email, cpf, foto_url, clinica_id, plano_id, ${comVista ? 'clinica_nome, plano_rotulo, situacao' : 'clinicas(nome), planos(nome, tipo)'}`,
    { count: 'exact' },
  );
  q = f.clinica === 'todas' ? q.in('clinica_id', ids.map(Number)) : q.eq('clinica_id', Number(f.clinica));
  q = filtrarPorTermo(q, f.termo, fonte);
  const crescente = f.ordem.dir === 'asc';
  if (comVista) {
    if (f.situacao !== 'todos') q = q.eq('situacao', f.situacao);
    if (f.comDebito) q = q.eq('tem_debito', true);
    if (f.semConsultaDias !== null) q = q.or(`ultima_consulta.is.null,ultima_consulta.lt.${corteSemConsulta(f.semConsultaDias)}`);
    if (f.procedimento.trim()) q = q.ilike('procedimentos_pendentes', padraoContem(semAcento(f.procedimento).trim()));
    q = q.order(COLUNA_DA_ORDEM[f.ordem.campo], { ascending: crescente });
    if (f.ordem.campo !== 'nome') q = q.order('nome_busca');
  } else {
    q = q.order('nome', { ascending: f.ordem.campo !== 'nome' || crescente });
  }
  const { data, count, error } = await q.order('id').range(de, de + quantos - 1);
  if (error) {
    if (comVista && vistaAusente(error)) return daNuvem(ids, f, de, quantos);
    // Pediu além do fim: alguém excluiu enquanto a lista estava aberta.
    if (error.code === 'PGRST103') return { itens: [], total: de, semFiltros: !comVista };
    throw error;
  }
  const itens = ((data || []) as Record<string, unknown>[]).map((p): PacienteDaLista => ({
    ...comum(p),
    clinica_nome: comVista ? texto(p.clinica_nome) : texto(primeiro(p.clinicas as { nome?: string })?.nome),
    plano_rotulo: comVista ? String(p.plano_rotulo || 'Particular') : rotuloDoPlano(primeiro(p.planos as { nome?: string; tipo?: string })),
    situacao: comVista ? (p.situacao as SituacaoPaciente) : null,
  }));
  return { itens, total: count ?? de + itens.length, semFiltros: !comVista };
}

/** Todos os pacientes do computador, já com o que os filtros olham. */
async function doComputador(ids: string[]): Promise<PacienteLocal[]> {
  const [pacientes, consultas, tratamentos, debitos, planos, clinicas] = await Promise.all([
    listar<Record<string, unknown>>('pacientes'),
    listar<ConsultaDoPaciente & { paciente_id: string }>('agendamentos'),
    listar<{ paciente_id: string; procedimento: string; status: string }>('paciente_tratamentos'),
    listar<{ paciente_id: string }>('paciente_debitos', { filtros: [{ col: 'status', op: 'eq', valor: 'pendente' }] }),
    listar<{ id: string; nome: string; tipo: string }>('planos'),
    listar<{ id: number; nome: string }>('clinicas'),
  ]);
  const agrupar = <T extends { paciente_id: string }>(linhas: T[]) => {
    const mapa = new Map<string, T[]>();
    linhas.forEach((l) => {
      const lista = mapa.get(String(l.paciente_id));
      if (lista) lista.push(l); else mapa.set(String(l.paciente_id), [l]);
    });
    return mapa;
  };
  const consultasDe = agrupar(consultas);
  const tratamentosDe = agrupar(tratamentos);
  const devedores = new Set(debitos.map((d) => String(d.paciente_id)));
  const planoDe = new Map(planos.map((p) => [String(p.id), p]));
  const clinicaDe = new Map(clinicas.map((c) => [String(c.id), c.nome]));
  return pacientes
    .filter((p) => ids.length === 0 || p.clinica_id == null || ids.includes(String(p.clinica_id)))
    .map((p) => ({
      ...comum(p),
      clinica_nome: clinicaDe.get(String(p.clinica_id)) ?? null,
      plano_rotulo: rotuloDoPlano(p.plano_id ? planoDe.get(String(p.plano_id)) ?? { nome: 'Convênio' } : null),
      ...resumirPaciente(consultasDe.get(String(p.id)) || [], tratamentosDe.get(String(p.id)) || [], devedores.has(String(p.id))),
    }));
}

const semFiltroNenhum = (f: FiltrosPacientes) => !f.termo.trim() && f.situacao === 'todos' && !f.comDebito
  && f.semConsultaDias === null && !f.procedimento.trim() && f.ordem.campo === 'nome' && f.ordem.dir === 'asc';

type Estado = Pagina & { chave: string };

/** `pronto` liga a leitura (a clínica já foi escolhida). Trocar filtro volta para a primeira página. */
export function useListaPacientes(clinicaIds: string[], filtros: FiltrosPacientes, pronto: boolean) {
  const chave = JSON.stringify({ ids: clinicaIds, f: filtros });
  const escopo = `${clinicaIds.join(',')}|${filtros.clinica}`;
  const [estado, setEstado] = useState<Estado | null>(() => {
    const guardada = semFiltroNenhum(filtros) ? readRouteCache<Pagina>(CACHE, escopo) : null;
    return guardada ? { ...guardada, chave } : null;
  });
  const [carregando, setCarregando] = useState(false);
  const [falhou, setFalhou] = useState(false);
  const carga = useRef(0);
  const local = useRef<PacienteLocal[] | null>(null);
  const carregados = useRef(0);
  useEffect(() => { carregados.current = estado?.chave === chave ? estado.itens.length : 0; });

  const carregar = useCallback(async (de: number, quantos: number, reler = false) => {
    const esta = ++carga.current;
    const { ids, f } = JSON.parse(chave) as { ids: string[]; f: FiltrosPacientes };
    setCarregando(true);
    setFalhou(false);
    try {
      let pagina: Pagina;
      if ((await modoDados()) === 'local') {
        if (reler || !local.current) local.current = await doComputador(ids);
        const todos = filtrarPacientes(local.current, f);
        pagina = { itens: todos.slice(de, de + quantos), total: todos.length, semFiltros: false };
      } else {
        pagina = await daNuvem(ids, f, de, Math.min(quantos, MAXIMO_POR_PEDIDO));
        // Quem já abriu mais de mil relê em partes: num pedido só, a lista encolhia para as mil primeiras.
        while (esta === carga.current && pagina.itens.length < quantos && de + pagina.itens.length < pagina.total) {
          const { itens } = await daNuvem(ids, f, de + pagina.itens.length, Math.min(quantos - pagina.itens.length, MAXIMO_POR_PEDIDO));
          if (itens.length === 0) break;
          pagina = { ...pagina, itens: [...pagina.itens, ...itens] };
        }
        pagina.itens = [...new Map(pagina.itens.map((p) => [p.id, p])).values()];
      }
      if (esta !== carga.current) return;
      setEstado((antes) => {
        if (de === 0 || antes?.chave !== chave) return { ...pagina, chave };
        // Quem foi cadastrado no meio do caminho empurra a página: ninguém aparece duas vezes.
        const vistos = new Set(antes.itens.map((p) => p.id));
        return { ...pagina, chave, itens: [...antes.itens, ...pagina.itens.filter((p) => !vistos.has(p.id))] };
      });
      if (de === 0 && semFiltroNenhum(f)) writeRouteCache<Pagina>(CACHE, escopo, { ...pagina, itens: pagina.itens.slice(0, POR_PAGINA) });
    } catch (erro) {
      if (esta !== carga.current) return;
      console.error('[pacientes] lista não carregada:', erro);
      setFalhou(true);
    } finally {
      if (esta === carga.current) setCarregando(false);
    }
  }, [chave, escopo]);

  const digitando = !!(filtros.termo.trim() || filtros.procedimento.trim());
  useEffect(() => {
    if (!pronto) return;
    const timer = window.setTimeout(() => void carregar(0, POR_PAGINA), digitando ? 250 : 0);
    // A resposta do filtro anterior não chega mais à tela.
    return () => { window.clearTimeout(timer); carga.current += 1; };
  }, [carregar, pronto, digitando]);

  useEffect(() => { if (estado) guardarVistos(estado.itens); }, [estado]);

  /** Relê o que já está na tela (alguém cadastrou, marcou ou mudou). */
  const recarregar = useCallback(() => void carregar(0, Math.max(POR_PAGINA, carregados.current), true), [carregar]);
  useEffect(() => {
    if (!falhou) return;
    window.addEventListener('online', recarregar);
    return () => window.removeEventListener('online', recarregar);
  }, [falhou, recarregar]);

  // A guardada pela versão anterior levava a ficha médica dos pacientes para o navegador.
  useEffect(() => { try { sessionStorage.removeItem('ortus:pacientes-lista'); } catch { /* navegador sem armazenamento */ } }, []);

  const itens = estado?.itens ?? [];
  return {
    itens,
    total: estado?.total ?? 0,
    /** O que está na tela ainda é do filtro anterior, ou nada chegou ainda. */
    atualizando: !falhou && estado?.chave !== chave,
    carregando,
    falhou,
    semFiltros: estado?.semFiltros === true,
    temMais: estado?.chave === chave && itens.length < estado.total,
    carregarMais: () => void carregar(itens.length, POR_PAGINA),
    recarregar,
  };
}
