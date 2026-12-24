'use client';

import { supabase } from '@/lib/supabase';
import { NO_APLICATIVO } from '@/lib/local/renovacao';

/**
 * Camada de dados das telas.
 *
 * Em produção na nuvem fala direto com o Supabase (como sempre). Dentro do
 * .exe fala com `/api/local/db`, que atende pelo SQLite e enfileira a
 * escrita para o sincronizador.
 *
 * A intenção é que as telas migradas não saibam a diferença: chamam
 * `listar/inserir/atualizar/remover` e o transporte resolve.
 */

export type FiltroLocal = {
  col: string;
  op: 'eq' | 'neq' | 'in' | 'is' | 'notnull' | 'gte' | 'lte' | 'gt' | 'lt' | 'like' | 'ilike';
  valor?: unknown;
};

/** Sem `nulosPrimeiro`, vazio fica onde o Postgres põe: no fim quando cresce, no começo quando diminui. */
export type OrdemLocal = { col: string; asc?: boolean; nulosPrimeiro?: boolean };

export type OpcoesLista = {
  filtros?: FiltroLocal[];
  ordem?: OrdemLocal[];
  limite?: number;
};

// As telas do aplicativo já nascem sabendo. Perguntar ao servidor local e tropeçar na resposta punha a
// página inteira falando com a nuvem, sem banco local e sem fila.
let modoCache: 'local' | 'nuvem' | null = NO_APLICATIVO ? 'local' : null;
let modoPromessa: Promise<'local' | 'nuvem'> | null = null;

/** Descobre (uma vez por sessão de página) se estamos dentro do desktop. */
export function modoDados(): Promise<'local' | 'nuvem'> {
  if (modoCache) return Promise.resolve(modoCache);
  if (modoPromessa) return modoPromessa;
  modoPromessa = (async () => {
    try {
      const resposta = await fetch('/api/local/status', { cache: 'no-store' });
      if (resposta.ok) {
        const dados = (await resposta.json()) as { desktop?: boolean };
        modoCache = dados.desktop ? 'local' : 'nuvem';
      } else {
        modoCache = 'nuvem';
      }
    } catch {
      modoCache = 'nuvem';
    }
    return modoCache;
  })();
  return modoPromessa;
}

export function modoDadosSincrono(): 'local' | 'nuvem' | null {
  return modoCache;
}

async function token(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token || '';
}

/** O código vai junto da frase, como no erro do Supabase: é por ele que `fraseDeErro` decide o que mostrar. */
async function lerResposta<T>(resposta: Response, falha: string): Promise<T> {
  const dados = (await resposta.json().catch(() => ({}))) as { erro?: string; codigo?: string };
  if (!resposta.ok) throw Object.assign(new Error(dados.erro || falha), { code: dados.codigo });
  return dados as T;
}

export async function chamarLocal<T>(corpo: Record<string, unknown>): Promise<T> {
  const resposta = await fetch('/api/local/db', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      Authorization: `Bearer ${await token()}`,
    },
    body: JSON.stringify(corpo),
    cache: 'no-store',
  });
  return lerResposta<T>(resposta, 'Falha no banco local.');
}

/** Traduz um filtro neutro para o encadeamento do supabase-js. */
function aplicarFiltros(consulta: any, filtros: FiltroLocal[] = []) {
  let atual = consulta;
  for (const filtro of filtros) {
    switch (filtro.op) {
      case 'eq': atual = atual.eq(filtro.col, filtro.valor); break;
      case 'neq': atual = atual.neq(filtro.col, filtro.valor); break;
      case 'in': atual = atual.in(filtro.col, filtro.valor as unknown[]); break;
      case 'is': atual = atual.is(filtro.col, filtro.valor as null | boolean); break;
      case 'notnull': atual = atual.not(filtro.col, 'is', null); break;
      case 'gte': atual = atual.gte(filtro.col, filtro.valor); break;
      case 'lte': atual = atual.lte(filtro.col, filtro.valor); break;
      case 'gt': atual = atual.gt(filtro.col, filtro.valor); break;
      case 'lt': atual = atual.lt(filtro.col, filtro.valor); break;
      case 'like': atual = atual.like(filtro.col, filtro.valor); break;
      case 'ilike': atual = atual.ilike(filtro.col, filtro.valor); break;
      default: break;
    }
  }
  return atual;
}

