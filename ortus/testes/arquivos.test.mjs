// Os arquivos no disco do servidor (api/src/arquivos/disco.ts) e a limpeza do que sobrou. Numa pasta de verdade, sem banco e sem rede.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { doMesmoLugar, motivoDaSobra } from '../scripts/limpar-orfaos.mjs';

const { Disco } = (await import('@/api/dist/api/src/arquivos/disco.js')).default;

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEGREDO = 'segredo-de-teste-com-mais-de-32-caracteres';
const PACIENTE = '11111111-2222-4333-8444-555555555555';
const PESSOA = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const FOTO = `pacientes/${PACIENTE}/avatar.jpg`;
const DOC = `pacientes/${PACIENTE}/documentos/raio-x-1.pdf`;
const jpg = (resto = 'foto') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(resto)]);
const pdf = (resto = 'x') => Buffer.from(`%PDF-1.7\n${resto}`);
const espera = (caminho) => `envios/${PESSOA}/${caminho}`;

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'ortus-arquivos-'));
after(() => fs.rm(base, { recursive: true, force: true }));
let n = 0;
/** Um armazém novo, numa pasta só deste teste. */
function novo() {
  const pasta = path.join(base, `caso-${n += 1}`, 'arquivos');
  return { pasta, disco: new Disco(pasta, SEGREDO) };
}

const buscaDe = (url) => Object.fromEntries(new URL(url).searchParams);
const recusa = (status) => (erro) => erro.getStatus?.() === status;
/** Autoriza e entrega na área de espera, como o navegador faz. */
async function entregar(disco, caminho, tipo, bytes, { mandar = bytes, pedacos = 3 } = {}) {
  const url = await disco.enderecoDeEnvio(espera(caminho), tipo, bytes.length, 'https://ortus.test');
  const tamanho = Math.max(1, Math.ceil(mandar.length / pedacos));
  const partes = Array.from({ length: Math.ceil(mandar.length / tamanho) }, (_, i) => mandar.subarray(i * tamanho, (i + 1) * tamanho));
  await disco.receber(buscaDe(url), { tipo }, Readable.from(partes));
  return url;
}
async function conteudo(disco, caminho) {
  const arquivo = await disco.abrir(caminho);
  if (!arquivo) return null;
  const partes = [];
  for await (const parte of arquivo.fluxo) partes.push(parte);
  const bytes = Buffer.concat(partes);
  assert.equal(arquivo.tamanho, bytes.length);
  return bytes.toString('latin1');
}
/** Tudo o que há na pasta, com o caminho a partir dela. */
const tudo = async (pasta) => (await fs.readdir(pasta, { recursive: true, withFileTypes: true }).catch(() => [])).filter((i) => !i.isDirectory()).map((i) => path.relative(pasta, path.join(i.parentPath, i.name)).split(path.sep).join('/')).sort();

test('do envio à leitura: volta igual, com o tipo pela extensão, e nada fica na área de espera', async () => {
  const { pasta, disco } = novo();
  await entregar(disco, DOC, 'application/pdf', pdf('exame'));
  assert.equal(await disco.abrir(DOC), null, 'antes de conferir ninguém abre');
  assert.deepEqual(await disco.assentar(espera(DOC), DOC, 1000), { bytes: pdf('exame').length });
  assert.equal(await conteudo(disco, DOC), pdf('exame').toString('latin1'));
  assert.equal((await disco.abrir(DOC).then((a) => { a.fluxo.destroy(); return a; })).tipo, 'application/pdf');
  assert.deepEqual(await tudo(pasta), [DOC]);
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(pasta, DOC))).mode & 0o077, 0, 'só o usuário da API lê');
  await disco.apagar(DOC);
  await disco.apagar(DOC);
  assert.deepEqual(await tudo(pasta), []);
});

