#!/usr/bin/env node
/**
 * ORTUS — Arquivos que sobraram no armazenamento (R2 ou a pasta do servidor).
 *
 * Sobra é: arquivo de paciente que não existe mais no banco
 * (pacientes/<uuid>/...), arquivo da pasta legado/ que nenhuma linha do banco
 * cita e envio de mais de um dia que ninguém confirmou.
 *
 * Sem parâmetros: só lista (nada é apagado).
 *   npm run db:orfaos
 *   npm run db:orfaos -- --apagar --banco=<nome do banco mostrado>
 *
 * Variáveis: DATABASE_URL (o login `…_dono`) e as R2_* ou ORTUS_ARQUIVOS_PASTA. Na VM:
 *   sudo bash deploy/comando.sh ortus db:orfaos
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { DeleteObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { conexaoPg, env, exigir, ondeMexe } from './_env.mjs';
import { confirmarBanco } from './_migrations.mjs';

const APAGAR = process.argv.includes('--apagar');
const DIA_MS = 24 * 60 * 60 * 1000;
const DE_PACIENTE = /^pacientes\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//;

/** Por que este arquivo é sobra, ou null. */
export function motivoDaSobra({ caminho, em }, { pacientes, citados, agora = Date.now() }) {
  const paciente = DE_PACIENTE.exec(caminho)?.[1];
  if (paciente) return pacientes.has(paciente) ? null : 'o paciente não existe mais';
  if (caminho.startsWith('envios/')) return agora - em > DIA_MS ? 'envio que ninguém confirmou' : null;
  if (!caminho.startsWith('legado/')) return null;
  const citado = [...citados].some((c) => c === caminho || c.endsWith(`/${caminho}`) || c.includes(`/${caminho}?`));
  return citado ? null : 'pasta legado, e nada no banco aponta para ele';
}

/**
 * O banco e os arquivos são do mesmo lugar? O banco guarda o caminho de cada arquivo: no par certo, quase todos estão
 * lá. Com o banco de um sistema e os arquivos de outro, todo arquivo de paciente pareceria sobra.
 */
export function doMesmoLugar(registrados, arquivos) {
  const nomes = new Set(arquivos.map((a) => a.caminho));
  const achados = registrados.filter((caminho) => nomes.has(caminho)).length;
  return achados > 0 && achados >= registrados.length / 2;
}

