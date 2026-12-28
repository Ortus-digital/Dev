// Som da clínica: a conta fica num cookie do navegador, e o servidor a troca por um passe curto. Os provedores são de
// mentira. Rodar: node --import ./testes/gancho.mjs --test testes/musica.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { comecarConexao, comecoGuardado, concluirConexao, darPlaylists, darToken, lerEstado, sairDaConta, usarConta } from '@/lib/musicaServidor.ts';
import { noAplicativo } from './rota-do-next.mjs';

Object.assign(process.env, { SPOTIFY_CLIENT_ID: 'id-s', SPOTIFY_CLIENT_SECRET: 'segredo-s', YOUTUBE_CLIENT_ID: 'id-y', YOUTUBE_CLIENT_SECRET: 'segredo-y' });
const SITE = 'https://ortus.test';

/** Guarda os cookies que a resposta manda; prazo zero apaga. */
function navegador(cookies = {}) {
  return {
    cookies,
    ler: (nome) => cookies[nome],
    receber({ biscoitos = [], ...resposta }) {
      for (const { nome, valor, maxAge } of biscoitos) {
        if (maxAge > 0) cookies[nome] = valor;
        else delete cookies[nome];
      }
      return resposta;
    },
  };
}

/** `responder(endereço, campos)` devolve [status, corpo]; nada = o provedor não respondeu. */
function provedor(t, responder) {
  const pedidos = [];
  t.mock.method(globalThis, 'fetch', async (alvo, { headers, body }) => {
    const { origin, pathname } = new URL(alvo);
    const campos = Object.fromEntries(new URLSearchParams(body));
    pedidos.push(body ? campos : headers.Authorization);
    const resposta = responder(origin + pathname, campos);
    if (!resposta) throw new TypeError('fetch failed');
    return Response.json(resposta[1], { status: resposta[0] });
  });
  return pedidos;
}

test('conectar: só conclui no navegador que começou, com o state dele', async (t) => {
  const pedidos = provedor(t, () => [200, { access_token: 'a', refresh_token: 'chave-1' }]);
  const pc = navegador();
  const inicio = comecarConexao('spotify', `${SITE}/`);
  pc.receber(inicio);
  const busca = new URL(inicio.url).searchParams;
  const guardado = comecoGuardado('spotify', pc.ler);
  assert.equal(busca.get('redirect_uri'), `${SITE}/api/musica/spotify/retorno`);
  assert.equal(busca.get('code_challenge'), createHash('sha256').update(guardado.verifier).digest('base64url'));

  const concluir = (estado, comeco) => concluirConexao('spotify', SITE, estado, 'codigo', comeco);
  assert.deepEqual(await concluir(inicio.estado, comecoGuardado('spotify', navegador().ler)), { motivo: 'sessao', detalhe: 'cookie' }, 'state certo em outro navegador');
  assert.deepEqual(await concluir('outro', guardado), { motivo: 'sessao', detalhe: 'estado' });
  assert.deepEqual(pedidos, [], 'nada disso chega ao provedor');

  pc.receber(await concluir(inicio.estado, guardado));
  assert.deepEqual(pedidos, [{
    grant_type: 'authorization_code', code: 'codigo', redirect_uri: `${SITE}/api/musica/spotify/retorno`,
    code_verifier: guardado.verifier, client_id: 'id-s', client_secret: 'segredo-s',
  }]);
  assert.deepEqual(pc.cookies, { ortus_musica_spotify: 'chave-1', ortus_musica_ativa: 'spotify' }, 'o que serviu para começar sai');
  assert.equal(lerEstado(pc.ler).provedor, 'spotify');
});

test('conectar: a volta que não dá certo diz por quê', async (t) => {
  let resposta;
  provedor(t, () => resposta);
  const concluir = () => concluirConexao('youtube', SITE, 'e', 'codigo', { estado: 'e', verifier: 'v' });
  for (const [vinda, motivo, detalhe] of [
    [[400, { error: 'invalid_grant' }], 'troca', 'invalid_grant'],
    [[503, {}], 'troca', '503'],
    [undefined, 'troca', 'sem resposta'],
    [[200, { access_token: 'a' }], 'sem-refresh', 'sem-refresh'],
  ]) {
    resposta = vinda;
    assert.deepEqual(await concluir(), { motivo, detalhe });
  }
});

test('passe: sai da conta guardada, e o cookie acompanha quando o provedor troca a chave', async (t) => {
  let resposta = [200, { access_token: 'passe-1', expires_in: 100, refresh_token: 'chave-2' }];
  const pedidos = provedor(t, () => resposta);
  const pc = navegador({ ortus_musica_youtube: 'chave-1' });
  const pedir = async () => pc.receber(await darToken('youtube', pc.ler));
  assert.deepEqual(await pedir(), { status: 200, corpo: { token: 'passe-1', expiraEm: 100 } });
  assert.equal(pc.cookies.ortus_musica_youtube, 'chave-2');
  resposta = [200, { access_token: 'passe-2' }];
  assert.deepEqual(await pedir(), { status: 200, corpo: { token: 'passe-2', expiraEm: 3600 } });
  assert.deepEqual(pedidos.map((p) => p.refresh_token), ['chave-1', 'chave-2']);
  assert.equal(pc.cookies.ortus_musica_youtube, 'chave-2', 'sem chave nova, fica a que vale');
  resposta = [400, { error: 'invalid_grant' }];
  assert.deepEqual(await pedir(), { status: 401, corpo: { error: 'Conta desconectada.' } });
  assert.deepEqual(await darToken('spotify', pc.ler), { status: 401, corpo: { error: 'Conta desconectada.' } });
  assert.equal(pedidos.length, 3, 'sem conta não há o que perguntar');
});

