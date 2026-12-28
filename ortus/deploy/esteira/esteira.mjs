// A esteira: olha as três branches no GitHub e deixa cada ambiente igual à dele. Também atende a tela de envios.
//
//   develop → develop.ortus.digital      staging → staging.ortus.digital      main → ortus.digital
//
// Roda como root, porque publicar mexe em unidades do systemd e no banco. Por isso é pequena, não depende de pacote nenhum e
// não recebe nada da internet: a tela (painel.mjs) é outro programa, sem poder, que fala com esta por um soquete. Cada trabalho
// corre numa unidade própria (trabalho.sh): reiniciar a esteira não interrompe uma publicação.
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { comoOrtusGit, criarGit } from './git.mjs';
import {
  ambienteVazio, aoVerRamos, CAMINHO, conferirPedido, depoisDe, enfileirar, etapaDe, lerConf, motivoDe, pausarFila, podeSeguir, proximo, Recusa,
} from './regras.mjs';

const executar = promisify(execFile);
const DEPLOY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAIZ = process.env.ESTEIRA || '/opt/ortus-esteira';
const DADOS = process.env.ESTEIRA_DADOS || '/var/lib/ortus-esteira';
const SOQUETE = process.env.ESTEIRA_SOQUETE || '/run/ortus-esteira/esteira.sock';
const REPOSITORIO = process.env.REPOSITORIO || 'https://github.com/Ortus-digital/Dev.git';
const ENVIO = process.env.REPOSITORIO_ENVIO || 'git@github.com:Ortus-digital/Dev.git';
const CHAVE = '/etc/ortus-esteira/chave';
const OLHAR_MS = 20_000;
const MINUTO_MS = 60_000;
const HORA_MS = 60 * MINUTO_MS;
const ENDERECOS_MS = 5 * MINUTO_MS;
const GUARDAR_REGISTROS_MS = 60 * 24 * HORA_MS;

