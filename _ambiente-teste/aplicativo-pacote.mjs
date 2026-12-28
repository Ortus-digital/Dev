// O servidor que vai no instalador do aplicativo de Windows, ligado à API do ambiente: a janela fala com o Next do
// computador, que atende o que é do computador e repassa o resto ao site. É o único teste que passa pelo Next empacotado
// e pelo proxy.ts dele.
//
//   (em ortus/)            NEXT_PUBLIC_APP_URL=https://ortus.example npm run desktop:build
//   (em _ambiente-teste/)  bash reiniciar.sh && node aplicativo-pacote.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API, fim, ok, secao, SENHA, sql } from './util.mjs';

const ORTUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ortus');
const requerer = createRequire(path.join(ORTUS, 'package.json'));
const { criarBanco } = requerer('./desktop/lib/sqlite.cjs');
const { criarNuvem } = requerer('./desktop/lib/nuvem.cjs');
const { criarLogin } = requerer('./desktop/lib/login.cjs');
const { criarSync } = requerer('./desktop/lib/sync.cjs');
const { criarArquivos } = requerer('./desktop/lib/arquivos.cjs');
const { criarApiDados } = requerer('./desktop/lib/dbApi.cjs');
const { criarServidorNext } = requerer('./desktop/lib/nextServer.cjs');
const { portaLivre } = requerer('./desktop/lib/porta.cjs');

const mostrar = console.log;
console.log = (...args) => { if (!/^\d{4}-\d{2}-\d{2}T\S+ \[/.test(String(args[0]))) mostrar(...args); };

// ------------------------------------------------- o programa, sem o Electron
const DISCO = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-pacote-'));
const pastaArquivos = path.join(DISCO, 'arquivos');
const segredo = () => crypto.randomBytes(32).toString('hex');
const [SEGREDO_DA_JANELA, SEGREDO_DOS_DADOS] = [segredo(), segredo()];

const login = criarLogin({ arquivo: path.join(DISCO, 'sessao.json'), renovar: (chave) => nuvem.renovar(chave), desvioMs: () => nuvem.desvio() });
const { sessaoAtual } = login;
const banco = criarBanco(path.join(DISCO, 'ortus.db'), { instalacaoId: 'pacote', usuarioAtual: () => login.ler()?.user?.id ?? null });
const nuvem = criarNuvem({ banco, site: API, sessaoAtual });
const arquivos = criarArquivos({ banco, nuvem, site: API, sessaoAtual, pasta: pastaArquivos });
const sync = criarSync({ banco, nuvem, sessaoAtual });
const apiDados = criarApiDados({
  banco, login, arquivos, segredo: SEGREDO_DOS_DADOS, reservas: {},
  guardarSessao: async (dados) => login.guardar(dados),
  acessoPronto: sync.acessoPronto, estadoSync: sync.estado, sincronizarAgora: sync.sincronizarAgora, bootstrap: sync.bootstrap,
});
const portaDosDados = await apiDados.ouvir(0);
const porta = await portaLivre();
// No instalador, o build fica em resources/app.
fs.symlinkSync(path.join(ORTUS, '.next', 'standalone'), path.join(DISCO, 'app'), 'junction');
const next = criarServidorNext({
  porta, raiz: ORTUS, recursos: DISCO, desenvolvimento: false,
  // As mesmas de desktop/main.cjs.
  env: {
    ORTUS_DESKTOP: '1',
    ORTUS_DB_URL: `http://127.0.0.1:${portaDosDados}`,
    ORTUS_DB_SEGREDO: SEGREDO_DOS_DADOS,
    ORTUS_JANELA_SEGREDO: SEGREDO_DA_JANELA,
    ORTUS_LOCAL_PORTA: String(porta),
    ORTUS_ARQUIVOS_DIR: pastaArquivos,
    ORTUS_SITE_URL: API,
  },
});

// ------------------------------------------------------------------ a janela
let passe = '';
/** `corpo`: objeto vira JSON; `Buffer` vai como está. `extra` troca cabeçalhos, e vazio tira. */
function pedir(metodo, caminho, corpo, extra = {}) {
  const bytes = corpo === undefined || Buffer.isBuffer(corpo) ? corpo : Buffer.from(JSON.stringify(corpo));
  const headers = {
    'x-ortus-janela': SEGREDO_DA_JANELA, 'sec-fetch-site': 'same-origin', origin: metodo === 'GET' ? '' : `http://127.0.0.1:${porta}`,
    authorization: passe && `Bearer ${passe}`, ...(bytes ? { 'content-type': 'application/json', 'content-length': bytes.length } : {}), ...extra,
  };
  return new Promise((resolve, reject) => {
    const pedido = http.request({ host: '127.0.0.1', port: porta, path: caminho, method: metodo, headers: Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== '')) }, (res) => {
      const partes = [];
      res.on('data', (parte) => partes.push(parte));
      res.on('end', () => {
        const recebido = Buffer.concat(partes);
        const tipo = res.headers['content-type'] || '';
        resolve({ status: res.statusCode, tipo, bytes: recebido, dados: /json/.test(tipo) ? JSON.parse(recebido) : null });
      });
    });
    pedido.on('error', reject);
    pedido.end(bytes);
  });
}
const MB = 1024 * 1024;
const email = 'ana.admin@maissorriso.test';

