// A esteira (deploy/esteira): o que cada push vira, o que a tela pode pedir, e levar uma branch à outra sem perder nada.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { criarGit } from '../deploy/esteira/git.mjs';
import { ambienteVazio, aoVerRamos, conferirPedido, enfileirar, etapaDe, lerConf, motivoDe, pausarFila, podeSeguir, proximo, Recusa } from '../deploy/esteira/regras.mjs';

const SISTEMAS = [{ sistema: 'ortus-develop', ramo: 'develop', exemplo: true }, { sistema: 'ortus-staging', ramo: 'staging', exemplo: true }, { sistema: 'ortus', ramo: 'main', exemplo: false }];
const c = (letra) => letra.repeat(40);
const novos = () => Object.fromEntries(SISTEMAS.map((s) => [s.sistema, ambienteVazio()]));

test('cada branch publica no ambiente dela, uma vez por push', () => {
  const ambientes = novos();
  ambientes.ortus.noAr = { commit: c('a') };
  const pontas = { develop: c('b'), staging: c('a'), main: c('a') };
  const ver = () => aoVerRamos({ sistemas: SISTEMAS, ambientes, pontas }).map((t) => [t.sistema, t.alvo[0], t.como]);
  assert.deepEqual(ver(), [['ortus-develop', 'b', 'push'], ['ortus-staging', 'a', 'push']], 'a produção já está no commit da main: nada a fazer');
  assert.deepEqual(ver(), [], 'o mesmo push não publica duas vezes');
  pontas.main = c('d');
  assert.deepEqual(ver(), [['ortus', 'd', 'push']]);
});

test('voltar uma versão não é desfeito pela branch, só pelo próximo push', () => {
  const ambientes = novos();
  Object.assign(ambientes.ortus, { visto: c('b'), noAr: { commit: c('a'), como: 'volta' } });
  const ver = (main) => aoVerRamos({ sistemas: SISTEMAS, ambientes, pontas: { main } });
  assert.equal(ver(c('b')).length, 0);
  assert.equal(ver(c('e')).length, 1);
});

test('sem memória e com algo no ar, só anota: pode ser uma versão voltada', () => {
  const ambientes = novos();
  ambientes.ortus.noAr = { commit: c('a') };
  const ver = (main) => aoVerRamos({ sistemas: SISTEMAS, ambientes, pontas: { main } });
  assert.equal(ver(c('b')).length, 0, 'não publica por cima do que alguém deixou no ar');
  assert.equal(ver(c('d')).length, 1, 'o próximo push, sim');
});

test('pausar tira da fila o que entrou por push, e deixa o que alguém pediu', () => {
  const ambiente = { ...ambienteVazio(), visto: c('b'), noAr: { commit: c('a') } };
  const fila = [{ id: '1', sistema: 'ortus', acao: 'publicar', como: 'push' }, { id: '2', sistema: 'ortus-develop', acao: 'publicar', como: 'push' }];
  assert.deepEqual(pausarFila(fila, ambiente, 'ortus').map((x) => x.id), ['2']);
  const [trabalho] = aoVerRamos({ sistemas: SISTEMAS, ambientes: { ...novos(), ortus: ambiente }, pontas: { main: c('b') } });
  assert.equal(trabalho.alvo, c('b'), 'ao retomar, o que esperava volta para a fila');
  assert.equal(pausarFila([{ ...fila[0], como: 'pedido' }], ambiente, 'ortus').length, 1);
});

test('ambiente pausado espera, e ao retomar publica só o último', () => {
  const ambientes = novos();
  Object.assign(ambientes['ortus-develop'], { visto: c('a'), pausado: { quem: 'Beto' } });
  const ver = (develop) => aoVerRamos({ sistemas: SISTEMAS, ambientes, pontas: { develop } });
  assert.equal(ver(c('b')).length, 0);
  assert.equal(ver(c('d')).length, 0);
  ambientes['ortus-develop'].pausado = null;
  assert.deepEqual(ver(c('d')).map((t) => t.alvo[0]), ['d']);
});

test('o que veio pela tela leva o nome de quem mandou', () => {
  const ambientes = novos();
  Object.assign(ambientes['ortus-staging'], { visto: c('a'), enviado: { commit: c('b'), quem: 'Juliano' } });
  const [trabalho] = aoVerRamos({ sistemas: SISTEMAS, ambientes, pontas: { staging: c('b') } });
  assert.deepEqual([trabalho.como, trabalho.quem], ['envio', 'Juliano']);
});

