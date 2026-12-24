// Os comandos que mexem no banco: que projeto eles dizem que vão mudar, e a recusa quando banco e arquivos não são do mesmo. Sem banco e sem rede.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projectRef } from '../scripts/_env.mjs';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://projetodosite.supabase.co';

/** Vazio aqui vale mais que o .env.local de quem roda o teste. */
const ambiente = (extra) => ({ DATABASE_URL: '', NEXT_PUBLIC_SUPABASE_URL: '', SUPABASE_PROJECT_REF: '', ...extra });
const nome = (extra) => { Object.assign(process.env, ambiente(extra)); return projectRef(); };

test('o nome do projeto é o do banco que vai mudar, e não o do endereço do site', () => {
  assert.equal(nome({ DATABASE_URL: 'postgresql://postgres.projetodobanco:x@pooler.invalid:6543/postgres', NEXT_PUBLIC_SUPABASE_URL: SITE, SUPABASE_PROJECT_REF: 'projetodosite' }), 'projetodobanco');
  assert.equal(nome({ DATABASE_URL: 'postgresql://postgres:x@db.projetodobanco.supabase.co:5432/postgres', NEXT_PUBLIC_SUPABASE_URL: SITE }), 'projetodobanco');
  assert.equal(nome({ DATABASE_URL: 'postgresql://postgres.projetodobanco:x@pooler.invalid:6543/postgres', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' }), 'projetodobanco', 'site de teste e banco de verdade');
  assert.equal(nome({ DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', NEXT_PUBLIC_SUPABASE_URL: SITE }), 'local (ambiente de teste)', 'site de verdade e banco de teste');
});

test('quando o endereço do banco não diz o projeto, vale o que foi configurado', () => {
  const banco = 'postgresql://postgres:x@banco.invalid:5432/postgres';
  assert.equal(nome({ DATABASE_URL: banco, SUPABASE_PROJECT_REF: 'configurado', NEXT_PUBLIC_SUPABASE_URL: SITE }), 'configurado');
  assert.equal(nome({ DATABASE_URL: banco, NEXT_PUBLIC_SUPABASE_URL: SITE }), 'projetodosite');
  assert.equal(nome({ DATABASE_URL: 'isto não é um endereço' }), '(desconhecido)');
});

test('os comandos que apagam recusam banco de um projeto com arquivos de outro', () => {
  for (const [comando, ...opcoes] of [['limpar-orfaos.mjs'], ['limpar-orfaos.mjs', '--apagar', '--projeto=projetodobanco'], ['clean-db.mjs', '--apagar', '--projeto=projetodobanco', '--manter=dono@exemplo.invalid']]) {
    const r = spawnSync(process.execPath, [path.join('scripts', comando), ...opcoes], {
      cwd: APP, encoding: 'utf8',
      env: { ...process.env, ...ambiente({ DATABASE_URL: 'postgresql://postgres.projetodobanco:x@pooler.invalid:6543/postgres', NEXT_PUBLIC_SUPABASE_URL: SITE }), SUPABASE_SERVICE_ROLE_KEY: 'x', R2_ACCOUNT_ID: '' },
    });
    assert.equal(r.status, 2, `${comando}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /projetodobanco.*projetodosite.*Nada foi feito/s);
  }
});
