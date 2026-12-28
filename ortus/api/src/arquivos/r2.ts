import type { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { tipoLimpo } from '@/lib/assinaturaArquivo';
import { ehCaminhoPublico, urlProxyPublica } from '@/lib/caminhosArquivo';
import { enderecoDeTeste } from '../comum/servicosExternos';
import { conteudoServe, type Armazem, type Arquivo } from './armazem';

export function r2Configurado(): boolean {
  return Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY);
}

const bucketPublico = () => process.env.R2_BUCKET_PUBLICO || 'ortus-publico';
const bucketPrivado = () => process.env.R2_BUCKET_PRIVADO || 'ortus-privado';
const bucketDe = (caminho: string) => (ehCaminhoPublico(caminho) ? bucketPublico() : bucketPrivado());

let cliente: S3Client | null = null;

function clienteR2(): S3Client {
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

/** Sem limite, um R2 que não responde seguraria a rota. Vale com as novas tentativas dentro. */
const PRAZO_MS = 20_000;
const prazo = () => ({ abortSignal: AbortSignal.timeout(PRAZO_MS) });

function objetoAusente(err: unknown): boolean {
  const nome = (err as { name?: string })?.name;
  return nome === 'NotFound' || nome === 'NoSuchKey';
}

export function urlPublicaR2(caminho: string): string {
  const base = process.env.R2_PUBLIC_URL?.replace(/\/$/, '');
  if (!base) return urlProxyPublica(caminho);
  return `${base}/${caminho.split('/').map(encodeURIComponent).join('/')}`;
}

/** Grava pelo servidor (o navegador usa o endereço de envio). */
export async function gravarNoR2(caminho: string, bytes: Uint8Array, contentType: string): Promise<void> {
  await clienteR2().send(new PutObjectCommand({
    Bucket: bucketDe(caminho),
    Key: caminho,
    Body: bytes,
    ContentType: contentType,
    ContentLength: bytes.byteLength,
  }), prazo());
}

async function tamanhoNoR2(caminho: string): Promise<number> {
  try {
    const head = await clienteR2().send(new HeadObjectCommand({ Bucket: bucketDe(caminho), Key: caminho }), prazo());
    return Number(head.ContentLength || 0);
  } catch (err) {
    if (objetoAusente(err)) return 0;
    throw err;
  }
}

/** Inteiro na memória. Só para arquivo pequeno: o que se confere no envio e as partes da cópia de segurança. */
export async function lerDoR2(caminho: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  try {
    const obj = await clienteR2().send(new GetObjectCommand({ Bucket: bucketDe(caminho), Key: caminho }), prazo());
    const bytes = await obj.Body?.transformToByteArray();
    return bytes ? { bytes, contentType: obj.ContentType || 'application/octet-stream' } : null;
  } catch (err) {
    if (objetoAusente(err)) return null;
    throw err;
  }
}

async function abrirNoR2(caminho: string): Promise<Arquivo | null> {
  // O prazo é para o R2 responder. Depois disso quem dita o ritmo é a internet de quem baixa.
  const corte = new AbortController();
  const relogio = setTimeout(() => corte.abort(), PRAZO_MS);
  try {
    const obj = await clienteR2().send(new GetObjectCommand({ Bucket: bucketDe(caminho), Key: caminho }), { abortSignal: corte.signal });
    if (!obj.Body) return null;
    return { fluxo: obj.Body as Readable, tamanho: Number(obj.ContentLength || 0), tipo: obj.ContentType || 'application/octet-stream' };
  } catch (err) {
    if (objetoAusente(err)) return null;
    throw err;
  } finally {
    clearTimeout(relogio);
  }
}

export async function apagarDoR2(caminho: string): Promise<void> {
  try {
    await clienteR2().send(new DeleteObjectCommand({ Bucket: bucketDe(caminho), Key: caminho }), prazo());
  } catch (err) {
    if (!objetoAusente(err)) throw err;
  }
}

export const armazemR2: Armazem = {
  modo: 'r2',

  /** O tipo e o tamanho vão na assinatura: o R2 recusa o PUT se o arquivo enviado tiver outro. */
  enderecoDeEnvio: (espera, tipo, tamanho) => getSignedUrl(clienteR2(), new PutObjectCommand({
    Bucket: bucketDe(espera),
    Key: espera,
    ContentType: tipo,
    ContentLength: tamanho,
  }), {
    expiresIn: 60,
    signableHeaders: new Set(['content-type', 'content-length']),
  }),

  async assentar(espera, caminho, maximo) {
    // Confere o tamanho antes de baixar: o limite de cada tipo é no máximo 10 MB.
    const tamanho = await tamanhoNoR2(espera);
    if (tamanho <= 0) return { defeito: 'ausente' };
    if (tamanho > maximo) return { defeito: 'grande' };
    const lido = await lerDoR2(espera);
    if (!lido) return { defeito: 'ausente' };
    if (!conteudoServe(caminho, lido.bytes, lido.contentType)) return { defeito: 'conteudo' };
    // Grava os mesmos bytes que acabou de conferir: o endereço de envio ainda vale, e o da espera pode mudar.
    await gravarNoR2(caminho, lido.bytes, tipoLimpo(lido.contentType));
    return { bytes: lido.bytes.byteLength };
  },

  abrir: abrirNoR2,

  apagar: apagarDoR2,
};
