#!/usr/bin/env node
/**
 * Teste da montagem do programa principal (desktop/main.cjs) sem o Electron.
 *
 * O `main.cjs` de verdade sobe com um Electron de mentira (janela, diálogos e
 * ciclo de vida que só anotam o que foi pedido) e com o servidor Next e o
 * WhatsApp trocados por peças vazias. O resto é o código de verdade: login,
 * SQLite, arquivos, API de dados e sincronização, contra uma nuvem de mentira
 * em 127.0.0.1.
 *
 * Prova a ligação entre as peças, que nenhum outro teste vê: a ordem de
 * subida, quem avisa quem (senha trocada, conta desligada, acesso retirado),
 * o que se recupera de uma versão anterior ou de uma queda, e o fechamento.
 * A janela de verdade continua no roteiro de desktop/README.md.
 *
 * Uso: node scripts/desktop-programa-teste.mjs   (roda junto do npm run desktop:teste)
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const resultados = [];
const check = (nome, ok, detalhe = '') => resultados.push({ nome, ok: Boolean(ok), detalhe: String(detalhe ?? '') });
const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Espera a condição valer (ou desiste em `prazo` ms). */
async function ate(condicao, prazo = 8_000) {
  for (const fim = Date.now() + prazo; Date.now() < fim; await esperar(40)) if (await condicao()) return true;
  return false;
}
const mostrar = console.log;
const registro = [];
console.log = (...args) => registro.push(args.join(' '));
console.error = (...args) => registro.push(args.join(' '));

const ANA = '00000000-0000-4000-8000-0000000000aa';
const BIA = '00000000-0000-4000-8000-0000000000bb';
const PACIENTE = '11111111-1111-4111-8111-111111111111';
const NOVO = '22222222-2222-4222-8222-222222222222';
const b64 = (objeto) => Buffer.from(JSON.stringify(objeto)).toString('base64url');
const sessaoDe = (pessoa) => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: `${b64({ alg: 'HS256' })}.${b64({ sub: pessoa, exp })}.x`, refresh_token: `renova-${pessoa}`, expires_at: exp, user: { id: pessoa, email: 'a@b.test' } };
};
/** O que a tela de entrada manda depois da senha certa. */
const entrada = (pessoa) => ({ dados: { ...sessaoDe(pessoa), entrou: true } });

// --------------------------------------------------------- nuvem e site
const nuvem = {
  acesso: { [ANA]: { ativo: true, clinicas: { 17: ['*'] } }, [BIA]: { ativo: true, clinicas: { 18: ['*'] } } },
  recusarLogin: false,
  semGravar: false,
  linhas: { clinicas: [{ id: 17, nome: 'Centro' }], pacientes: [{ id: PACIENTE, nome: 'Marina', clinica_id: 17 }] },
  gravadas: [],
  arquivos: [],
};
const carimbo = '2026-12-01T00:00:00+00:00';
const servidor = http.createServer((req, res) => {
  const partes = [];
  req.on('data', (parte) => partes.push(parte));
  req.on('end', () => {
    const json = (status, dados) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(dados));
    };
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const corpo = () => JSON.parse(Buffer.concat(partes).toString() || 'null');
    if (pathname === '/assets/aplicativo.json') return json(200, { versao: '99.0.0', minima: '0.1.0', baixar: 'https://exemplo.com/a.exe', novidades: ['Uma novidade'] });
    if (pathname === '/api/login/renovar') return nuvem.recusarLogin ? json(400, { code: 'refresh_token_not_found', message: 'Seu acesso terminou. Entre de novo.' }) : json(200, { ...sessaoDe(ANA), expires_in: 3600 });
    if (pathname === '/api/armazenamento') {
      if (!corpo().acao) nuvem.arquivos.push(corpo().caminho);
      return json(200, corpo().acao ? {} : { modo: 'r2', url: `http://127.0.0.1:${servidor.address().port}/r2` });
    }
    if (pathname === '/r2') return json(200, {});
    const quem = JSON.parse(Buffer.from(String(req.headers.authorization).split('.')[1], 'base64url')).sub;
    if (pathname === '/api/aplicativo/acesso') return json(200, nuvem.acesso[quem]);
    if (pathname !== '/api/dados') return json(404, { message: 'Endereço não encontrado.' });
    const { tabela, op, filtros = [], dados } = corpo();
    if (nuvem.semGravar && op !== 'select') return json(503, { message: 'fora' });
    if (op === 'insert') {
      const linha = { ...dados, updated_at: new Date().toISOString() };
      nuvem.gravadas.push({ tabela, ...linha });
      return json(200, { dados: [linha] });
    }
    const visiveis = (nuvem.linhas[tabela] || []).filter((linha) => String(linha.clinica_id ?? linha.id) in nuvem.acesso[quem].clinicas).map((linha) => ({ ...linha, updated_at: carimbo }));
    // Leitura que continua de onde a anterior parou: não há nada novo.
    return json(200, { dados: filtros.some((f) => f.op === 'or') ? [] : visiveis });
  });
});
await new Promise((resolve) => servidor.listen(0, '127.0.0.1', resolve));
const ENDERECO = `http://127.0.0.1:${servidor.address().port}`;