test('fila: push novo substitui o que esperava, e voltar tira a publicação da frente', () => {
  const t = (sistema, acao, alvo) => ({ id: alvo, sistema, acao, alvo });
  let fila = [];
  for (const x of [t('ortus-develop', 'publicar', '1'), t('ortus', 'publicar', '2'), t('ortus-develop', 'publicar', '3')]) fila = enfileirar(fila, x);
  assert.deepEqual(fila.map((x) => x.alvo), ['2', '3']);
  assert.equal(proximo(fila, SISTEMAS).alvo, '2', 'a produção vai antes do develop');
  fila = enfileirar(fila, t('ortus-staging', 'voltar', '4'));
  assert.equal(proximo(fila, SISTEMAS).alvo, '4', 'voltar versão passa na frente de tudo');
  fila = enfileirar(fila, t('ortus', 'voltar', '5'));
  assert.deepEqual(fila.map((x) => x.alvo), ['3', '4', '5'], 'quem volta a produção não quer a publicação que esperava');
  assert.equal(proximo([], SISTEMAS), null);
});

test('publicar é um por vez; voltar uma versão só espera o próprio ambiente', () => {
  const publicar = { id: '1', sistema: 'ortus-staging', acao: 'publicar' };
  const voltar = { id: '2', sistema: 'ortus', acao: 'voltar' };
  const compilando = { 'ortus-develop': { acao: 'publicar' } };
  assert.equal(proximo([publicar], SISTEMAS, compilando), null, 'a máquina compila uma de cada vez');
  assert.equal(proximo([publicar, voltar], SISTEMAS, compilando).id, '2', 'a produção volta enquanto o develop compila');
  assert.equal(proximo([voltar], SISTEMAS, { ortus: { acao: 'publicar' } }), null, 'mas espera o que está em andamento nela mesma');
  assert.equal(proximo([publicar], SISTEMAS, { ortus: { acao: 'voltar' } }).id, '1');
});

test('só segue adiante o que está no ar no ambiente de origem', () => {
  assert.equal(podeSeguir({ noAr: { commit: c('a') } }, c('a')), true);
  assert.equal(podeSeguir({ noAr: { commit: c('a') } }, c('b')), false, 'falhou, está pausado ou foi voltado: ninguém testou a mais nova');
  assert.equal(podeSeguir({ noAr: null }, undefined), false);
});

test('registro: a etapa, e o motivo em uma frase', () => {
  assert.equal(etapaDe('').texto, 'Começando');
  assert.equal(etapaDe('\n== usuários e pastas\n\n== commit\nabc\n\n== site\n').texto, 'Compilando as telas');
  assert.equal(etapaDe('== commit\n== compilação\na mesma\n== banco\n').texto, 'Atualizando o banco');
  assert.equal(etapaDe('== voltar para abc1234\n').texto, 'Voltando a versão');
  assert.equal(motivoDe('== banco\nerro cru\nPAREI: uma migration falhou. O que está no ar continua\n'), 'uma migration falhou. O que está no ar continua');
  assert.equal(motivoDe('Type error: x\n\n'), 'Type error: x');
  assert.deepEqual(lerConf('# x\nTITULO="Produção"\nRAMO=main\nOUTROS_DOMINIOS=""\n'), { TITULO: 'Produção', RAMO: 'main', OUTROS_DOMINIOS: '' });
});

test('pedido da tela: só passa o que está numa lista', () => {
  const contexto = { sistemas: SISTEMAS, versoesDe: () => ['abc1234', 'abc1234.0a1b2c'] };
  const passa = (corpo) => conferirPedido({ quem: 'Beto', ...corpo }, contexto);
  const recusa = (corpo) => assert.throws(() => passa(corpo), Recusa, JSON.stringify(corpo));
  assert.equal(passa({ acao: 'voltar', sistema: 'ortus', versao: 'abc1234.0a1b2c' }).versao, 'abc1234.0a1b2c');
  assert.equal(passa({ acao: 'levar', de: 'staging', para: 'main', esperado: c('a') }).para, 'main');
  assert.equal(passa({ acao: 'trazer', de: 'main', para: 'develop', esperado: c('a') }).de, 'main');
  recusa({ acao: 'levar', de: 'develop', para: 'main', esperado: c('a') }); // sem passar pelo staging
  recusa({ acao: 'levar', de: 'main', para: 'develop', esperado: c('a') });
  recusa({ acao: 'levar', de: 'develop', para: 'staging', esperado: 'main; rm -rf /' });
  recusa({ acao: 'voltar', sistema: 'ortus', versao: 'fff0000' });
  recusa({ acao: 'voltar', sistema: 'ortus', versao: '../../etc' });
  recusa({ acao: 'publicar', sistema: 'outro' });
  recusa({ acao: 'publicar', sistema: '__proto__' });
  recusa({ acao: 'banco-do-zero', sistema: 'ortus' });
  recusa({ acao: 'apagar-tudo', sistema: 'ortus' });
  recusa({ acao: 'publicar', sistema: 'ortus', quem: '' });
  assert.throws(() => conferirPedido(null, contexto), Recusa);
});