const pausa = (ms) => new Promise((seguir) => { setTimeout(seguir, ms); });
const agora = () => new Date().toISOString();
const ler = (arquivo) => { try { return fs.readFileSync(arquivo, 'utf8'); } catch { return ''; } };
/** Só o fim de um registro: quem escreve nele é código das branches, e o tamanho não pode derrubar a esteira. */
function lerFim(arquivo, maximo = 200_000) {
  let fd;
  try {
    fd = fs.openSync(arquivo, 'r');
    const { size } = fs.fstatSync(fd);
    const pedaco = Buffer.alloc(Math.min(size, maximo));
    fs.readSync(fd, pedaco, 0, pedaco.length, size - pedaco.length);
    return pedaco.toString('utf8');
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
const anotar = (frase) => console.log(frase);

// ---------------------------------------------------------------- ambientes
const sistemas = fs.readdirSync(path.join(DEPLOY, 'sistemas')).filter((f) => f.endsWith('.conf')).map((f) => {
  const conf = lerConf(ler(path.join(DEPLOY, 'sistemas', f)));
  return { sistema: f.replace('.conf', ''), titulo: conf.TITULO, ramo: conf.RAMO, dominio: conf.DOMINIO, provisorio: conf.PROVISORIO || null, portaSite: Number(conf.PORTA_SITE), portaApi: Number(conf.PORTA_API), exemplo: conf.EXEMPLO === '1' };
}).filter((s) => CAMINHO.includes(s.ramo)).sort((a, b) => CAMINHO.indexOf(a.ramo) - CAMINHO.indexOf(b.ramo));

/** O endereço que vale é o que o Nginx atende. */
const atende = (arquivo, dominio) => ler(`/etc/nginx/sites-available/${arquivo}`).split('\n').some((l) => /^\s*server_name\s/.test(l) && l.replace(';', ' ').split(/\s+/).includes(dominio));
const enderecoDe = (s) => (s.provisorio && !atende(s.sistema, s.dominio) ? s.provisorio : s.dominio);
const pastaDe = (sistema) => path.join('/opt', sistema);
const versaoNoAr = (sistema) => { try { return path.basename(fs.realpathSync(path.join(pastaDe(sistema), 'atual'))); } catch { return null; } };
/** As guardadas para voltar, da mais nova para a mais velha, sem a que está no ar. */
function versoesDe(sistema) {
  const atual = versaoNoAr(sistema);
  return ler(path.join(pastaDe(sistema), 'publicadas')).split('\n').filter(Boolean).map((l) => l.split(' '))
    .filter(([versao]) => versao !== atual && fs.existsSync(path.join(RAIZ, 'versoes', versao, 'pronta')))
    .map(([versao, quando]) => ({ versao, publicadaEm: new Date(Number(quando) * 1000).toISOString() })).reverse();
}

// ------------------------------------------------------------------ memória
/** Um arquivo cortado (disco cheio, queda de energia) não pode impedir a esteira de subir. */
function lerJson(texto) { try { return JSON.parse(texto); } catch { return null; } }
const ARQUIVO = path.join(DADOS, 'estado.json');
const HISTORICO = path.join(DADOS, 'historico.jsonl');
const REGISTROS = path.join(DADOS, 'registros');
fs.mkdirSync(REGISTROS, { recursive: true, mode: 0o700 });
/** `fazendo` é o trabalho de cada ambiente agora: { sistema: trabalho }. */
const estado = { ambientes: {}, fila: [], fazendo: {}, podeLevar: false, ...lerJson(ler(ARQUIVO)) };
for (const { sistema } of sistemas) estado.ambientes[sistema] = { ...ambienteVazio(), ...estado.ambientes[sistema] };
let historico = ler(HISTORICO).split('\n').slice(-300).map(lerJson).filter(Boolean);
/** O GitHub respondeu na última vez? */
const github = { desde: null, erro: null };
const saude = {};
let pontas = {};

function guardar() {
  fs.writeFileSync(`${ARQUIVO}.novo`, JSON.stringify(estado, null, 1), { mode: 0o600 });
  fs.renameSync(`${ARQUIVO}.novo`, ARQUIVO);
}
const registroDe = (id) => path.join(REGISTROS, `${id}.txt`);
const fimDe = (id) => path.join(REGISTROS, `${id}.fim`);

const git = criarGit({
  rodar: comoOrtusGit({ pasta: path.join(RAIZ, 'repo.git'), chave: CHAVE, conhecidos: '/etc/ortus-esteira/conhecidos' }),
  // O repositório é público e se lê sem chave. Se o GitHub limitar quem não se identifica, a chave serve para ler também.
  enderecos: () => (estado.podeLevar ? [REPOSITORIO, ENVIO] : [REPOSITORIO]), enderecoDeEnvio: ENVIO,
});

/** Commit não muda: a mesma pergunta sobre os mesmos commits é feita ao git uma vez só. */
const sabidas = new Map();
function lembrar(nome, ...commits) {
  const chave = [nome, ...commits].join(' ');
  if (!sabidas.has(chave)) {
    if (sabidas.size > 2_000) sabidas.clear();
    const promessa = git[nome](...commits);
    sabidas.set(chave, promessa);
    promessa.then((r) => { if (r === null) sabidas.delete(chave); }, () => sabidas.delete(chave));
  }
  return sabidas.get(chave);
}
const commitDe = (commit) => (/^[0-9a-f]{7,40}$/.test(commit ?? '') ? lembrar('commit', commit) : Promise.resolve(null));

// ------------------------------------------------------------------ olhar
/** Alguém publicou ou voltou uma versão pelo terminal: a tela mostra o que está no ar de verdade. */
async function conferirNoAr() {
  for (const { sistema } of sistemas) {
    const ambiente = estado.ambientes[sistema];
    const versao = versaoNoAr(sistema);
    if (!versao || versao === ambiente.noAr?.versao || estado.fazendo[sistema]) continue;
    const { commit } = await commitDe(versao.split('.')[0]) ?? { commit: versao };
    ambiente.noAr = { versao, commit, desde: agora(), quem: null, como: 'terminal' };
    ambiente.falha = null;
  }
}

/** Uma olhada de cada vez: duas juntas, com a rede lenta, poderiam publicar o commit antigo por último. */
let olhando = Promise.resolve();
const olhar = () => { olhando = olhando.then(olharAgora, olharAgora); return olhando; };

async function olharAgora() {
  try {
    const novas = await git.pontas(CAMINHO);
    if (JSON.stringify(novas) !== JSON.stringify(pontas)) await git.buscar();
    // Só depois de o código estar aqui: se a rede cair no meio, a próxima volta busca de novo.
    pontas = novas;
    Object.assign(github, { desde: agora(), erro: null });
  } catch (erro) {
    if (!github.erro) anotar(`o GitHub não respondeu: ${String(erro.stderr || erro.message).trim().slice(0, 200)}`);
    github.erro ??= agora();
    return;
  }
  await conferirNoAr();
  for (const trabalho of aoVerRamos({ sistemas, ambientes: estado.ambientes, pontas })) pedir(trabalho);
  guardar();
  trabalhar();
  if (!chaveConferidaEm) void conferirChave();
}

const TELA = lerConf(ler(path.join(DEPLOY, 'esteira', 'envios.conf')));
/** Quando cada endereço foi tentado: o Let's Encrypt tranca quem insiste depois de um erro. */
const tentados = new Map();
/** O endereço definitivo passou a apontar para cá? O provisório aponta: basta os dois darem no mesmo lugar. */
async function chegou({ arquivo, dominio, provisorio }) {
  if (!provisorio || atende(arquivo, dominio) || Date.now() - (tentados.get(dominio) ?? 0) < HORA_MS) return false;
  const ip = async (nome) => (await dns.resolve4(nome).catch(() => []))[0] ?? null;
  const definitivo = await ip(dominio);
  if (!definitivo || definitivo !== await ip(provisorio)) return false;
  tentados.set(dominio, Date.now());
  return true;
}
async function olharEnderecos() {
  for (const s of sistemas) if (versaoNoAr(s.sistema) && await chegou({ arquivo: s.sistema, ...s })) pedir({ sistema: s.sistema, acao: 'endereco', alvo: s.dominio, como: 'dns', quem: null });
  trabalhar();
  if (await chegou({ arquivo: 'ortus-envios', dominio: TELA.DOMINIO, provisorio: TELA.PROVISORIO })) {
    anotar(`a tela de envios vai para ${TELA.DOMINIO}`);
    await executar('/usr/bin/systemd-run', ['--quiet', '--wait', '--pipe', '--collect', '/usr/bin/bash', path.join(DEPLOY, 'esteira', 'endereco-da-tela.sh')], { timeout: 180_000 })
      .catch((erro) => anotar(`não deu: ${String(erro.stderr || erro.message).trim().slice(0, 200)}`));
  }
}

async function olharSaude() {
  const responde = (endereco) => fetch(endereco, { signal: AbortSignal.timeout(8_000), redirect: 'error' }).then(async (x) => { await x.body?.cancel(); return x.ok; }).catch(() => false);
  await Promise.all(sistemas.map(async ({ sistema, portaApi, portaSite }) => {
    const [api, site] = await Promise.all([responde(`http://127.0.0.1:${portaApi}/api/saude/viva`), responde(`http://127.0.0.1:${portaSite}/login`)]);
    saude[sistema] = api && site;
  }));
}

// ----------------------------------------------------------------- trabalho
function pedir(trabalho) {
  const novo = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, pedidoEm: agora(), ...trabalho };
  estado.fila = enfileirar(estado.fila, novo);
  guardar();
  anotar(`na fila: ${novo.acao} ${novo.sistema} ${String(novo.alvo ?? '').slice(0, 12)} (${novo.quem ?? novo.como})`);
  return novo;
}

const PROGRAMAS = {
  publicar: ({ sistema, alvo }) => ['publicar.sh', sistema, `--versao=${alvo}`],
  voltar: ({ sistema, alvo }) => ['voltar.sh', sistema, alvo],
  'banco-do-zero': ({ sistema, alvo }) => ['publicar.sh', sistema, `--versao=${alvo}`, '--banco-do-zero'],
  endereco: ({ sistema }) => ['enderecos.sh', sistema],
};

async function comecar(trabalho) {
  const [programa, ...opcoes] = PROGRAMAS[trabalho.acao](trabalho);
  fs.writeFileSync(registroDe(trabalho.id), '', { mode: 0o600 });
  await executar('/usr/bin/systemd-run', ['--quiet', '--collect', `--unit=ortus-envio-${trabalho.id}`, '-p', 'RuntimeMaxSec=1800', '-p', 'KillMode=mixed',
    '-p', `StandardOutput=append:${registroDe(trabalho.id)}`, '-p', 'StandardError=inherit',
    // Numa esteira de ensaio, os programas têm de trabalhar no canto dela.
    ...['ESTEIRA', 'REPOSITORIO'].filter((nome) => process.env[nome]).map((nome) => `--setenv=${nome}=${process.env[nome]}`),
    '/usr/bin/bash', path.join(DEPLOY, 'esteira', 'trabalho.sh'), fimDe(trabalho.id), path.join(DEPLOY, programa), ...opcoes]);
}

/** Espera o fim, mesmo que a esteira tenha sido reiniciada no meio. */
async function esperar(id) {
  for (;;) {
    const fim = ler(fimDe(id)).trim();
    if (fim) return fim === '0';
    const { stdout } = await executar('/usr/bin/systemctl', ['is-active', `ortus-envio-${id}`]).catch((erro) => erro);
    if (!/^(active|activating|deactivating)/.test(stdout ?? '')) {
      await pausa(500);
      return ler(fimDe(id)).trim() === '0';
    }
    await pausa(700);
  }
}

function terminar(trabalho, deu) {
  const ambiente = estado.ambientes[trabalho.sistema];
  const registro = lerFim(registroDe(trabalho.id));
  const feito = { ...trabalho, terminouEm: agora(), deu, antes: ambiente.noAr?.versao ?? null };
  if (deu && trabalho.acao !== 'endereco') {
    const versao = versaoNoAr(trabalho.sistema);
    const commit = trabalho.acao === 'voltar' ? trabalho.commit : trabalho.alvo;
    ambiente.noAr = { versao, commit, desde: feito.terminouEm, quem: trabalho.quem, como: trabalho.acao === 'voltar' ? 'volta' : trabalho.como };
    ambiente.falha = null;
    feito.versao = versao;
  } else if (!deu) {
    feito.motivo = motivoDe(registro);
    if (trabalho.acao !== 'endereco') ambiente.falha = { id: trabalho.id, acao: trabalho.acao, commit: trabalho.commit ?? trabalho.alvo, motivo: feito.motivo, quando: feito.terminouEm };
  }
  historico = [...historico, feito].slice(-300);
  // Primeiro solta a vez, depois grava: um disco cheio não pode prender a fila dos três ambientes.
  delete estado.fazendo[trabalho.sistema];
  try {
    fs.appendFileSync(HISTORICO, `${JSON.stringify(feito)}\n`, { mode: 0o600 });
    fs.rmSync(fimDe(trabalho.id), { force: true });
    guardar();
  } catch (erro) { anotar(`não consegui gravar o histórico: ${erro.message}`); }
  anotar(`${deu ? 'feito' : 'NÃO DEU'}: ${trabalho.acao} ${trabalho.sistema}${deu ? '' : ` — ${feito.motivo}`}`);
}

/** Põe para andar tudo o que já pode. */
function trabalhar() {
  for (;;) {
    const trabalho = proximo(estado.fila, sistemas, estado.fazendo);
    if (!trabalho) return;
    estado.fila = estado.fila.filter((t) => t.id !== trabalho.id);
    estado.fazendo[trabalho.sistema] = { ...trabalho, comecouEm: agora() };
    guardar();
    anotar(`começou: ${trabalho.acao} ${trabalho.sistema}`);
    void comecar(trabalho).then(() => true, (erro) => { fs.appendFileSync(registroDe(trabalho.id), `PAREI: não consegui começar: ${erro.message}\n`); return false; })
      .then((comecou) => acompanhar(estado.fazendo[trabalho.sistema], comecou));
  }
}

async function acompanhar(trabalho, comecou = true) {
  terminar(trabalho, comecou && await esperar(trabalho.id));
  trabalhar();
  void olharSaude();
}

// ------------------------------------------------------------------- tela
/** O GitHub já deixa esta máquina escrever? Só um ensaio de envio responde: a chave pode não existir lá, ou ser só de leitura. */
let chaveConferidaEm = 0;
async function conferirChave() {
  if (!pontas.develop || !fs.existsSync(CHAVE) || Date.now() - chaveConferidaEm < (estado.podeLevar ? HORA_MS : MINUTO_MS)) return;
  chaveConferidaEm = Date.now();
  const antes = estado.podeLevar;
  estado.podeLevar = await git.podeEscrever(pontas.develop);
  if (estado.podeLevar !== antes) { guardar(); anotar(estado.podeLevar ? 'o GitHub aceita a chave desta máquina' : 'o GitHub deixou de aceitar a chave desta máquina'); }
}

function situacaoDe({ sistema }, ambiente) {
  if (estado.fazendo[sistema]) return 'trabalhando';
  if (estado.fila.some((t) => t.sistema === sistema)) return 'na-fila';
  if (!ambiente.noAr) return 'vazio';
  if (saude[sistema] === false) return 'fora-do-ar';
  if (ambiente.falha) return 'falhou';
  return ambiente.noAr.como === 'volta' ? 'voltado' : 'no-ar';
}

async function retrato() {
  const ambientes = await Promise.all(sistemas.map(async (s) => {
    const ambiente = estado.ambientes[s.sistema];
    const seguinte = depoisDe(s.ramo);
    const [ponta, noAr] = await Promise.all([commitDe(pontas[s.ramo]), commitDe(ambiente.noAr?.commit)]);
    const trabalho = estado.fazendo[s.sistema] ?? null;
    return {
      sistema: s.sistema, titulo: s.titulo, ramo: s.ramo, exemplo: s.exemplo, endereco: `https://${enderecoDe(s)}`,
      definitivo: enderecoDe(s) === s.dominio ? null : s.dominio,
      situacao: situacaoDe(s, ambiente), pausado: ambiente.pausado, falha: ambiente.falha,
      ponta, noAr: ambiente.noAr && { ...ambiente.noAr, ...noAr },
      esperando: ponta && noAr && ponta.commit !== noAr.commit ? await lembrar('contar', noAr.commit, ponta.commit).catch(() => 0) : 0,
      trabalho: trabalho && { id: trabalho.id, acao: trabalho.acao, quem: trabalho.quem, comecouEm: trabalho.comecouEm, ...etapaDe(lerFim(registroDe(trabalho.id))) },
      versoes: await Promise.all(versoesDe(s.sistema).slice(0, 12).map(async (v) => ({ ...v, ...await commitDe(v.versao.split('.')[0]) }))),
      proximo: seguinte && pontas[s.ramo] && pontas[seguinte]
        // Uma conta que falhe num ambiente não pode levar junto a tela, que é por onde se volta uma versão.
        ? await lembrar('relacao', pontas[s.ramo], pontas[seguinte]).then((r) => ({ ramo: seguinte, pronto: podeSeguir(ambiente, pontas[s.ramo]), ...r }), (erro) => { anotar(`sem comparar ${s.ramo} e ${seguinte}: ${String(erro.stderr || erro.message).trim().slice(0, 200)}`); return null; }) : null,
    };
  }));
  const instalada = ler(path.join(DEPLOY, 'INSTALADA')).trim();
  return {
    ambientes, github, podeLevar: estado.podeLevar, repositorio: REPOSITORIO.replace(/\.git$/, ''),
    // Esta pasta não se atualiza sozinha (quem empurra código não manda no root). A tela avisa quando há mudança esperando.
    esteiraVelha: Boolean(instalada && pontas.main && await lembrar('mudou', instalada, pontas.main, 'ortus/deploy').catch(() => false)),
    fila: estado.fila.map(({ id, sistema, acao, quem, como }) => ({ id, sistema, acao, quem, como })),
    historico: await Promise.all(historico.slice(-40).reverse().map(async (h) => ({ ...h, assunto: (await commitDe(h.commit ?? h.alvo))?.assunto ?? null }))),
  };
}

// Várias telas abertas dividem o mesmo retrato.
let guardado = { em: 0, promessa: null };
const retratoRecente = () => {
  if (Date.now() - guardado.em > 1_500) guardado = { em: Date.now(), promessa: retrato() };
  return guardado.promessa;
};

async function atender(corpo) {
  const p = conferirPedido(corpo, { sistemas, versoesDe: (s) => versoesDe(s).map((v) => v.versao) });
  const ambiente = estado.ambientes[p.sistema];
  switch (p.acao) {
    case 'levar':
    case 'trazer': {
      if (!estado.podeLevar) throw new Recusa('Esta máquina ainda não tem a chave para escrever no GitHub.');
      const origem = sistemas.find((s) => s.ramo === p.de);
      if (p.acao === 'levar' && !podeSeguir(estado.ambientes[origem.sistema], p.esperado)) throw new Recusa(`Essa versão não está no ar no ${origem.titulo}. Só segue adiante o que já foi publicado lá.`);
      await git.buscar();
      const commit = await git[p.acao](p);
      const alvo = sistemas.find((s) => s.ramo === p.para);
      estado.ambientes[alvo.sistema].enviado = { commit, quem: p.quem, de: p.de };
      anotar(`${p.quem} ${p.acao === 'levar' ? 'levou' : 'trouxe'} ${p.de} → ${p.para} (${commit.slice(0, 7)})`);
      await olhar();
      return { frase: estado.ambientes[alvo.sistema].pausado ? `Enviado. ${alvo.titulo} está pausado: publica quando alguém retomar.` : `Enviado. ${alvo.titulo} começa a publicar agora.` };
    }
    case 'publicar': {
      const ponta = pontas[sistemas.find((s) => s.sistema === p.sistema).ramo];
      if (!ponta) throw new Recusa('Essa branch ainda não existe no GitHub.');
      ambiente.visto = ponta;
      pedir({ sistema: p.sistema, acao: 'publicar', alvo: ponta, como: 'pedido', quem: p.quem });
      break;
    }
    case 'voltar': {
      const { commit } = await commitDe(p.versao.split('.')[0]) ?? {};
      pedir({ sistema: p.sistema, acao: 'voltar', alvo: p.versao, commit, como: 'pedido', quem: p.quem });
      break;
    }
    case 'banco-do-zero': {
      if (!ambiente.noAr) throw new Recusa('Este ambiente ainda não foi publicado.');
      pedir({ sistema: p.sistema, acao: 'banco-do-zero', alvo: ambiente.noAr.commit, como: 'pedido', quem: p.quem });
      break;
    }
    case 'pausar':
      ambiente.pausado = p.pausar ? { quem: p.quem, desde: agora() } : null;
      if (p.pausar) estado.fila = pausarFila(estado.fila, ambiente, p.sistema);
      guardar();
      anotar(`${p.quem} ${p.pausar ? 'pausou' : 'retomou'} ${p.sistema}`);
      if (!p.pausar) await olhar();
      return { frase: p.pausar ? 'Pausado: os próximos envios esperam.' : 'Retomado.' };
    default:
  }
  trabalhar();
  return { frase: 'Na fila.' };
}

/** As de _ambiente-teste (seed.mjs e vps/fartura/equipe.mjs) que servem para olhar o sistema por cada lado. */
const CONTAS_DE_EXEMPLO = [
  ['Ana, administradora', 'ana.admin@maissorriso.test'], ['Bia, recepção', 'bia.recepcao@maissorriso.test'],
  ['Fabi, financeiro', 'fabi.financeiro@maissorriso.test'], ['Tiago, comercial', 'tiago.freire@maissorriso.test'],
  ['Henrique, implantes', 'henrique.lacerda@maissorriso.test'], ['Paula, aparelhos', 'paula.serrano@maissorriso.test'],
  ['Caio, administrador da Bem Estar', 'caio.admin@bemestar.test'], ['Gabriel, dono da plataforma', 'gabriel@ortus.test'],
];
/** As contas de exemplo de um ambiente, para quem é dono poder entrar e testar. */
function contasDe(sistema) {
  const s = sistemas.find((x) => x.sistema === sistema && x.exemplo);
  if (!s) throw new Recusa('Esse ambiente não tem contas de exemplo.', 404);
  return { senha: /^SENHA_DEMO=(.+)$/m.exec(ler(`/etc/${s.sistema}/mentira.env`))?.[1] ?? null, caixa: `https://${enderecoDe(s)}/caixa`, contas: CONTAS_DE_EXEMPLO };
}

const servidor = http.createServer(async (req, res) => {
  const responder = (status, corpo) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(corpo)); };
  try {
    const url = new URL(req.url, 'http://esteira');
    if (req.method === 'GET' && url.pathname === '/estado') return responder(200, await retratoRecente());
    if (req.method === 'GET' && url.pathname === '/registro') {
      const id = url.searchParams.get('id') ?? '';
      if (!/^[a-z0-9]{6,16}$/.test(id) || !fs.existsSync(registroDe(id))) throw new Recusa('Esse registro não existe mais.', 404);
      return responder(200, { texto: lerFim(registroDe(id)) });
    }
    if (req.method === 'GET' && url.pathname === '/contas') return responder(200, contasDe(url.searchParams.get('sistema')));
    if (req.method === 'POST' && url.pathname === '/pedido') {
      let texto = '';
      for await (const pedaco of req) { texto += pedaco; if (texto.length > 4000) throw new Recusa('Pedido grande demais.', 413); }
      const resposta = await atender(JSON.parse(texto || '{}'));
      guardado = { em: 0, promessa: null };
      return responder(200, resposta);
    }
    throw new Recusa('Endereço não encontrado.', 404);
  } catch (erro) {
    if (!(erro instanceof Recusa)) anotar(`pedido que falhou: ${erro.stack}`);
    responder(erro instanceof Recusa ? erro.status : 500, { error: erro instanceof Recusa ? erro.message : 'A esteira não conseguiu responder agora. Tente de novo.' });
  }
});

