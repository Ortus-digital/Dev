#!/usr/bin/env node
/**
 * Teste das rotas locais (`/api/local/*`, arquivos) com o código de verdade.
 *
 * Carrega os próprios arquivos `route.ts` e chama as funções `GET`/`POST`/
 * `DELETE` com requisições montadas à mão, ligadas a uma API de dados, a um
 * login, a uma fila de arquivos e a um SQLite de verdade (desktop/lib/*.cjs).
 * Ficam de fora o servidor HTTP do Next e o que existe fora do computador: a
 * nuvem e o site são um servidor de mentira em 127.0.0.1.
 *
 * O que prova:
 *  - a janela do aplicativo (Host certo + segredo da execução) é atendida,
 *    inclusive sem token — é o caso do login offline;
 *  - site aberto no navegador da máquina, DNS rebinding, iframe externo e
 *    programa sem o segredo recebem 403 em TODAS as rotas e não alteram nada;
 *  - corpo que não é JSON (text/plain, formulário) recebe 415;
 *  - o mesmo vale pela rede: as rotas atrás de um servidor HTTP de verdade em
 *    127.0.0.1, e a API de dados do processo principal;
 *  - o login da janela é renovado pelo programa, e acesso encerrado para tudo;
 *  - várias gravações juntas valem todas ou nenhuma;
 *  - arquivo anexado sem internet fica no disco, sobe depois, e o que só está
 *    no site desce na primeira vez que alguém abre;
 *  - fora do aplicativo (site) as rotas continuam respondendo 404.
 *
 * Precisa de um Node que rode TypeScript direto (22.18 ou mais novo). Em Node
 * mais antigo o teste avisa e não roda.
 *
 * Uso: node scripts/desktop-rotas-teste.mjs   (roda junto do npm run desktop:teste)
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import nodeModule, { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

if (!process.features?.typescript || typeof nodeModule.registerHooks !== 'function') {
  console.log('\n=== ROTAS LOCAIS ===');
  console.log(`PULADO: o Node ${process.version} não roda TypeScript direto. Use o Node 22.18 ou mais novo para este teste.`);
  process.exit(0);
}

const require = createRequire(import.meta.url);
const { criarBanco } = require(path.join(raiz, 'desktop', 'lib', 'sqlite.cjs'));
const { criarApiDados } = require(path.join(raiz, 'desktop', 'lib', 'dbApi.cjs'));
const { criarArquivos } = require(path.join(raiz, 'desktop', 'lib', 'arquivos.cjs'));
const { criarLogin } = require(path.join(raiz, 'desktop', 'lib', 'login.cjs'));
const { criarNuvem } = require(path.join(raiz, 'desktop', 'lib', 'nuvem.cjs'));

// O alias `@/` do projeto e o pacote `server-only` (que só existe dentro do Next).
const EXTENSOES = ['', '.ts', '.tsx', '.cjs', '.mjs', '.js'];
nodeModule.registerHooks({
  resolve(especificador, contexto, proximo) {
    if (especificador === 'server-only') {
      return { url: 'data:text/javascript,export {};', shortCircuit: true };
    }
    // O pacote do Next não declara `exports`: fora do empacotador o Node pede a extensão.
    if (especificador === 'next/server') return proximo('next/server.js', contexto);
    if (especificador.startsWith('@/')) {
      const base = path.join(raiz, especificador.slice(2));
      for (const extensao of EXTENSOES) {
        const candidato = base + extensao;
        if (fs.existsSync(candidato) && fs.statSync(candidato).isFile()) {
          return { url: pathToFileURL(candidato).href, shortCircuit: true };
        }
      }
    }
    return proximo(especificador, contexto);
  },
});

const resultados = [];
const check = (nome, ok, detalhe = '') => resultados.push({ nome, ok: Boolean(ok), detalhe: String(detalhe ?? '') });

// ------------------------------------------------------------ pilha local
const PORTA_NEXT = 45678; // a porta em que o Next local "estaria" escutando
const SEGREDO_JANELA = 'a1'.repeat(32);
const SEGREDO_DADOS = 'b2'.repeat(32);
const USUARIO = '00000000-0000-4000-8000-0000000000aa';
const EMAIL = 'recepcao@clinica.test';
const SENHA = 'senha-de-teste-123';

const b64 = (objeto) => Buffer.from(JSON.stringify(objeto)).toString('base64url');
let emitidos = 0;
const jwtDeMentira = (sub, dura = 3600) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, n: (emitidos += 1), exp: Math.floor(Date.now() / 1000) + dura })}.assinatura-de-teste`;

// --------------------------------------------------- fora do computador
/** O site publicado. `semInternet` derruba a conexão no meio, como um cabo tirado. */
const fora = { semInternet: false, travado: false, recusarLogin: false, pedidos: [], arquivos: new Map() };
const servidorDeFora = http.createServer((req, res) => {
  const partes = [];
  req.on('data', (parte) => partes.push(parte));
  req.on('end', () => {
    if (fora.semInternet) {
      req.socket.destroy();
      return;
    }
    // Conexão que aceita e não responde. A resposta sai quando o teste solta.
    if (fora.travado) {
      fora.travado.push(() => res.destroy());
      return;
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const bytes = Buffer.concat(partes);
    fora.pedidos.push({ metodo: req.method, caminho: url.pathname, busca: url.search, cabecalhos: req.headers, corpo: bytes.toString() });
    const json = (status, dados) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(dados));
    };
    const mandarArquivo = (caminho) => {
      if (!fora.arquivos.has(caminho)) return json(404, { erro: 'Arquivo indisponível.' });
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      return res.end(fora.arquivos.get(caminho));
    };
    if (url.pathname === '/api/login/renovar') {
      if (fora.recusarLogin) return json(400, { code: 'refresh_token_not_found', message: 'Seu acesso terminou. Entre de novo.' });
      return json(200, { access_token: jwtDeMentira(USUARIO), refresh_token: `renovado-${emitidos}`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: USUARIO, email: EMAIL } });
    }
    if (url.pathname.startsWith('/r2/')) {
      fora.arquivos.set(decodeURIComponent(url.pathname.slice(4)), bytes);
      return json(200, {});
    }
    if (url.pathname.startsWith('/api/public/midia/')) return mandarArquivo(decodeURIComponent(url.pathname.slice(18)));
    if (url.pathname === '/api/armazenamento/arquivo') return mandarArquivo(url.searchParams.get('caminho'));
    if (url.pathname === '/api/armazenamento') {
      if (req.method === 'GET') return json(200, { clinicas: [{ clinicaId: '17', nome: 'Do site', usado: 5, limite: 10 }], total: 5, teto: 10 });
      const corpo = JSON.parse(bytes.toString());
      if (corpo.acao === 'confirmar') return json(200, { ok: true });
      if (corpo.acao === 'apagar') {
        for (const caminho of corpo.caminhos) fora.arquivos.delete(caminho);
        return json(200, { ok: true });
      }
      return json(200, { modo: 'r2', caminho: corpo.caminho, url: `${ENDERECO_DE_FORA}/r2/${encodeURIComponent(corpo.caminho)}` });
    }
    if (url.pathname === '/api/anamnese/gerar-link') return json(200, { url: 'https://site/anamnese/abc' });
    return json(404, { erro: 'Rota não encontrada.' });
  });
});
await new Promise((resolve) => servidorDeFora.listen(0, '127.0.0.1', resolve));
const ENDERECO_DE_FORA = `http://127.0.0.1:${servidorDeFora.address().port}`;

