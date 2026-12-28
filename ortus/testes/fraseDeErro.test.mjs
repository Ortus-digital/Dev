import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bancoDesatualizado, ehModoConsulta, fraseDeErro, FRASE_BANCO_DESATUALIZADO, FRASE_MODO_CONSULTA } from '@/lib/fraseDeErro.ts';

const PADRAO = 'Não foi possível salvar.';

test('a frase que o banco escreveu para a pessoa passa, com ou sem permissão no meio', () => {
  const recusa = 'Só quem administra esta unidade pode retirar o acesso.';
  assert.equal(fraseDeErro({ code: '42501', message: recusa }, PADRAO), recusa);
  assert.equal(fraseDeErro({ code: 'P0001', message: 'Este horário já está ocupado.', hint: 'horario_ocupado' }, PADRAO), 'Este horário já está ocupado.');
});

test('texto técnico nunca chega à tela', () => {
  const sem = 'Você não tem permissão para fazer isso nesta clínica.';
  assert.equal(fraseDeErro({ code: '42501', message: 'new row violates row-level security policy for table "pacientes"' }, PADRAO), sem);
  assert.equal(fraseDeErro({ code: '42501', message: 'permission denied for function backup_devolver' }, PADRAO), sem);
  assert.equal(fraseDeErro({ code: 'P0001', message: 'null value in column "x" violates not-null constraint' }, PADRAO), PADRAO);
  assert.equal(fraseDeErro({ code: '23505', message: 'duplicate key value violates unique constraint "x"' }, PADRAO), PADRAO);
  assert.equal(fraseDeErro({ code: '22P02', message: 'invalid input syntax for type uuid: "x"' }, PADRAO), PADRAO);
});

test('sem internet e sem login têm a frase que diz o que fazer', () => {
  const semRede = 'Sem conexão com o servidor. Confira a internet e tente de novo.';
  assert.equal(fraseDeErro(new TypeError('Failed to fetch'), PADRAO), semRede);
  assert.equal(fraseDeErro({ code: 'rede', message: 'The operation timed out.' }, PADRAO), semRede);
  assert.equal(fraseDeErro({ code: 'sem_login', message: 'Entre para continuar.' }, PADRAO), 'Sua sessão expirou. Entre de novo para continuar.');
});

test('banco sem a atualização tem uma frase só, na leitura e na gravação', () => {
  for (const code of ['42883', '42703', '42P01', 'sem_ligacao']) {
    assert.equal(bancoDesatualizado({ code }), true);
    assert.equal(fraseDeErro({ code, message: 'function public.x() does not exist' }, PADRAO), FRASE_BANCO_DESATUALIZADO);
  }
  assert.equal(bancoDesatualizado({ code: '42501' }), false);
  assert.equal(bancoDesatualizado(null), false);
});

test('modo de consulta vale antes de tudo', () => {
  assert.equal(ehModoConsulta({ code: 'PT402' }), true);
  assert.equal(fraseDeErro({ code: 'PT402' }, PADRAO), FRASE_MODO_CONSULTA);
});

test('texto que não cabe na coluna diz o que fazer, em vez de culpar a internet', () => {
  assert.match(fraseDeErro({ code: '22001', message: 'value too long for type character varying(255)' }, PADRAO), /longo demais/);
  assert.match(fraseDeErro({ code: '22003', message: 'numeric field overflow' }, PADRAO), /grande demais/);
});
