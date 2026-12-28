import { createHash, randomBytes } from 'node:crypto';

/**
 * Som da clínica no computador que abriu o dashboard.
 *
 * O refresh token fica num cookie httpOnly deste navegador (é o PC ligado
 * no som). O Spotify usa o Web Playback SDK; o YouTube Music usa as
 * playlists da conta Google e o player embutido.
 *
 * Quem usa: a API do site (api/src/musica) e o servidor do aplicativo de
 * computador (app/api/musica).
 */

export type ProvedorMusica = 'spotify' | 'youtube';

export function provedorDe(valor: string): ProvedorMusica | null {
  return valor === 'spotify' || valor === 'youtube' ? valor : null;
}

/** `maxAge` em segundos; zero apaga. */
export type Biscoito = { nome: string; valor: string; maxAge: number };
/** Lê um cookie do pedido. */
export type LerBiscoito = (nome: string) => string | undefined;
export type RespostaMusica = { status: number; corpo: unknown; biscoitos?: Biscoito[] };

const ESCOPO_SPOTIFY = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'playlist-read-private',
  'playlist-read-collaborative',
].join(' ');

const ESCOPO_YOUTUBE = 'https://www.googleapis.com/auth/youtube.readonly';
const DEZ_MINUTOS = 10 * 60;
const TRINTA_DIAS = 30 * 24 * 60 * 60;

function nomeRefresh(provedor: ProvedorMusica) {
  return `ortus_musica_${provedor}`;
}

function nomePkce(provedor: ProvedorMusica) {
  return `ortus_musica_${provedor}_pkce`;
}

function nomeEstado(provedor: ProvedorMusica) {
  return `ortus_musica_${provedor}_state`;
}

const COOKIE_ATIVA = 'ortus_musica_ativa';

/** Os cookies de uma conta que acabou de entrar. */
export const biscoitosDaConta = (provedor: ProvedorMusica, refresh: string): Biscoito[] => [
  { nome: nomeRefresh(provedor), valor: refresh, maxAge: TRINTA_DIAS },
  { nome: COOKIE_ATIVA, valor: provedor, maxAge: TRINTA_DIAS },
];

/** Os cookies como vão ficar depois desta resposta. */
const comEstes = (ler: LerBiscoito, novos: Biscoito[]): LerBiscoito => (nome) => {
  const novo = novos.find((b) => b.nome === nome);
  return novo ? novo.valor || undefined : ler(nome);
};

function musicaConfigurada(provedor: ProvedorMusica) {
  const { id, segredo } = credenciais(provedor);
  return Boolean(id && segredo);
}

function credenciais(provedor: ProvedorMusica) {
  if (provedor === 'spotify') {
    return {
      id: (process.env.SPOTIFY_CLIENT_ID || '').trim(),
      segredo: (process.env.SPOTIFY_CLIENT_SECRET || '').trim(),
    };
  }
  return {
    id: (process.env.YOUTUBE_CLIENT_ID || '').trim(),
    segredo: (process.env.YOUTUBE_CLIENT_SECRET || '').trim(),
  };
}

function urlRetorno(origem: string, provedor: ProvedorMusica) {
  return `${origem.replace(/\/$/, '')}/api/musica/${provedor}/retorno`;
}

export function comecarConexao(provedor: ProvedorMusica, origem: string) {
  const { id } = credenciais(provedor);
  if (!musicaConfigurada(provedor)) return null;
  const verifier = randomBytes(32).toString('base64url');
  const estado = randomBytes(16).toString('base64url');
  const desafio = createHash('sha256').update(verifier).digest('base64url');
  const destino = new URL(provedor === 'spotify'
    ? 'https://accounts.spotify.com/authorize'
    : 'https://accounts.google.com/o/oauth2/v2/auth');
  destino.searchParams.set('client_id', id);
  destino.searchParams.set('response_type', 'code');
  destino.searchParams.set('redirect_uri', urlRetorno(origem, provedor));
  destino.searchParams.set('state', estado);
  destino.searchParams.set('code_challenge_method', 'S256');
  destino.searchParams.set('code_challenge', desafio);
  if (provedor === 'spotify') {
    destino.searchParams.set('scope', ESCOPO_SPOTIFY);
  } else {
    destino.searchParams.set('scope', ESCOPO_YOUTUBE);
    destino.searchParams.set('access_type', 'offline');
    destino.searchParams.set('prompt', 'consent');
    destino.searchParams.set('include_granted_scopes', 'true');
  }
  const biscoitos: Biscoito[] = [
    { nome: nomePkce(provedor), valor: verifier, maxAge: DEZ_MINUTOS },
    { nome: nomeEstado(provedor), valor: estado, maxAge: DEZ_MINUTOS },
  ];
  return { url: destino.toString(), biscoitos, estado, verifier };
}