// ------------------------------------------------------------ o programa
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-rotas-'));
const pastaArquivos = path.join(pasta, 'arquivos');
const login = criarLogin({ arquivo: path.join(pasta, 'sessao.json'), renovar: (chave) => nuvem.renovar(chave) });
const banco = criarBanco(path.join(pasta, 'ortus.db'), {
  instalacaoId: 'teste-rotas',
  usuarioAtual: () => login.ler()?.user?.id ?? null,
  aoGravar: (tabela, mudancas) => arquivos.aoGravar(tabela, mudancas),
});
const daNuvem = { banco, site: ENDERECO_DE_FORA, sessaoAtual: login.sessaoAtual };
const nuvem = criarNuvem(daNuvem);
const arquivos = criarArquivos({ ...daNuvem, nuvem, pasta: pastaArquivos });
const reservasPedidas = [];
let acessoPronto = true;
const api = criarApiDados({
  banco,
  segredo: SEGREDO_DADOS,
  login,
  arquivos,
  reservas: {
    reservarEnvio: async (...pedido) => {
      reservasPedidas.push(pedido);
      return { id: -5 };
    },
    reservarAgendada: async (...pedido) => {
      reservasPedidas.push(pedido);
      return { espere: true, motivo: 'sem_nuvem' };
    },
    outroComputadorManda: (clinica) => clinica === 17,
  },
  guardarSessao: async (dados) => login.guardar(dados),
  acessoPronto: () => acessoPronto,
  estadoSync: () => ({
    estado: 'erro', pendentes: 0, conflitos: 0, avisos: 0, outros: [], ultimoEnvioOk: null, ultimaTentativa: null, online: true, bootstrap: true,
    ultimoErro: 'pull pacientes: 500 {"message":"detalhe do banco"}', faltaAtualizacao: false, relogioMs: 12 * 60_000,
    arquivos: arquivos.contar(), versao: '0.2.0', atualizacao: null,
  }),
  sincronizarAgora: async () => ({ estado: 'sincronizado', pendentes: 0, conflitos: 0 }),
  bootstrap: async () => ({ ok: true, linhas: 0 }),
});
const portaDados = await api.ouvir(0);

// Como o processo principal entrega a configuração ao Next local.
Object.assign(process.env, {
  ORTUS_DESKTOP: '1',
  ORTUS_DB_URL: `http://127.0.0.1:${portaDados}`,
  ORTUS_DB_SEGREDO: SEGREDO_DADOS,
  ORTUS_JANELA_SEGREDO: SEGREDO_JANELA,
  ORTUS_LOCAL_PORTA: String(PORTA_NEXT),
  ORTUS_ARQUIVOS_DIR: pastaArquivos,
  ORTUS_SITE_URL: ENDERECO_DE_FORA,
});

const modulo = (...partes) => import(pathToFileURL(path.join(raiz, ...partes)).href);
const rota = (caminho) => modulo('app', 'api', 'local', caminho, 'route.ts');
const rotas = {
  status: await rota('status'),
  db: await rota('db'),
  sessao: await rota('sessao'),
  restaurar: await rota('sessao/restaurar'),
  entrar: await rota('entrar'),
  sync: await rota('sync'),
  conflitos: await rota('conflitos'),
  bootstrap: await rota('bootstrap'),
  renovar: await rota('sessao/renovar'),
  arquivos: await rota('arquivos'),
  armazenamento: await modulo('app', 'api', 'armazenamento', 'route.ts'),
  arquivo: await modulo('app', 'api', 'armazenamento', 'arquivo', 'route.ts'),
  midia: await modulo('app', 'api', 'public', 'midia', '[...caminho]', 'route.ts'),
};
const { repassarAoSite, soNoSite } = await modulo('lib', 'local', 'site.ts');

// ------------------------------------------------------------ quem chama
const ORIGEM_APP = `http://127.0.0.1:${PORTA_NEXT}`;

/**
 * A janela do aplicativo: Host local e o segredo que o processo principal
 * injeta. `extra` troca qualquer cabeçalho; valor vazio tira o cabeçalho.
 */
function janela(metodo, caminho, corpo, extra = {}) {
  const headers = { host: `127.0.0.1:${PORTA_NEXT}`, 'x-ortus-janela': SEGREDO_JANELA, 'sec-fetch-site': 'same-origin' };
  if (metodo !== 'GET') headers.origin = ORIGEM_APP;
  if (corpo !== undefined) headers['content-type'] = 'application/json';
  Object.assign(headers, extra);
  for (const [nome, valor] of Object.entries(headers)) if (valor === '') delete headers[nome];
  let body;
  if (corpo !== undefined) {
    // Texto sem Content-Type ganharia "text/plain" do próprio Request; bytes não ganham nada.
    body = headers['content-type'] ? JSON.stringify(corpo) : new TextEncoder().encode(JSON.stringify(corpo));
  }
  return new Request(`${ORIGEM_APP}${caminho}`, { method: metodo, headers, body });
}