test('endereço de envio: mudar qualquer parte, passar do prazo ou assinar com outro segredo não vale', async () => {
  const { pasta, disco } = novo();
  const url = await disco.enderecoDeEnvio(espera(DOC), 'application/pdf', 20, 'https://ortus.test');
  assert.match(url, /^https:\/\/ortus\.test\/api\/armazenamento\/envio\?/);
  const certo = buscaDe(url);
  const mandar = (busca, tipo = busca.tipo) => disco.receber(busca, { tipo }, Readable.from([Buffer.alloc(20)]));
  const outroPaciente = PACIENTE.replace('1111', '9999');
  for (const mudanca of [
    { caminho: certo.caminho.replace(PACIENTE, outroPaciente) }, { caminho: espera('../../etc/passwd') }, { caminho: '/etc/passwd' }, { caminho: '' },
    { tipo: 'text/plain' }, { tamanho: '21' }, { tamanho: '' }, { vence: String(Number(certo.vence) + 3600) }, { vence: '' },
    { assinatura: '' }, { assinatura: certo.assinatura.slice(1) }, { assinatura: `${certo.assinatura}AA` }, { assinatura: ['a', 'b'] },
  ]) await assert.rejects(mandar({ ...certo, ...mudanca }), recusa(403), JSON.stringify(mudanca));
  await assert.rejects(mandar({}), recusa(403));
  await assert.rejects(new Disco(pasta, `${SEGREDO}!`).receber(certo, { tipo: certo.tipo }, Readable.from([Buffer.alloc(20)])), recusa(403));
  await assert.rejects(mandar(certo, 'text/html'), recusa(400), 'o cabeçalho diz outro tipo');

  const agora = Date.now;
  Date.now = () => agora() + 61_000;
  try { await assert.rejects(mandar(certo), recusa(403), 'venceu'); } finally { Date.now = agora; }
  assert.deepEqual(await tudo(pasta), []);
  await mandar(certo);
  assert.equal((await tudo(pasta)).length, 1, 'o certo entra');
});

test('chegada: a mais, a menos, com tamanho mentido ou interrompida, não fica nada', async () => {
  const { pasta, disco } = novo();
  await assert.rejects(entregar(disco, DOC, 'application/pdf', pdf('x'), { mandar: Buffer.concat([pdf('x'), Buffer.alloc(200_000)]) }), recusa(413));
  await assert.rejects(entregar(disco, DOC, 'application/pdf', pdf('inteiro'), { mandar: pdf('in') }), recusa(400));
  const busca = buscaDe(await disco.enderecoDeEnvio(espera(DOC), 'application/pdf', 20, 'https://ortus.test'));
  await assert.rejects(disco.receber(busca, { tipo: 'application/pdf', tamanho: '5' }, Readable.from([Buffer.alloc(20)])), recusa(400));
  const caiu = async function* cair() { yield Buffer.alloc(10); throw Object.assign(new Error('aborted'), { code: 'ECONNRESET' }); };
  await assert.rejects(disco.receber(busca, { tipo: 'application/pdf' }, Readable.from(caiu())), recusa(400), 'a internet caiu: não é defeito do servidor');
  assert.deepEqual(await tudo(pasta), []);
  assert.deepEqual(await disco.assentar(espera(DOC), DOC, 1000), { defeito: 'ausente' });
});

test('um envio por vez em cada endereço: o mais novo derruba o que ficou preso, e só ele fica', async () => {
  const { pasta, disco } = novo();
  const busca = buscaDe(await disco.enderecoDeEnvio(espera(DOC), 'application/pdf', pdf('dois').length, 'https://ortus.test'));
  let soltar;
  const presa = Readable.from((async function* esperar() { yield Buffer.alloc(3); await new Promise((r) => { soltar = r; }); yield Buffer.alloc(3); })());
  const primeiro = assert.rejects(disco.receber(busca, { tipo: 'application/pdf' }, presa), recusa(400));
  while (!soltar) await new Promise((r) => { setImmediate(r); });
  assert.equal((await tudo(pasta)).filter((n) => n.endsWith('.parcial')).length, 1);
  await disco.receber(busca, { tipo: 'application/pdf' }, Readable.from([pdf('dois')]));
  soltar();
  await primeiro;
  assert.equal((await tudo(pasta)).length, 1);
  assert.ok('bytes' in await disco.assentar(espera(DOC), DOC, 1000));
  assert.equal(await conteudo(disco, DOC), pdf('dois').toString('latin1'));
});