export async function listar<T = Record<string, unknown>>(
  tabela: string,
  opcoes: OpcoesLista = {},
): Promise<T[]> {
  const modo = await modoDados();
  if (modo === 'local') {
    const dados = await chamarLocal<{ dados: T[] }>({
      tabela,
      op: 'select',
      filtros: opcoes.filtros || [],
      ordem: opcoes.ordem || [],
      limite: opcoes.limite,
    });
    return dados.dados || [];
  }

  let consulta: any = supabase.from(tabela).select('*');
  consulta = aplicarFiltros(consulta, opcoes.filtros);
  for (const ordem of opcoes.ordem || []) {
    consulta = consulta.order(ordem.col, { ascending: ordem.asc !== false, nullsFirst: ordem.nulosPrimeiro });
  }
  if (opcoes.limite) consulta = consulta.limit(opcoes.limite);

  const { data, error } = await consulta;
  if (error) throw error;
  return (data || []) as T[];
}

export async function contar(tabela: string, filtros: FiltroLocal[] = []): Promise<number> {
  const modo = await modoDados();
  if (modo === 'local') {
    const dados = await chamarLocal<{ total: number }>({ tabela, op: 'count', filtros });
    return Number(dados.total || 0);
  }
  let consulta: any = supabase.from(tabela).select('*', { count: 'exact', head: true });
  consulta = aplicarFiltros(consulta, filtros);
  const { count, error } = await consulta;
  if (error) throw error;
  return Number(count || 0);
}

export async function inserir<T = Record<string, unknown>>(
  tabela: string,
  dados: Record<string, unknown>,
): Promise<T> {
  const modo = await modoDados();
  if (modo === 'local') {
    const resposta = await chamarLocal<{ dados: T }>({ tabela, op: 'insert', dados });
    return resposta.dados;
  }
  const { data, error } = await supabase.from(tabela).insert(dados).select('*').single();
  if (error) throw error;
  return data as T;
}

export async function atualizar<T = Record<string, unknown>>(
  tabela: string,
  id: string | number,
  dados: Record<string, unknown>,
): Promise<T> {
  const modo = await modoDados();
  if (modo === 'local') {
    const resposta = await chamarLocal<{ dados: T | null }>({ tabela, op: 'update', id, dados });
    if (!resposta.dados) throw Object.assign(new Error('Este registro não existe mais. Atualize a tela.'), { code: 'P0001' });
    return resposta.dados;
  }
  const { data, error } = await supabase.from(tabela).update(dados).eq('id', id).select('*').single();
  if (error) throw error;
  return data as T;
}

export async function remover(tabela: string, id: string | number): Promise<void> {
  const modo = await modoDados();
  if (modo === 'local') {
    await chamarLocal({ tabela, op: 'delete', id });
    return;
  }
  // A regra de acesso barra a exclusão sem dar erro: sem a linha de volta, nada foi excluído.
  const { data, error } = await supabase.from(tabela).delete().eq('id', id).select('id');
  if (error) throw error;
  if (!data?.length) throw Object.assign(new Error('Não foi excluído: o registro já saiu, ou o seu acesso não permite.'), { code: 'P0001' });
}

/** Upsert: no local o processo principal decide entre INSERT e UPDATE. */
export async function salvar<T = Record<string, unknown>>(
  tabela: string,
  dados: Record<string, unknown>,
  id?: string | number | null,
): Promise<T> {
  const modo = await modoDados();
  if (modo === 'local') {
    const resposta = await chamarLocal<{ dados: T }>({ tabela, op: 'upsert', id: id ?? dados.id ?? null, dados });
    return resposta.dados;
  }
  const { data, error } = await supabase.from(tabela).upsert(dados).select('*').single();
  if (error) throw error;
  return data as T;
}

// ---------------------------------------------------------------------
// Sessão em cache (login offline)
// ---------------------------------------------------------------------

export type SessaoCache = {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  user?: { id: string; email?: string | null };
  perfil?: Record<string, unknown> | null;
  clinicas?: Array<{ id: string | number; nome: string }>;
  /** A pessoa acabou de entrar com a senha: este login vale no lugar do guardado. */
  entrou?: boolean;
};

export async function salvarSessaoCache(sessao: SessaoCache | null, senha?: string): Promise<void> {
  const modo = await modoDados();
  if (modo !== 'local') return;
  try {
    if (sessao) {
      await fetch('/api/local/sessao', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(senha ? { dados: sessao, senha } : { dados: sessao }),
      });
    } else {
      await fetch('/api/local/sessao', { method: 'DELETE' });
    }
  } catch {
    /* cache é melhor-esforço: nunca impede o login */
  }
}