// ---------------------------------------------------- Electron de mentira
const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-programa-'));
const recursos = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-recursos-'));
fs.writeFileSync(path.join(recursos, 'config.json'), JSON.stringify({ siteUrl: ENDERECO }));

const anotado = { dialogos: [], daJanela: [], enderecos: [], whatsapp: [], saiu: null };
function montarElectron() {
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, setPath() {}, setName() {}, getPath: () => dados, requestSingleInstanceLock: () => true, relaunch() {},
    getAppMetrics: () => [{ pid: process.pid }], whenReady: () => Promise.resolve(),
    quit() {
      app.emit('before-quit', { preventDefault() {} });
    },
    exit(codigo) { anotado.saiu = codigo; },
  });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      this.fechada = false;
      this.webContents = Object.assign(new EventEmitter(), {
        session: { webRequest: { onBeforeSendHeaders() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {} },
        executeJavaScript: async (codigo) => { anotado.daJanela.push(codigo); return 200; },
      });
    }
    async loadURL(url) { anotado.enderecos.push(url); }
    isDestroyed() { return this.fechada; }
    show() {} reload() {} focus() {}
    close() {
      this.fechada = true;
      this.emit('closed');
      app.emit('window-all-closed');
    }
  }
  const dialog = {
    showErrorBox: (titulo, texto) => anotado.dialogos.push(texto),
    showMessageBoxSync: (...args) => { anotado.dialogos.push(args.at(-1).message); return 0; },
    showMessageBox: async (_janela, { message }) => { anotado.dialogos.push(message); return { response: 0 }; },
  };
  return { app, BrowserWindow, dialog, shell: { openExternal() {}, openPath() {} }, Menu: { setApplicationMenu() {}, buildFromTemplate: (modelo) => modelo } };
}
const pecas = {
  './lib/nextServer.cjs': { criarServidorNext: () => ({ iniciar: async () => {}, parar: async () => {} }) },
  './lib/whatsapp.cjs': { criarServicoWhatsapp: () => ({ iniciar: async () => true, parar() {}, desconectar: async (clinica) => { anotado.whatsapp.push(clinica); } }) },
  './lib/ytMusicJanela.cjs': { criarJanelaYtMusic: () => ({ destruir() {}, ehConteudo: () => false }) },
};
const carregar = Module._load;
Object.defineProperty(process, 'resourcesPath', { value: recursos });
// No programa instalado vale o endereço que veio no instalador, e não o do ambiente do Windows.
process.env.NEXT_PUBLIC_APP_URL = 'https://outro-endereco.example';

