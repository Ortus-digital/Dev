import 'server-only';
import { createHash, randomBytes } from 'node:crypto';

/**
 * Som da clínica no computador que abriu o dashboard.
 *
 * O refresh token fica num cookie httpOnly deste navegador (é o PC ligado
 * no som). O Spotify usa o Web Playback SDK; o YouTube Music usa as
 * playlists da conta Google e o player embutido.
 */

export type ProvedorMusica = 'spotify' | 'youtube';

export type Biscoito = { nome: string; valor: string; maxAge: number };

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
const DIA = 60 * 60 * 24;

export function nomeRefresh(provedor: ProvedorMusica) {
  return `ortus_musica_${provedor}`;
}

function nomePkce(provedor: ProvedorMusica) {
  return `ortus_musica_${provedor}_pkce`;
}

function nomeEstado(provedor: ProvedorMusica) {
  return `ortus_musica_${provedor}_state`;
}

export const COOKIE_ATIVA = 'ortus_musica_ativa';

export function musicaConfigurada(provedor: ProvedorMusica) {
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

export function urlRetorno(origem: string, provedor: ProvedorMusica) {
  return `${origem.replace(/\/$/, '')}/api/musica/${provedor}/retorno`;
}

type PendenciaMusica = {
  provedor: ProvedorMusica;
  verifier: string;
  expira: number;
  refresh?: string;
};

const pendencias = new Map<string, PendenciaMusica>();

function chavePendencia(provedor: ProvedorMusica, estado: string) {
  return `${provedor}:${estado}`;
}

function limparPendencias() {
  const agora = Date.now();
  for (const [chave, item] of pendencias) {
    if (item.expira < agora) pendencias.delete(chave);
  }
}

/** O navegador do sistema não leva o cookie do aplicativo. O state fica aqui até a volta. */
export function guardarPendencia(provedor: ProvedorMusica, estado: string, verifier: string) {
  limparPendencias();
  pendencias.set(chavePendencia(provedor, estado), {
    provedor,
    verifier,
    expira: Date.now() + 10 * 60 * 1000,
  });
}

export function verifierDaPendencia(provedor: ProvedorMusica, estado: string) {
  limparPendencias();
  return pendencias.get(chavePendencia(provedor, estado))?.verifier;
}

/** Esquece a pendência (o código já foi trocado ou o fluxo terminou). */
export function esquecerPendencia(provedor: ProvedorMusica, estado: string) {
  pendencias.delete(chavePendencia(provedor, estado));
}

export function guardarRefreshPendente(provedor: ProvedorMusica, estado: string, refresh: string) {
  const item = pendencias.get(chavePendencia(provedor, estado));
  if (item) item.refresh = refresh;
}

/** Entrega o refresh uma vez para a janela do aplicativo gravar o cookie dela. */
export function recolherRefresh(provedor: ProvedorMusica) {
  limparPendencias();
  for (const [chave, item] of pendencias) {
    if (item.provedor !== provedor || !item.refresh) continue;
    pendencias.delete(chave);
    return item.refresh;
  }
  return null;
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
    { nome: nomePkce(provedor), valor: verifier, maxAge: 10 * 60 },
    { nome: nomeEstado(provedor), valor: estado, maxAge: 10 * 60 },
  ];
  return { url: destino.toString(), biscoitos, estado, verifier };
}

async function trocarCodigo(provedor: ProvedorMusica, codigo: string, origem: string, verifier: string) {
  const { id, segredo } = credenciais(provedor);
  const corpo = new URLSearchParams({
    grant_type: 'authorization_code',
    code: codigo,
    redirect_uri: urlRetorno(origem, provedor),
    client_id: id,
    code_verifier: verifier,
  });
  if (segredo) corpo.set('client_secret', segredo);
  const url = provedor === 'spotify'
    ? 'https://accounts.spotify.com/api/token'
    : 'https://oauth2.googleapis.com/token';
  const resposta = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: corpo.toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const dados = await resposta.json().catch(() => ({})) as { refresh_token?: string; error?: string };
  if (!resposta.ok) return { motivo: 'troca' as const, detalhe: dados.error || String(resposta.status) };
  if (!dados.refresh_token) return { motivo: 'sem-refresh' as const, detalhe: 'sem-refresh' };
  return { refresh: dados.refresh_token };
}

