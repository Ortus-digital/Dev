import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lerTudo } from '@/lib/paginar.ts';

const banco = Array.from({ length: 2300 }, (_, i) => ({ id: i }));

test('lerTudo junta as páginas até acabar', async () => {
  const pedidos = [];
  const linhas = await lerTudo(async (de, ate) => {
    pedidos.push([de, ate]);
    return { data: banco.slice(de, ate + 1), error: null };
  });
  assert.equal(linhas.length, 2300);
  assert.equal(linhas.at(-1).id, 2299);
  assert.ok(pedidos.length >= 3);
});

test('lerTudo não devolve lista pela metade quando uma página falha', async () => {
  await assert.rejects(lerTudo(async (de, ate) => (
    de === 0 ? { data: banco.slice(de, ate + 1), error: null } : { data: null, error: { message: 'caiu' } }
  )));
});

test('lista maior que o limite vira aviso, nunca um total pela metade', async () => {
  await assert.rejects(
    lerTudo(async (de, ate) => ({ data: banco.slice(de, ate + 1), error: null }), { tamanho: 100, maximo: 500 }),
    /registros demais/,
  );
});

test('o código do erro do banco chega a quem escolhe a frase', async () => {
  await assert.rejects(
    lerTudo(async () => ({ data: null, error: { message: 'relation "x" does not exist', code: '42P01' } })),
    (erro) => erro.code === '42P01',
  );
});
