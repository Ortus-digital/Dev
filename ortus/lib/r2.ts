import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { CAMINHO_FOTO_PACIENTE, ehCaminhoPublico, urlProxyPublica } from '@/lib/caminhosArquivo';
import { enderecoDeTeste } from '@/lib/servicosExternos';

export function r2Configurado() {
  return Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY);
}

export function bucketPublico() {
  return process.env.R2_BUCKET_PUBLICO || 'ortus-publico';
}

export function bucketPrivado() {
  return process.env.R2_BUCKET_PRIVADO || 'ortus-privado';
}

export function bucketDe(caminho: string) {
  return ehCaminhoPublico(caminho) ? bucketPublico() : bucketPrivado();
}

/**
 * Foto de paciente enviada antes de virar privada ainda pode estar no bucket
 * público. Só a leitura autenticada e a exclusão olham para lá; a rota
 * pública nunca (ela recusa o caminho antes).
 */
function bucketDaCopiaAntiga(caminho: string) {
  if (!CAMINHO_FOTO_PACIENTE.test(caminho)) return null;
  return bucketPublico() === bucketDe(caminho) ? null : bucketPublico();
}

let cliente: S3Client | null = null;

export function clienteR2() {
  if (!r2Configurado()) throw new Error('Cloudflare R2 não está configurado.');
  if (!cliente) {
    // Fora de produção o endereço pode apontar para um S3 local de teste (caminho no lugar de subdomínio).
    const teste = enderecoDeTeste('R2');
    cliente = new S3Client({
      region: 'auto',
      endpoint: teste || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      forcePathStyle: Boolean(teste),
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  return cliente;
}

/** Sem limite, um R2 que não responde seguraria a rota até a hospedagem encerrar a função. Vale com as novas tentativas dentro. */
const prazo = () => ({ abortSignal: AbortSignal.timeout(20_000) });

export function urlPublicaR2(caminho: string) {
  const base = process.env.R2_PUBLIC_URL?.replace(/\/$/, '');
  if (!base) return urlProxyPublica(caminho);
  return `${base}/${caminho.split('/').map(encodeURIComponent).join('/')}`;
}

export function objetoAusente(err: unknown) {
  const nome = (err as { name?: string })?.name;
  return nome === 'NotFound' || nome === 'NoSuchKey';
}

/**
 * Link de envio de 60 s amarrado ao tamanho e ao tipo declarados:
 * o R2 recusa o PUT se o arquivo enviado tiver outro tamanho ou tipo.
 */
export async function urlDeEnvio(caminho: string, contentType: string, tamanho: number) {
  return getSignedUrl(clienteR2(), new PutObjectCommand({
    Bucket: bucketDe(caminho),
    Key: caminho,
    ContentType: contentType,
    ContentLength: tamanho,
  }), {
    expiresIn: 60,
    signableHeaders: new Set(['content-type', 'content-length']),
  });
}

/** Grava pelo servidor (o navegador usa `urlDeEnvio`). */
export async function gravarNoR2(caminho: string, bytes: Uint8Array, contentType: string) {
  await clienteR2().send(new PutObjectCommand({
    Bucket: bucketDe(caminho),
    Key: caminho,
    Body: bytes,
    ContentType: contentType,
    ContentLength: bytes.byteLength,
  }), prazo());
}

export async function tamanhoNoR2(caminho: string) {
  try {
    const head = await clienteR2().send(new HeadObjectCommand({ Bucket: bucketDe(caminho), Key: caminho }), prazo());
    return Number(head.ContentLength || 0);
  } catch (err) {
    if (objetoAusente(err)) return 0;
    throw err;
  }
}

async function lerDoBucket(bucket: string, caminho: string) {
  try {
    const obj = await clienteR2().send(new GetObjectCommand({ Bucket: bucket, Key: caminho }), prazo());
    const bytes = await obj.Body?.transformToByteArray();
    if (!bytes) return null;
    return { bytes, contentType: obj.ContentType || 'application/octet-stream' };
  } catch (err) {
    if (objetoAusente(err)) return null;
    throw err;
  }
}

export async function lerDoR2(caminho: string) {
  const lido = await lerDoBucket(bucketDe(caminho), caminho);
  if (lido) return lido;
  const antigo = bucketDaCopiaAntiga(caminho);
  return antigo ? lerDoBucket(antigo, caminho) : null;
}

async function apagarDoBucket(bucket: string, caminho: string) {
  try {
    await clienteR2().send(new DeleteObjectCommand({ Bucket: bucket, Key: caminho }), prazo());
  } catch (err) {
    if (!objetoAusente(err)) throw err;
  }
}

export async function apagarDoR2(caminho: string) {
  await apagarDoBucket(bucketDe(caminho), caminho);
  await apagarCopiaAntiga(caminho);
}

/** Tira do bucket público a cópia de antes de a foto do paciente virar privada. */
export async function apagarCopiaAntiga(caminho: string) {
  const antigo = bucketDaCopiaAntiga(caminho);
  if (antigo) await apagarDoBucket(antigo, caminho);
}
