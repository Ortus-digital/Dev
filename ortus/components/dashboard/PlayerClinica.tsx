'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ListMusic, Loader2, Music2, Pause, Play, Repeat, Repeat1, Search, Shuffle, SkipBack, SkipForward, Video, Volume1, Volume2, VolumeX } from 'lucide-react';

type Provedor = 'spotify' | 'youtube';
type Repeticao = 'off' | 'context' | 'track';

type Estado = {
  spotify: { configurado: boolean; conectado: boolean };
  youtube: { configurado: boolean; conectado: boolean };
  provedor: Provedor | null;
};

type Playlist = { id: string; nome: string; detalhe: string | null };
type Faixa = { id: string; nome: string; detalhe: string | null; indice: number; capa: string | null; bloqueada?: boolean };
type Painel = 'playlist' | 'musicas' | 'busca';
type PedidoSpotify = { context_uri: string; offset?: { uri: string } } | { uris: string[] };

type EstadoReproducao = {
  paused: boolean;
  position: number;
  duration: number;
  shuffle?: boolean;
  repeat_mode?: number;
  track_window: {
    current_track: {
      name: string;
      uri?: string;
      artists: Array<{ name: string }>;
      album?: { images?: Array<{ url: string }> };
    };
  };
};

type TocadorSpotify = {
  connect: () => Promise<boolean>;
  activateElement: () => Promise<void>;
  disconnect: () => void;
  togglePlay: () => Promise<void>;
  nextTrack: () => Promise<void>;
  previousTrack: () => Promise<void>;
  seek: (ms: number) => Promise<void>;
  getCurrentState: () => Promise<EstadoReproducao | null>;
  setVolume: (valor: number) => Promise<void>;
  addListener: (evento: string, fn: (dado: unknown) => void) => void;
};

type TocadorYouTube = {
  playVideo: () => void;
  pauseVideo: () => void;
  nextVideo: () => void;
  previousVideo: () => void;
  playVideoAt: (indice: number) => void;
  seekTo: (segundos: number, preciso: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  getPlaylistIndex: () => number;
  setVolume: (valor: number) => void;
  setShuffle: (ativo: boolean) => void;
  setLoop: (ativo: boolean) => void;
  setSize: (largura: number, altura: number) => void;
  loadPlaylist: (lista: string, indice?: number, inicio?: number) => void;
  loadVideoById: (id: string) => void;
  unMute: () => void;
  getVideoData: () => { title?: string; author?: string; video_id?: string };
  destroy: () => void;
};

declare global {
  interface Window {
    onSpotifyWebPlaybackSDKReady?: () => void;
    Spotify?: { Player: new (opcoes: object) => TocadorSpotify };
    YT?: {
      Player: new (el: HTMLElement, opcoes: object) => TocadorYouTube;
      PlayerState: { PLAYING: number; PAUSED: number; ENDED: number };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

const VAZIO: Estado = {
  spotify: { configurado: false, conectado: false },
  youtube: { configurado: false, conectado: false },
  provedor: null,
};

const CHAVE_LISTA = 'ortus-som-playlist';
const AVISO_BLOQUEIO = 'No navegador, o YouTube bloqueou esta música. Use o Spotify ou o app Ortus (.exe).';
const CHAVE_PENDENTE = 'ortus-som-pendente';
const CHAVE_VOLUME = 'ortus-som-volume';
const AVISO_CONTA_GOOGLE = 'Entre na sua conta do Google na janela que abriu no Ortus. É só uma vez.';

function limparArtista(detalhe: string | null) {
  return (detalhe || '').replace(/\s*-\s*Topic\s*$/i, '').trim();
}

function estadoValido(dados: unknown): dados is Estado {
  if (!dados || typeof dados !== 'object') return false;
  const candidato = dados as Estado;
  return Boolean(candidato.spotify && candidato.youtube && typeof candidato.spotify.configurado === 'boolean');
}

function motivoDe(codigo: string | null) {
  if (codigo === 'spotify') return 'O Spotify ainda não está ligado neste servidor.';
  if (codigo === 'youtube') return 'O YouTube Music ainda não está ligado neste servidor.';
  if (codigo === 'recusado') return 'A conexão foi cancelada.';
  if (codigo === 'sessao') return 'A conexão demorou ou começou em outra janela. Conecte de novo.';
  if (codigo === 'troca') return 'A conta autorizou, mas não foi possível guardar a conexão. Conecte de novo.';
  if (codigo === 'sem-refresh') return 'Aceite todas as permissões na próxima conexão.';
  if (codigo === 'token') return 'Não foi possível guardar a conta. Tente de novo.';
  return null;
}

async function pedirPlaySpotify(
  token: string,
  aparelho: string,
  corpo: PedidoSpotify,
) {
  const enviar = () => fetch(`https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(aparelho)}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  let resposta = await enviar();
  if (resposta.status !== 404) return resposta;
  await fetch('https://api.spotify.com/v1/me/player', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_ids: [aparelho], play: false }),
  }).catch(() => undefined);
  await new Promise((resolver) => window.setTimeout(resolver, 600));
  resposta = await enviar();
  return resposta;
}

function formatar(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutos = Math.floor(total / 60);
  const segundos = total % 60;
  return `${minutos}:${String(segundos).padStart(2, '0')}`;
}

function lerPlaylistSalva(provedor: Provedor) {
  try {
    const bruto = localStorage.getItem(CHAVE_LISTA);
    if (!bruto) return '';
    const dado = JSON.parse(bruto) as { provedor?: string; id?: string };
    return dado.provedor === provedor && dado.id ? dado.id : '';
  } catch {
    return '';
  }
}

function salvarPlaylist(provedor: Provedor, id: string) {
  localStorage.setItem(CHAVE_LISTA, JSON.stringify({ provedor, id }));
}

async function buscarSpotify(token: string, termo: string, sinal: AbortSignal) {
  const resposta = await fetch(`https://api.spotify.com/v1/search?type=track&limit=15&q=${encodeURIComponent(termo)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: sinal,
  });
  if (!resposta.ok) return [];
  const dados = await resposta.json() as {
    tracks?: { items?: Array<{ uri?: string; name?: string; artists?: Array<{ name?: string }>; album?: { images?: Array<{ url: string }> } }> };
  };
  return (dados.tracks?.items || []).flatMap((faixa, indice) => {
    if (!faixa.uri || !faixa.name) return [];
    const imagens = faixa.album?.images || [];
    const nomes = (faixa.artists || []).map((item) => item.name).filter(Boolean).join(', ');
    return [{
      id: faixa.uri,
      nome: faixa.name,
      detalhe: nomes || null,
      indice,
      capa: imagens[imagens.length - 1]?.url || imagens[0]?.url || null,
    }];
  });
}

async function marcarBloqueioYouTube(token: string, faixas: Faixa[], sinal?: AbortSignal) {
  if (!faixas.length) return faixas;
  const resposta = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(faixas.map((faixa) => faixa.id).join(','))}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: sinal,
  });
  if (!resposta.ok) return faixas;
  const dados = await resposta.json() as { items?: Array<{ id?: string; status?: { embeddable?: boolean } }> };
  const bloqueadas = new Set((dados.items || []).filter((item) => item.id && item.status?.embeddable === false).map((item) => item.id as string));
  return faixas.map((faixa) => ({ ...faixa, bloqueada: bloqueadas.has(faixa.id) }));
}

async function buscarYouTube(token: string, termo: string, sinal: AbortSignal) {
  const resposta = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=12&q=${encodeURIComponent(termo)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: sinal,
  });
  if (!resposta.ok) return [];
  const dados = await resposta.json() as {
    items?: Array<{ id?: { videoId?: string }; snippet?: { title?: string; channelTitle?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } } }>;
  };
  const lista = (dados.items || []).flatMap((item, indice) => {
    const videoId = item.id?.videoId;
    const tituloFaixa = item.snippet?.title;
    if (!videoId || !tituloFaixa) return [];
    const fotos = item.snippet?.thumbnails;
    return [{
      id: videoId,
      nome: tituloFaixa,
      detalhe: item.snippet?.channelTitle || null,
      indice,
      capa: fotos?.medium?.url || fotos?.default?.url || null,
    }];
  });
  return marcarBloqueioYouTube(token, lista, sinal).catch(() => lista);
}