/** O state e o PKCE que ficaram neste navegador quando ele começou a conexão. */
export const comecoGuardado = (provedor: ProvedorMusica, ler: LerBiscoito) => ({ estado: ler(nomeEstado(provedor)), verifier: ler(nomePkce(provedor)) });

type RespostaDoProvedor = { access_token?: string; expires_in?: number; refresh_token?: string; error?: string };

async function pedirToken(provedor: ProvedorMusica, campos: Record<string, string>): Promise<{ ok: boolean; status: number; dados: RespostaDoProvedor }> {
  const { id, segredo } = credenciais(provedor);
  const resposta = await fetch(provedor === 'spotify' ? 'https://accounts.spotify.com/api/token' : 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...campos, client_id: id, client_secret: segredo }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  return { ok: resposta.ok, status: resposta.status, dados: (await resposta.json().catch(() => ({}))) as RespostaDoProvedor };
}

/** `motivo` é o código que a tela traduz (motivoDe, em PlayerClinica.tsx); `detalhe` é para o registro. */
export async function concluirConexao(
  provedor: ProvedorMusica,
  origem: string,
  estado: string,
  codigo: string,
  guardado: { estado?: string; verifier?: string },
): Promise<{ refresh: string; biscoitos: Biscoito[] } | { motivo: 'sessao' | 'troca' | 'sem-refresh'; detalhe: string }> {
  if (!guardado.estado || guardado.estado !== estado || !guardado.verifier) {
    return { motivo: 'sessao', detalhe: guardado.estado ? 'estado' : 'cookie' };
  }
  const troca = await pedirToken(provedor, {
    grant_type: 'authorization_code', code: codigo, redirect_uri: urlRetorno(origem, provedor), code_verifier: guardado.verifier,
  }).catch(() => null);
  if (!troca) return { motivo: 'troca', detalhe: 'sem resposta' };
  if (!troca.ok) return { motivo: 'troca', detalhe: troca.dados.error || String(troca.status) };
  const refresh = troca.dados.refresh_token;
  if (!refresh) return { motivo: 'sem-refresh', detalhe: 'sem-refresh' };
  return {
    refresh,
    biscoitos: [
      ...biscoitosDaConta(provedor, refresh),
      { nome: nomePkce(provedor), valor: '', maxAge: 0 },
      { nome: nomeEstado(provedor), valor: '', maxAge: 0 },
    ],
  };
}

/** Quem está ligado neste navegador. `novos`: os cookies que saem junto com a resposta. */
export function lerEstado(ler: LerBiscoito, novos: Biscoito[] = []) {
  const agora = comEstes(ler, novos);
  const conectado = { spotify: Boolean(agora(nomeRefresh('spotify'))), youtube: Boolean(agora(nomeRefresh('youtube'))) };
  const ativa = agora(COOKIE_ATIVA);
  const provedor: ProvedorMusica | null = ativa === 'youtube' && conectado.youtube ? 'youtube' : conectado.spotify ? 'spotify' : conectado.youtube ? 'youtube' : null;
  return {
    spotify: { configurado: musicaConfigurada('spotify'), conectado: conectado.spotify },
    youtube: { configurado: musicaConfigurada('youtube'), conectado: conectado.youtube },
    provedor,
  };
}

const DESCONECTADA: RespostaMusica = { status: 401, corpo: { error: 'Conta desconectada.' } };

