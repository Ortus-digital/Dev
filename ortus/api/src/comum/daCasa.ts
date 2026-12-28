import { applyDecorators, UseGuards, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { origemParaEmail } from './origemApp';
import { Aberta } from '../login/pessoa';
import { Recusa } from './erros';

function origensDaCasa(req: Request): Set<string> {
  const origens = new Set<string>();
  const somar = (valor: string | null | undefined) => {
    if (!valor) return;
    try {
      origens.add(new URL(valor).origin);
    } catch {
      /* endereço inválido: ignora */
    }
  };
  somar(origemParaEmail());
  const primeiro = (nome: string) => String(req.headers[nome] ?? '').split(',')[0].trim();
  const host = primeiro('x-forwarded-host') || primeiro('host');
  if (host) somar(`${primeiro('x-forwarded-proto') || req.protocol}://${host}`);
  return origens;
}

/**
 * Rota aberta que grava (compra do plano, "Esqueci a senha"). Só aceita corpo
 * JSON, que outro site não consegue mandar sem o navegador perguntar antes, e,
 * quando o navegador diz de onde veio, tem de ser daqui.
 */
class GuardaDaCasa implements CanActivate {
  canActivate(contexto: ExecutionContext): boolean {
    const req = contexto.switchToHttp().getRequest<Request>();
    if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new Recusa(415, 'Pedido inválido.');
    const origem = req.headers.origin;
    if (origem && !origensDaCasa(req).has(origem)) throw new Recusa(403, 'Pedido inválido.');
    return true;
  }
}

export const AbertaParaOSite = () => applyDecorators(Aberta(), UseGuards(GuardaDaCasa));
