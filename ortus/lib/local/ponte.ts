import 'server-only';

/**
 * Ponte entre o Next local e a API de dados do processo principal do Electron.
 *
 * No navegador (Vercel) nada disso existe: `desktopAtivo()` é false e as telas
 * seguem falando direto com o Supabase. Dentro do .exe, o SQLite é a fonte de
 * verdade e a nuvem só recebe o que o sincronizador empurrar.
 */

const URL_DADOS = (process.env.ORTUS_DB_URL || '').replace(/\/$/, '');
const SEGREDO = process.env.ORTUS_DB_SEGREDO || '';

export function desktopAtivo(): boolean {
  return process.env.ORTUS_DESKTOP === '1' && Boolean(URL_DADOS) && Boolean(SEGREDO);
}

export type RespostaDados<T> = { dados: T };

async function chamar<T>(caminho: string, init?: { method?: string; body?: unknown }): Promise<T> {
  if (!desktopAtivo()) {
    throw Object.assign(new Error('A camada local só existe no aplicativo desktop.'), { status: 501 });
  }
  const resposta = await fetch(`${URL_DADOS}${caminho}`, {
    method: init?.method || 'GET',
    headers: {
      'content-type': 'application/json',
      'x-ortus-db-secret': SEGREDO,
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
  });

  const texto = await resposta.text();
  const dados = texto ? JSON.parse(texto) : {};
  if (!resposta.ok) {
    const { erro, codigo } = dados as { erro?: string; codigo?: string };
    throw Object.assign(new Error(erro || 'Falha na camada local.'), { status: resposta.status, codigo });
  }
  return dados as T;
}

export type FiltroLocal = { col: string; op: string; valor?: unknown };
export type OrdemLocal = { col: string; asc?: boolean; nulosPrimeiro?: boolean };

export type OperacaoLocal = {
  tabela: string;
  op?: 'insert' | 'update' | 'upsert' | 'delete';
  dados?: Record<string, unknown>;
  id?: string | number | null;
};

/**
 * `daPessoa`: quem pede é a tela. Num computador dividido, só vem o que a pessoa que está nele agora veria no site.
 * As rotas do programa (arquivos, WhatsApp) leem sem o recorte, para conferir o acesso por conta própria.
 */
export async function consultarLocal<T = Record<string, unknown>>(
  tabela: string,
  opcoes: { filtros?: FiltroLocal[]; ordem?: OrdemLocal[]; limite?: number; offset?: number; daPessoa?: boolean } = {},
): Promise<T[]> {
  const resposta = await chamar<RespostaDados<T[]>>('/consulta', {
    method: 'POST',
    body: { tabela, ...opcoes },
  });
  return resposta.dados || [];
}

export async function contarLocal(tabela: string, opcoes: { filtros?: FiltroLocal[]; daPessoa?: boolean } = {}): Promise<number> {
  const resposta = await chamar<{ total: number }>('/contar', { method: 'POST', body: { tabela, ...opcoes } });
  return Number(resposta.total || 0);
}

export type PedidoDeGravacao = {
  tabela: string;
  op: 'insert' | 'update' | 'upsert' | 'delete';
  dados?: Record<string, unknown> | Record<string, unknown>[];
  id?: string | number | null;
  /** Em `update` e `delete` sem `id`: as linhas que mudam. */
  filtros?: FiltroLocal[];
  /** Em `upsert`: as colunas que dizem se a linha já existe. */
  chaves?: string[];
  ignorarRepetidos?: boolean;
  /** Em `update` e `delete`: só mexe no que a pessoa enxerga (ver `consultarLocal`). */
  daPessoa?: boolean;
};

/** Uma linha, uma lista, ou todas as que batem com o filtro: a busca e a gravação são uma transação só. */
export async function gravarVariasLocal(
  pedido: PedidoDeGravacao,
): Promise<Record<string, unknown> | Record<string, unknown>[] | null> {
  return (await chamar<RespostaDados<Record<string, unknown> | Record<string, unknown>[] | null>>('/gravar-varias', { method: 'POST', body: pedido })).dados;
}

/** Tudo ou nada. `esperado`: colunas que a linha ainda precisa ter. */
export async function gravarLoteLocal(
  operacoes: (OperacaoLocal & { esperado?: Record<string, unknown> })[],
): Promise<(Record<string, unknown> | null)[]> {
  return (await chamar<RespostaDados<(Record<string, unknown> | null)[]>>('/lote', { method: 'POST', body: { operacoes } })).dados;
}

export type EstadoSync = {
  estado: 'iniciando' | 'sincronizando' | 'sincronizado' | 'offline' | 'erro' | 'login';
  pendentes: number;
  conflitos: number;
  avisos: number;
  outros: { nome: string | null; enviar: number; conferir: number }[];
  ultimoEnvioOk: string | null;
  ultimaTentativa: string | null;
  ultimoErro: string | null;
  /** O banco da nuvem ainda não recebeu a atualização que esta versão do aplicativo usa. */
  faltaAtualizacao: boolean;
  online: boolean | null;
  bootstrap: boolean;
  /** Diferença para o relógio da nuvem (positivo = este computador está atrasado). */
  relogioMs: number;
  arquivos: { esperando: number; parados: number };
  versao: string;
  atualizacao: { versao: string; baixar: string; novidades: string[]; obrigatoria: boolean } | null;
};

export async function estadoSync(): Promise<EstadoSync> {
  return chamar<EstadoSync>('/sync/estado');
}

export async function sincronizarAgora(): Promise<EstadoSync> {
  return chamar<EstadoSync>('/sync/agora', { method: 'POST' });
}

export async function bootstrapLocal(): Promise<{ ok: boolean; linhas?: number; motivo?: string }> {
  return chamar('/bootstrap', { method: 'POST' });
}

export type ConflitoSync = {
  id: number;
  tabela: string;
  linha_id: string;
  clinica_id: string | null;
  versao_local: Record<string, unknown> | null;
  versao_remota: Record<string, unknown> | null;
  escolhido: string;
  resolucao: string;
  motivo?: string | null;
  frase?: string | null;
  campos?: Record<string, unknown>[] | null;
  operacao?: { op: string } | null;
  paciente?: string | null;
  detectado_em: string;
};

export async function listarConflitos(): Promise<ConflitoSync[]> {
  const resposta = await chamar<{ dados: ConflitoSync[] }>('/sync/conflitos');
  return resposta.dados || [];
}

/** `true`: alguém mudou o mesmo depois, e a pergunta voltou para a lista com o valor de agora. */
export async function resolverConflito(id: number, escolha: 'local' | 'remoto'): Promise<boolean> {
  const { voltou } = await chamar<{ voltou?: boolean }>('/sync/resolver', { method: 'POST', body: { id, escolha } });
  return voltou === true;
}

export type SessaoLocal = {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  user?: { id: string; email?: string | null };
  perfil?: Record<string, unknown> | null;
  clinicas?: Array<{ id: string | number; nome: string }>;
  verificador?: { email: string; salt: string; hash: string };
  salvoEm?: string;
  /** A pessoa acabou de entrar com a senha: este login vale no lugar do guardado. Não fica gravado. */
  entrou?: boolean;
  /** A nuvem não renova mais este login: senha trocada, ou acesso encerrado. */
  precisa_entrar?: boolean;
  /** Falso logo depois de outra pessoa entrar: o que está no computador ainda é de quem usava antes. */
  acesso_pronto?: boolean;
};

export async function lerSessaoLocal(): Promise<SessaoLocal | null> {
  const resposta = await chamar<{ dados: SessaoLocal | null }>('/sessao');
  return resposta.dados ?? null;
}

/** `null` = sair. Um token mais velho que o guardado, da mesma pessoa, não entra: quem decide é o programa. */
export async function salvarSessaoLocal(sessao: SessaoLocal | null): Promise<void> {
  await chamar('/sessao', { method: 'POST', body: { dados: sessao } });
}

/**
 * O login deste computador em dia, no formato da resposta do Supabase. Só o programa renova: a janela e a
 * sincronização usam o mesmo.
 */
export async function renovarSessaoLocal(): Promise<{ status: number; corpo: Record<string, unknown> }> {
  return chamar('/sessao/renovar', { method: 'POST' });
}

export type ArquivoNaFila = {
  caminho: string;
  op: 'enviar' | 'apagar';
  parado: boolean;
  frase: string | null;
  criado_em: string;
  paciente: string | null;
  sem_paciente: boolean;
};

export async function arquivosNaFila(): Promise<ArquivoNaFila[]> {
  return (await chamar<RespostaDados<ArquivoNaFila[]>>('/arquivos/fila')).dados || [];
}

/** O arquivo já está no disco (ou já saiu dele): o site fica sabendo quando houver internet. */
export async function enfileirarArquivo(caminho: string, op: 'enviar' | 'apagar', tipo: string | null = null): Promise<void> {
  await chamar('/arquivos/fila', { method: 'POST', body: { caminho, op, tipo } });
}

export async function tentarArquivo(caminho?: string | null): Promise<void> {
  await chamar('/arquivos/tentar', { method: 'POST', body: { caminho: caminho || null } });
}

/** Exclusão parada: o arquivo continua no site. Envio parado de paciente que não existe mais: sai deste computador. */
export async function desistirDoArquivo(caminho: string): Promise<void> {
  await chamar('/arquivos/desistir', { method: 'POST', body: { caminho } });
}

/** Põe no disco o arquivo que só está no site. `false` = não está lá, ou não deu para trazer. */
export async function buscarArquivo(caminho: string, versao: string | null = null): Promise<boolean> {
  return (await chamar<{ ok: boolean }>('/arquivos/buscar', { method: 'POST', body: { caminho, versao } })).ok;
}

export async function estatisticasLocais(): Promise<Record<string, unknown>> {
  return chamar('/estatisticas');
}

export type EstadoYtMusicLocal = {
  aberto: boolean;
  visivel: boolean;
  tocando: boolean;
  posicao: number;
  duracao: number;
  terminou: boolean;
  videoId: string;
  titulo?: string;
  artista?: string;
  capa?: string;
};

export async function estadoYtMusicLocal(): Promise<EstadoYtMusicLocal> {
  return chamar<EstadoYtMusicLocal>('/ytmusic');
}

export type AcaoYtMusic =
  | 'tocar' | 'pausar' | 'retomar' | 'alternar' | 'buscar' | 'volume'
  | 'mostrar' | 'fechar' | 'entrar' | 'proxima' | 'anterior';

export async function comandoYtMusicLocal(
  acao: AcaoYtMusic,
  dados: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return chamar<Record<string, unknown>>('/ytmusic', {
    method: 'POST',
    body: { acao, ...dados },
  });
}

/** Caminho absoluto da pasta de arquivos locais (fotos, documentos, mídia). */
export const PASTA_ARQUIVOS = process.env.ORTUS_ARQUIVOS_DIR || '';