async function carregarScript(src: string, id: string) {
  if (document.getElementById(id)) return;
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.id = id;
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('script'));
    document.body.appendChild(script);
  });
}

function BotaoIcone({
  ativo,
  rotulo,
  onClick,
  children,
}: {
  ativo?: boolean;
  rotulo: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={rotulo}
      aria-pressed={ativo}
      onClick={onClick}
      className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors ${ativo ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-400 hover:bg-neutral-50 hover:text-neutral-900'}`}
    >
      {children}
    </button>
  );
}

export default function PlayerClinica({ className }: { className?: string }) {
  const [estado, setEstado] = useState<Estado>(VAZIO);
  const [provedor, setProvedor] = useState<Provedor | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [playlistId, setPlaylistId] = useState('');
  const [faixas, setFaixas] = useState<Faixa[]>([]);
  const [titulo, setTitulo] = useState('');
  const [artista, setArtista] = useState('');
  const [capa, setCapa] = useState<string | null>(null);
  const [tocando, setTocando] = useState(false);
  const [ocupado, setOcupado] = useState(true);
  const [aviso, setAviso] = useState<string | null>(null);
  const [volume, setVolume] = useState(80);
  const [posicao, setPosicao] = useState(0);
  const [duracao, setDuracao] = useState(0);
  const [aleatorio, setAleatorio] = useState(false);
  const [repetir, setRepetir] = useState<Repeticao>('off');
  const [faixaId, setFaixaId] = useState('');
  const [videoAberto, setVideoAberto] = useState(false);
  const [painel, setPainel] = useState<Painel | null>(null);
  const [busca, setBusca] = useState('');
  const [resultados, setResultados] = useState<Faixa[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [termoPronto, setTermoPronto] = useState('');
  const [volumeAberto, setVolumeAberto] = useState(false);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const volumeAntesDoMudo = useRef(80);
  const caixaVolume = useRef<HTMLDivElement | null>(null);
  const faixasRef = useRef(faixas);
  faixasRef.current = faixas;
  const arrastando = useRef(false);
  const decidiuLista = useRef<Provedor | null>(null);
  const spotifyRef = useRef<TocadorSpotify | null>(null);
  const aparelhoRef = useRef<string | null>(null);
  const pendenteSpotify = useRef<PedidoSpotify | null>(null);
  const youtubeRef = useRef<TocadorYouTube | null>(null);
  const listaYt = useRef('');
  const pendenteYt = useRef<{ id: string; indice: number } | null>(null);
  const pedidoFaixas = useRef(0);
  const caixaYt = useRef<HTMLDivElement>(null);
  const aleatorioRef = useRef(aleatorio);
  aleatorioRef.current = aleatorio;
  const repetirRef = useRef(repetir);
  repetirRef.current = repetir;
  const pedidoYt = useRef('');
  const bloqueioYt = useRef(false);
  const faixaFixa = useRef<Faixa | null>(null);
  /** Música vinda da busca no desktop: a fila é a rádio dela no YouTube Music, não a playlist. */
  const radioRef = useRef(false);
  const tocouYt = useRef(false);
  const pausaManual = useRef(false);
  const pediuSpotify = useRef(false);
  const fonteRef = useRef<'youtube' | 'spotify' | 'desktop'>('youtube');
  const provedorRef = useRef(provedor);
  provedorRef.current = provedor;
  const estadoRef = useRef(estado);
  estadoRef.current = estado;
  const aplicarSpotifyRef = useRef<(faixa: EstadoReproducao | null) => void>(() => {});
  const tocarFaixaYtRef = useRef<(faixa: Faixa) => void>(() => {});
  const tocarSpotifyDaFaixa = useRef<(faixa: Faixa) => void>(() => {});
  const [pedirSpotify, setPedirSpotify] = useState(false);
  const [ehDesktop, setEhDesktop] = useState(false);
  const desktopRef = useRef(false);
  const fimDesktopRef = useRef('');

  const lerToken = useCallback(async (qual: Provedor) => {
    const resposta = await fetch(`/api/musica/${qual}/token`, { cache: 'no-store' });
    if (!resposta.ok) throw new Error('token');
    const dados = await resposta.json() as { token: string };
    return dados.token;
  }, []);

  const lerFaixas = useCallback(async (qual: Provedor, id: string) => {
    const token = await lerToken(qual);
    if (qual === 'spotify') {
      const resposta = await fetch(`https://api.spotify.com/v1/playlists/${id}/tracks?limit=40&fields=items(track(uri,name,artists(name),album(images)))`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resposta.ok) return [];
      const dados = await resposta.json() as {
        items?: Array<{ track?: { uri?: string; name?: string; artists?: Array<{ name?: string }>; album?: { images?: Array<{ url: string }> } } | null }>;
      };
      return (dados.items || []).flatMap((item, indice) => {
        const faixa = item.track;
        if (!faixa?.uri || !faixa.name) return [];
        const imagens = faixa.album?.images || [];
        const nomes = (faixa.artists || []).map((itemArtista) => itemArtista.name).filter(Boolean).join(', ');
        return [{
          id: faixa.uri,
          nome: faixa.name,
          detalhe: nomes || null,
          indice,
          capa: imagens[imagens.length - 1]?.url || imagens[0]?.url || null,
        }];
      });
    }
    const resposta = await fetch(`https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=30&playlistId=${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resposta.ok) return [];
    const dados = await resposta.json() as {
      items?: Array<{ snippet?: { title?: string; position?: number; resourceId?: { videoId?: string }; videoOwnerChannelTitle?: string; thumbnails?: { medium?: { url?: string }; default?: { url?: string } } } }>;
    };
    const lista = (dados.items || []).flatMap((item) => {
      const tituloFaixa = item.snippet?.title;
      const videoId = item.snippet?.resourceId?.videoId;
      if (!videoId || !tituloFaixa || tituloFaixa === 'Private video' || tituloFaixa === 'Deleted video') return [];
      const fotos = item.snippet?.thumbnails;
      return [{
        id: videoId,
        nome: tituloFaixa,
        detalhe: item.snippet?.videoOwnerChannelTitle || null,
        indice: item.snippet?.position ?? 0,
        capa: fotos?.medium?.url || fotos?.default?.url || null,
      }];
    });
    return marcarBloqueioYouTube(token, lista).catch(() => lista);
  }, [lerToken]);

  function aplicarFaixaSpotify(faixa: EstadoReproducao | null) {
    if (faixa && provedorRef.current === 'youtube' && fonteRef.current === 'spotify') {
      setTocando(!faixa.paused);
      if (!arrastando.current) {
        setPosicao(faixa.position || 0);
        setDuracao(faixa.duration || 0);
      }
      return;
    }
    const atual = faixa?.track_window?.current_track;
    if (!faixa || !atual) return;
    setTocando(!faixa.paused);
    setTitulo(atual.name || '');
    setArtista((atual.artists || []).map((item) => item.name).join(', '));
    if (atual.uri) setFaixaId(atual.uri);
    const imagens = atual.album?.images || [];
    setCapa(imagens[imagens.length - 1]?.url || imagens[0]?.url || null);
    if (!arrastando.current) {
      setPosicao(faixa.position || 0);
      setDuracao(faixa.duration || 0);
    }
    if (typeof faixa.shuffle === 'boolean') setAleatorio(faixa.shuffle);
    if (faixa.repeat_mode === 1) setRepetir('context');
    else if (faixa.repeat_mode === 2) setRepetir('track');
    else if (faixa.repeat_mode === 0) setRepetir('off');
  }
  aplicarSpotifyRef.current = aplicarFaixaSpotify;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const voltouSpotify = params.get('som') === 'ok' && params.get('provedor') === 'spotify';
    const texto = motivoDe(params.get('motivo'));
    if (params.get('som') === 'erro' && texto) setAviso(texto);
    if (params.get('som')) {
      params.delete('som');
      params.delete('motivo');
      params.delete('provedor');
      const resto = params.toString();
      window.history.replaceState(null, '', resto ? `/dashboard?${resto}` : '/dashboard');
    }
    let ativo = true;
    fetch('/api/local/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((info: { desktop?: boolean } | null) => {
        if (ativo && info?.desktop) {
          desktopRef.current = true;
          setEhDesktop(true);
        }
      })
      .catch(() => undefined);
    fetch('/api/musica/spotify/estado', { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw new Error('estado');
        return r.json();
      })
      .then((dados: unknown) => {
        if (!ativo) return;
        if (estadoValido(dados)) {
          setEstado(dados);
          estadoRef.current = dados;
          let pendente: { nome?: string; artista?: string } | null = null;
          if (voltouSpotify && dados.spotify.conectado) {
            try {
              pendente = JSON.parse(sessionStorage.getItem(CHAVE_PENDENTE) || 'null') as { nome?: string; artista?: string } | null;
            } catch {
              pendente = null;
            }
            sessionStorage.removeItem(CHAVE_PENDENTE);
          }
          if (pendente?.nome) {
            setProvedor('youtube');
            void fetch('/api/musica/youtube/usar', { method: 'POST' });
            const faixa: Faixa = {
              id: pendente.nome,
              nome: pendente.nome,
              detalhe: pendente.artista || null,
              indice: 0,
              capa: null,
            };
            setTitulo(faixa.nome);
            setArtista(pendente.artista || '');
            tocarSpotifyDaFaixa.current(faixa);
          } else setProvedor(dados.provedor);
        }
        setOcupado(false);
      })
      .catch(() => {
        if (ativo) setOcupado(false);
      });
    return () => {
      ativo = false;
    };
  }, []);

  useEffect(() => {
    const salvo = Number(localStorage.getItem(CHAVE_VOLUME));
    if (localStorage.getItem(CHAVE_VOLUME) !== null && Number.isFinite(salvo)) {
      setVolume(Math.max(0, Math.min(100, salvo)));
    }
  }, []);

  useEffect(() => {
    if (!volumeAberto) return;
    const fora = (ev: PointerEvent) => {
      if (caixaVolume.current && !caixaVolume.current.contains(ev.target as Node)) setVolumeAberto(false);
    };
    document.addEventListener('pointerdown', fora);
    return () => document.removeEventListener('pointerdown', fora);
  }, [volumeAberto]);

  useEffect(() => {
    if (!ehDesktop) return;
    let ativo = true;
    const recolher = async () => {
      for (const qual of ['youtube', 'spotify'] as const) {
        const resposta = await fetch(`/api/musica/${qual}/recolher`, { cache: 'no-store' }).catch(() => null);
        if (!resposta?.ok) continue;
        const dados: unknown = await resposta.json().catch(() => null);
        if (!ativo || !estadoValido(dados) || !dados[qual].conectado) continue;
        setEstado(dados);
        estadoRef.current = dados;
        setProvedor(dados.provedor);
        setAviso(qual === 'youtube' ? 'YouTube Music conectado. Escolha uma playlist para tocar.' : 'Spotify conectado.');
        return;
      }
    };
    void recolher();
    const timer = setInterval(() => void recolher(), 2000);
    return () => {
      ativo = false;
      clearInterval(timer);
    };
  }, [ehDesktop]);

  useEffect(() => {
    if (provedor !== 'spotify' && !(estado.spotify.conectado && provedor === 'youtube')) return;
    let cancelado = false;
    const tocadorPronto = new Promise<void>((resolve) => {
      if (window.Spotify) {
        resolve();
        return;
      }
      window.onSpotifyWebPlaybackSDKReady = () => resolve();
    });
    void carregarScript('https://sdk.scdn.co/spotify-player.js', 'ortus-spotify-sdk')
      .then(() => tocadorPronto)
      .then(async () => {
        if (cancelado || !window.Spotify) return;
        const tocador = new window.Spotify.Player({
          name: 'Ortus Clínica',
          volume: volumeRef.current / 100,
          getOAuthToken: (cb: (token: string) => void) => {
            void lerToken('spotify').then(cb).catch(() => cb(''));
          },
        });
        tocador.addListener('ready', (dado) => {
          const aparelho = (dado as { device_id: string }).device_id;
          aparelhoRef.current = aparelho;
          const pendente = pendenteSpotify.current;
          if (!pendente) return;
          pendenteSpotify.current = null;
          void lerToken('spotify').then(async (token) => {
            const resposta = await pedirPlaySpotify(token, aparelho, pendente);
            if (resposta.status === 403) setAviso('Para tocar por aqui, a conta do Spotify precisa ser Premium.');
            else if (!resposta.ok && resposta.status !== 204 && resposta.status !== 202) setAviso('O Spotify não começou a tocar.');
            else setAviso(null);
          }).catch(() => setAviso('O Spotify não começou a tocar.'));
        });
        tocador.addListener('playback_error', () => {
          setAviso('O Spotify não conseguiu tocar esta música.');
        });
        tocador.addListener('player_state_changed', (dado) => {
          aplicarSpotifyRef.current(dado as EstadoReproducao | null);
        });
        tocador.addListener('account_error', () => {
          setAviso('Para tocar por aqui, a conta do Spotify precisa ser Premium.');
        });
        tocador.addListener('authentication_error', () => {
          setAviso('A conta do Spotify expirou. Conecte de novo.');
        });
        spotifyRef.current = tocador;
        await tocador.connect();
      })
      .catch(() => setAviso('O player do Spotify não abriu neste navegador.'));
    if (provedor === 'spotify') {
      void fetch('/api/musica/spotify/playlists', { cache: 'no-store' })
        .then(async (resposta) => {
          if (cancelado) return;
          if (!resposta.ok) {
            setPlaylists([]);
            setAviso('Não foi possível ler as playlists dessa conta.');
            return;
          }
          const dados = await resposta.json() as { playlists: Playlist[] };
          if (!cancelado) setPlaylists(dados.playlists);
        })
        .catch(() => {
          if (!cancelado) setAviso('Não foi possível ler as playlists dessa conta.');
        });
    }
    return () => {
      cancelado = true;
      spotifyRef.current?.disconnect();
      spotifyRef.current = null;
      aparelhoRef.current = null;
      pendenteSpotify.current = null;
    };
  }, [provedor, estado.spotify.conectado, lerToken]);

  useEffect(() => {
    if (provedor !== 'youtube') return;
    let cancelado = false;
    const pronto = new Promise<void>((resolve) => {
      if (window.YT?.Player) {
        resolve();
        return;
      }
      window.onYouTubeIframeAPIReady = () => resolve();
    });
    void carregarScript('https://www.youtube.com/iframe_api', 'ortus-youtube-sdk')
      .then(() => pronto)
      .then(() => {
        if (cancelado || !caixaYt.current || !window.YT) return;
        const el = document.createElement('div');
        caixaYt.current.replaceChildren(el);
        youtubeRef.current = new window.YT.Player(el, {
          height: '180',
          width: '320',
          playerVars: {
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            iv_load_policy: 3,
          },
          events: {
            onReady: () => {
              const player = youtubeRef.current;
              const pendente = pendenteYt.current;
              player?.unMute();
              player?.setVolume(volumeRef.current);
              player?.setShuffle(aleatorioRef.current);
              const caixa = caixaYt.current;
              if (player && caixa) player.setSize(caixa.clientWidth || 320, Math.max(caixa.clientHeight, 180));
              if (!pendente || !player) return;
              pedidoYt.current = pendente.id;
              player.loadVideoById(pendente.id);
              pendenteYt.current = null;
              setAviso(null);
            },
            onStateChange: (evento: { data: number }) => {
              const player = youtubeRef.current;
              const dados = player?.getVideoData();
              const pedido = pedidoYt.current;
              if (pedido && dados?.video_id && dados.video_id !== pedido) return;
              const tocandoAgora = window.YT?.PlayerState.PLAYING === evento.data;
              if (tocandoAgora) {
                if (pausaManual.current) {
                  player?.pauseVideo();
                  setTocando(false);
                  return;
                }
                tocouYt.current = true;
                fonteRef.current = 'youtube';
                pediuSpotify.current = false;
                bloqueioYt.current = false;
                setPedirSpotify(false);
                setAviso(null);
                setTocando(true);
              } else if (tocouYt.current && fonteRef.current === 'youtube') setTocando(false);
              if (!faixaFixa.current) {
                if (dados?.title) setTitulo(dados.title);
                if (dados?.author) setArtista(dados.author);
                if (dados?.video_id) {
                  setCapa(`https://i.ytimg.com/vi/${dados.video_id}/hqdefault.jpg`);
                  if (faixasRef.current.some((item) => item.id === dados.video_id)) setFaixaId(dados.video_id);
                }
              }
              if (evento.data !== 0 || !player || !dados?.video_id || bloqueioYt.current || !tocouYt.current) return;
              const lista = faixasRef.current;
              const idLista = faixaFixa.current?.id || dados.video_id;
              const atual = lista.findIndex((item) => item.id === idLista);
              if (repetirRef.current === 'track') {
                player.seekTo(0, true);
                player.playVideo();
                return;
              }
              let seguinte = atual + 1;
              if (aleatorioRef.current && lista.length > 1) {
                do { seguinte = Math.floor(Math.random() * lista.length); } while (seguinte === atual);
              }
              if (seguinte >= lista.length) {
                if (repetirRef.current === 'context' && lista[0]) seguinte = 0;
                else return;
              }
              const proxima = lista[seguinte];
              if (proxima) tocarFaixaYtRef.current(proxima);
            },
            onError: (evento: { data: number }) => {
              if ((evento.data === 101 || evento.data === 150) && faixaFixa.current && !pediuSpotify.current) {
                pediuSpotify.current = true;
                tocarSpotifyDaFaixa.current(faixaFixa.current);
                return;
              }
              bloqueioYt.current = true;
              setTocando(false);
              youtubeRef.current?.pauseVideo();
              setAviso('O YouTube não conseguiu tocar esta música.');
            },
          },
        });
      })
      .catch(() => setAviso('O player do YouTube não abriu neste navegador.'));
    void fetch('/api/musica/youtube/playlists', { cache: 'no-store' })
      .then(async (resposta) => {
        if (cancelado) return;
        if (!resposta.ok) {
          setPlaylists([]);
          setAviso('Não foi possível ler as playlists dessa conta.');
          return;
        }
        const dados = await resposta.json() as { playlists: Playlist[] };
        if (!cancelado) setPlaylists(dados.playlists);
      })
      .catch(() => {
        if (!cancelado) setAviso('Não foi possível ler as playlists dessa conta.');
      });
    return () => {
      cancelado = true;
      listaYt.current = '';
      youtubeRef.current?.destroy();
      youtubeRef.current = null;
    };
  }, [provedor]);

  useEffect(() => {
    if (!provedor || playlists.length === 0 || decidiuLista.current === provedor) return;
    decidiuLista.current = provedor;
    const salva = lerPlaylistSalva(provedor);
    if (salva && playlists.some((item) => item.id === salva)) {
      setPlaylistId(salva);
      const item = playlists.find((playlist) => playlist.id === salva);
      setTitulo(item?.nome || '');
      setArtista('Pronta para tocar');
      void lerFaixas(provedor, salva).then((lista) => {
        setFaixas(lista);
        setFaixaId((atual) => (lista.some((item) => item.id === atual) ? atual : (lista[0]?.id || '')));
      }).catch(() => undefined);
      return;
    }
    setPainel('playlist');
  }, [provedor, playlists, lerFaixas]);

  useEffect(() => {
    if (painel !== 'busca' || !provedor) return;
    const termo = busca.trim();
    if (termo.length < 2) {
      setResultados([]);
      setBuscando(false);
      setTermoPronto('');
      return;
    }
    const controle = new AbortController();
    setBuscando(true);
    const timer = window.setTimeout(() => {
      const pedido = provedor === 'spotify'
        ? lerToken('spotify').then((token) => buscarSpotify(token, termo, controle.signal))
        : lerToken('youtube').then((token) => buscarYouTube(token, termo, controle.signal));
      void pedido.then((lista) => {
        if (controle.signal.aborted) return;
        setResultados(lista);
        setTermoPronto(termo);
      }).catch(() => {
        if (controle.signal.aborted) return;
        setResultados([]);
        setTermoPronto(termo);
      }).finally(() => {
        if (!controle.signal.aborted) setBuscando(false);
      });
    }, 350);
    return () => {
      controle.abort();
      window.clearTimeout(timer);
    };
  }, [busca, painel, provedor, lerToken]);

  useEffect(() => {
    if (!provedor) return;
    const id = window.setInterval(() => {
      if (arrastando.current) return;
      if (provedor === 'youtube' && fonteRef.current === 'desktop') {
        void fetch('/api/local/ytmusic', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((d: { aberto?: boolean; visivel?: boolean; tocando?: boolean; posicao?: number; duracao?: number; terminou?: boolean; videoId?: string; anuncio?: boolean; entrar?: boolean; titulo?: string; artista?: string; capa?: string } | null) => {
            if (!d || fonteRef.current !== 'desktop') return;
            setTocando(Boolean(d.tocando));
            setVideoAberto(Boolean(d.visivel));
            if (d.entrar) {
              setTocando(false);
              setAviso(AVISO_CONTA_GOOGLE);
              return;
            }
            if (d.anuncio) {
              setAviso('Anúncio do YouTube. Com a conta Premium ele não aparece.');
              return;
            }
            if (d.tocando) setAviso((atual) => (atual === AVISO_CONTA_GOOGLE ? 'Conta do Google conectada. Tocando sem anúncios se ela for Premium.' : atual));
            if (d.duracao && d.duracao > 0) setDuracao(d.duracao * 1000);
            if (!arrastando.current && typeof d.posicao === 'number') setPosicao(d.posicao * 1000);
            if (radioRef.current && d.videoId && d.titulo && d.videoId !== faixaFixa.current?.id) {
              const daRadio: Faixa = { id: d.videoId, nome: d.titulo, detalhe: d.artista || null, indice: 0, capa: d.capa || null };
              faixaFixa.current = daRadio;
              setFaixaId(daRadio.id);
              setTitulo(daRadio.nome);
              setArtista(limparArtista(daRadio.detalhe) || daRadio.detalhe || '');
              setCapa(daRadio.capa);
            }
            if (d.terminou && d.videoId && fimDesktopRef.current !== d.videoId) {
              fimDesktopRef.current = d.videoId;
              const lista = faixasRef.current;
              const atual = lista.findIndex((item) => item.id === (faixaFixa.current?.id || d.videoId));
              if (repetirRef.current === 'track') {
                void chamarYtDesktop('buscar', { segundos: 0 }).then(() => chamarYtDesktop('retomar'));
                fimDesktopRef.current = '';
                return;
              }
              // Na rádio o próprio YouTube Music emenda a próxima música.
              if (radioRef.current) return;
              let seguinte = atual + 1;
              if (aleatorioRef.current && lista.length > 1) {
                do { seguinte = Math.floor(Math.random() * lista.length); } while (seguinte === atual);
              }
              if (seguinte >= lista.length) {
                if (repetirRef.current === 'context' && lista[0]) seguinte = 0;
                else {
                  setTocando(false);
                  return;
                }
              }
              const proxima = lista[seguinte];
              if (proxima) tocarFaixaYtRef.current(proxima);
            }
          })
          .catch(() => undefined);
        return;
      }
      if (provedor === 'spotify' || fonteRef.current === 'spotify') {
        void spotifyRef.current?.getCurrentState?.().then((faixa) => {
          if (faixa) aplicarSpotifyRef.current(faixa);
        }).catch(() => undefined);
        return;
      }
      const player = youtubeRef.current;
      if (!player?.getDuration) return;
      const segundos = player.getDuration();
      if (!segundos) return;
      setDuracao(segundos * 1000);
      if (!arrastando.current) setPosicao(player.getCurrentTime() * 1000);
    }, 500);
    return () => window.clearInterval(id);
  }, [provedor]);

  useEffect(() => {
    const player = youtubeRef.current;
    if (!player?.setSize) return;
    const caixa = caixaYt.current;
    const largura = caixa?.clientWidth || 320;
    const altura = videoAberto
      ? Math.max(caixa?.clientHeight || 0, Math.round(largura * 9 / 16))
      : 180;
    player.setSize(largura, altura);
  }, [videoAberto]);

  async function reproduzirSpotify(corpo: PedidoSpotify) {
    void spotifyRef.current?.activateElement?.().catch(() => undefined);
    const aparelho = aparelhoRef.current;
    if (!aparelho) {
      pendenteSpotify.current = corpo;
      setAviso('O Spotify ainda está abrindo. Aperte tocar de novo em alguns segundos.');
      return;
    }
    try {
      const token = await lerToken('spotify');
      const resposta = await pedirPlaySpotify(token, aparelho, corpo);
      if (resposta.status === 403) setAviso('Para tocar por aqui, a conta do Spotify precisa ser Premium.');
      else if (!resposta.ok && resposta.status !== 204 && resposta.status !== 202) setAviso('O Spotify não começou a tocar.');
      else setAviso(null);
    } catch {
      setAviso('O Spotify não começou a tocar.');
    }
  }

  function tocarSpotify(idPlaylist: string, uri?: string) {
    const corpo: PedidoSpotify = uri
      ? { context_uri: `spotify:playlist:${idPlaylist}`, offset: { uri } }
      : { context_uri: `spotify:playlist:${idPlaylist}` };
    return reproduzirSpotify(corpo);
  }

  function tocarYouTube(videoId: string, retomar = false) {
    if (!videoId) {
      setAviso('Escolha uma música.');
      return;
    }
    const player = youtubeRef.current;
    if (!player) {
      pedidoYt.current = videoId;
      pendenteYt.current = { id: videoId, indice: 0 };
      setAviso('O YouTube ainda está abrindo. Aperte tocar de novo em alguns segundos.');
      return;
    }
    pedidoYt.current = videoId;
    bloqueioYt.current = false;
    player.unMute();
    player.setVolume(volumeRef.current);
    let videoAtual = '';
    let estado = -1;
    try {
      videoAtual = player.getVideoData?.().video_id || '';
      estado = player.getPlayerState?.() ?? -1;
    } catch {
      videoAtual = '';
    }
    if (retomar && videoAtual === videoId && (estado === 2 || estado === 5)) {
      player.playVideo();
      setAviso(null);
      return;
    }
    player.loadVideoById(videoId);
    setAviso(null);
  }

  async function tocarPeloSpotify(faixa: Faixa) {
    youtubeRef.current?.pauseVideo();
    setTocando(false);
    const artista = limparArtista(faixa.detalhe);
    if (!estadoRef.current.spotify.conectado) {
      fonteRef.current = 'youtube';
      setPedirSpotify(true);
      setAviso(AVISO_BLOQUEIO);
      return;
    }
    setPedirSpotify(false);
    setAviso('Tocando pelo Spotify...');
    fonteRef.current = 'spotify';
    try {
      const desbloquear = spotifyRef.current?.activateElement?.();
      if (desbloquear) await desbloquear.catch(() => undefined);
      const token = await lerToken('spotify');
      const lista = await buscarSpotify(token, `${faixa.nome} ${artista}`.trim(), new AbortController().signal);
      if (!lista[0]) {
        fonteRef.current = 'youtube';
        setAviso('Não achei esta música no Spotify.');
        return;
      }
      await reproduzirSpotify({ uris: [lista[0].id] });
    } catch {
      fonteRef.current = 'youtube';
      setAviso('O Spotify não começou a tocar.');
    }
  }

  async function chamarYtDesktop(
    acao: 'tocar' | 'pausar' | 'retomar' | 'alternar' | 'buscar' | 'volume' | 'mostrar' | 'fechar' | 'entrar' | 'proxima' | 'anterior',
    dados: Record<string, unknown> = {},
  ) {
    const resposta = await fetch('/api/local/ytmusic', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ acao, ...dados }),
    });
    if (!resposta.ok) return null;
    return resposta.json().catch(() => null) as Promise<Record<string, unknown> | null>;
  }

  function tocarFaixaYouTube(faixa: Faixa, radio = false) {
    faixaFixa.current = faixa;
    radioRef.current = radio && desktopRef.current;
    tocouYt.current = false;
    pausaManual.current = false;
    pediuSpotify.current = false;
    bloqueioYt.current = false;
    if (desktopRef.current) {
      youtubeRef.current?.pauseVideo();
      fonteRef.current = 'desktop';
      fimDesktopRef.current = '';
      setPedirSpotify(false);
      setFaixaId(faixa.id);
      setTitulo(faixa.nome);
      setArtista(limparArtista(faixa.detalhe) || faixa.detalhe || '');
      setCapa(faixa.capa);
      setPosicao(0);
      setDuracao(0);
      setTocando(true);
      setAviso(null);
      void chamarYtDesktop('tocar', { videoId: faixa.id, volume: volumeRef.current, radio: radioRef.current }).then((res) => {
        if (res?.login) {
          setTocando(false);
          setAviso(AVISO_CONTA_GOOGLE);
        }
      });
      return;
    }
    fonteRef.current = 'youtube';
    if (estadoRef.current.spotify.conectado) void spotifyRef.current?.activateElement?.().catch(() => undefined);
    setPedirSpotify(false);
    setFaixaId(faixa.id);
    setTitulo(faixa.nome);
    setArtista(limparArtista(faixa.detalhe) || faixa.detalhe || '');
    setCapa(faixa.capa);
    setTocando(true);
    if (faixa.bloqueada) {
      pediuSpotify.current = true;
      void tocarPeloSpotify(faixa);
      return;
    }
    tocarYouTube(faixa.id);
  }

  tocarFaixaYtRef.current = tocarFaixaYouTube;
  tocarSpotifyDaFaixa.current = (faixa) => { void tocarPeloSpotify(faixa); };

  function pularYouTube(direcao: 1 | -1) {
    if (desktopRef.current && fonteRef.current === 'desktop' && radioRef.current) {
      fimDesktopRef.current = '';
      void chamarYtDesktop(direcao > 0 ? 'proxima' : 'anterior');
      return;
    }
    const lista = faixasRef.current;
    if (!lista.length) {
      setPainel('playlist');
      setAviso('Escolha uma playlist para passar de música.');
      return;
    }
    const atual = lista.findIndex((item) => item.id === (faixaFixa.current?.id || faixaId));
    if (desktopRef.current && fonteRef.current !== 'desktop') {
      const faixa = atual >= 0 ? lista[atual] : lista[0];
      if (faixa) tocarFaixaYouTube(faixa);
      return;
    }
    let indice = atual >= 0 ? atual : 0;
    if (direcao > 0 && aleatorio) {
      if (lista.length === 1) indice = 0;
      else {
        do { indice = Math.floor(Math.random() * lista.length); } while (indice === atual);
      }
    } else indice = (indice + direcao + lista.length) % lista.length;
    const faixa = lista[indice];
    if (faixa) tocarFaixaYouTube(faixa);
  }

  async function escolherPlaylist(id: string) {
    const meu = ++pedidoFaixas.current;
    setPainel(null);
    setPlaylistId(id);
    setFaixas([]);
    setFaixaId('');
    setAviso(null);
    if (!id || !provedor) return;
    salvarPlaylist(provedor, id);
    const item = playlists.find((playlist) => playlist.id === id);
    setTitulo(item?.nome || 'Playlist');
    setArtista('Pronta para tocar');
    setCapa(null);
    if (provedor === 'spotify') {
      const desbloquear = spotifyRef.current?.activateElement?.();
      if (desbloquear) await desbloquear.catch(() => undefined);
      void tocarSpotify(id);
    }
    const lista = await lerFaixas(provedor, id).catch(() => [] as Faixa[]);
    if (pedidoFaixas.current !== meu) return;
    setFaixas(lista);
    const primeira = lista[0];
    setFaixaId(primeira?.id || '');
    if (provedor === 'youtube' && primeira) tocarFaixaYouTube(primeira);
  }

  async function escolherFaixa(faixa: Faixa) {
    if (!provedor) return;
    if (provedor !== 'youtube' && !playlistId) return;
    setPainel(null);
    setAviso(null);
    setFaixaId(faixa.id);
    setTitulo(faixa.nome);
    setArtista(faixa.detalhe || '');
    setCapa(faixa.capa);
    if (provedor === 'youtube') {
      tocarFaixaYouTube(faixa);
      return;
    }
    const desbloquear = spotifyRef.current?.activateElement?.();
    if (desbloquear) await desbloquear.catch(() => undefined);
    await tocarSpotify(playlistId, faixa.id);
  }

  async function escolherBusca(faixa: Faixa) {
    if (!provedor) return;
    setPainel(null);
    setBusca('');
    setAviso(null);
    setFaixaId(faixa.id);
    setTitulo(faixa.nome);
    setArtista(faixa.detalhe || '');
    setCapa(faixa.capa);
    if (provedor === 'youtube') {
      tocarFaixaYouTube(faixa, true);
      return;
    }
    const desbloquear = spotifyRef.current?.activateElement?.();
    if (desbloquear) await desbloquear.catch(() => undefined);
    await reproduzirSpotify({ uris: [faixa.id] });
  }

  function abrirPainel(qual: Painel) {
    setVideoAberto(false);
    setPainel((atual) => (atual === qual ? null : qual));
  }

  async function alternarPlay() {
    if (provedor === 'spotify') {
      const desbloquear = spotifyRef.current?.activateElement?.();
      if (desbloquear) await desbloquear.catch(() => undefined);
      const atual = await spotifyRef.current?.getCurrentState?.().catch(() => null);
      const temFaixa = Boolean(atual?.track_window?.current_track?.name);
      if (temFaixa) {
        await spotifyRef.current?.togglePlay();
        return;
      }
      if (!playlistId) {
        if (faixaId.startsWith('spotify:')) {
          await reproduzirSpotify({ uris: [faixaId] });
          return;
        }
        setPainel('playlist');
        setAviso('Escolha uma playlist ou busque uma música.');
        return;
      }
      const faixa = faixas.find((item) => item.id === faixaId);
      await tocarSpotify(playlistId, faixa?.id);
      return;
    }
    if (desktopRef.current) {
      if (fonteRef.current === 'desktop') {
        const res = await chamarYtDesktop('alternar');
        if (res && res.vazio !== true && typeof res.tocando === 'boolean') {
          setTocando(res.tocando);
          return;
        }
      }
      const faixa = faixas.find((item) => item.id === faixaId) || faixas[0];
      if (!faixa) {
        setPainel(playlistId ? 'musicas' : 'playlist');
        setAviso('Escolha uma playlist ou busque uma música.');
        return;
      }
      tocarFaixaYouTube(faixa);
      return;
    }
    if (fonteRef.current === 'spotify') {
      const desbloquear = spotifyRef.current?.activateElement?.();
      if (desbloquear) await desbloquear.catch(() => undefined);
      await spotifyRef.current?.togglePlay();
      return;
    }
    if (tocando) {
      pausaManual.current = true;
      youtubeRef.current?.pauseVideo();
      setTocando(false);
      return;
    }
    pausaManual.current = false;
    const faixa = faixas.find((item) => item.id === faixaId) || (!playlistId ? undefined : faixas[0]);
    if (!faixa && !faixaId) {
      setPainel(playlistId ? 'musicas' : 'playlist');
      setAviso('Escolha uma playlist ou busque uma música.');
      return;
    }
    tocarYouTube(pedidoYt.current || faixa?.id || faixaId, true);
  }

  function buscar(ms: number) {
    setPosicao(ms);
    if (fonteRef.current === 'desktop') {
      void chamarYtDesktop('buscar', { segundos: ms / 1000 });
      return;
    }
    if (provedor === 'spotify' || fonteRef.current === 'spotify') void spotifyRef.current?.seek(ms);
    else youtubeRef.current?.seekTo(ms / 1000, true);
  }

  async function definirAleatorio() {
    const proximo = !aleatorio;
    setAleatorio(proximo);
    if (provedor === 'youtube') {
      youtubeRef.current?.setShuffle(proximo);
      return;
    }
    const aparelho = aparelhoRef.current;
    if (!aparelho) return;
    const token = await lerToken('spotify');
    await fetch(`https://api.spotify.com/v1/me/player/shuffle?state=${proximo}&device_id=${aparelho}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}` },
    });
  }

  async function ciclarRepetir() {
    const proximo: Repeticao = repetir === 'off' ? 'context' : repetir === 'context' ? 'track' : 'off';
    setRepetir(proximo);
    if (provedor === 'youtube') {
      youtubeRef.current?.setLoop(proximo !== 'off');
      return;
    }
    const aparelho = aparelhoRef.current;
    if (!aparelho) return;
    const token = await lerToken('spotify');
    await fetch(`https://api.spotify.com/v1/me/player/repeat?state=${proximo}&device_id=${aparelho}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}` },
    });
  }

  function mudarVolume(valor: number) {
    setVolume(valor);
    try { localStorage.setItem(CHAVE_VOLUME, String(valor)); } catch { /* armazenamento indisponível */ }
    if (fonteRef.current === 'desktop') void chamarYtDesktop('volume', { valor });
    if (provedor === 'spotify' || fonteRef.current === 'spotify') void spotifyRef.current?.setVolume(valor / 100);
    if (provedor !== 'spotify') youtubeRef.current?.setVolume(valor);
  }

  async function sair() {
    if (!provedor) return;
    const resposta = await fetch(`/api/musica/${provedor}/sair`, { method: 'DELETE' });
    const dados: unknown = await resposta.json().catch(() => null);
    if (!resposta.ok || !estadoValido(dados)) {
      setAviso('Não foi possível desconectar.');
      return;
    }
    spotifyRef.current?.disconnect();
    if (desktopRef.current) void chamarYtDesktop('fechar');
    youtubeRef.current?.destroy();
    listaYt.current = '';
    decidiuLista.current = null;
    setEstado(dados);
    setProvedor(dados.provedor);
    setPlaylists([]);
    setFaixas([]);
    setPlaylistId('');
    setTitulo('');
    setArtista('');
    setCapa(null);
    setTocando(false);
    setPosicao(0);
    setDuracao(0);
    setFaixaId('');
    setVideoAberto(false);
    setPainel(null);
    setBusca('');
    setResultados([]);
  }

  async function irPara(qual: Provedor) {
    const pronto = qual === 'spotify' ? estado.spotify.configurado : estado.youtube.configurado;
    if (!pronto) {
      setAviso(qual === 'spotify'
        ? 'O Spotify ainda não está ligado neste servidor.'
        : 'O YouTube Music ainda não está ligado neste servidor.');
      return;
    }
    if (desktopRef.current && qual === 'youtube') {
      setAviso(AVISO_CONTA_GOOGLE);
      const resposta = await fetch('/api/musica/youtube/iniciar?formato=json');
      const dados = await resposta.json().catch(() => null) as { url?: string; mensagem?: string } | null;
      if (dados?.url) await chamarYtDesktop('entrar', { url: dados.url });
      else setAviso(dados?.mensagem || 'Não foi possível abrir a conexão.');
      return;
    }
    if (desktopRef.current) {
      setAviso('A conexão abre no navegador. Quando autorizar, volte para esta janela.');
      const resposta = await fetch(`/api/musica/${qual}/iniciar?formato=json`);
      const dados = await resposta.json().catch(() => null) as { url?: string; mensagem?: string } | null;
      if (dados?.url) window.open(dados.url);
      else setAviso(dados?.mensagem || 'Não foi possível abrir a conexão.');
      return;
    }
    window.location.assign(`/api/musica/${qual}/iniciar`);
  }

  const conectado = provedor === 'spotify' ? estado.spotify.conectado : provedor === 'youtube' ? estado.youtube.conectado : false;
  const ambos = estado.spotify.conectado && estado.youtube.conectado;
  const playlistAtual = playlists.find((item) => item.id === playlistId);
  const videoNoCard = videoAberto && !ehDesktop;

  return (
    <section className={`${className ?? ''} relative flex h-full min-h-0 flex-col`}>
      <div className="relative z-10 flex shrink-0 items-center justify-between gap-2 bg-white">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-neutral-900">Som da clínica</h2>
          {conectado && (
            <p className="truncate text-[11px] text-neutral-400">{provedor === 'spotify' ? 'Spotify' : 'YouTube Music'}</p>
          )}
        </div>
        {conectado && (
          <div className="flex shrink-0 items-center gap-0.5">
            <BotaoIcone rotulo="Playlist" ativo={painel === 'playlist'} onClick={() => abrirPainel('playlist')}>
              <ListMusic size={16} />
            </BotaoIcone>
            <BotaoIcone rotulo="Músicas da playlist" ativo={painel === 'musicas'} onClick={() => abrirPainel('musicas')}>
              <Music2 size={16} />
            </BotaoIcone>
            <BotaoIcone rotulo="Buscar música" ativo={painel === 'busca'} onClick={() => abrirPainel('busca')}>
              <Search size={16} />
            </BotaoIcone>
            {provedor === 'youtube' && (
              <BotaoIcone
                rotulo={videoAberto ? 'Esconder vídeo' : 'Ver vídeo'}
                ativo={videoAberto}
                onClick={() => {
                  if (desktopRef.current) {
                    const proximo = !videoAberto;
                    setVideoAberto(proximo);
                    void chamarYtDesktop('mostrar', { visivel: proximo });
                    return;
                  }
                  setPainel(null);
                  setVideoAberto((aberto) => !aberto);
                }}
              >
                <Video size={16} />
              </BotaoIcone>
            )}
            <button type="button" onClick={() => void sair()} className="px-2 text-[11px] font-medium text-neutral-400 hover:text-neutral-900">
              Sair
            </button>
          </div>
        )}
      </div>

      {provedor === 'youtube' && !ehDesktop && (
        <div
          ref={caixaYt}
          className={videoNoCard
            ? 'relative z-20 mt-3 min-h-[9rem] w-full flex-1 overflow-hidden rounded-2xl bg-neutral-950'
            : 'pointer-events-none absolute left-0 top-0 z-0 h-[200px] w-full opacity-0'}
        />
      )}

      <div className={`relative z-10 flex min-h-0 flex-col bg-white ${videoNoCard ? 'shrink-0' : 'flex-1'}`}>
      {ocupado ? (
        <div className="mt-3 min-h-0 flex-1 animate-pulse rounded-2xl bg-neutral-100" />
      ) : !conectado ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center">
          <p className="text-sm text-neutral-500">Conecte a conta que toca no som deste computador.</p>
          <div className="mt-4 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => irPara('spotify')}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-neutral-900 px-4 text-sm font-medium text-white hover:bg-neutral-800"
            >
              <Music2 size={16} />
              Conectar Spotify
            </button>
            <button
              type="button"
              onClick={() => irPara('youtube')}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full border border-neutral-200 px-4 text-sm font-medium text-neutral-900 hover:bg-neutral-50"
            >
              Conectar YouTube Music
            </button>
          </div>
          {aviso && <p className="mt-3 text-xs text-neutral-500">{aviso}</p>}
        </div>
      ) : (
        <div className="mt-3 flex min-h-0 flex-1 flex-col">
          {ambos && (
            <div className="mb-3 flex shrink-0 gap-1 rounded-full bg-neutral-100 p-0.5 text-xs font-medium">
              {(['spotify', 'youtube'] as Provedor[]).map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => {
                    decidiuLista.current = null;
                    setProvedor(item);
                    setFaixaId('');
                    setVideoAberto(false);
                    setPainel(null);
                    setBusca('');
                    setResultados([]);
                    void fetch(`/api/musica/${item}/usar`, { method: 'POST' });
                  }}
                  className={`h-7 flex-1 rounded-full ${provedor === item ? 'bg-white text-neutral-900 shadow-sm' : 'text-neutral-500'}`}
                >
                  {item === 'spotify' ? 'Spotify' : 'YouTube Music'}
                </button>
              ))}
            </div>
          )}

          {painel === 'playlist' && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <p className="px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-neutral-400">Escolha uma playlist</p>
              {playlists.length === 0 && <p className="px-1 py-2 text-sm text-neutral-400">Nenhuma playlist nesta conta.</p>}
              <ul>
                {playlists.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => void escolherPlaylist(item.id)}
                      className={`flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left hover:bg-neutral-50 ${item.id === playlistId ? 'bg-neutral-50' : ''}`}
                    >
                      <span className="min-w-0 flex-1 truncate text-sm text-neutral-900">{item.nome}</span>
                      {item.detalhe && <span className="shrink-0 text-[11px] text-neutral-400">{item.detalhe}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {painel === 'musicas' && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              {!playlistId ? (
                <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                  <p className="text-sm font-medium text-neutral-900">Escolha uma playlist</p>
                  <p className="mt-1 text-xs text-neutral-500">As músicas dela aparecem aqui.</p>
                  <button type="button" onClick={() => setPainel('playlist')} className="mt-3 h-9 rounded-full bg-neutral-900 px-4 text-xs font-medium text-white">
                    Ver playlists
                  </button>
                </div>
              ) : (
                <>
                  <p className="px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-neutral-400">{playlistAtual?.nome || 'Músicas'}</p>
                  {faixas.length === 0 && <p className="px-1 py-2 text-sm text-neutral-400">Nenhuma música nesta playlist.</p>}
                  <ul>
                    {faixas.map((faixa) => (
                      <li key={faixa.id}>
                        <button
                          type="button"
                          onClick={() => void escolherFaixa(faixa)}
                          className={`flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left hover:bg-neutral-50 ${faixa.id === faixaId ? 'bg-neutral-50' : ''}`}
                        >
                          {faixa.capa ? (
                            <img src={faixa.capa} alt="" className="h-8 w-8 shrink-0 rounded-md object-cover" />
                          ) : (
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-400">
                              <Music2 size={14} />
                            </span>
                          )}
                          <span className="min-w-0">
                            <span className="block truncate text-sm text-neutral-900">{faixa.nome}</span>
                            {faixa.detalhe && <span className="block truncate text-[11px] text-neutral-400">{faixa.detalhe}</span>}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          {painel === 'busca' && (
            <div className="flex min-h-0 flex-1 flex-col">
              <label className="relative shrink-0">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
                <input
                  autoFocus
                  value={busca}
                  onChange={(ev) => setBusca(ev.target.value)}
                  placeholder="Buscar uma música"
                  aria-label="Buscar uma música"
                  className="h-10 w-full rounded-xl border border-neutral-200 bg-white pl-9 pr-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
                />
              </label>
              <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
                {busca.trim().length < 2 && <p className="px-1 py-6 text-center text-sm text-neutral-400">Digite o nome da música.</p>}
                {busca.trim().length >= 2 && termoPronto !== busca.trim() && <p className="px-1 py-6 text-center text-sm text-neutral-400">Buscando…</p>}
                {termoPronto === busca.trim() && busca.trim().length >= 2 && resultados.length === 0 && <p className="px-1 py-6 text-center text-sm text-neutral-400">Nenhuma música encontrada.</p>}
                <ul>
                  {resultados.map((faixa) => (
                    <li key={faixa.id}>
                      <button
                        type="button"
                        onClick={() => void escolherBusca(faixa)}
                        className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left hover:bg-neutral-50"
                      >
                        {faixa.capa ? (
                          <img src={faixa.capa} alt="" className="h-8 w-8 shrink-0 rounded-md object-cover" />
                        ) : (
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-400">
                            <Music2 size={14} />
                          </span>
                        )}
                        <span className="min-w-0">
                          <span className="block truncate text-sm text-neutral-900">{faixa.nome}</span>
                          {faixa.detalhe && <span className="block truncate text-[11px] text-neutral-400">{faixa.detalhe}</span>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {!painel && !videoNoCard && (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-2 text-center">
              {titulo || playlistId ? (
                <>
                  {capa ? (
                    <img src={capa} alt="" className="h-24 w-24 rounded-2xl object-cover shadow-sm" />
                  ) : (
                    <span className="flex h-24 w-24 items-center justify-center rounded-2xl bg-neutral-100 text-neutral-300">
                      <Music2 size={28} />
                    </span>
                  )}
                  <p className="mt-3 w-full truncate text-base font-semibold text-neutral-900">{titulo || 'Nada tocando'}</p>
                  <p className="mt-0.5 w-full truncate text-xs text-neutral-500">{artista || playlistAtual?.nome || 'O som sai deste computador.'}</p>
                </>
              ) : (
                <>
                  <span className="flex h-24 w-24 items-center justify-center rounded-2xl bg-neutral-100 text-neutral-300">
                    <Music2 size={28} />
                  </span>
                  <p className="mt-3 text-base font-semibold text-neutral-900">Escolha uma playlist</p>
                  <p className="mt-0.5 text-xs text-neutral-500">ou busque uma música para tocar na clínica.</p>
                  <div className="mt-4 flex gap-2">
                    <button type="button" onClick={() => abrirPainel('playlist')} className="h-9 rounded-full bg-neutral-900 px-4 text-xs font-medium text-white">
                      Playlists
                    </button>
                    <button type="button" onClick={() => abrirPainel('busca')} className="h-9 rounded-full border border-neutral-200 px-4 text-xs font-medium text-neutral-900">
                      Buscar
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {videoNoCard && (
            <div className="mb-1 min-w-0 shrink-0">
              <p className="truncate text-sm font-semibold text-neutral-900">{titulo || 'Nada tocando'}</p>
              <p className="truncate text-[11px] text-neutral-500">{artista || playlistAtual?.nome || ''}</p>
            </div>
          )}

          <div className="mt-3 shrink-0">
            <div className="flex items-center gap-2">
              <span className="w-8 text-[11px] tabular-nums text-neutral-400">{formatar(posicao)}</span>
              <input
                type="range"
                min={0}
                max={Math.max(duracao, 1)}
                value={Math.min(posicao, Math.max(duracao, 1))}
                aria-label="Posição da música"
                onPointerDown={() => { arrastando.current = true; }}
                onPointerUp={(ev) => {
                  arrastando.current = false;
                  buscar(Number((ev.target as HTMLInputElement).value));
                }}
                onChange={(ev) => setPosicao(Number(ev.target.value))}
                className="h-1 flex-1 cursor-pointer accent-neutral-900"
              />
              <span className="w-8 text-right text-[11px] tabular-nums text-neutral-400">{formatar(duracao)}</span>
            </div>
            <div className="relative mt-2 flex items-center justify-center gap-1">
              <BotaoIcone rotulo="Aleatório" ativo={aleatorio} onClick={() => void definirAleatorio()}>
                <Shuffle size={16} />
              </BotaoIcone>
              <BotaoIcone rotulo="Música anterior" onClick={() => {
                if (provedor === 'spotify') {
                  void spotifyRef.current?.activateElement?.().catch(() => undefined);
                  void spotifyRef.current?.previousTrack();
                } else pularYouTube(-1);
              }}
              >
                <SkipBack size={18} />
              </BotaoIcone>
              <button
                type="button"
                aria-label={tocando ? 'Pausar' : 'Tocar'}
                onClick={() => void alternarPlay()}
                className="mx-1 flex h-12 w-12 items-center justify-center rounded-full bg-neutral-900 text-white hover:bg-neutral-800"
              >
                {tocando ? <Pause size={18} /> : <Play size={18} className="ml-0.5" />}
              </button>
              <BotaoIcone rotulo="Próxima música" onClick={() => {
                if (provedor === 'spotify') {
                  void spotifyRef.current?.activateElement?.().catch(() => undefined);
                  void spotifyRef.current?.nextTrack();
                } else pularYouTube(1);
              }}
              >
                <SkipForward size={18} />
              </BotaoIcone>
              <BotaoIcone rotulo="Repetir" ativo={repetir !== 'off'} onClick={() => void ciclarRepetir()}>
                {repetir === 'track' ? <Repeat1 size={16} /> : <Repeat size={16} />}
              </BotaoIcone>
              <div ref={caixaVolume} className="absolute right-0 top-1/2 -translate-y-1/2">
                <BotaoIcone rotulo={`Volume ${volume}%`} ativo={volumeAberto} onClick={() => setVolumeAberto((aberto) => !aberto)}>
                  {volume === 0 ? <VolumeX size={16} /> : volume < 50 ? <Volume1 size={16} /> : <Volume2 size={16} />}
                </BotaoIcone>
                {volumeAberto && (
                  <div className="absolute bottom-full right-0 z-20 mb-2 flex items-center gap-2 rounded-2xl border border-neutral-200 bg-white px-3 py-2 shadow-lg">
                    <button
                      type="button"
                      aria-label={volume === 0 ? 'Tirar do mudo' : 'Deixar mudo'}
                      onClick={() => {
                        if (volume === 0) mudarVolume(volumeAntesDoMudo.current || 50);
                        else {
                          volumeAntesDoMudo.current = volume;
                          mudarVolume(0);
                        }
                      }}
                      className="text-neutral-500 hover:text-neutral-900"
                    >
                      {volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={volume}
                      aria-label="Volume"
                      onChange={(ev) => mudarVolume(Number(ev.target.value))}
                      className="h-1 w-28 cursor-pointer accent-neutral-500"
                    />
                    <span className="w-8 text-right text-[11px] tabular-nums text-neutral-500">{volume}%</span>
                  </div>
                )}
              </div>
            </div>
            {aviso && <p className="mt-2 text-center text-[11px] text-neutral-500">{aviso}</p>}
            {pedirSpotify && (
              <button
                type="button"
                onClick={() => {
                  sessionStorage.setItem(CHAVE_PENDENTE, JSON.stringify({ nome: titulo, artista }));
                  irPara('spotify');
                }}
                className="mx-auto mt-2 flex h-9 items-center rounded-full bg-neutral-900 px-4 text-xs font-medium text-white hover:bg-neutral-800"
              >
                Tocar com Spotify
              </button>
            )}
          </div>
        </div>
      )}
      {ocupado && <Loader2 className="sr-only animate-spin" />}
      </div>
    </section>
  );
}