// ------------------------------------------------------------------ começo
// Um tropeço que ninguém tratou fica anotado. Derrubar a esteira por ele levaria junto o botão de voltar versão.
process.on('unhandledRejection', (erro) => anotar(`tropeço: ${erro?.stack ?? erro}`));
fs.rmSync(SOQUETE, { force: true });
servidor.listen(SOQUETE, () => { fs.chmodSync(SOQUETE, 0o660); anotar(`esteira no ar: ${sistemas.map((s) => `${s.ramo} → ${enderecoDe(s)}`).join(', ')}`); });

async function limparRegistros() {
  for (const f of fs.readdirSync(REGISTROS)) if (Date.now() - fs.statSync(path.join(REGISTROS, f)).mtimeMs > GUARDAR_REGISTROS_MS) fs.rmSync(path.join(REGISTROS, f), { force: true });
}

/** Repete para sempre, uma de cada vez. Um tropeço fica no registro e não para a esteira. */
async function repetir(fazer, intervalo) {
  for (;;) {
    await fazer().catch((erro) => anotar(`tropeço: ${erro.stack}`));
    await pausa(intervalo());
  }
}
// O que estava no meio quando a esteira foi reiniciada continuou andando na unidade dele.
for (const trabalho of Object.values(estado.fazendo)) void acompanhar(trabalho);
trabalhar();
void repetir(olhar, () => (github.erro ? 3 * OLHAR_MS : OLHAR_MS));
void repetir(olharSaude, () => OLHAR_MS);
void repetir(olharEnderecos, () => ENDERECOS_MS);
void repetir(conferirChave, () => 2 * MINUTO_MS);
void repetir(limparRegistros, () => 24 * HORA_MS);