try {
  await next.iniciar();
  secao('Entrar');
  let r = await pedir('GET', '/login');
  ok('a tela de login abre na janela', r.status === 200 && /html/.test(r.tipo), r.status);
  r = await pedir('GET', '/login', undefined, { 'x-ortus-janela': '' });
  ok('fora da janela, 403', r.status === 403, r.status);
  r = await pedir('POST', '/api/login/entrar', { email, senha: 'errada-123' });
  ok('senha errada: a recusa da API chega como veio', r.status === 400 && r.dados?.code === 'invalid_credentials', JSON.stringify(r.dados));
  r = await pedir('POST', '/api/login/entrar', { email, senha: SENHA });
  const sessao = r.dados;
  passe = sessao?.access_token;
  ok('com a senha certa entra, pela API do site', r.status === 200 && Boolean(passe), JSON.stringify(r.dados));
  r = await pedir('POST', '/api/local/sessao', { dados: { ...sessao, entrou: true }, senha: SENHA });
  ok('o programa guarda o login', r.status === 200 && login.ler()?.user?.id === sessao.user.id, JSON.stringify(r.dados));

  secao('Dados');
  const { estado } = await sync.sincronizarAgora();
  r = await pedir('POST', '/api/local/db', { tabela: 'pacientes', op: 'select' });
  const [deLa] = r.dados?.dados ?? [];
  ok('a cópia desce, e a tela lê do computador', estado === 'sincronizado' && Boolean(deLa), JSON.stringify([estado, r.dados]));
  r = await pedir('POST', '/api/local/db', { tabela: 'pacientes', op: 'insert', dados: { nome: 'Pelo pacote', clinica_id: deLa.clinica_id } });
  const novo = r.dados?.dados;
  await sync.sincronizarAgora();
  ok('o que a tela grava sobe', (await sql('SELECT 1 FROM pacientes WHERE id = $1', [novo?.id])).length === 1, JSON.stringify(r.dados));

  secao('Repasse ao site');
  r = await pedir('GET', '/api/aplicativo/acesso');
  ok('rota da API, com o login da pessoa', r.status === 200 && r.dados.ativo === true, JSON.stringify(r.dados));
  r = await pedir('GET', '/api/nao-existe');
  ok('a que não existe volta como a API respondeu', r.status === 404 && Boolean(r.dados?.message), r.status);
  r = await pedir('POST', '/api/dados', { tabela: 'pacientes', op: 'select', campos: 'id', limite: 1, enchimento: 'x'.repeat(5.5 * MB) });
  ok('5,5 MB passam pelo Next e pela API', r.status === 200 && r.dados.dados.length === 1, r.status);
  r = await pedir('POST', '/api/dados', { enchimento: 'x'.repeat(6.5 * MB) });
  ok('acima de 6 MB, nem sai do computador', r.status === 413, r.status);

  secao('Arquivos');
  const endereco = `/api/armazenamento/arquivo?caminho=${encodeURIComponent(`pacientes/${novo.id}/documentos/1_laudo.pdf`)}`;
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(2 * MB)]);
  await pedir('PUT', endereco, pdf, { 'content-type': 'application/pdf' });
  r = await pedir('GET', endereco);
  ok('o documento fica no computador e abre dele', r.status === 200 && r.bytes.equals(pdf), r.status);
  await arquivos.rodar();
  r = await pedir('GET', `/api/armazenamento?clinicaId=${deLa.clinica_id}`);
  ok('…vai para o site, e o uso que a tela mostra é o de lá', !arquivos.listar().length && r.dados?.clinicas?.[0]?.usado >= pdf.length, JSON.stringify([arquivos.listar(), r.dados]));

  secao('Sair');
  r = await pedir('POST', '/api/local/sessao/renovar', {});
  ok('a janela renova o login pelo programa', r.status === 200 && Boolean(r.dados?.access_token), JSON.stringify(r.dados));
  r = await pedir('POST', '/api/login/sair', { refresh_token: sessao.refresh_token });
  ok('a resposta vazia da API passa', r.status === 204 && !r.bytes.length, r.status);
} finally {
  await next.parar();
  fs.rmSync(DISCO, { recursive: true, force: true });
}
fim();
