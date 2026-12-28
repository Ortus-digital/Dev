// O que o vigia confere na própria máquina (a cópia diária do banco e o disco) e como a cópia por clínica fala com o
// banco. Sem banco e sem rede.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const { espacoNoDisco, problemaDaCopia, problemaDoDisco, versao } = (await import('@/api/dist/api/src/saude/maquina.js')).default;
const { BackupService } = (await import('@/api/dist/api/src/backup/backup.service.js')).default;
const { BackupController } = (await import('@/api/dist/api/src/backup/backup.controller.js')).default;
const { FiltroDeErros } = (await import('@/api/dist/api/src/comum/erros.js')).default;

const AGORA = Date.parse('2026-12-27T12:00:00Z');
const HORA = 3_600_000;

/** Uma pasta com estes arquivos: nome → { horas (idade), texto }. */
async function comPasta(arquivos, fazer) {
  const pasta = await fs.mkdtemp(path.join(os.tmpdir(), 'ortus-copias-'));
  try {
    for (const [nome, { horas, texto = 'cópia' }] of Object.entries(arquivos)) {
      await fs.writeFile(path.join(pasta, nome), texto);
      const quando = new Date(AGORA - horas * HORA);
      await fs.utimes(path.join(pasta, nome), quando, quando);
    }
    return await fazer(pasta);
  } finally {
    await fs.rm(pasta, { recursive: true, force: true });
  }
}
const problema = (arquivos) => comPasta(arquivos, (pasta) => problemaDaCopia(pasta, AGORA));

test('cópia do banco: em dia, atrasada, vazia e nenhuma', async () => {
  assert.equal(await problema({ 'ortus-2026-12-27.dump': { horas: 6 }, 'ortus-2026-12-26.dump': { horas: 30 } }), null);
  assert.equal(await problema({ 'ortus-2026-12-26.dump': { horas: 29 } }), null);
  assert.match(await problema({ 'ortus-2026-12-26.dump': { horas: 31 }, 'ortus-2026-12-25.dump': { horas: 55 } }), /última é de 31 horas/);
  assert.match(await problema({ 'ortus-2026-12-20.dump': { horas: 24 * 7 } }), /última é de 7 dias/);
  assert.match(await problema({ 'ortus-2026-12-27.dump': { horas: 6, texto: '' }, 'ortus-2026-12-26.dump': { horas: 29 } }), /vazia/);
  assert.match(await problema({}), /nenhuma cópia/);
  assert.match(await problemaDaCopia(path.join(os.tmpdir(), 'ortus-pasta-que-nao-existe'), AGORA), /não existe/);
});

test('cópia do banco: a que sai antes de publicar e a que ainda está sendo escrita não contam como a do dia', async () => {
  assert.match(await problema({ 'antes-1a2b3c4.dump': { horas: 1 } }), /nenhuma cópia/);
  assert.match(await problema({ '.ortus-2026-12-27.parcial': { horas: 0 }, 'ortus-2026-12-25.dump': { horas: 54 } }), /54 horas/);
});

test('disco: abre com menos de 10% livre e só fecha com 12%', () => {
  const com = (livre, jaAberto) => problemaDoDisco({ livre, gb: 3.14 }, jaAberto);
  assert.equal(com(0.11, false), null);
  assert.match(com(0.099, false), /só 9% livre \(3,1 GB\)/);
  assert.match(com(0.11, true), /11% livre/);
  assert.equal(com(0.12, true), null);
  assert.equal(problemaDoDisco(null, false), null);
});

test('disco: lê o de verdade, e pasta que não existe não atrapalha', async () => {
  const espaco = await espacoNoDisco([os.tmpdir(), '/pasta/que/nao/existe']);
  assert.ok(espaco.livre >= 0 && espaco.livre <= 1 && espaco.gb >= 0, JSON.stringify(espaco));
  assert.equal(await espacoNoDisco(['/pasta/que/nao/existe']), null);
});