/** Token de acesso para o player tocar. O provedor pode trocar o refresh nesta hora: o cookie acompanha. */
async function acessoDaConta(provedor: ProvedorMusica, ler: LerBiscoito): Promise<{ token: string; expiraEm: number; biscoitos: Biscoito[] } | null> {
  const refresh = ler(nomeRefresh(provedor));
  if (!refresh || !musicaConfigurada(provedor)) return null;
  const { ok, dados } = await pedirToken(provedor, { grant_type: 'refresh_token', refresh_token: refresh });
  if (!ok || !dados.access_token) return null;
  return {
    token: dados.access_token,
    expiraEm: dados.expires_in || 3600,
    biscoitos: dados.refresh_token ? [{ nome: nomeRefresh(provedor), valor: dados.refresh_token, maxAge: TRINTA_DIAS }] : [],
  };
}

export async function darToken(provedor: ProvedorMusica, ler: LerBiscoito): Promise<RespostaMusica> {
  const acesso = await acessoDaConta(provedor, ler);
  if (!acesso) return DESCONECTADA;
  return { status: 200, corpo: { token: acesso.token, expiraEm: acesso.expiraEm }, biscoitos: acesso.biscoitos };
}

export async function darPlaylists(provedor: ProvedorMusica, ler: LerBiscoito): Promise<RespostaMusica> {
  const acesso = await acessoDaConta(provedor, ler);
  if (!acesso) return DESCONECTADA;
  const playlists = await listarPlaylists(provedor, acesso.token);
  return playlists
    ? { status: 200, corpo: { playlists }, biscoitos: acesso.biscoitos }
    : { status: 502, corpo: { error: 'Não foi possível ler as playlists.' }, biscoitos: acesso.biscoitos };
}

/** Troca qual das duas contas toca. */
export function usarConta(provedor: ProvedorMusica, ler: LerBiscoito): RespostaMusica {
  if (!ler(nomeRefresh(provedor))) return DESCONECTADA;
  return { status: 200, corpo: { ok: true }, biscoitos: [{ nome: COOKIE_ATIVA, valor: provedor, maxAge: TRINTA_DIAS }] };
}

/** Sai da conta neste navegador. */
export function sairDaConta(provedor: ProvedorMusica, ler: LerBiscoito): RespostaMusica {
  const saem = [nomeRefresh(provedor), nomePkce(provedor), nomeEstado(provedor), ...(ler(COOKIE_ATIVA) === provedor ? [COOKIE_ATIVA] : [])];
  const biscoitos = saem.map((nome): Biscoito => ({ nome, valor: '', maxAge: 0 }));
  return { status: 200, corpo: lerEstado(ler, biscoitos), biscoitos };
}

type FaixaPlaylist = { id: string; nome: string; detalhe: string | null };

async function listarPlaylists(provedor: ProvedorMusica, token: string): Promise<FaixaPlaylist[] | null> {
  if (provedor === 'spotify') {
    const resposta = await fetch('https://api.spotify.com/v1/me/playlists?limit=30', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!resposta.ok) return null;
    const dados = await resposta.json() as { items?: Array<{ id?: string; name?: string; tracks?: { total?: number } }> };
    return (dados.items || [])
      .filter((item) => item.id && item.name)
      .map((item) => ({
        id: item.id as string,
        nome: item.name as string,
        detalhe: typeof item.tracks?.total === 'number' ? `${item.tracks.total} músicas` : null,
      }));
  }
  const resposta = await fetch('https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=25', {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!resposta.ok) return null;
  const dados = await resposta.json() as {
    items?: Array<{ id?: string; snippet?: { title?: string }; contentDetails?: { itemCount?: number } }>;
  };
  return (dados.items || [])
    .filter((item) => item.id && item.snippet?.title)
    .map((item) => ({
      id: item.id as string,
      nome: item.snippet?.title as string,
      detalhe: typeof item.contentDetails?.itemCount === 'number' ? `${item.contentDetails.itemCount} vídeos` : null,
    }));
}