/** Guarda a senha nova para o próximo acesso sem internet. No site é no-op. */
export async function gravarVerificadorSenha(senha: string): Promise<void> {
  if (!senha) return;
  const { data } = await supabase.auth.getSession();
  const sessao = data.session;
  if (!sessao?.access_token || !sessao.user?.id) return;
  await salvarSessaoCache({
    access_token: sessao.access_token,
    refresh_token: sessao.refresh_token,
    expires_at: sessao.expires_at ?? undefined,
    user: { id: sessao.user.id, email: sessao.user.email ?? null },
  }, senha);
}

export type SessaoCacheUI = {
  autenticado: boolean;
  expira_em?: number | null;
  user?: { id: string; email?: string | null } | null;
  perfil?: Record<string, unknown> | null;
  clinicas?: Array<{ id: string | number; nome: string }>;
  salvo_em?: string | null;
};

/** Sessão em cache (sem tokens) — usada para abrir o app sem internet. */
export async function lerSessaoCacheUI(): Promise<SessaoCacheUI | null> {
  try {
    const resposta = await fetch('/api/local/sessao', { cache: 'no-store' });
    if (!resposta.ok) return null;
    const dados = (await resposta.json()) as SessaoCacheUI;
    return dados.autenticado ? dados : null;
  } catch {
    return null;
  }
}

export type EstadoSyncUI = {
  estado: 'iniciando' | 'sincronizando' | 'sincronizado' | 'offline' | 'erro' | 'login';
  pendentes: number;
  /** O que pede uma decisão da pessoa. */
  conflitos: number;
  /** O que ela só precisa saber. */
  avisos: number;
  /** Outras pessoas que usam este computador e têm algo esperando por elas. */
  outros: { nome: string | null; enviar: number; conferir: number }[];
  arquivos: { esperando: number; parados: number };
  ultimoEnvioOk: string | null;
  online: boolean | null;
  bootstrap: boolean;
  /** Minutos a mais (ou a menos) no relógio deste computador. 0 = certo. */
  relogioMinutos: number;
  /** Frase pronta sobre o que está segurando o envio. */
  recado: string | null;
  versao: string;
  atualizacao: { versao: string; baixar: string; novidades: string[]; obrigatoria: boolean } | null;
};

export async function estadoSyncUI(): Promise<EstadoSyncUI | null> {
  const modo = await modoDados();
  if (modo !== 'local') return null;
  try {
    const resposta = await fetch('/api/local/sync', {
      headers: { Authorization: `Bearer ${await token()}` },
      cache: 'no-store',
    });
    if (!resposta.ok) return null;
    return (await resposta.json()) as EstadoSyncUI;
  } catch {
    return null;
  }
}

/** Um passo dentro de uma coluna JSON: chave, item de lista pelo id, ou o próprio texto. */
export type PassoSync = string | { id: string | number } | { texto: string };
/** Um pedaço de coluna JSON que mudou (ver desktop/lib/mescla.cjs). */
export type PedacoSync = { caminho: PassoSync[]; de?: unknown; para?: unknown; nasce?: boolean; soltas?: boolean };

export type ConflitoSyncUI = {
  id: number;
  tabela: string;
  linha_id: string;
  clinica_id: string | null;
  versao_local: Record<string, unknown> | null;
  versao_remota: Record<string, unknown> | null;
  escolhido: string;
  /** 'auto' (os dois lados mudaram), 'recusado' (a nuvem não aceitou) ou 'aviso' (não há o que decidir). */
  resolucao: string;
  /** Em 'recusado' e 'aviso': por quê. */
  motivo?: string | null;
  /** O que o banco disse, quando é frase para a pessoa. */
  frase?: string | null;
  /** Só o que está em disputa; o resto da linha já foi juntado. */
  campos?: { coluna: string; caminho?: PassoSync[]; nosso?: unknown; deles?: unknown }[] | null;
  /** O que foi recusado e, numa edição, de quanto para quanto. */
  operacao?: {
    op: 'insert' | 'update' | 'delete';
    mudancas?: Record<string, { de?: unknown; para?: unknown; json?: PedacoSync[] }> | null;
  } | null;
  paciente?: string | null;
  detectado_em: string;
};

/** Leitura que falha é erro, e não lista vazia: "nada para decidir" seria mentira. */
export async function listarConflitosUI(): Promise<ConflitoSyncUI[]> {
  const modo = await modoDados();
  if (modo !== 'local') return [];
  const resposta = await fetch('/api/local/conflitos', {
    headers: { Authorization: `Bearer ${await token()}` },
    cache: 'no-store',
  });
  return (await lerResposta<{ dados?: ConflitoSyncUI[] }>(resposta, 'A lista não foi lida.')).dados || [];
}