test('versão: a do pacote e, na VM, o commit publicado', () => {
  const antes = process.env.ORTUS_COMMIT;
  try {
    delete process.env.ORTUS_COMMIT;
    assert.match(versao(), /^\d+\.\d+\.\d+$/);
    process.env.ORTUS_COMMIT = '1a2b3c4';
    assert.match(versao(), /^\d+\.\d+\.\d+\+1a2b3c4$/);
  } finally {
    if (antes === undefined) delete process.env.ORTUS_COMMIT;
    else process.env.ORTUS_COMMIT = antes;
  }
});

test('tirar e devolver a cópia: o prazo e o "tudo no mesmo instante" vêm antes da função', async () => {
  const comandos = [];
  const db = {
    executar: async (sql) => { comandos.push(sql); return 1; },
    valor: async (sql) => { comandos.push(sql.split('(')[0]); return { id: 1, linhas: 2, kb: 3 }; },
  };
  // Dentro da transação só o `db` dela: o resto (guardar) usa a outra porta.
  const banco = { transacao: (fn) => fn(db), executar: async () => 1, linha: async () => null };
  const copias = new BackupService(banco, { falha: async () => undefined });
  assert.equal((await copias.tirar('manual', null)).concluida, true);
  assert.deepEqual(comandos.splice(0), ['SET TRANSACTION ISOLATION LEVEL REPEATABLE READ', "SET LOCAL statement_timeout = '55s'", 'SELECT backup_fotografar']);
  await copias.devolver({ id: 1, clinicaId: null, pacientes: null, simular: true });
  assert.deepEqual(comandos, ['SET TRANSACTION ISOLATION LEVEL READ COMMITTED', "SET LOCAL statement_timeout = '55s'", 'SELECT backup_devolver']);
});

/** O registro de falhas, só anotando. */
const anotador = () => { const anotadas = []; return { anotadas, falha: async ({ origem }, erro) => { anotadas.push([origem, erro.message]); } }; };
const doBanco = (code, message) => Object.assign(new Error(message), { code, severity: 'ERROR' });

test('cópia que não andou porque o banco estava ocupado ou lento: a pessoa lê uma frase, e a falha fica registrada', async () => {
  for (const [codigo, frase] of [['55P03', /^O banco está ocupado/], ['57014', /^O banco demorou demais/]]) {
    const registro = anotador();
    const rota = new BackupController({ tirar: async () => { throw doBanco(codigo, 'texto do Postgres'); } }, {}, registro, {}, {});
    await assert.rejects(rota.executar({ prof: { nome: 'Dono' } }, { acao: 'criar' }), (e) => e.getStatus() === 503 && frase.test(e.getResponse().error));
    assert.deepEqual(registro.anotadas, [['api/backup', 'texto do Postgres']]);
  }
  // Recusa pensada não é falha.
  const registro = anotador();
  const rota = new BackupController({ excluir: async () => false }, {}, registro, {}, {});
  await assert.rejects(rota.executar({ prof: {} }, { acao: 'excluir', id: 1 }), (e) => e.getStatus() === 404);
  assert.equal(registro.anotadas.length, 0);
});

test('arquivo que o armazenamento cortou no meio fica registrado; aba fechada pela pessoa, não', () => {
  const cortar = (erro) => {
    const registro = anotador();
    let cortou = false;
    const resposta = { headersSent: true, destroy: () => { cortou = true; } };
    new FiltroDeErros(registro).catch(erro, { switchToHttp: () => ({ getRequest: () => ({ method: 'GET', path: '/api/armazenamento/arquivo' }), getResponse: () => resposta }) });
    assert.ok(cortou);
    return registro.anotadas;
  };
  assert.deepEqual(cortar(Object.assign(new Error('aborted'), { code: 'ECONNRESET' })), [['GET /api/armazenamento/arquivo', 'aborted']]);
  assert.deepEqual(cortar(Object.assign(new Error('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' })), []);
});