// ------------------------------------------------------------------- git
const rodarGit = promisify(execFile);
const pastas = [];
after(() => { for (const p of pastas) fs.rmSync(p, { recursive: true, force: true }); });

/** Um "GitHub" de mentira com as três branches, a pasta de quem trabalha e o git da esteira. */
async function bancada() {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'ortus-esteira-'));
  pastas.push(pasta);
  const [la, aqui, daEsteira] = ['github.git', 'trabalho', 'esteira.git'].map((n) => path.join(pasta, n));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Gabriel', GIT_AUTHOR_EMAIL: 'g@x.test', GIT_COMMITTER_NAME: 'Gabriel', GIT_COMMITTER_EMAIL: 'g@x.test' };
  const g = async (onde, ...a) => (await rodarGit('git', ['-C', onde, ...a], { env })).stdout.trim();
  await rodarGit('git', ['init', '--quiet', '--bare', la], { env });
  await rodarGit('git', ['init', '--quiet', '-b', 'main', aqui], { env });
  await g(aqui, 'remote', 'add', 'origin', la);
  const gravar = async (arquivo, texto, assunto) => {
    fs.mkdirSync(path.dirname(path.join(aqui, arquivo)), { recursive: true });
    fs.writeFileSync(path.join(aqui, arquivo), texto);
    await g(aqui, 'add', '-A'); await g(aqui, 'commit', '--quiet', '-m', assunto);
    return g(aqui, 'rev-parse', 'HEAD');
  };
  await gravar('a.txt', '1\n2\n3\n4\n5\n', 'começo');
  for (const ramo of ['develop', 'staging']) await g(aqui, 'branch', ramo);
  await g(aqui, 'push', '--quiet', 'origin', 'main', 'develop', 'staging');
  await rodarGit('git', ['init', '--quiet', '--bare', daEsteira], { env });
  const rodar = (argumentos, { variaveis = {} } = {}) => rodarGit('git', ['-C', daEsteira, ...argumentos], { env: { ...env, ...variaveis } });
  // O primeiro endereço não responde: o segundo tem de servir.
  const git = criarGit({ rodar, enderecos: () => [`${la}-fora`, la], enderecoDeEnvio: la });
  await git.buscar();
  /** Muda para um ramo, grava, empurra e a esteira vê. */
  const trabalhar = async (ramo, arquivo, texto, assunto) => {
    await g(aqui, 'fetch', '--quiet', 'origin'); await g(aqui, 'checkout', '--quiet', '-B', ramo, `origin/${ramo}`);
    const commit = await gravar(arquivo, texto, assunto);
    await g(aqui, 'push', '--quiet', 'origin', ramo); await git.buscar();
    return commit;
  };
  return { git, g, la, aqui, trabalhar, ponta: (ramo) => g(la, 'rev-parse', ramo) };
}
const recusado = (promessa, frase) => assert.rejects(promessa, (e) => e instanceof Recusa && frase.test(e.message), String(frase));

