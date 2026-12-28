import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import pacote from '@/package.json';

/**
 * O que o vigia confere na própria máquina: a cópia diária do banco inteiro e
 * o espaço em disco. Sem banco e sem rede.
 */

/** Onde o timer da VM deixa a cópia diária do banco (deploy/copiar-banco.sh). */
export const pastaDasCopias = (): string => process.env.ORTUS_BACKUP_PASTA || '/var/lib/ortus/backup';

const HORA_MS = 3_600_000;
/** Uma por dia, com folga para a que demora ou atrasa. */
const COPIA_ATRASA_HORAS = 30;
/** O alerta abre abaixo de 10% e só fecha com 12%, para não abrir e fechar a cada conferência. */
const DISCO_ABRE = 0.10;
const DISCO_FECHA = 0.12;

/** A versão no ar: a do package.json e, na VM, o commit publicado. */
export const versao = (): string => [pacote.version, (process.env.ORTUS_COMMIT || '').trim()].filter(Boolean).join('+');

/**
 * O que há de errado com a cópia diária, ou `null`. O nome diz o dia
 * (`<banco>-AAAA-MM-DD.dump`); a que sai antes de cada publicação não conta,
 * porque não diz se o timer está rodando. A API vê nome, data e tamanho, nunca
 * o conteúdo.
 */
export async function problemaDaCopia(pasta: string, agora: number): Promise<string | null> {
  let nomes: string[];
  try {
    nomes = await fs.readdir(pasta);
  } catch (erro) {
    return (erro as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'a pasta das cópias não existe neste servidor.'
      : 'a API não consegue olhar a pasta das cópias. Confira a permissão dela.';
  }
  const copias = await Promise.all(nomes.filter((nome) => /-\d{4}-\d{2}-\d{2}\.dump$/.test(nome)).map((nome) => fs.stat(path.join(pasta, nome)).catch(() => null)));
  const ultima = copias.reduce((nova, copia) => (copia && copia.mtimeMs > (nova?.mtimeMs ?? 0) ? copia : nova), null);
  if (!ultima) return 'nenhuma cópia até agora.';
  const horas = Math.floor((agora - ultima.mtimeMs) / HORA_MS);
  if (horas >= COPIA_ATRASA_HORAS) return `a última é de ${horas < 72 ? `${horas} horas` : `${Math.floor(horas / 24)} dias`} atrás.`;
  return ultima.size > 0 ? null : 'a última saiu vazia.';
}

/** Quanto sobra no disco mais cheio entre os destas pastas. As que não existem não contam. */
export async function espacoNoDisco(pastas: string[]): Promise<{ livre: number; gb: number } | null> {
  let menor: { livre: number; gb: number } | null = null;
  for (const pasta of pastas) {
    const disco = await fs.statfs(pasta).catch(() => null);
    if (!disco?.blocks) continue;
    const livre = disco.bavail / disco.blocks;
    if (!menor || livre < menor.livre) menor = { livre, gb: (disco.bavail * disco.bsize) / 1_000_000_000 };
  }
  return menor;
}

export function problemaDoDisco(espaco: { livre: number; gb: number } | null, jaAberto: boolean): string | null {
  if (!espaco || espaco.livre >= (jaAberto ? DISCO_FECHA : DISCO_ABRE)) return null;
  return `só ${Math.floor(espaco.livre * 100)}% livre (${espaco.gb.toFixed(1).replace('.', ',')} GB). Cheio, o banco para de gravar e todas as clínicas param: apague o que sobra ou aumente o disco.`;
}

/** A API consegue gravar aqui? */
export async function aceitaGravar(pasta: string): Promise<boolean> {
  return fs.access(pasta, constants.W_OK | constants.X_OK).then(() => true, () => false);
}