test('caminho fora dos formatos conhecidos não chega ao disco', async () => {
  const { pasta, disco } = novo();
  const fora = path.join(path.dirname(pasta), 'segredo.txt');
  await fs.mkdir(pasta, { recursive: true });
  await fs.writeFile(fora, 'segredo');
  for (const caminho of [
    '', '/', '..', '../segredo.txt', fora, `pacientes/${PACIENTE}/../../../segredo.txt`, `pacientes/${PACIENTE}/documentos/../../../../segredo.txt`,
    `pacientes\\${PACIENTE}\\avatar.jpg`, `pacientes/${PACIENTE}/avatar.jpg\0.txt`, `pacientes//${PACIENTE}/avatar.jpg`, `./${FOTO}`,
    'clinicas/1/contrato.pdf', 'clinicas/../logo-1.png', 'backups/1/pacientes-0.json.gz', 'envios/x', `envios/${PESSOA}/../../segredo.txt`, `envios/${PESSOA}/${DOC}/..`,
  ]) {
    await assert.rejects(disco.abrir(caminho), /formatos conhecidos/, JSON.stringify(caminho));
    await assert.rejects(disco.apagar(caminho), /formatos conhecidos/, JSON.stringify(caminho));
  }
  assert.equal(await fs.readFile(fora, 'utf8'), 'segredo');
});

test('atalho no meio do caminho ou no lugar do arquivo não leva para fora da pasta', { skip: process.platform === 'win32' }, async () => {
  const { pasta, disco } = novo();
  const alheia = path.join(path.dirname(pasta), 'alheia');
  await fs.mkdir(path.join(alheia, 'documentos'), { recursive: true });
  await fs.writeFile(path.join(alheia, 'avatar.jpg'), jpg('de fora'));
  await fs.mkdir(path.join(pasta, 'pacientes'), { recursive: true });
  await fs.symlink(alheia, path.join(pasta, 'pacientes', PACIENTE));
  await assert.rejects(disco.abrir(FOTO), /atalho/);
  await assert.rejects(disco.apagar(FOTO), /atalho/);
  await entregar(disco, DOC, 'application/pdf', pdf());
  await assert.rejects(disco.assentar(espera(DOC), DOC, 1000), /atalho/);
  assert.deepEqual(await tudo(alheia), ['avatar.jpg'], 'nada entrou nem saiu de lá');

  await fs.rm(path.join(pasta, 'pacientes', PACIENTE));
  await fs.mkdir(path.join(pasta, 'pacientes', PACIENTE));
  await fs.symlink(path.join(alheia, 'avatar.jpg'), path.join(pasta, FOTO));
  assert.equal(await disco.abrir(FOTO), null);
  await entregar(disco, FOTO, 'image/jpeg', jpg('nova'));
  assert.ok('bytes' in await disco.assentar(espera(FOTO), FOTO, 1000));
  assert.equal(await conteudo(disco, FOTO), jpg('nova').toString('latin1'), 'a foto nova ocupa o lugar do atalho');
  assert.equal(await fs.readFile(path.join(alheia, 'avatar.jpg'), 'latin1'), jpg('de fora').toString('latin1'), 'e o arquivo de fora fica como estava');
});

test('foto de perfil troca; documento, não: nem com dois envios ao mesmo tempo', async () => {
  const { pasta, disco } = novo();
  for (const vez of ['primeira', 'segunda']) {
    await entregar(disco, FOTO, 'image/jpeg', jpg(vez));
    assert.ok('bytes' in await disco.assentar(espera(FOTO), FOTO, 1000));
  }
  assert.equal(await conteudo(disco, FOTO), jpg('segunda').toString('latin1'));

  const outra = (caminho) => `envios/${PESSOA.replace('aaaa', 'ffff')}/${caminho}`;
  await entregar(disco, DOC, 'application/pdf', pdf('um'));
  const url = await disco.enderecoDeEnvio(outra(DOC), 'application/pdf', pdf('dois').length, 'https://ortus.test');
  await disco.receber(buscaDe(url), { tipo: 'application/pdf' }, Readable.from([pdf('dois')]));
  const juntos = await Promise.all([disco.assentar(espera(DOC), DOC, 1000), disco.assentar(outra(DOC), DOC, 1000)]);
  assert.deepEqual(juntos.map((r) => r.defeito ?? 'ok').sort(), ['existe', 'ok']);
  const ficou = await conteudo(disco, DOC);
  await entregar(disco, DOC, 'application/pdf', pdf('por cima'));
  assert.deepEqual(await disco.assentar(espera(DOC), DOC, 1000), { defeito: 'existe' });
  assert.equal(await conteudo(disco, DOC), ficou);
  assert.deepEqual(await tudo(pasta), [FOTO, DOC].sort());
});