// Cada uma tem os repositórios dela: rodam juntas.
describe('git', { concurrency: true }, () => {
  test('levar: o destino avança até a origem, e a tela sabe o que vai junto', async () => {
    const { git, trabalhar, ponta } = await bancada();
    await trabalhar('develop', 'b.txt', 'b', 'Agenda nova');
    const topo = await trabalhar('develop', 'ortus/banco/migrations/20270101_x.sql', 'select 1', 'Banco: coluna nova');
    const r = await git.relacao('develop', 'staging');
    assert.deepEqual([r.modo, r.total, r.envios.map((x) => x.assunto), r.migrations], ['direto', 2, ['Banco: coluna nova', 'Agenda nova'], ['20270101_x.sql']]);
    assert.equal(await git.levar({ de: 'develop', para: 'staging', esperado: topo, quem: 'Beto' }), topo);
    assert.equal(await ponta('staging'), topo, 'é o mesmo commit, não uma cópia');
    await git.buscar();
    assert.equal((await git.relacao('develop', 'staging')).modo, 'igual');
    await recusado(git.levar({ de: 'develop', para: 'staging', esperado: topo, quem: 'Beto' }), /já tem tudo/);
    assert.deepEqual(await git.pontas(['develop', 'staging', 'nao-existe']), { develop: topo, staging: topo });
    const antes = await ponta('main');
    assert.equal(await git.mudou(antes, topo, 'ortus/banco'), true);
    assert.equal(await git.mudou(topo, antes, 'ortus/banco'), false, 'quem já está adiante não está atrasado');
  });

  test('levar: o que mudou depois de a tela abrir não vai escondido', async () => {
    const { git, trabalhar, ponta } = await bancada();
    const visto = await trabalhar('develop', 'b.txt', 'b', 'um');
    await trabalhar('develop', 'c.txt', 'c', 'outro, que ninguém viu');
    const antes = await ponta('staging');
    await recusado(git.levar({ de: 'develop', para: 'staging', esperado: visto, quem: 'Beto' }), /mudou depois que esta tela abriu/);
    assert.equal(await ponta('staging'), antes);
  });

  test('levar depois de um pull request feito no GitHub: junta, sem perder nem repetir', async () => {
    const { git, g, aqui, trabalhar, ponta } = await bancada();
    await trabalhar('develop', 'b.txt', 'b', 'um');
    // "Merge pull request": o staging ganha um commit de junção que o develop não tem.
    await g(aqui, 'checkout', '--quiet', '-B', 'staging', 'origin/staging');
    await g(aqui, 'merge', '--quiet', '--no-ff', '-m', 'Merge pull request #1', 'develop');
    await g(aqui, 'push', '--quiet', 'origin', 'staging');
    const dois = await trabalhar('develop', 'c.txt', 'c', 'dois');
    const r = await git.relacao('develop', 'staging');
    assert.deepEqual([r.modo, r.envios.map((x) => x.assunto), r.proprios], ['juntar', ['dois'], []]);
    await git.levar({ de: 'develop', para: 'staging', esperado: dois, quem: 'Beto' });
    assert.equal(await g(aqui, 'ls-remote', 'origin', 'staging').then((l) => l.length > 0), true);
    await git.buscar();
    assert.equal(await g(aqui, 'fetch', '--quiet').then(() => g(aqui, 'diff', '--stat', 'origin/staging', 'origin/develop')), '', 'o staging fica com o conteúdo do develop');
    assert.equal(await g(aqui, 'log', '-1', '--format=%an|%ae|%s', 'origin/staging'), 'Beto|envios@ortus.digital|Envio do develop para o staging');
    assert.notEqual(await ponta('staging'), dois);
    const depois = await git.relacao('develop', 'staging');
    assert.deepEqual([depois.total, depois.proprios], [0, []], 'mesmo conteúdo: nada a levar, e nenhum aviso');
    const tres = await trabalhar('develop', 'd.txt', 'd', 'três');
    const seguinte = await git.relacao('develop', 'staging');
    assert.deepEqual([seguinte.modo, seguinte.envios.map((x) => x.assunto)], ['juntar', ['três']]);
    await git.levar({ de: 'develop', para: 'staging', esperado: tres, quem: 'Beto' });
    await g(aqui, 'fetch', '--quiet');
    assert.equal(await g(aqui, 'diff', '--stat', 'origin/staging', 'origin/develop'), '');
  });

  test('conserto feito direto na main: levar não o apaga, e "trazer" o põe no develop', async () => {
    const { git, g, aqui, trabalhar, ponta } = await bancada();
    const conserto = await trabalhar('main', 'a.txt', '1\n2\n3\n4\nCINCO\n', 'Conserto às pressas');
    const doDia = await trabalhar('develop', 'b.txt', 'b', 'Trabalho do dia');
    await git.levar({ de: 'develop', para: 'staging', esperado: doDia, quem: 'Beto' });
    await git.buscar();
    const r = await git.relacao('staging', 'main');
    assert.deepEqual([r.modo, r.proprios.map((x) => x.assunto)], ['separados', ['Conserto às pressas']]);
    await recusado(git.levar({ de: 'staging', para: 'main', esperado: doDia, quem: 'Beto' }), /tem mudança que o staging não tem/);
    assert.equal(await ponta('main'), conserto);

    await git.trazer({ de: 'main', para: 'develop', esperado: conserto, quem: 'Beto' });
    await git.buscar();
    await g(aqui, 'fetch', '--quiet');
    assert.equal(await g(aqui, 'show', 'origin/develop:a.txt'), '1\n2\n3\n4\nCINCO');
    assert.equal(await g(aqui, 'show', 'origin/develop:b.txt'), 'b');
    // E agora o caminho normal volta a andar, até a main.
    await git.levar({ de: 'develop', para: 'staging', esperado: await ponta('develop'), quem: 'Beto' });
    await git.buscar();
    await git.levar({ de: 'staging', para: 'main', esperado: await ponta('staging'), quem: 'Beto' });
    assert.equal(await ponta('main'), await ponta('develop'));
  });

  test('"Revert" feito direto na main: o envio seguinte não o desfaz escondido', async () => {
    // A mudança chegou à main como veio (avançando) ou espremida num commit só (squash): nos dois casos o revert é da main.
    for (const espremida of [false, true]) {
      const { git, g, aqui, trabalhar, ponta } = await bancada();
      const ruim = await trabalhar('develop', 'b.txt', 'com defeito', 'Mudança com defeito');
      await git.levar({ de: 'develop', para: 'staging', esperado: ruim, quem: 'Beto' });
      await g(aqui, 'fetch', '--quiet'); await g(aqui, 'checkout', '--quiet', '-B', 'main', 'origin/main');
      if (espremida) { await g(aqui, 'merge', '--quiet', '--squash', 'origin/staging'); await g(aqui, 'commit', '--quiet', '-m', 'Espremida (#7)'); } else await g(aqui, 'merge', '--quiet', '--ff-only', 'origin/staging');
      await g(aqui, 'push', '--quiet', 'origin', 'main'); await git.buscar();
      assert.equal((await git.relacao('staging', 'main')).total, 0, 'a main já tem o conteúdo');
      await g(aqui, 'revert', '--no-edit', 'HEAD'); await g(aqui, 'push', '--quiet', 'origin', 'main');
      const revertida = await ponta('main');
      const outra = await trabalhar('develop', 'c.txt', 'c', 'Outra mudança');
      await git.levar({ de: 'develop', para: 'staging', esperado: outra, quem: 'Beto' }); await git.buscar();
      const r = await git.relacao('staging', 'main');
      assert.equal(r.modo, 'separados', espremida ? 'depois de um squash' : 'depois de um avanço');
      assert.match(r.proprios.map((x) => x.assunto).join(), /Revert/);
      await recusado(git.levar({ de: 'staging', para: 'main', esperado: outra, quem: 'Beto' }), /tem mudança que o staging não tem/);
      assert.equal(await ponta('main'), revertida);
    }
  });

  test('branch recriada do zero com --force: a tela continua de pé, e nada é levado por cima', async () => {
    const { git, g, aqui, trabalhar, ponta } = await bancada();
    const topo = await trabalhar('develop', 'b.txt', 'b', 'um');
    await g(aqui, 'checkout', '--quiet', '--orphan', 'nova'); await g(aqui, 'commit', '--quiet', '-m', 'do zero'); await g(aqui, 'push', '--quiet', '--force', 'origin', 'nova:staging'); await git.buscar();
    const r = await git.relacao('develop', 'staging');
    assert.deepEqual([r.modo, r.proprios.length > 0], ['separados', true]);
    await recusado(git.levar({ de: 'develop', para: 'staging', esperado: topo, quem: 'Beto' }), /tem mudança que o develop não tem/);
    assert.notEqual(await ponta('staging'), topo);
  });

  test('trazer com as duas mexendo no mesmo trecho: diz o arquivo, e nada muda', async () => {
    const { git, trabalhar, ponta } = await bancada();
    const daMain = await trabalhar('main', 'a.txt', 'da main\n', 'main');
    const doDevelop = await trabalhar('develop', 'a.txt', 'do develop\n', 'develop');
    await recusado(git.trazer({ de: 'main', para: 'develop', esperado: daMain, quem: 'Beto' }), /mesmo trecho de a\.txt/);
    assert.equal(await ponta('develop'), doDevelop);
  });

  test('alguém empurrou no mesmo instante: o GitHub recusa, e ninguém perde o que mandou', async () => {
    const { git, g, aqui, trabalhar, ponta } = await bancada();
    const topo = await trabalhar('develop', 'b.txt', 'b', 'um');
    // Direto no GitHub, sem a esteira ver.
    await g(aqui, 'checkout', '--quiet', '-B', 'staging', 'origin/staging');
    fs.writeFileSync(path.join(aqui, 'z.txt'), 'z'); await g(aqui, 'add', '-A'); await g(aqui, 'commit', '--quiet', '-m', 'no mesmo instante');
    await g(aqui, 'push', '--quiet', 'origin', 'staging');
    const deles = await ponta('staging');
    await recusado(git.levar({ de: 'develop', para: 'staging', esperado: topo, quem: 'Beto' }), /mudou agora há pouco/);
    assert.equal(await ponta('staging'), deles);
    assert.equal(await git.podeEscrever(topo), true);
  });
});
