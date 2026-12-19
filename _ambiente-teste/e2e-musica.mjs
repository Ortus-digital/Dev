// Música (Spotify/YouTube Music) — rotas do site, sem falar com os provedores.
// O `/iniciar` com credenciais de mentira monta a URL de consentimento e grava
// o state/PKCE em cookie httpOnly; o `/retorno` só aceita o state que veio no
// cookie do próprio navegador (no site; no aplicativo a memória vale).
import { api, entrar, ok, fim, secao } from './util.mjs';

const ana = await entrar('ana.admin@maissorriso.test');

secao('Música — estado e proteção');
ok('sem login, a rota responde 401 em JSON', (await api(null, '/api/musica/spotify/estado')).status === 401);
const estado = await api(ana, '/api/musica/spotify/estado');
ok('com login, diz que Spotify e YouTube estão configurados (credenciais de mentira do dev.mjs)',
  estado.status === 200 && estado.dados?.spotify?.configurado === true && estado.dados?.youtube?.configurado === true
  && estado.dados.spotify.conectado === false && estado.dados.youtube.conectado === false, JSON.stringify(estado.dados));
ok('provedor desconhecido dá 404', (await api(ana, '/api/musica/deezer/estado')).status === 404);
ok('token sem conta conectada dá 401', (await api(ana, '/api/musica/spotify/token')).status === 401);
ok('playlists sem conta conectada dá 401', (await api(ana, '/api/musica/spotify/playlists')).status === 401);
ok('usar sem conta conectada dá 401', (await api(ana, '/api/musica/spotify/usar', { metodo: 'POST' })).status === 401);
ok('rota local do YouTube Music (desktop) dá 404 no site', (await api(ana, '/api/local/ytmusic')).status === 404);

secao('Música — OAuth: o state é do navegador que começou');
const inicio = await api(ana, '/api/musica/spotify/iniciar?formato=json');
const url = new URL(inicio.dados?.url || 'http://x/');
ok('iniciar devolve a URL do Spotify com PKCE S256 e state',
  inicio.status === 200 && url.origin === 'https://accounts.spotify.com' && url.pathname === '/authorize'
  && url.searchParams.get('code_challenge_method') === 'S256' && Boolean(url.searchParams.get('code_challenge'))
  && Boolean(url.searchParams.get('state')), inicio.dados?.url);
const cookiesInicio = typeof inicio.cabecalhos?.getSetCookie === 'function' ? inicio.cabecalhos.getSetCookie() : [];
ok('state e PKCE vão em cookies httpOnly',
  cookiesInicio.some((c) => c.startsWith('ortus_musica_spotify_state=') && /HttpOnly/i.test(c))
  && cookiesInicio.some((c) => c.startsWith('ortus_musica_spotify_pkce=') && /HttpOnly/i.test(c)), JSON.stringify(cookiesInicio));
const estadoUsado = url.searchParams.get('state') || '';
const semCookies = await api(null, `/api/musica/spotify/retorno?code=fake&state=${encodeURIComponent(estadoUsado)}`);
ok('volta com o state certo mas sem os cookies do navegador não conclui (o state é do cookie)',
  [303, 307].includes(semCookies.status) && /\/dashboard\?som=erro&motivo=sessao$/.test(String(semCookies.cabecalhos.get('location') || '')),
  `${semCookies.status} ${semCookies.cabecalhos.get('location')}`);
const stateErrado = await api(null, `/api/musica/spotify/retorno?code=fake&state=outro`, {
  cabecalhos: { cookie: 'ortus_auth=1' },
});
ok('volta pública com state inventado também não conclui',
  [303, 307].includes(stateErrado.status) && /\/dashboard\?som=erro&motivo=sessao$/.test(String(stateErrado.cabecalhos.get('location') || '')),
  `${stateErrado.status} ${stateErrado.cabecalhos.get('location')}`);

fim();