export async function concluirConexao(
  provedor: ProvedorMusica,
  origem: string,
  estado: string,
  codigo: string,
  guardado: { estado?: string; verifier?: string },
) {
  if (!guardado.estado || guardado.estado !== estado || !guardado.verifier || !codigo) {
    return { motivo: 'sessao' as const, detalhe: guardado.estado ? 'estado' : 'cookie' };
  }
  const troca = await trocarCodigo(provedor, codigo, origem, guardado.verifier);
  if (!('refresh' in troca) || !troca.refresh) {
    return 'refresh' in troca ? { motivo: 'sem-refresh' as const, detalhe: 'sem-refresh' } : troca;
  }
  const refresh = troca.refresh;
  const biscoitos: Biscoito[] = [
    { nome: nomeRefresh(provedor), valor: refresh, maxAge: 30 * DIA },
    { nome: COOKIE_ATIVA, valor: provedor, maxAge: 30 * DIA },
    { nome: nomePkce(provedor), valor: '', maxAge: 0 },
    { nome: nomeEstado(provedor), valor: '', maxAge: 0 },
  ];
  return { biscoitos };
}

export function biscoitosSaida(provedor: ProvedorMusica, ativa: string | undefined): Biscoito[] {
  const lista: Biscoito[] = [
    { nome: nomeRefresh(provedor), valor: '', maxAge: 0 },
    { nome: nomePkce(provedor), valor: '', maxAge: 0 },
    { nome: nomeEstado(provedor), valor: '', maxAge: 0 },
  ];
  if (ativa === provedor) lista.push({ nome: COOKIE_ATIVA, valor: '', maxAge: 0 });
  return lista;
}

export function lerEstado(cookies: { spotify: boolean; youtube: boolean; ativa?: string }) {
  const provedor: ProvedorMusica | null = cookies.ativa === 'youtube' && cookies.youtube
    ? 'youtube'
    : cookies.ativa === 'spotify' && cookies.spotify
      ? 'spotify'
      : cookies.spotify
        ? 'spotify'
        : cookies.youtube
          ? 'youtube'
          : null;
  return {
    spotify: { configurado: musicaConfigurada('spotify'), conectado: cookies.spotify },
    youtube: { configurado: musicaConfigurada('youtube'), conectado: cookies.youtube },
    provedor,
  };
}

async function renovar(provedor: ProvedorMusica, refresh: string) {
  const { id, segredo } = credenciais(provedor);
  const corpo = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refresh,
    client_id: id,
  });
  if (segredo) corpo.set('client_secret', segredo);
  const url = provedor === 'spotify'
    ? 'https://accounts.spotify.com/api/token'
    : 'https://oauth2.googleapis.com/token';
  const resposta = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: corpo.toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const dados = await resposta.json().catch(() => ({})) as { access_token?: string; expires_in?: number; refresh_token?: string };
  if (!resposta.ok || !dados.access_token) return null;
  return {
    token: dados.access_token,
    expiraEm: dados.expires_in || 3600,
    refreshNovo: dados.refresh_token || null,
  };
}

export async function tokenMusica(provedor: ProvedorMusica, refresh: string | undefined) {
  if (!refresh || !musicaConfigurada(provedor)) return null;
  return renovar(provedor, refresh);
}

export type FaixaPlaylist = { id: string; nome: string; detalhe: string | null };

export async function listarPlaylists(provedor: ProvedorMusica, token: string): Promise<FaixaPlaylist[] | null> {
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