test('conteúdo que não é o que diz ser não entra, e a foto antiga continua lá', async () => {
  const { pasta, disco } = novo();
  await entregar(disco, FOTO, 'image/jpeg', jpg('antiga'));
  await disco.assentar(espera(FOTO), FOTO, 1000);
  await entregar(disco, FOTO, 'image/jpeg', Buffer.from('<html><script>alert(1)</script>'));
  assert.deepEqual(await disco.assentar(espera(FOTO), FOTO, 1000), { defeito: 'conteudo' });
  await entregar(disco, FOTO, 'image/jpeg', jpg('grande demais'));
  assert.deepEqual(await disco.assentar(espera(FOTO), FOTO, 5), { defeito: 'grande' });
  assert.equal(await conteudo(disco, FOTO), jpg('antiga').toString('latin1'));
  assert.deepEqual(await tudo(pasta), [FOTO]);
});

test('o que uma queda deixou pela metade sai junto com o envio abandonado', async () => {
  const { pasta, disco } = novo();
  await entregar(disco, DOC, 'application/pdf', pdf());
  const [chegado] = await tudo(pasta);
  await fs.writeFile(path.join(pasta, `${chegado}.0011223344556677.parcial`), 'pela metade');
  await disco.apagar(espera(DOC));
  assert.deepEqual(await tudo(pasta), []);
});

test('sem pasta configurada, ou com endereço pela metade, recusa em vez de gravar em qualquer lugar', async () => {
  for (const pasta of ['', 'arquivos', './arquivos']) {
    await assert.rejects(new Disco(pasta, SEGREDO).enderecoDeEnvio(espera(DOC), 'application/pdf', 10, 'https://ortus.test'), recusa(503), pasta);
    await assert.rejects(new Disco(pasta, SEGREDO).abrir(DOC), recusa(503), pasta);
  }
});

// ------------------------------------------------------------ limpeza do que sobrou

test('sobra: só o que é de paciente que não existe, da pasta legado sem dono ou envio velho', () => {
  const agora = Date.now();
  const banco = { pacientes: new Set([PACIENTE]), citados: new Set(['https://x.test/arquivos/legado/com-dono.jpg?v=1']), agora };
  const motivo = (caminho, horas = 0) => motivoDaSobra({ caminho, em: agora - horas * 3_600_000 }, banco);
  for (const fica of [FOTO, DOC, 'clinicas/7/logo-1.png', `avatares/${PESSOA}/avatar.jpg`, 'backups/1/pacientes-0.json.gz', 'legado/com-dono.jpg', 'qualquer-coisa.txt']) assert.equal(motivo(fica, 999), null, fica);
  assert.match(motivo(FOTO.replace('1111', '9999')), /paciente não existe/);
  assert.match(motivo('legado/sem-dono.jpg'), /legado/);
  assert.equal(motivo('envios/abc', 23), null);
  assert.match(motivo('envios/abc', 25), /ninguém confirmou/);
});

test('sobra: banco de um lugar com arquivos de outro é recusado', () => {
  const arquivos = [FOTO, DOC, 'clinicas/7/logo-1.png'].map((caminho) => ({ caminho }));
  assert.equal(doMesmoLugar([FOTO, DOC], arquivos), true);
  assert.equal(doMesmoLugar([FOTO, 'pacientes/que-sumiu/avatar.jpg'], arquivos), true, 'um arquivo perdido não impede');
  assert.equal(doMesmoLugar(['clinicas/1/logo-1.png', 'clinicas/2/logo-1.png'], arquivos), false);
  assert.equal(doMesmoLugar([FOTO, 'a', 'b', 'c'], arquivos), false);
  assert.equal(doMesmoLugar([], arquivos), false, 'banco que não conhece nenhum arquivo: todos pareceriam sobra');
});

test('sobra: apagar no banco de verdade pede o nome dele, e para antes de olhar qualquer coisa', () => {
  for (const opcoes of [['--apagar'], ['--apagar', '--banco=outro']]) {
    const r = spawnSync(process.execPath, [path.join('scripts', 'limpar-orfaos.mjs'), ...opcoes], {
      cwd: APP, encoding: 'utf8', input: '',
      env: { ...process.env, DATABASE_URL: 'postgresql://ortus_dono:x@127.0.0.1:1/ortus', ORTUS_ARQUIVOS_PASTA: '/pasta/que/nao/existe', R2_ACCOUNT_ID: '' },
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /Nada foi apagado/);
  }
});
