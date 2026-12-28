import { applyDecorators, createParamDecorator, Injectable, UseGuards, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Recusa } from '../comum/erros';
import { SEM_LOGIN } from '../login/login.guard';
import type { PedidoComPessoa } from '../login/pessoa';
import { ChamadorService, ehSuperAdmin, type Chamador } from './chamador.service';

type PedidoComChamador = PedidoComPessoa & { chamador?: Chamador };

@Injectable()
export class ProfissionalGuard implements CanActivate {
  constructor(private readonly chamadores: ChamadorService) {}

  async canActivate(contexto: ExecutionContext): Promise<boolean> {
    const req = contexto.switchToHttp().getRequest<PedidoComChamador>();
    const chamador = req.pessoa ? await this.chamadores.identificar(req.pessoa) : null;
    if (!chamador) throw new Recusa(401, SEM_LOGIN, { code: 'sem_login' });
    req.chamador = chamador;
    return true;
  }
}

@Injectable()
class DonoGuard implements CanActivate {
  canActivate(contexto: ExecutionContext): boolean {
    if (ehSuperAdmin(contexto.switchToHttp().getRequest<PedidoComChamador>().chamador!)) return true;
    throw new Recusa(403, 'Só o dono da plataforma pode fazer isso.');
  }
}

/** Além do login, exige cadastro profissional ativo. Quem chamou vem em `@QuemChama()`. */
export const SoProfissional = () => applyDecorators(UseGuards(ProfissionalGuard));

/** Só os donos da plataforma (o painel SaaS). */
export const SoDono = () => applyDecorators(UseGuards(ProfissionalGuard, DonoGuard));

/** Quem chamou, numa rota com `@SoProfissional()` ou `@SoDono()`. */
export const QuemChama = createParamDecorator((_dado: unknown, contexto: ExecutionContext): Chamador =>
  contexto.switchToHttp().getRequest<PedidoComChamador>().chamador!);