test('listas: no formato da tela, e a chave nova não se perde quando a leitura falha', async (t) => {
  let lista = [200, { items: [{ id: '1', name: 'Calma', tracks: { total: 12 } }, { id: null, name: 'x' }, { id: '2', name: 'Piano' }] }];
  let volta = 0;
  provedor(t, (alvo) => {
    if (/token$/.test(alvo)) { volta += 1; return [200, { access_token: 'a', refresh_token: `chave-${volta}` }]; }
    return lista;
  });
  const pc = navegador({ ortus_musica_spotify: 'chave-0', ortus_musica_youtube: 'chave-0' });
  const listar = async (qual) => pc.receber(await darPlaylists(qual, pc.ler));
  assert.deepEqual(await listar('spotify'), { status: 200, corpo: { playlists: [{ id: '1', nome: 'Calma', detalhe: '12 músicas' }, { id: '2', nome: 'Piano', detalhe: null }] } });
  lista = [200, { items: [{ id: 'y', snippet: { title: 'Sala' }, contentDetails: { itemCount: 3 } }, { id: 'z' }] }];
  assert.deepEqual((await listar('youtube')).corpo.playlists, [{ id: 'y', nome: 'Sala', detalhe: '3 vídeos' }]);
  lista = [403, {}];
  assert.deepEqual(await listar('spotify'), { status: 502, corpo: { error: 'Não foi possível ler as playlists.' } });
  assert.equal(pc.cookies.ortus_musica_spotify, 'chave-3');
});

test('duas contas: escolhe qual toca, e sair de uma deixa a outra', () => {
  const pc = navegador({ ortus_musica_spotify: 's', ortus_musica_youtube: 'y' });
  assert.equal(lerEstado(pc.ler).provedor, 'spotify');
  assert.deepEqual(pc.receber(usarConta('youtube', pc.ler)), { status: 200, corpo: { ok: true } });
  assert.equal(lerEstado(pc.ler).provedor, 'youtube');
  const { corpo } = pc.receber(sairDaConta('youtube', pc.ler));
  assert.deepEqual([corpo.provedor, corpo.spotify.conectado, corpo.youtube.conectado], ['spotify', true, false]);
  assert.deepEqual(pc.cookies, { ortus_musica_spotify: 's' });
  assert.equal(usarConta('youtube', pc.ler).status, 401);
  assert.equal(pc.receber(sairDaConta('spotify', pc.ler)).corpo.provedor, null);
});

test('no aplicativo: a conta entra pela volta que abre no navegador do sistema, uma vez só', async (t) => {
  const { GET, POST, DELETE } = await import('@/app/api/musica/[provedor]/[acao]/route.ts');
  const CASA = 'http://127.0.0.1:3000';
  const chamar = (acao, busca = '', metodo = GET) =>
    metodo(new Request(`${CASA}/api/musica/youtube/${acao}${busca}`, { headers: { host: '127.0.0.1:3000' } }), { params: Promise.resolve({ provedor: 'youtube', acao }) });
  const recolher = async () => {
    const resposta = await chamar('recolher');
    return [await resposta.json(), resposta.headers.getSetCookie()];
  };
  for (const [acao, metodo] of [['estado', GET], ['token', GET], ['retorno', GET], ['recolher', GET], ['usar', POST], ['sair', DELETE]]) {
    assert.equal((await chamar(acao, '', metodo)).status, 404, `${acao}, fora do aplicativo`);
  }

  noAplicativo(t, { ORTUS_LOCAL_PORTA: '3001' });
  t.mock.method(console, 'error', () => {});
  provedor(t, () => [200, { access_token: 'a', refresh_token: 'chave-1' }]);
  const ocupada = await chamar('iniciar');
  assert.deepEqual([ocupada.status, /porta 3000/.test((await ocupada.json()).message)], [409, true]);

  process.env.ORTUS_LOCAL_PORTA = '3000';
  const busca = new URL((await (await chamar('iniciar')).json()).url).searchParams;
  assert.equal(busca.get('redirect_uri'), `${CASA}/api/musica/youtube/retorno`);
  // O navegador do sistema não tem os cookies da janela: vale o que o programa lembra, e só com o state certo.
  assert.match(await (await chamar('retorno', '?code=c&state=outro')).text(), /Não foi possível conectar/);
  assert.deepEqual(await recolher(), [{ ok: false }, []]);
  assert.match(await (await chamar('retorno', `?code=c&state=${busca.get('state')}`)).text(), /YouTube Music conectado/);
  const [estado, cookies] = await recolher();
  assert.deepEqual([estado.provedor, estado.youtube.conectado], ['youtube', true]);
  // Em http://127.0.0.1 o navegador não guarda cookie `Secure`.
  assert.ok(cookies.some((c) => /^ortus_musica_youtube=chave-1;/.test(c) && /HttpOnly/i.test(c) && !/Secure/i.test(c)), cookies.join(' | '));
  assert.deepEqual(await recolher(), [{ ok: false }, []], 'a chave sai uma vez');
});