/** Abre o programa como na máquina da clínica: cada abertura carrega os módulos de novo. */
async function abrir() {
  Object.assign(anotado, { dialogos: [], daJanela: [], enderecos: [], whatsapp: [], saiu: null });
  for (const nome of Object.keys(require.cache)) if (nome.startsWith(path.join(raiz, 'desktop'))) delete require.cache[nome];
  const electron = montarElectron();
  Module._load = function carregarDeMentira(pedido, ...resto) {
    if (pedido === 'electron') return electron;
    return pecas[pedido] ?? carregar.call(this, pedido, ...resto);
  };
  const antes = registro.length;
  require(path.join(raiz, 'desktop', 'main.cjs'));
  Module._load = carregar;
  const pronto = await ate(() => registro.slice(antes).some((l) => l.includes('tudo pronto')) || anotado.dialogos.length > 0);
  const porta = /db=(\d+)/.exec(registro.slice(antes).find((l) => l.includes('tudo pronto')) || '')?.[1];
  const { db: segredo } = JSON.parse(fs.readFileSync(path.join(dados, 'segredos.json'), 'utf8'));
  const pedir = async (caminho, corpo) => {
    const r = await fetch(`http://127.0.0.1:${porta}${caminho}`, { method: corpo ? 'POST' : 'GET', headers: { 'x-ortus-db-secret': segredo, 'content-type': 'application/json' }, body: corpo && JSON.stringify(corpo) });
    return r.json();
  };
  return {
    electron, pronto, pedir,
    contar: async (tabela) => (await pedir('/contar', { tabela })).total,
    fechar: async () => {
      electron.app.quit();
      return ate(() => anotado.saiu !== null);
    },
  };
}