/** `true`: alguém mudou o mesmo depois, e a pergunta voltou para a lista com o valor de agora. */
export async function resolverConflitoUI(id: number, escolha: 'local' | 'remoto'): Promise<boolean> {
  const resposta = await fetch('/api/local/conflitos', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      Authorization: `Bearer ${await token()}`,
    },
    body: JSON.stringify({ id, escolha }),
  });
  return (await lerResposta<{ voltou?: boolean }>(resposta, 'Não foi possível resolver o conflito.')).voltou === true;
}

export async function sincronizarAgoraUI(): Promise<EstadoSyncUI | null> {
  const modo = await modoDados();
  if (modo !== 'local') return null;
  try {
    const resposta = await fetch('/api/local/sync', {
      method: 'POST',
      headers: { Authorization: `Bearer ${await token()}` },
    });
    if (!resposta.ok) return null;
    return (await resposta.json()) as EstadoSyncUI;
  } catch {
    return null;
  }
}

export type OperacaoLote = {
  tabela: string;
  op: 'insert' | 'update' | 'delete';
  id?: string | number;
  dados?: Record<string, unknown>;
  /** Colunas que a linha ainda precisa ter; se uma for diferente, nada do lote é gravado. */
  esperado?: Record<string, unknown>;
};

/**
 * Grava tudo ou nada no banco do computador e devolve as linhas na ordem das operações. Só no
 * aplicativo: no site quem faz isso são as funções do banco.
 */
export async function gravarLote(operacoes: OperacaoLote[]): Promise<Record<string, unknown>[]> {
  return (await chamarLocal<{ dados: Record<string, unknown>[] }>({ op: 'lote', operacoes })).dados;
}

// ---------------------------------------------------------------------
// Arquivos que esperam a internet para ir ao site
// ---------------------------------------------------------------------

export type ArquivoNaFila = {
  caminho: string;
  op: 'enviar' | 'apagar';
  /** O site recusou: só segue se a pessoa mandar tentar de novo. */
  parado: boolean;
  frase: string | null;
  criado_em: string;
  paciente: string | null;
  /** O paciente foi excluído, ou passou para uma unidade em que a pessoa não entra. */
  sem_paciente: boolean;
};

async function pedirArquivos(metodo: 'GET' | 'POST', corpo?: Record<string, unknown>): Promise<Response> {
  return fetch('/api/local/arquivos', {
    method: metodo,
    headers: { ...(corpo ? { 'content-type': 'application/json' } : {}), Authorization: `Bearer ${await token()}` },
    body: corpo ? JSON.stringify(corpo) : undefined,
    cache: 'no-store',
  });
}

/** Tudo o que a pessoa tem na fila de arquivos deste computador. No site, nada. */
export async function listarArquivosUI(): Promise<ArquivoNaFila[]> {
  if ((await modoDados()) !== 'local') return [];
  return (await lerResposta<{ dados?: ArquivoNaFila[] }>(await pedirArquivos('GET'), 'A lista de arquivos não foi lida.')).dados || [];
}

/** Caminho do arquivo → como está o envio dele. O que não está aqui já chegou ao site. */
export async function arquivosPendentesUI(): Promise<Map<string, { parado: boolean; frase: string | null }>> {
  const fila = (await listarArquivosUI()).filter((a) => a.op === 'enviar');
  return new Map(fila.map((a) => [a.caminho, { parado: a.parado, frase: a.frase }]));
}

async function mandarArquivo(corpo: { acao: 'tentar' | 'desistir'; caminho?: string }, falha: string): Promise<void> {
  if ((await modoDados()) !== 'local') return;
  await lerResposta(await pedirArquivos('POST', corpo), falha);
}

/** Recomeça o envio de um arquivo parado, ou de todos. */
export async function tentarArquivoUI(caminho?: string): Promise<void> {
  await mandarArquivo({ acao: 'tentar', caminho }, 'Não foi possível tentar de novo.');
}

/** Exclusão parada: o arquivo continua no site. Envio parado de paciente que não existe mais: sai deste computador. */
export async function desistirDoArquivoUI(caminho: string): Promise<void> {
  await mandarArquivo({ acao: 'desistir', caminho }, 'Não foi possível tirar da lista.');
}
