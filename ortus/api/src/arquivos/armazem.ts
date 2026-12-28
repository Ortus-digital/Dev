import type { Readable } from 'node:stream';
import { BYTES_INSPECAO, conteudoConfere, extensaoConfere, tipoLimpo } from '@/lib/assinaturaArquivo';
import { CAMINHO_AVATAR, CAMINHO_FOTO_PACIENTE, regraDoCaminho } from '@/lib/caminhosArquivo';

/** Um arquivo aberto para leitura. Quem recebe consome o `fluxo` até o fim, ou o destrói. */
export type Arquivo = { fluxo: Readable; tamanho: number; tipo: string };

/** Por que um envio não passou na conferência. */
export type Defeito = 'ausente' | 'grande' | 'conteudo' | 'existe';

/** Onde os arquivos moram: no R2 da Cloudflare (r2.ts) ou, sem ele, no disco deste servidor (disco.ts). */
export interface Armazem {
  readonly modo: 'r2' | 'disco';
  /** Endereço em que o navegador entrega o arquivo: vale 60 s, e só para este caminho, este tipo e este tamanho. */
  enderecoDeEnvio(espera: string, tipo: string, tamanho: number, origem: string): Promise<string>;
  /** Confere o que chegou na área de espera e leva para o lugar definitivo. Até a troca, o arquivo antigo não é tocado. */
  assentar(espera: string, caminho: string, maximo: number): Promise<{ bytes: number } | { defeito: Defeito }>;
  abrir(caminho: string): Promise<Arquivo | null>;
  /** Não haver arquivo não é erro. */
  apagar(caminho: string): Promise<void>;
}

/**
 * Área de espera. O arquivo sobe para cá com um nome que só vale para este
 * envio e só vai para o lugar definitivo depois de conferido: se a troca de
 * uma foto falhar no meio, a foto antiga continua lá. Nenhuma rota de leitura
 * aceita este caminho.
 */
export const PASTA_DE_ESPERA = 'envios/';
export const caminhoDeEspera = (userId: string, caminho: string): string => `${PASTA_DE_ESPERA}${userId}/${caminho}`;

/** Só foto de perfil troca de conteúdo no mesmo endereço. Documento, foto de HOF e logo têm nome novo a cada envio. */
export const podeTrocar = (caminho: string): boolean => CAMINHO_AVATAR.test(caminho) || CAMINHO_FOTO_PACIENTE.test(caminho);

/** O começo do arquivo confirma o tipo que o caminho aceita? O navegador declara o tipo que quiser; os bytes não mentem. */
export function conteudoServe(caminho: string, inicio: Uint8Array, tipoDeclarado: string): boolean {
  const tipo = tipoLimpo(tipoDeclarado);
  return regraDoCaminho(caminho)?.tipos.has(tipo) === true && extensaoConfere(caminho, tipo) && conteudoConfere(inicio.subarray(0, BYTES_INSPECAO), tipo);
}
