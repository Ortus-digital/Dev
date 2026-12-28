#!/usr/bin/env node
/**
 * ORTUS — Leva os arquivos da pasta do servidor para o Cloudflare R2.
 *
 * Com as variáveis do R2 preenchidas, a API passa a olhar só para lá. Para ninguém ficar sem foto nem documento:
 *   1. preencha as R2_* em /etc/ortus/api.env, sem reiniciar;
 *   2. rode isto com --aplicar: copia tudo e confere o tamanho de cada cópia;
 *   3. reinicie a API (sudo systemctl restart ortus-api);
 *   4. rode de novo: leva o que chegou entre o passo 2 e o 3.
 * Nada é apagado da pasta. O que já está no R2 com o mesmo tamanho é pulado, então repetir não custa nada.
 *
 * Sem parâmetros: só conta o que faria.
 *   sudo bash deploy/comando.sh ortus arquivos:r2 --aplicar
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { env, exigir } from './_env.mjs';

const APLICAR = process.argv.includes('--aplicar');
const JUNTOS = 4;
const TIPOS = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf', txt: 'text/plain',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

exigir('ORTUS_ARQUIVOS_PASTA', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY');
const pasta = path.resolve(env('ORTUS_ARQUIVOS_PASTA'));
const teste = process.env.NODE_ENV !== 'production' ? env('ORTUS_TESTE_URL_R2').replace(/\/$/, '') : '';
const s3 = new S3Client({
  region: 'auto',
  endpoint: teste || `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
  forcePathStyle: Boolean(teste),
  credentials: { accessKeyId: env('R2_ACCESS_KEY_ID'), secretAccessKey: env('R2_SECRET_ACCESS_KEY') },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});
/** Logotipo e foto de perfil da equipe abrem sem login; o resto é de paciente (api/src/arquivos/r2.ts). */
const bucketDe = (caminho) => (/^(clinicas|avatares)\//.test(caminho) ? env('R2_BUCKET_PUBLICO') || 'ortus-publico' : env('R2_BUCKET_PRIVADO') || 'ortus-privado');

/** Quantos bytes há no R2 com este nome. -1 = nada. */
async function noR2(caminho) {
  try {
    return Number((await s3.send(new HeadObjectCommand({ Bucket: bucketDe(caminho), Key: caminho }))).ContentLength ?? 0);
  } catch (erro) {
    if (erro?.name === 'NotFound' || erro?.$metadata?.httpStatusCode === 404) return -1;
    throw erro;
  }
}

const itens = (await fs.readdir(pasta, { recursive: true, withFileTypes: true }))
  .filter((item) => item.isFile())
  .map((item) => path.relative(pasta, path.join(item.parentPath, item.name)).split(path.sep).join('/'))
  // A área de espera guarda envio que ainda não foi conferido.
  .filter((caminho) => /^(clinicas|avatares|pacientes)\//.test(caminho) && !caminho.endsWith('.parcial'));

const conta = { levados: 0, ja: 0, faltam: 0, falhas: 0 };
async function levar(caminho) {
  const inteiro = path.join(pasta, caminho);
  const { size } = await fs.stat(inteiro);
  if ((await noR2(caminho)) === size) { conta.ja += 1; return; }
  if (!APLICAR) { conta.faltam += 1; return; }
  await s3.send(new PutObjectCommand({
    Bucket: bucketDe(caminho), Key: caminho, Body: await fs.readFile(inteiro), ContentLength: size,
    ContentType: TIPOS[path.extname(caminho).slice(1).toLowerCase()] ?? 'application/octet-stream',
  }));
  if ((await noR2(caminho)) !== size) throw new Error('a cópia ficou com outro tamanho');
  conta.levados += 1;
}

console.log(`${itens.length} arquivo(s) em ${pasta}${APLICAR ? '' : ' (só contando: nada é copiado sem --aplicar)'}`);
const fila = [...itens];
await Promise.all(Array.from({ length: JUNTOS }, async () => {
  for (let caminho = fila.shift(); caminho; caminho = fila.shift()) {
    try {
      await levar(caminho);
    } catch (erro) {
      conta.falhas += 1;
      // Sem o nome inteiro: ele traz o número do paciente.
      console.error(`falhou um arquivo de ${caminho.split('/')[0]}/: ${erro.message}`);
    }
  }
}));
console.log(APLICAR
  ? `levados: ${conta.levados}; já estavam lá: ${conta.ja}; falharam: ${conta.falhas}`
  : `faltam levar: ${conta.faltam}; já estão lá: ${conta.ja}; falharam: ${conta.falhas}`);
process.exitCode = conta.falhas ? 1 : 0;
