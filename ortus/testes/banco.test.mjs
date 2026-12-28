// Os comandos que mexem no banco: em qual eles dizem que vão mexer, e o que nunca passa por banco de teste. Sem banco e sem rede.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ehBancoDeTeste, nomeDoBanco, ondeMexe } from '../scripts/_env.mjs';
import { rodar, temRegistro } from '../scripts/_migrations.mjs';
import { enderecoLocal } from '../../_ambiente-teste/montar-postgres.mjs';
import { leitores } from '@/api/src/banco/tipos';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TESTE = 'postgresql://postgres:x@127.0.0.1:54322/ortus';
const PRODUCAO = 'postgresql://ortus_dono:x@127.0.0.1:5432/ortus';

test('o banco de verdade também está nesta máquina, e não se confunde com o de teste', () => {
  assert.equal(ehBancoDeTeste(TESTE), true);
  assert.equal(ehBancoDeTeste(PRODUCAO), false);
  assert.equal(ehBancoDeTeste('postgresql://ortus_api:x@localhost:5432/ortus'), false);
  assert.equal(ehBancoDeTeste('postgresql://postgres:x@banco.invalid:5432/ortus'), false);
  assert.equal(ehBancoDeTeste('postgresql:///ortus?host=/var/run/postgresql'), false);
  assert.equal(ehBancoDeTeste('isto não é um endereço'), false);
});

test('o comando diz em que banco mexe, sem mostrar a senha', () => {
  assert.equal(ondeMexe(PRODUCAO), 'ortus em 127.0.0.1');
  assert.equal(ondeMexe(TESTE), 'ortus em 127.0.0.1 (teste)');
  assert.equal(nomeDoBanco(PRODUCAO), 'ortus');
  assert.equal(ondeMexe('isto não é um endereço'), '(desconhecido)');
});

test('sem teclado e sem o nome do banco, nada muda no banco de verdade', () => {
  for (const comando of [['conta.mjs', 'link', '--email=a@b.test'], ['conta.mjs', 'link', '--email=a@b.test', '--banco=outro']]) {
    const [script, ...opcoes] = comando;
    const r = spawnSync(process.execPath, [path.join('scripts', script), ...opcoes], {
      cwd: APP, encoding: 'utf8', input: '', env: { ...process.env, DATABASE_URL: PRODUCAO, NEXT_PUBLIC_APP_URL: 'https://ortus.test' },
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Nada foi mudado/);
    assert.ok(!r.stdout.includes('acesso?token'));
  }
});

test('os testes que apagam o banco só aceitam o superusuário do servidor de teste', () => {
  assert.equal(enderecoLocal(TESTE).database, 'ortus');
  assert.throws(() => enderecoLocal(PRODUCAO), /servidor de teste/);
  assert.throws(() => enderecoLocal('postgresql://postgres:x@banco.invalid:5432/ortus'), /127\.0\.0\.1/);
});

test('migration nova que esqueceu de se anotar não é pulada, e a ferramenta anota por ela', async () => {
  // Pulada, o código novo iria ao ar num banco sem a mudança, e nada avisaria.
  assert.ok(temRegistro('20991231_qualquer.sql'));
  assert.ok(temRegistro('20260729_lembretes_horarios_recebimento.sql'));
  assert.ok(!temRegistro('20261002_paciente_foto.sql'));
  const pedidos = [];
  await rodar({ query: async (sql, valores) => { pedidos.push([sql, valores]); } }, '20261227_backup.sql');
  assert.equal(pedidos.length, 2);
  assert.match(pedidos[1][0], /INSERT INTO public\.ortus_schema_migrations/);
  assert.deepEqual(pedidos[1][1], ['20261227_backup']);
});

test('o que o Postgres devolve chega como apareceria em JSON, sozinho ou em lista', () => {
  const ler = (tipo, escrito) => leitores.getTypeParser(tipo)(escrito);
  assert.equal(ler(20, '9007199254740'), 9007199254740); // bigint
  assert.equal(ler(1700, '12.50'), 12.5); // numeric
  assert.equal(ler(1082, '2026-12-27'), '2026-12-27'); // date
  assert.equal(ler(1184, '2026-12-27 20:04:50.34+00'), '2026-12-27T20:04:50.34+00:00'); // timestamptz
  assert.deepEqual(ler(1016, '{1,2,NULL}'), [1, 2, null]);
  assert.deepEqual(ler(1016, '{}'), []);
  assert.deepEqual(ler(1231, '{10.00,0.5}'), [10, 0.5]);
  assert.deepEqual(ler(1182, '{2026-12-27}'), ['2026-12-27']);
  assert.deepEqual(ler(1185, '{"2026-12-27 20:04:50+00",NULL}'), ['2026-12-27T20:04:50+00:00', null]);
});
