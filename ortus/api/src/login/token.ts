import { createHash, randomBytes } from 'node:crypto';

/** Segredo de uso único (chave que renova o login, link do e-mail): 256 bits ao acaso. */
export const novoSegredo = (): string => randomBytes(32).toString('base64url');

/** O que se guarda dele. Quem ler o banco não consegue usar: do resumo não se volta ao segredo. */
export const resumir = (segredo: string): string => createHash('sha256').update(segredo).digest('hex');

/** Quanto dura o passe que vai em cada pedido. Vencido, a tela troca a chave por outro sem a pessoa perceber. */
export const PASSE_SEGUNDOS = 60 * 60;

/** Aparelho sem uso por este tempo pede a senha de novo. */
export const DIAS_SEM_USO = 60;

/**
 * Quanto tempo a mesma chave ainda é aceita depois de trocada. Duas abas que
 * renovam juntas, ou a resposta que se perde no caminho, não são roubo.
 */
export const FOLGA_DA_TROCA_SEGUNDOS = 60;

export const SENHA_MINIMA = 8;
/** O bcrypt só lê os primeiros 72 bytes: o resto da senha não valeria nada, sem ninguém saber. */
export const SENHA_MAXIMA_BYTES = 72;