/** Página de outro site aberta no navegador da mesma máquina (requisição "simples", sem preflight). */
function siteExterno(metodo, caminho, corpo) {
  const headers = { host: `127.0.0.1:${PORTA_NEXT}`, 'sec-fetch-site': 'cross-site' };
  if (metodo !== 'GET') {
    headers.origin = 'https://site-qualquer.example';
    headers['content-type'] = 'text/plain;charset=UTF-8';
  }
  return new Request(`${ORIGEM_APP}${caminho}`, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
}

/** DNS rebinding: a página do atacante vira "mesma origem", mas o Host é o domínio dele. */
function rebinding(metodo, caminho, corpo) {
  const headers = { host: `atacante.example:${PORTA_NEXT}`, 'sec-fetch-site': 'same-origin' };
  if (metodo !== 'GET') {
    headers.origin = `http://atacante.example:${PORTA_NEXT}`;
    headers['content-type'] = 'application/json';
  }
  return new Request(`http://atacante.example:${PORTA_NEXT}${caminho}`, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
}

/** Outro programa da máquina (curl, script): Host certo, sem o segredo. */
function outroPrograma(metodo, caminho, corpo) {
  const headers = { host: `127.0.0.1:${PORTA_NEXT}` };
  if (corpo !== undefined) headers['content-type'] = 'application/json';
  return new Request(`${ORIGEM_APP}${caminho}`, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
}

/** Conteúdo externo embutido na janela (vídeo, mapa): mesmo com o segredo, a origem é de fora. */
function iframeExterno(metodo, caminho, corpo) {
  return janela(metodo, caminho, corpo, { origin: 'https://video.example', 'sec-fetch-site': 'cross-site' });
}

const pacienteNovo = { tabela: 'pacientes', op: 'insert', dados: { nome: 'Paciente das Rotas', clinica_id: 17, telefone: '82900001111' } };

// ------------------------------------------------------------ pela rede
/** Requisição HTTP de verdade (o `Host` sai sozinho, a não ser que o teste troque). */
function pedirHttp(porta, { metodo = 'GET', caminho = '/', cabecalhos = {}, corpo } = {}) {
  return new Promise((resolve, reject) => {
    const pedido = http.request({ host: '127.0.0.1', port: porta, path: caminho, method: metodo, headers: cabecalhos }, (res) => {
      const partes = [];
      res.on('data', (parte) => partes.push(parte));
      res.on('end', () => resolve({ status: res.statusCode, texto: Buffer.concat(partes).toString('utf8') }));
    });
    pedido.on('error', reject);
    if (corpo !== undefined) pedido.write(corpo);
    pedido.end();
  });
}

/**
 * As rotas atrás de um servidor HTTP em 127.0.0.1, no lugar do Next: cada
 * requisição vira o `Request` que o Next entregaria, com os cabeçalhos que
 * chegaram pela rede.
 */
function servirRotas(mapa) {
  const servidor = http.createServer((req, res) => {
    const partes = [];
    req.on('data', (parte) => partes.push(parte));
    req.on('end', async () => {
      try {
        const caminho = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        const tratar = mapa[caminho]?.[req.method || 'GET'];
        if (!tratar) {
          res.writeHead(404);
          res.end();
          return;
        }
        const headers = new Headers();
        for (const [nome, valor] of Object.entries(req.headers)) {
          if (valor !== undefined) headers.set(nome, Array.isArray(valor) ? valor.join(', ') : valor);
        }
        const body = partes.length ? Buffer.concat(partes) : undefined;
        const resposta = await tratar(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body }));
        res.writeHead(resposta.status, Object.fromEntries(resposta.headers));
        res.end(Buffer.from(await resposta.arrayBuffer()));
      } catch {
        res.writeHead(400);
        res.end();
      }
    });
  });
  return new Promise((resolve) => servidor.listen(0, '127.0.0.1', () => resolve(servidor)));
}

let falhaGeral = null;
try {
  // --- a janela é atendida ------------------------------------------------
  let r = await rotas.status.GET(janela('GET', '/api/local/status'));
  check('janela: /status responde desktop', r.status === 200 && (await r.json()).desktop === true, r.status);

  r = await rotas.restaurar.GET(janela('GET', '/api/local/sessao/restaurar'));
  check('janela sem login: /sessao/restaurar diz que não há sessão', r.status === 401, r.status);

  // Login online: a tela guarda a sessão e a senha (para o verificador offline).
  const token = jwtDeMentira(USUARIO);
  r = await rotas.sessao.POST(janela('POST', '/api/local/sessao', {
    dados: { access_token: token, refresh_token: 'renovacao-de-teste', user: { id: USUARIO, email: EMAIL } },
    senha: SENHA,
  }));
  check('janela: grava a sessão depois do login', r.status === 200 && login.ler()?.access_token === token, r.status);
  check('a senha não é guardada, só o verificador', Boolean(login.ler()?.verificador?.hash) && !JSON.stringify(login.ler()).includes(SENHA));

  r = await rotas.restaurar.GET(janela('GET', '/api/local/sessao/restaurar'));
  check('janela: /sessao/restaurar devolve a sessão', r.status === 200 && (await r.json()).access_token === token, r.status);

  // Sem token (venceu e a máquina está sem internet): continua valendo.
  r = await rotas.db.POST(janela('POST', '/api/local/db', pacienteNovo));
  const criado = (await r.json()).dados;
  check('janela sem token (offline): grava no banco local', r.status === 200 && typeof criado?.id === 'string', r.status);

  r = await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'pacientes', op: 'update', id: criado.id, dados: { telefone: '82900002222' } }, { authorization: `Bearer ${token}` }));
  const atualizado = (await r.json()).dados;
  check('janela com token: atualiza', r.status === 200 && atualizado?.telefone === '82900002222', r.status);
  check('a atualização devolve a linha inteira (id e nome preservados)', atualizado?.id === criado.id && atualizado?.nome === 'Paciente das Rotas', JSON.stringify({ id: atualizado?.id, nome: atualizado?.nome }));

  r = await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'pacientes', op: 'select', filtros: [{ col: 'clinica_id', op: 'eq', valor: 17 }] }));
  check('janela: consulta', r.status === 200 && (await r.json()).dados.length === 1, r.status);

  r = await rotas.db.POST(janela('POST', '/api/local/db', pacienteNovo, { authorization: `Bearer ${jwtDeMentira('00000000-0000-4000-8000-0000000000bb')}` }));
  check('janela com token de OUTRO usuário é recusada', r.status === 401, r.status);

  r = await rotas.sync.GET(janela('GET', '/api/local/sync'));
  const estado = await r.json();
  check('janela: /sync devolve o estado', r.status === 200 && estado.estado === 'erro' && estado.versao === '0.2.0', r.status);
  check('o erro da nuvem vira frase, sem o texto do banco', Boolean(estado.recado) && !JSON.stringify(estado).includes('detalhe do banco'), estado.recado);
  check('relógio errado sai em minutos (atrasado = negativo)', estado.relogioMinutos === -12, estado.relogioMinutos);
  r = await rotas.conflitos.GET(janela('GET', '/api/local/conflitos'));
  check('janela: /conflitos lista', r.status === 200 && Array.isArray((await r.json()).dados), r.status);

  // Login offline: senha conferida com o verificador.
  r = await rotas.entrar.POST(janela('POST', '/api/local/entrar', { email: EMAIL, senha: SENHA }));
  check('login offline com a senha certa entra', r.status === 200 && (await r.json()).access_token === token, r.status);
  r = await rotas.entrar.POST(janela('POST', '/api/local/entrar', { email: EMAIL, senha: 'senha-errada' }));
  check('login offline com a senha errada é recusado', r.status === 401, r.status);

  // --- gravações juntas ----------------------------------------------------
  const lote = (operacoes) => rotas.db.POST(janela('POST', '/api/local/db', { op: 'lote', operacoes }));
  const debito = { tabela: 'paciente_debitos', op: 'insert', dados: { clinica_id: 17, paciente_id: criado.id, descricao: 'Limpeza', valor: 100, valor_original: 100, status: 'pendente' } };
  r = await lote([debito, { tabela: 'pacientes', op: 'update', id: criado.id, dados: { email: 'a@b.test' } }]);
  const doLote = (await r.json()).dados;
  check('lote: grava tudo e devolve as linhas na ordem', r.status === 200 && doLote.length === 2 && doLote[0].valor === 100 && doLote[1].email === 'a@b.test', r.status);
  const filaDoLote = banco.contarOutbox();
  r = await lote([
    { tabela: 'pacientes', op: 'update', id: criado.id, dados: { email: 'c@d.test' } },
    { tabela: 'paciente_debitos', op: 'update', id: doLote[0].id, dados: { status: 'pago' }, esperado: { status: 'pago' } },
  ]);
  const recusado = await r.json();
  check('lote com valor esperado diferente: 409, com frase e código', r.status === 409 && recusado.codigo === 'P0001' && /outra tela/.test(recusado.erro), JSON.stringify(recusado));
  check('…e nada do lote foi gravado', banco.obter('pacientes', criado.id).email === 'a@b.test' && banco.contarOutbox() === filaDoLote);
  r = await lote([
    { tabela: 'pacientes', op: 'update', id: criado.id, dados: { email: 'c@d.test' } },
    { tabela: 'paciente_debitos', op: 'update', id: 424242, dados: { status: 'pago' } },
  ]);
  check('lote que edita o que não existe mais: recusado inteiro', r.status === 409 && banco.obter('pacientes', criado.id).email === 'a@b.test', r.status);
  r = await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'pacientes', op: 'delete', filtros: [] }));
  check('apagar sem dizer o quê é recusado', r.status >= 400 && banco.contar('pacientes') === 1, r.status);
  r = await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'redes', op: 'select' }));
  const semTabela = await r.json();
  check('o que não fica no computador responde com código próprio', r.status === 404 && semTabela.codigo === 'fora_do_computador' && !/redes/.test(semTabela.erro), JSON.stringify(semTabela));

  // --- computador dividido: a tela só lê o que a pessoa leria no site ------
  const pedir = async (corpo) => (await rotas.db.POST(janela('POST', '/api/local/db', corpo))).json();
  const de = (clinicas) => banco.definirMeta('acesso', clinicas && JSON.stringify({ usuario: USUARIO, clinicas }));
  banco.aplicarRemoto('despesas', { id: 31, clinica_id: 17, descricao: 'Aluguel', valor: 5000, updated_at: '2026-12-01T00:00:00Z' });
  banco.aplicarRemoto('paciente_evolucoes', { id: '00000000-0000-4000-8000-0000000000e1', paciente_id: criado.id, texto: 'Escrita pela dentista', updated_at: '2026-12-01T00:00:00Z' });
  const leitura = async () => [
    (await pedir({ tabela: 'despesas', op: 'select' })).dados.length, (await pedir({ tabela: 'despesas', op: 'count' })).total,
    (await pedir({ tabela: 'paciente_evolucoes', op: 'select', filtros: [{ col: 'paciente_id', op: 'eq', valor: criado.id }] })).dados.length, (await pedir({ tabela: 'pacientes', op: 'count' })).total,
  ];
  de({ 17: ['*'] });
  const quemPodeTudo = await leitura();
  de({ 17: ['agenda'] });
  const soAgenda = await leitura();
  check('computador dividido: quem só tem a Agenda não lê despesas nem evoluções de quem usou antes', quemPodeTudo.join() === '1,1,1,1' && soAgenda.join() === '0,0,0,1', JSON.stringify([quemPodeTudo, soAgenda]));
  const semPoder = await pedir({ tabela: 'despesas', op: 'update', id: 31, dados: { valor: 1 } });
  check('…nem muda o que não lê, mesmo dizendo o número', semPoder.dados === null && banco.obter('despesas', 31).valor === 5000, JSON.stringify(semPoder));
  de({ 17: ['financeiro'] });
  check('…e com o módulo volta a ler', (await leitura()).join() === '1,1,0,1');
  de(null);

  // --- arquivos ------------------------------------------------------------
  banco.aplicarRemoto('profissionais', { id: 5, user_id: USUARIO, nome: 'Recepção', nivel_acesso: 'recepcao', ativo: true, updated_at: '2026-12-01T00:00:00Z' });
  banco.aplicarRemoto('profissionais_clinicas', { id: 9, profissional_id: 5, clinica_id: 17, updated_at: '2026-12-01T00:00:00Z' });
  banco.definirMeta('acesso', JSON.stringify({ usuario: USUARIO, clinicas: { 17: ['ficha_paciente'] } }));
  const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 2, 3, 4]);
  const raioX = `pacientes/${criado.id}/documentos/1_raio-x.jpg`;
  const urlDo = (caminho) => `/api/armazenamento/arquivo?caminho=${encodeURIComponent(caminho)}`;
  const anexar = (caminho, bytes = JPG, tipo = 'image/jpeg') => {
    const pedido = janela('PUT', urlDo(caminho), undefined, { 'content-type': tipo });
    return rotas.arquivo.PUT(new Request(pedido.url, { method: 'PUT', headers: pedido.headers, body: bytes }));
  };
  const abrir = async (caminho) => {
    const resposta = await rotas.arquivo.GET(janela('GET', urlDo(caminho)));
    return { status: resposta.status, bytes: Buffer.from(await resposta.arrayBuffer()) };
  };
  const noDisco = (caminho) => path.join(pastaArquivos, ...caminho.split('/'));
  const naFila = async () => (await (await rotas.arquivos.GET(janela('GET', '/api/local/arquivos'))).json()).dados;

  r = await anexar(raioX);
  check('sem o módulo da ficha não anexa (a mesma regra do site)', r.status === 403 && !fs.existsSync(noDisco(raioX)), r.status);
  banco.aplicarRemoto('permissoes_modulos', { id: 3, profissional_id: 5, clinica_id: 17, modulo: 'ficha_paciente', pode_acessar: true, updated_at: '2026-12-01T00:00:00Z' });

  fora.semInternet = true;
  r = await rotas.armazenamento.POST(janela('POST', '/api/armazenamento', { caminho: raioX, tamanho: JPG.length, contentType: 'image/jpeg' }));
  check('sem internet: o anexo é aceito para ficar neste computador', r.status === 200 && (await r.json()).modo === 'local', r.status);
  r = await anexar(raioX);
  check('…é gravado inteiro no disco', r.status === 200 && fs.readFileSync(noDisco(raioX)).equals(Buffer.from(JPG)), r.status);
  let pendentes = await naFila();
  check('…e espera a internet na lista, com o nome do paciente', pendentes.length === 1 && pendentes[0].caminho === raioX && pendentes[0].paciente === 'Paciente das Rotas' && !pendentes[0].parado, JSON.stringify(pendentes));
  r = await anexar(raioX);
  check('outro arquivo não toma o lugar de um que já existe', r.status === 409, r.status);
  r = await anexar(`pacientes/${criado.id}/documentos/2_falso.jpg`, new TextEncoder().encode('<html>oi</html>'));
  check('arquivo que não é o que diz ser é recusado', r.status === 415, r.status);
  r = await rotas.armazenamento.GET(janela('GET', '/api/armazenamento'));
  let uso = await r.json();
  check('sem internet, a conta de espaço é a deste disco', r.status === 200 && uso.clinicas[0].usado === JPG.length, JSON.stringify(uso.clinicas));

  fora.semInternet = false;
  await arquivos.rodar();
  check('paciente que ainda não subiu segura o arquivo dele', (await naFila()).length === 1 && !fora.arquivos.has(raioX));
  banco.descartarPendencias('pacientes', criado.id); // o que a sincronização faz quando a nuvem aceita o cadastro
  await arquivos.rodar();
  check('com internet o arquivo sobe e sai da lista', fora.arquivos.get(raioX)?.equals(Buffer.from(JPG)) && (await naFila()).length === 0);
  uso = await (await rotas.armazenamento.GET(janela('GET', '/api/armazenamento'))).json();
  check('com internet, a conta de espaço é a do site', uso.clinicas[0].nome === 'Do site', JSON.stringify(uso.clinicas));

  fs.rmSync(noDisco(raioX));
  let aberto = await abrir(raioX);
  check('arquivo que só está no site desce quando alguém abre', aberto.status === 200 && aberto.bytes.equals(Buffer.from(JPG)), aberto.status);
  fora.semInternet = true;
  aberto = await abrir(raioX);
  check('…e da segunda vez abre sem internet', aberto.status === 200, aberto.status);
  aberto = await abrir(`pacientes/${criado.id}/documentos/3_nunca-aberto.jpg`);
  check('…o que nunca foi aberto aqui diz que precisa de internet', aberto.status === 404 && /internet/.test(aberto.bytes.toString()), aberto.bytes.toString());
  fora.semInternet = false;

  const logo = 'clinicas/17/logo-1.png';
  fora.arquivos.set(logo, Buffer.from('logo'));
  const abrirPublico = (caminho) => rotas.midia.GET(janela('GET', `/api/public/midia/${caminho}`), { params: Promise.resolve({ caminho: caminho.split('/') }) });
  r = await abrirPublico(logo);
  check('a logo que está no site aparece no aplicativo', r.status === 200 && (await r.text()) === 'logo', r.status);
  check('…sem mandar o login para buscá-la', !fora.pedidos.findLast((p) => p.caminho.startsWith('/api/public/midia/')).cabecalhos.authorization);
  r = await abrirPublico('clinicas/17/logo-2.png');
  check('logo que não existe é 404, e a tela segue', r.status === 404, r.status);
  fora.arquivos.set('clinicas/17/logo-3.png', Buffer.from('logo nova'));
  fora.travado = [];
  const antesDaFoto = Date.now();
  r = await abrirPublico('clinicas/17/logo-3.png');
  check('internet travada: a tela não espera pela foto', r.status === 404 && Date.now() - antesDaFoto < 4_000, `${r.status} em ${Date.now() - antesDaFoto} ms`);
  for (const soltar of fora.travado) soltar();
  fora.travado = false;
  r = await abrirPublico('clinicas/17/logo-3.png');
  check('…e ela aparece quando a internet volta', r.status === 200 && (await r.text()) === 'logo nova', r.status);

  // Excluir o documento: o arquivo só sai do site depois que a nuvem aceita a exclusão dele.
  const documento = banco.aplicarRemoto('paciente_documentos', { id: '00000000-0000-4000-8000-0000000000d1', paciente_id: criado.id, nome: 'raio-x', storage_path: raioX, updated_at: '2026-12-01T00:00:00Z' });
  await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'paciente_documentos', op: 'delete', id: documento.id }));
  r = await rotas.armazenamento.POST(janela('POST', '/api/armazenamento', { acao: 'apagar', caminhos: [raioX] }));
  await arquivos.rodar();
  check('documento excluído: o arquivo sai deste computador e espera a nuvem', r.status === 200 && !fs.existsSync(noDisco(raioX)) && fora.arquivos.has(raioX), r.status);
  banco.descartarPendencias('paciente_documentos', documento.id);
  arquivos.enfileirar({ caminho: raioX, op: 'apagar' });
  await arquivos.rodar();
  check('…e sai do site quando ela aceita', !fora.arquivos.has(raioX));

  // O que parou e a pessoa manda tentar de novo.
  const parado = `pacientes/${criado.id}/documentos/4_parado.jpg`;
  await anexar(parado);
  await arquivos.rodar();
  banco.bruto.prepare('INSERT INTO arquivos_fila (caminho, op, tipo, usuario_id, clinica_id, criado_em, parado, frase) VALUES (?, ?, ?, ?, ?, ?, 1, ?)').run(raioX, 'apagar', null, USUARIO, '17', new Date().toISOString(), 'motivo do site');
  pendentes = await naFila();
  check('arquivo parado aparece com o motivo', pendentes.length === 1 && pendentes[0].parado && pendentes[0].frase === 'motivo do site', JSON.stringify(pendentes));
  r = await rotas.arquivos.POST(janela('POST', '/api/local/arquivos', { acao: 'tentar', caminho: raioX }));
  await arquivos.rodar();
  check('"tentar de novo" recomeça o envio', r.status === 200 && (await naFila()).length === 0, r.status);
  fora.semInternet = true;
  const espera = `pacientes/${criado.id}/documentos/5_espera.jpg`;
  await anexar(espera);
  r = await rotas.arquivos.POST(janela('POST', '/api/local/arquivos', { acao: 'desistir', caminho: espera }));
  check('do envio não se desiste por aqui: a ficha mostraria um documento que não abre', r.status === 409 && /ficha/.test((await r.json()).erro) && (await naFila()).length === 1, r.status);
  fora.semInternet = false;
  await arquivos.rodar();
  r = await rotas.arquivos.POST(janela('POST', '/api/local/arquivos', { acao: 'outra' }));
  check('ação que não existe é 400', r.status === 400, r.status);

  // --- o que só o site faz -------------------------------------------------
  check('link de anamnese é repassado ao site; banco local e arquivos, não', soNoSite('/api/anamnese/gerar-link') && !soNoSite('/api/local/db') && !soNoSite('/api/armazenamento') && !soNoSite('/api/armazenamento/arquivo'));
  r = await repassarAoSite(janela('POST', '/api/anamnese/gerar-link', { paciente_id: criado.id }, { authorization: `Bearer ${token}`, cookie: 'ortus_auth=1; outro=x' }));
  const repassado = fora.pedidos.at(-1);
  check('repasse: o site recebe o corpo e o login, e a tela recebe a resposta dele', r.status === 200 && (await r.json()).url.endsWith('/abc') && repassado.cabecalhos.authorization === `Bearer ${token}` && JSON.parse(repassado.corpo).paciente_id === criado.id, r.status);
  check('repasse: o segredo da janela e os cookies não saem do computador', !['x-ortus-janela', 'cookie', 'origin'].some((nome) => nome in repassado.cabecalhos), JSON.stringify(repassado.cabecalhos));
  fora.semInternet = true;
  r = await repassarAoSite(janela('POST', '/api/anamnese/gerar-link', {}));
  const semRede = await r.json();
  check('repasse sem internet: frase que diz o que falta', r.status === 503 && /internet/.test(semRede.erro) && semRede.erro === semRede.error && semRede.code === 'rede', JSON.stringify(semRede));
  fora.semInternet = false;

  // --- quem renova o login -------------------------------------------------
  const antesDeRenovar = login.ler();
  login.gravar({ ...antesDeRenovar, expires_at: Math.floor(Date.now() / 1000) + 30 });
  r = await rotas.renovar.POST(janela('POST', '/api/local/sessao/renovar', {}));
  const renovada = await r.json();
  check('a janela recebe o login renovado, igual ao que a API daria', r.status === 200 && renovada.access_token === login.ler().access_token && renovada.access_token !== antesDeRenovar.access_token && renovada.expires_in > 3000 && renovada.user.id === USUARIO, r.status);
  check('…e o verificador da senha continua guardado', Boolean(login.ler().verificador?.hash));
  r = await rotas.sessao.POST(janela('POST', '/api/local/sessao', { dados: { access_token: antesDeRenovar.access_token, refresh_token: antesDeRenovar.refresh_token, user: antesDeRenovar.user } }));
  check('token antigo da tela não passa por cima do renovado', r.status === 200 && login.ler().refresh_token === renovada.refresh_token);
  fora.semInternet = true;
  login.gravar({ ...login.ler(), expires_at: Math.floor(Date.now() / 1000) - 60 });
  r = await rotas.renovar.POST(janela('POST', '/api/local/sessao/renovar', {}));
  check('sem internet e com o login vencido, a janela continua aberta', r.status === 200 && (await r.json()).expires_in >= 600, r.status);
  fora.semInternet = false;
  fora.recusarLogin = true;
  r = await rotas.renovar.POST(janela('POST', '/api/local/sessao/renovar', {}));
  check('senha trocada: a janela recebe a recusa e sai', r.status === 400 && (await r.json()).code === 'refresh_token_not_found', r.status);
  r = await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'pacientes', op: 'select' }));
  check('…e o banco do computador para de responder, dizendo por quê', r.status === 401 && /Entre de novo/.test((await r.json()).erro), r.status);
  r = await rotas.entrar.POST(janela('POST', '/api/local/entrar', { email: EMAIL, senha: SENHA }));
  check('…nem a senha antiga, sem internet, entra', r.status === 401, r.status);
  r = await rotas.restaurar.GET(janela('GET', '/api/local/sessao/restaurar'));
  check('…nem reabre sozinho', r.status === 401, r.status);
  fora.recusarLogin = false;
  const novoToken = jwtDeMentira(USUARIO, 7200);
  await rotas.sessao.POST(janela('POST', '/api/local/sessao', { dados: { access_token: novoToken, refresh_token: 'renovacao-de-teste', user: { id: USUARIO, email: EMAIL } }, senha: SENHA }));
  r = await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'pacientes', op: 'select' }));
  check('entrou de novo: tudo volta, com os dados no lugar', r.status === 200 && (await r.json()).dados.length === 1 && !login.ler().precisa_entrar, r.status);

  // Outra pessoa acabou de entrar e a nuvem ainda não disse o que ela pode ver.
  acessoPronto = false;
  const semAcesso = [
    await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'pacientes', op: 'select' })),
    await rotas.conflitos.GET(janela('GET', '/api/local/conflitos')),
    await rotas.arquivo.GET(janela('GET', urlDo(parado))),
  ];
  check('acesso ainda não conferido: nenhum dado é mostrado, com frase', semAcesso.every((x) => x.status === 503) && /Espere/.test((await semAcesso[0].json()).erro), semAcesso.map((x) => x.status).join());
  r = await rotas.sync.POST(janela('POST', '/api/local/sync'));
  check('…mas sincronizar (que é o que resolve) atende', r.status === 200, r.status);
  acessoPronto = true;

  // --- quem não é a janela não passa --------------------------------------
  const tokenAtual = login.ler().access_token;
  const linhasAntes = banco.contar('pacientes');
  const filaAntes = banco.contarOutbox();
  const intrusos = { 'site externo': siteExterno, 'DNS rebinding': rebinding, 'outro programa': outroPrograma, 'iframe externo na janela': iframeExterno };
  const tentativas = [
    ['GET /status', (quem) => rotas.status.GET(quem('GET', '/api/local/status'))],
    ['GET /sessao', (quem) => rotas.sessao.GET(quem('GET', '/api/local/sessao'))],
    ['GET /sessao/restaurar (tokens)', (quem) => rotas.restaurar.GET(quem('GET', '/api/local/sessao/restaurar'))],
    ['POST /sessao (trocar a sessão)', (quem) => rotas.sessao.POST(quem('POST', '/api/local/sessao', { dados: { access_token: 'do-atacante', user: { id: 'x' } } }))],
    ['DELETE /sessao (deslogar)', (quem) => rotas.sessao.DELETE(quem('DELETE', '/api/local/sessao'))],
    ['POST /entrar', (quem) => rotas.entrar.POST(quem('POST', '/api/local/entrar', { email: EMAIL, senha: SENHA }))],
    ['POST /db (gravar)', (quem) => rotas.db.POST(quem('POST', '/api/local/db', pacienteNovo))],
    ['POST /db (apagar tudo)', (quem) => rotas.db.POST(quem('POST', '/api/local/db', { tabela: 'pacientes', op: 'delete', filtros: [] }))],
    ['GET /db', (quem) => rotas.db.GET(quem('GET', '/api/local/db'))],
    ['GET /sync', (quem) => rotas.sync.GET(quem('GET', '/api/local/sync'))],
    ['POST /sync', (quem) => rotas.sync.POST(quem('POST', '/api/local/sync'))],
    ['GET /conflitos', (quem) => rotas.conflitos.GET(quem('GET', '/api/local/conflitos'))],
    ['POST /conflitos', (quem) => rotas.conflitos.POST(quem('POST', '/api/local/conflitos', { id: 1, escolha: 'remoto' }))],
    ['GET /bootstrap', (quem) => rotas.bootstrap.GET(quem('GET', '/api/local/bootstrap'))],
    ['POST /bootstrap', (quem) => rotas.bootstrap.POST(quem('POST', '/api/local/bootstrap'))],
    ['POST /sessao/renovar (tokens)', (quem) => rotas.renovar.POST(quem('POST', '/api/local/sessao/renovar', {}))],
    ['GET /arquivos', (quem) => rotas.arquivos.GET(quem('GET', '/api/local/arquivos'))],
    ['POST /arquivos', (quem) => rotas.arquivos.POST(quem('POST', '/api/local/arquivos', { acao: 'desistir', caminho: raioX }))],
    ['GET /armazenamento', (quem) => rotas.armazenamento.GET(quem('GET', '/api/armazenamento'))],
    ['POST /armazenamento (apagar)', (quem) => rotas.armazenamento.POST(quem('POST', '/api/armazenamento', { acao: 'apagar', caminhos: [parado] }))],
    ['GET /armazenamento/arquivo', (quem) => rotas.arquivo.GET(quem('GET', urlDo(parado)))],
    ['PUT /armazenamento/arquivo', (quem) => rotas.arquivo.PUT(quem('PUT', urlDo(raioX), {}))],
  ];
  for (const [quemNome, quem] of Object.entries(intrusos)) {
    const passou = [];
    for (const [nome, tentar] of tentativas) {
      const resposta = await tentar(quem);
      if (resposta.status !== 403) passou.push(`${nome}=${resposta.status}`);
    }
    check(`${quemNome}: 403 nas ${tentativas.length} rotas locais`, passou.length === 0, passou.join(', '));
  }
  check('nenhuma tentativa de fora alterou o banco', banco.contar('pacientes') === linhasAntes && banco.contarOutbox() === filaAntes, `${banco.contar('pacientes')} linhas`);
  check('nenhuma tentativa de fora trocou ou apagou a sessão', login.ler()?.access_token === tokenAtual);
  check('nenhuma tentativa de fora mexeu nos arquivos', fs.existsSync(noDisco(parado)) && !fs.existsSync(noDisco(raioX)));

  // Segredo errado, quase certo e de tamanho diferente.
  for (const [nome, valor] of [['errado', 'c3'.repeat(32)], ['com um caractere a menos', SEGREDO_JANELA.slice(0, -1)], ['vazio', '']]) {
    r = await rotas.db.POST(janela('POST', '/api/local/db', pacienteNovo, { 'x-ortus-janela': valor }));
    check(`segredo ${nome} é recusado`, r.status === 403, r.status);
  }

  // Sem o segredo configurado no servidor, nada passa (falha fechada).
  delete process.env.ORTUS_JANELA_SEGREDO;
  r = await rotas.status.GET(janela('GET', '/api/local/status'));
  check('servidor sem segredo configurado recusa todo mundo', r.status === 403, r.status);
  process.env.ORTUS_JANELA_SEGREDO = SEGREDO_JANELA;

  // --- corpo que não é JSON -----------------------------------------------
  // A janela manda sempre application/json. Formulário e text/plain são o que
  // outra página consegue mandar sem preflight: param antes de o corpo ser lido.
  const comCorpo = [
    ['POST /db', (extra) => rotas.db.POST(janela('POST', '/api/local/db', pacienteNovo, extra))],
    ['POST /sessao', (extra) => rotas.sessao.POST(janela('POST', '/api/local/sessao', { dados: { access_token: 'trocada', user: { id: USUARIO } } }, extra))],
    ['POST /entrar', (extra) => rotas.entrar.POST(janela('POST', '/api/local/entrar', { email: EMAIL, senha: SENHA }, extra))],
    ['POST /conflitos', (extra) => rotas.conflitos.POST(janela('POST', '/api/local/conflitos', { id: 1, escolha: 'remoto' }, extra))],
    ['POST /arquivos', (extra) => rotas.arquivos.POST(janela('POST', '/api/local/arquivos', { acao: 'desistir', caminho: raioX }, extra))],
    ['POST /sessao/renovar', (extra) => rotas.renovar.POST(janela('POST', '/api/local/sessao/renovar', {}, extra))],
  ];
  for (const tipo of ['text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', '']) {
    const passou = [];
    for (const [nome, tentar] of comCorpo) {
      const resposta = await tentar({ 'content-type': tipo });
      if (resposta.status !== 415) passou.push(`${nome}=${resposta.status}`);
    }
    check(`janela com Content-Type ${tipo ? `"${tipo}"` : 'ausente'}: 415 nas ${comCorpo.length} rotas que leem corpo`, passou.length === 0, passou.join(', '));
  }
  check('corpo que não é JSON não alterou o banco nem a sessão', banco.contar('pacientes') === linhasAntes && login.ler()?.access_token === tokenAtual);
  r = await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'pacientes', op: 'count' }, { 'content-type': 'application/json; charset=utf-8' }));
  check('application/json com charset passa', r.status === 200 && (await r.json()).total === linhasAntes, r.status);

  // --- erro interno não vai cru para a tela --------------------------------
  const consoleErro = console.error;
  const registrados = [];
  console.error = (...args) => registrados.push(args.join(' '));
  try {
    r = await rotas.db.POST(janela('POST', '/api/local/db', { tabela: 'pacientes', op: 'select', filtros: [{ col: 'coluna_que_nao_existe', op: 'eq', valor: 1 }] }));
  } finally {
    console.error = consoleErro;
  }
  const erroInterno = await r.json();
  check('erro do banco local volta como frase fixa', r.status === 500 && !/coluna_que_nao_existe|inválida/i.test(JSON.stringify(erroInterno)), JSON.stringify(erroInterno));
  check('o detalhe do erro fica no log do programa', registrados.some((linha) => linha.includes('api/local/db') && linha.includes('coluna_que_nao_existe')), registrados.join(' | ').slice(0, 200));

  // --- pela rede, de verdade ----------------------------------------------
  const servidorRotas = await servirRotas({
    '/api/local/status': rotas.status,
    '/api/local/db': rotas.db,
    '/api/local/sessao': rotas.sessao,
    '/api/local/sessao/restaurar': rotas.restaurar,
    '/api/local/entrar': rotas.entrar,
  });
  const portaRotas = servidorRotas.address().port;
  process.env.ORTUS_LOCAL_PORTA = String(portaRotas);
  try {
    const origemReal = `http://127.0.0.1:${portaRotas}`;
    const daJanela = { 'x-ortus-janela': SEGREDO_JANELA, 'sec-fetch-site': 'same-origin' };
    const contar = JSON.stringify({ tabela: 'pacientes', op: 'count' });
    const comoJanela = (extra = {}) => ({ ...daJanela, origin: origemReal, 'content-type': 'application/json', ...extra });

    let h = await pedirHttp(portaRotas, { metodo: 'POST', caminho: '/api/local/db', cabecalhos: comoJanela(), corpo: contar });
    check('HTTP: a janela (Host da porta certa + segredo) é atendida', h.status === 200 && JSON.parse(h.texto).total === linhasAntes, `${h.status} ${h.texto.slice(0, 80)}`);
    h = await pedirHttp(portaRotas, { caminho: '/api/local/sessao/restaurar', cabecalhos: daJanela });
    check('HTTP: a janela recebe a sessão para reabrir', h.status === 200 && JSON.parse(h.texto).refresh_token === 'renovacao-de-teste', h.status);

    h = await pedirHttp(portaRotas, { caminho: '/api/local/sessao/restaurar' });
    check('HTTP: sem o cabeçalho, 403 e nada de refresh_token', h.status === 403 && !h.texto.includes('renovacao-de-teste') && !h.texto.includes('refresh_token'), `${h.status} ${h.texto.slice(0, 80)}`);
    h = await pedirHttp(portaRotas, { metodo: 'POST', caminho: '/api/local/db', cabecalhos: { 'content-type': 'application/json' }, corpo: JSON.stringify(pacienteNovo) });
    check('HTTP: sem o cabeçalho não grava (403)', h.status === 403, h.status);
    h = await pedirHttp(portaRotas, { caminho: '/api/local/sessao/restaurar', cabecalhos: { ...daJanela, host: `atacante.example:${portaRotas}` } });
    check('HTTP: Host trocado (DNS rebinding), mesmo com o segredo: 403', h.status === 403 && !h.texto.includes('renovacao-de-teste'), h.status);
    h = await pedirHttp(portaRotas, { caminho: '/api/local/sessao/restaurar', cabecalhos: { ...daJanela, host: `127.0.0.1:${portaRotas + 1}` } });
    check('HTTP: Host com outra porta: 403', h.status === 403, h.status);
    h = await pedirHttp(portaRotas, { metodo: 'POST', caminho: '/api/local/db', cabecalhos: comoJanela({ origin: 'https://site-qualquer.example', 'sec-fetch-site': 'cross-site' }), corpo: contar });
    check('HTTP: Origin de outro site, mesmo com o segredo: 403', h.status === 403, h.status);
    h = await pedirHttp(portaRotas, { metodo: 'POST', caminho: '/api/local/db', cabecalhos: comoJanela({ origin: 'https://site-qualquer.example', 'sec-fetch-site': '' }), corpo: contar });
    check('HTTP: Origin de outro site sem Sec-Fetch-Site: 403', h.status === 403, h.status);
    h = await pedirHttp(portaRotas, { metodo: 'POST', caminho: '/api/local/db', cabecalhos: comoJanela({ 'content-type': 'text/plain;charset=UTF-8' }), corpo: JSON.stringify(pacienteNovo) });
    check('HTTP: text/plain, mesmo da janela: 415', h.status === 415, h.status);
    h = await pedirHttp(portaRotas, { metodo: 'POST', caminho: '/api/local/entrar', cabecalhos: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-qualquer.example' }, corpo: JSON.stringify({ email: EMAIL, senha: SENHA }) });
    check('HTTP: login offline pedido por outro site (text/plain): 403 sem token', h.status === 403 && !h.texto.includes('access_token'), h.status);
    check('HTTP: nenhuma chamada de fora alterou o banco', banco.contar('pacientes') === linhasAntes, banco.contar('pacientes'));
  } finally {
    process.env.ORTUS_LOCAL_PORTA = String(PORTA_NEXT);
    await new Promise((resolve) => servidorRotas.close(() => resolve()));
  }

  // API de dados do processo principal: só os processos locais, com o segredo dela.
  const comSegredo = { 'x-ortus-db-secret': SEGREDO_DADOS };
  let d = await pedirHttp(portaDados, { caminho: '/estatisticas', cabecalhos: comSegredo });
  check('API de dados: Next local com o segredo é atendido', d.status === 200, d.status);
  d = await pedirHttp(portaDados, { caminho: '/estatisticas' });
  check('API de dados: sem o segredo, 401', d.status === 401, d.status);
  d = await pedirHttp(portaDados, { caminho: '/estatisticas', cabecalhos: { ...comSegredo, host: `atacante.example:${portaDados}` } });
  check('API de dados: Host trocado (DNS rebinding), 403', d.status === 403, d.status);
  d = await pedirHttp(portaDados, { caminho: '/estatisticas', cabecalhos: { ...comSegredo, origin: 'https://site-qualquer.example' } });
  check('API de dados: qualquer Origin (navegador), 403', d.status === 403, d.status);
  // As reservas do WhatsApp: quem chama é o serviço, e a resposta volta como veio.
  const reservar = (caminho, corpo) => pedirHttp(portaDados, { metodo: 'POST', caminho, cabecalhos: { ...comSegredo, 'content-type': 'application/json' }, corpo: JSON.stringify(corpo) });
  d = await reservar('/whatsapp/reservar', { clinica_id: 17, chave: 'lembrete:1', dados: { nome: 'Ana' } });
  check('API de dados: reserva de mensagem', d.status === 200 && JSON.parse(d.texto).id === -5 && JSON.stringify(reservasPedidas.at(-1)) === JSON.stringify([17, 'lembrete:1', { nome: 'Ana' }]), d.texto);
  d = await reservar('/whatsapp/reservar-agendada', { clinica_id: 17, id: 'x1' });
  check('API de dados: reserva de mensagem agendada', d.status === 200 && JSON.parse(d.texto).motivo === 'sem_nuvem' && JSON.stringify(reservasPedidas.at(-1)) === JSON.stringify([17, 'x1']), d.texto);
  d = await pedirHttp(portaDados, { caminho: '/whatsapp/outro?clinica=17', cabecalhos: comSegredo });
  check('API de dados: outro computador também manda', d.status === 200 && JSON.parse(d.texto).outro === true, d.texto);

  // --- logout e site ------------------------------------------------------
  r = await rotas.sessao.DELETE(janela('DELETE', '/api/local/sessao'));
  check('janela: logout apaga a sessão local', r.status === 200 && login.ler() === null, r.status);

  delete process.env.ORTUS_DESKTOP;
  r = await rotas.status.GET(siteExterno('GET', '/api/local/status'));
  check('no site (fora do aplicativo) /status responde desktop: false', r.status === 200 && (await r.json()).desktop === false, r.status);
  r = await rotas.db.POST(janela('POST', '/api/local/db', pacienteNovo));
  check('no site as rotas locais continuam 404', r.status === 404, r.status);
  const deArquivo = await Promise.all([rotas.armazenamento.GET(janela('GET', '/api/armazenamento')), rotas.arquivo.GET(janela('GET', urlDo(parado))), abrirPublico(logo)]);
  check('…e as de arquivo também: lá quem atende é a API', deArquivo.every((x) => x.status === 404), deArquivo.map((x) => x.status).join());
  process.env.ORTUS_DESKTOP = '1';
} catch (err) {
  falhaGeral = err;
} finally {
  await api.fechar();
  servidorDeFora.closeAllConnections();
  servidorDeFora.close();
  try {
    banco.fechar();
    fs.rmSync(pasta, { recursive: true, force: true });
  } catch {
    /* pasta temporária: o sistema limpa */
  }
}

console.log('\n=== ROTAS LOCAIS (código de verdade, sem o servidor HTTP do Next) ===');
let falhas = 0;
for (const r of resultados) {
  if (!r.ok) falhas += 1;
  console.log(`${r.ok ? 'OK  ' : 'FALHA'} ${r.nome}${r.detalhe && !r.ok ? `  → ${r.detalhe}` : ''}`);
}
if (falhaGeral) console.log(`FALHA o teste parou no meio: ${falhaGeral instanceof Error ? falhaGeral.stack : falhaGeral}`);
console.log(`\n${resultados.length - falhas}/${resultados.length} verificações OK`);
process.exit(falhas || falhaGeral ? 1 : 0);
