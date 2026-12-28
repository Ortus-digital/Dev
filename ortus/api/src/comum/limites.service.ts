import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { BancoService } from '../banco/banco.service';

// Sem segredo configurado (só em desenvolvimento), o sal é aleatório por processo:
// nunca um valor fixo, que permitiria desfazer o hash do IP por força bruta.
const SAL = process.env.CRON_SECRET || process.env.ORTUS_JWT_SEGREDO || randomBytes(32).toString('hex');

const resumo = (tipo: string, valor: string) => createHash('sha256').update(`${SAL}|${tipo}|${valor}`).digest('hex').slice(0, 32);

/** Endereço para limite: IPv4 inteiro; IPv6 pelo bloco /64 (quem tem o bloco troca o fim à vontade). */
export function blocoDoEndereco(ip: string): string {
  let a = String(ip || '').trim().toLowerCase();
  if (a.startsWith('[')) a = a.slice(1, a.includes(']') ? a.indexOf(']') : undefined);
  const mapeado = a.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapeado) return mapeado[1];
  if (!a.includes(':')) return a || 'desconhecido';
  a = a.split('%')[0];
  const [cabeca, cauda] = a.split('::');
  const partes = (s?: string) => (s ? s.split(':').filter(Boolean) : []);
  const inicio = partes(cabeca);
  const fim = cauda === undefined ? [] : partes(cauda);
  const zeros = a.includes('::') ? Math.max(0, 8 - inicio.length - fim.length) : 0;
  const grupos = [...inicio, ...Array<string>(zeros).fill('0'), ...fim];
  return `${grupos.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/**
 * Resumo (hash com segredo) de quem pede: o endereço em si não fica guardado.
 * A API só escuta neste computador, então `X-Real-IP` é sempre o que o Nginx
 * da casa escreveu, e não o que o visitante mandou.
 */
export function resumoDaOrigem(req: Request): string {
  const cabecalho = (nome: string) => String(req.headers[nome] ?? '').split(',')[0].trim();
  return resumo('ip', blocoDoEndereco(cabecalho('x-real-ip') || cabecalho('x-forwarded-for') || req.socket.remoteAddress || ''));
}

/** Resumo de um e-mail para chave de limite. */
export const resumoDoEmail = (email: string): string => resumo('email', String(email || '').trim().toLowerCase());

/** Quantas vezes algo pode acontecer num período: tentativas de entrar, e-mails pedidos, compras abertas. */
@Injectable()
export class LimitesService {
  constructor(private readonly banco: BancoService) {}

  /**
   * Conta uma tentativa. `false` = passou do limite. A conta e o registro são
   * uma operação só no banco: pedidos ao mesmo tempo não passam juntos.
   */
  async consumir(chave: string, maximo: number, janelaSegundos: number): Promise<boolean> {
    return (await this.banco.valor<boolean>('SELECT limite_publico_consumir($1, $2, $3)', [chave.slice(0, 120), maximo, janelaSegundos])) === true;
  }

  /** Tira uma tentativa da conta de cada chave: a que deu certo não gasta o limite. */
  async devolver(chaves: string[]): Promise<void> {
    await this.banco.executar(
      'DELETE FROM limites_publicos WHERE id IN (SELECT max(id) FROM limites_publicos WHERE chave = ANY ($1) GROUP BY chave)',
      [chaves.map((chave) => chave.slice(0, 120))],
    );
  }
}