function noR2() {
  const teste = process.env.NODE_ENV !== 'production' ? env('ORTUS_TESTE_URL_R2') : '';
  const s3 = new S3Client({
    region: 'auto',
    endpoint: teste || `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    forcePathStyle: Boolean(teste),
    credentials: { accessKeyId: env('R2_ACCESS_KEY_ID'), secretAccessKey: env('R2_SECRET_ACCESS_KEY') },
  });
  const buckets = [...new Set([env('R2_BUCKET_PUBLICO') || 'ortus-publico', env('R2_BUCKET_PRIVADO') || 'ortus-privado'])];
  return {
    onde: `R2 (${buckets.join(' e ')})`,
    async listar() {
      const saida = [];
      for (const bucket of buckets) {
        let token;
        do {
          const r = await s3.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token, MaxKeys: 1000 }));
          for (const o of r.Contents || []) saida.push({ caminho: o.Key, em: new Date(o.LastModified).getTime(), bucket });
          token = r.IsTruncated ? r.NextContinuationToken : undefined;
        } while (token);
      }
      return saida;
    },
    apagar: ({ bucket, caminho }) => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: caminho })),
  };
}

const noDisco = (pasta) => ({
  onde: `a pasta ${pasta}`,
  async listar() {
    const itens = await fs.readdir(pasta, { recursive: true, withFileTypes: true });
    return Promise.all(itens.filter((item) => item.isFile()).map(async (item) => {
      const inteiro = path.join(item.parentPath, item.name);
      return { caminho: path.relative(pasta, inteiro).split(path.sep).join('/'), em: (await fs.stat(inteiro)).mtimeMs };
    }));
  },
  apagar: ({ caminho }) => fs.rm(path.join(pasta, caminho)),
});

/** O mesmo que a API usa, escolhido do mesmo jeito (api/src/arquivos). */
function abrirArmazem() {
  if (['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'].every((nome) => env(nome))) return noR2();
  return noDisco(exigir('ORTUS_ARQUIVOS_PASTA').ORTUS_ARQUIVOS_PASTA);
}

async function principal(db, armazem) {
  const coluna = async (sql) => (await db.query(sql)).rows.map((linha) => linha.c);
  const pacientes = new Set(await coluna('SELECT id::text AS c FROM public.pacientes'));
  const registrados = await coluna(`SELECT caminho AS c FROM public.armazenamento_objetos WHERE confirmado AND caminho ~ '^(pacientes|clinicas|avatares)/'`);
  const citados = new Set([
    ...registrados,
    ...await coluna('SELECT storage_path AS c FROM public.paciente_documentos WHERE storage_path IS NOT NULL'),
    ...await coluna('SELECT foto_url AS c FROM public.pacientes WHERE foto_url IS NOT NULL'),
  ]);

  const arquivos = await armazem.listar();
  if (arquivos.length && !doMesmoLugar(registrados, arquivos)) {
    console.error(`O banco e os arquivos não parecem ser do mesmo lugar: quase nada do que ele registrou (${registrados.length}) está entre os ${arquivos.length} arquivos. Nada foi feito: acerte as variáveis e rode de novo.`);
    return 2;
  }
  const conhecidos = new Set(registrados);
  const semRegistro = arquivos.filter((a) => /^(pacientes|clinicas|avatares)\//.test(a.caminho) && !conhecidos.has(a.caminho)).length;
  if (semRegistro) console.log(`${semRegistro} arquivo(s) sem registro em armazenamento_objetos: não contam na cota, e no R2 o logotipo e a foto de perfil não abrem.\n`);
  const sobras = arquivos.map((a) => ({ ...a, motivo: motivoDaSobra(a, { pacientes, citados }) })).filter((a) => a.motivo);
  if (!sobras.length) {
    console.log(`Nenhuma sobra entre ${arquivos.length} arquivo(s).`);
    return 0;
  }
  console.log(`${sobras.length} sobra(s) entre ${arquivos.length} arquivo(s):`);
  for (const a of sobras) console.log(`  ${a.caminho} — ${a.motivo}`);
  if (!APAGAR) {
    console.log('\nNada foi apagado. Para apagar, rode de novo com --apagar.');
    return 0;
  }

  let apagados = 0;
  for (const a of sobras) {
    try {
      await armazem.apagar(a);
      // Sem isto o arquivo continuaria contando no espaço da clínica.
      await db.query('DELETE FROM public.armazenamento_objetos WHERE caminho = $1', [a.caminho]);
      apagados += 1;
    } catch (e) {
      console.warn(`  não apagou ${a.caminho}: ${e.message}`);
    }
  }
  console.log(`\n${apagados} de ${sobras.length} apagados.`);
  return apagados === sobras.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  exigir('DATABASE_URL');
  const armazem = abrirArmazem();
  console.log(`Banco: ${ondeMexe()}\nArquivos: ${armazem.onde}\n${APAGAR ? 'MODO: APAGAR' : 'MODO: só lista (nada é apagado)'}\n`);
  if (APAGAR && !(await confirmarBanco())) {
    console.error('Nada foi apagado: o nome do banco não confere.');
    process.exit(1);
  }
  const db = new pg.Client(conexaoPg());
  await db.connect();
  try {
    process.exitCode = await principal(db, armazem);
  } catch (e) {
    console.error('ERRO:', e.message);
    process.exitCode = 1;
  } finally {
    await db.end().catch(() => undefined);
  }
}
