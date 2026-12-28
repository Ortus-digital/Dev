import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { ERRO_INTERNO } from '@/lib/registro';
import type { PedidoComPessoa } from '../login/pessoa';
import { RegistroService } from './registro.service';

/** O que a tela recebe quando algo não deu certo. `error` e `erro` repetem a frase: as telas leem uma das duas. */
export type CorpoDeErro = { error: string; erro: string; message: string; code?: string; hint?: string | null };

/**
 * Recusa com a frase que a pessoa vai ler.
 *
 *   throw new Recusa(403, 'Você não tem acesso a esta clínica.');
 */
export class Recusa extends HttpException {
  constructor(status: number, frase: string, extra: Record<string, unknown> = {}) {
    super({ error: frase, erro: frase, message: frase, ...extra }, status);
  }
}

type ErroDoBanco = Error & { code: string; hint?: string; severity?: string };

/** Erro que o Postgres devolveu (e não um defeito do nosso código com um `code` qualquer). */
export const ehErroDoBanco = (erro: unknown): erro is ErroDoBanco =>
  erro instanceof Error && /^[0-9A-Z]{5}$/.test(String((erro as ErroDoBanco).code ?? '')) && Boolean((erro as ErroDoBanco).severity);

/** O status de cada erro do Postgres. As funções do Ortus pedem o próprio com o código `PTxyz` (402 é o modo de consulta). */
export function statusDoErro(codigo: string): number {
  const pedido = /^PT([45]\d{2})$/.exec(codigo);
  if (pedido) return Number(pedido[1]);
  if (codigo === '42501') return 403;
  if (codigo === '23503' || codigo === '23505') return 409;
  if (codigo === 'P0002') return 404;
  if (codigo === '57014') return 504; // passou do prazo
  // Conexão, falta de recurso, defeito do servidor, e o impasse ou a trava entre duas gravações (40, 55): repetir costuma resolver.
  if (/^(08|40|53|55|57|58|XX)/.test(codigo)) return 503;
  // Coluna, tabela ou função que não existe, SQL mal escrito: defeito nosso, e tem de aparecer nas falhas.
  if (codigo.startsWith('42')) return 500;
  return 400;
}

/** Texto que o Postgres escreve sozinho: não é frase para a pessoa. */
const TECNICO = /row-level security|permission denied|must be owner|violates|constraint|syntax|null value|duplicate key|invalid input|does not exist|[{}"]/i;

/**
 * O erro do banco como a tela o conhece: o código, a mensagem e a dica. O
 * detalhe fica de fora, porque repete a linha recusada (nome, CPF, telefone).
 */
export function corpoDoBanco(erro: ErroDoBanco): CorpoDeErro {
  const paraPessoa = ['P0001', '22023', '42501'].includes(erro.code) || erro.code.startsWith('PT');
  const frase = paraPessoa && !TECNICO.test(erro.message) ? erro.message : ERRO_INTERNO;
  return { error: frase, erro: frase, message: erro.message, code: erro.code, hint: erro.hint ?? null };
}

/** Último recurso de todas as rotas: nada de pilha de erro nem texto cru para o navegador. */
@Catch()
export class FiltroDeErros implements ExceptionFilter {
  constructor(private readonly registro: RegistroService) {}

  catch(erro: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const pedido = http.getRequest<PedidoComPessoa>();
    const resposta = http.getResponse<Response>();
    const origem = `${pedido.method} ${pedido.route?.path ?? pedido.path}`.slice(0, 120);
    // A resposta já começou a sair (um arquivo, por exemplo): só resta cortar. Quem fechou a aba no meio não é falha; o
    // armazenamento que caiu no meio, sim.
    if (resposta.headersSent) {
      if ((erro as { code?: string } | null)?.code !== 'ERR_STREAM_PREMATURE_CLOSE') void this.registro.falha({ origem }, erro);
      resposta.destroy();
      return;
    }
    const { status, corpo } = this.traduzir(erro, Boolean(pedido.pessoa));
    // Recusa é resposta pensada: quem a lança registra antes, se for o caso.
    if (status >= 500 && !(erro instanceof HttpException)) void this.registro.falha({ origem }, erro);
    resposta.status(status).json(corpo);
  }

  private traduzir(erro: unknown, comLogin: boolean): { status: number; corpo: unknown } {
    if (erro instanceof HttpException) {
      const corpo = erro.getResponse();
      if (erro instanceof Recusa || (typeof corpo === 'object' && !('statusCode' in corpo))) return { status: erro.getStatus(), corpo };
      // As do próprio Nest (rota que não existe, corpo que não é JSON) vêm em inglês.
      const frase = erro.getStatus() === 404 ? 'Endereço não encontrado.' : erro.getStatus() === 413 ? 'Pedido grande demais.' : 'Pedido inválido.';
      return { status: erro.getStatus(), corpo: { error: frase, erro: frase, message: frase } };
    }
    if (ehErroDoBanco(erro)) {
      const corpo = corpoDoBanco(erro);
      // O texto do Postgres cita tabela e coluna: a quem não entrou, só a frase.
      return { status: statusDoErro(erro.code), corpo: comLogin ? corpo : { ...corpo, message: corpo.error } };
    }
    const http = Number((erro as { status?: unknown } | null)?.status);
    if (http === 400 || http === 413) {
      const frase = http === 413 ? 'Pedido grande demais.' : 'Pedido inválido.';
      return { status: http, corpo: { error: frase, erro: frase, message: frase } };
    }
    return { status: 500, corpo: { error: ERRO_INTERNO, erro: ERRO_INTERNO, message: ERRO_INTERNO } };
  }
}
