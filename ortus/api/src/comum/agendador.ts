import { timingSafeEqual } from 'node:crypto';
import { applyDecorators, UseGuards, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { Aberta } from '../login/pessoa';
import { Recusa } from './erros';

/** `Authorization: Bearer $CRON_SECRET`. Sem a variável no servidor, a rota não abre para ninguém. */
export function ehChamadaDoAgendador(autorizacao: string | undefined): boolean {
  const segredo = (process.env.CRON_SECRET || '').trim();
  if (!segredo) return false;
  const recebido = Buffer.from(autorizacao || '');
  const esperado = Buffer.from(`Bearer ${segredo}`);
  return recebido.length === esperado.length && timingSafeEqual(recebido, esperado);
}

class GuardaDoAgendador implements CanActivate {
  canActivate(contexto: ExecutionContext): boolean {
    if (ehChamadaDoAgendador(contexto.switchToHttp().getRequest<Request>().headers.authorization)) return true;
    throw new Recusa(401, 'Não autorizado.');
  }
}

/** Rota das rotinas do servidor: só o agendador chama. */
export const SoAgendador = () => applyDecorators(Aberta(), UseGuards(GuardaDoAgendador));