let falhaGeral = null;
try {
  // --- primeira abertura, com uma foto da versão anterior só no disco -----
  const antiga = path.join(dados, 'arquivos', 'pacientes', PACIENTE, 'documentos', '1_antigo.pdf');
  fs.mkdirSync(path.dirname(antiga), { recursive: true });
  fs.writeFileSync(antiga, 'só no disco');
  let pc = await abrir();
  check('o programa sobe inteiro e abre na tela de entrada', pc.pronto && anotado.enderecos[0]?.endsWith('/login') && !anotado.dialogos.length, anotado.dialogos.join() || registro.slice(-3).join(' | '));
  await pc.pedir('/sessao', entrada(ANA));
  await pc.pedir('/sync/agora', {});
  check('entrou: a clínica desce', await pc.contar('pacientes') === 1);
  let estado = await pc.pedir('/sync/estado');
  check('o estado junta sincronização, arquivos, versão e aviso de versão nova', estado.estado === 'sincronizado' && estado.arquivos && estado.versao && await ate(async () => (await pc.pedir('/sync/estado')).atualizacao?.versao === '99.0.0'), JSON.stringify(estado));
  check('o que a versão anterior deixou só no disco sobe', await ate(() => nuvem.arquivos.some((c) => c.endsWith('1_antigo.pdf'))), nuvem.arquivos.join());

  await pc.pedir('/gravar', { tabela: 'pacientes', op: 'insert', dados: { id: NOVO, nome: 'De última hora', clinica_id: 17 } });
  check('fecha direito, e o que foi feito nos últimos segundos sobe antes', await pc.fechar() && nuvem.gravadas.some((l) => l.nome === 'De última hora'), JSON.stringify(nuvem.gravadas));
  check('…sem deixar marca de queda', !fs.existsSync(path.join(dados, 'filhos.json')));
  nuvem.linhas.pacientes.push({ id: NOVO, nome: 'De última hora', clinica_id: 17 });

  // --- segunda abertura: já logada, e a senha é trocada em outro lugar ----
  pc = await abrir();
  check('aberto de novo, vai direto para o painel', anotado.enderecos[0]?.endsWith('/dashboard'), anotado.enderecos[0]);
  await pc.pedir('/sync/agora', {});
  const guardada = JSON.parse(fs.readFileSync(path.join(dados, 'sessao.json'), 'utf8'));
  await pc.pedir('/sessao', { dados: { ...guardada, expires_at: Math.floor(Date.now() / 1000) + 7200 } });
  nuvem.recusarLogin = true;
  // A validade guardada está longe: quem descobre a troca é a próxima renovação.
  const { dados: atual } = await pc.pedir('/sessao');
  check('a sessão diz que o acesso já foi conferido', atual.acesso_pronto === true);
  await pc.fechar();
  fs.writeFileSync(path.join(dados, 'sessao.json'), JSON.stringify({ ...guardada, expires_at: 1 }));
  pc = await abrir();
  await pc.pedir('/sync/agora', {});
  check('senha trocada: avisa a pessoa e a janela, e os dados continuam no computador', anotado.dialogos.includes('Entre de novo no Ortus.') && anotado.daJanela.some((c) => c.includes('ortus:login-renovado')) && await pc.contar('pacientes') === 2, JSON.stringify(anotado.dialogos));
  nuvem.recusarLogin = false;

  // --- outra pessoa entra --------------------------------------------------
  await pc.pedir('/sessao', entrada(BIA));
  check('outra pessoa entra: quando a tela abre, nada da clínica da anterior está no computador', await pc.contar('pacientes') === 0 && await ate(() => !fs.existsSync(antiga)));
  check('…e o WhatsApp da outra clínica continua ligado', !anotado.whatsapp.length);
  await pc.pedir('/sessao', entrada(ANA));
  await pc.pedir('/sync/agora', {});
  check('a primeira volta e tudo desce de novo', await pc.contar('pacientes') === 2, await pc.contar('pacientes'));

  // --- conta desligada pela clínica, com trabalho que não subiu ------------
  nuvem.semGravar = true;
  await pc.pedir('/gravar', { tabela: 'pacientes', op: 'update', id: NOVO, dados: { telefone: '1' } });
  nuvem.acesso[ANA] = { ativo: false, clinicas: {} };
  // A conferência é por minuto; entrar de novo confere na hora.
  await pc.pedir('/sessao', { dados: null });
  await pc.pedir('/sessao', entrada(ANA));
  await pc.pedir('/sync/agora', {});
  check('conta desligada: sai tudo, avisa, e só entra de novo com o acesso devolvido', await ate(async () => await pc.contar('pacientes') === 0) && anotado.dialogos.includes('Seu acesso está desativado.') && (await pc.pedir('/sessao')).dados.precisa_entrar === true, JSON.stringify(anotado.dialogos));

  check('…e o programa diz o que não chegou a subir', anotado.dialogos.includes('Você não entra mais na clínica Centro.'), JSON.stringify(anotado.dialogos));
  nuvem.semGravar = false;

  // --- queda com o banco danificado ---------------------------------------
  nuvem.acesso[ANA] = { ativo: true, clinicas: { 17: ['*'] } };
  await pc.pedir('/sessao', entrada(ANA));
  await pc.fechar();
  fs.writeFileSync(path.join(dados, 'filhos.json'), '[]'); // a última vez terminou no susto
  fs.writeFileSync(path.join(dados, 'ortus.db'), Buffer.alloc(16_384, 9));
  for (const fim of ['-wal', '-shm']) fs.rmSync(path.join(dados, `ortus.db${fim}`), { force: true });
  pc = await abrir();
  await pc.pedir('/sync/agora', {});
  check('banco danificado: a pessoa é avisada, o programa abre e a clínica desce de novo', anotado.dialogos.some((d) => /danificado e foi refeito/.test(d)) && await pc.contar('pacientes') === 2, JSON.stringify(anotado.dialogos));

  await pc.fechar();
  fs.writeFileSync(path.join(recursos, 'config.json'), JSON.stringify({ siteUrl: 'http://ortus.example' }));
  await abrir();
  check('instalador sem o endereço do site, ou com um sem https: diz o que fazer e fecha', anotado.dialogos.some((d) => /não veio com o endereço do Ortus/.test(d)) && await ate(() => anotado.saiu !== null), JSON.stringify(anotado.dialogos));

  check('nenhum erro inesperado no caminho todo', !registro.some((l) => /uncaughtException|unhandledRejection|inicialização falhou/.test(l)), registro.find((l) => /uncaughtException|unhandledRejection|inicialização falhou/.test(l)));
} catch (err) {
  falhaGeral = err;
}

console.log = mostrar;
servidor.closeAllConnections();
servidor.close();
for (const pasta of [dados, recursos]) fs.rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

console.log('\n=== PROGRAMA PRINCIPAL (Electron de mentira) ===');
let falhas = 0;
for (const r of resultados) {
  if (!r.ok) falhas += 1;
  console.log(`${r.ok ? 'OK  ' : 'FALHA'} ${r.nome}${r.detalhe && !r.ok ? `  → ${r.detalhe}` : ''}`);
}
if (falhaGeral) console.log(`FALHA o teste parou no meio: ${falhaGeral instanceof Error ? falhaGeral.stack : falhaGeral}`);
if (falhas || falhaGeral) console.log(`\n--- log do programa ---\n${registro.slice(-60).join('\n')}`);
console.log(`\n${resultados.length - falhas}/${resultados.length} verificações OK`);
process.exit(falhas || falhaGeral ? 1 : 0);
