import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Recusa } from '../comum/erros';
import { LoginService } from './login.service';
import { ROTA_ABERTA, type PedidoComPessoa } from './pessoa';

export const SEM_LOGIN = 'Sua sessão expirou. Entre de novo.';

/** Vale para todas as rotas. Só passa sem login a que estiver marcada com `@Aberta()`. */
@Injectable()
export class LoginGuard implements CanActivate {
  constructor(private readonly refletor: Reflector, private readonly login: LoginService) {}

  async canActivate(contexto: ExecutionContext): Promise<boolean> {
    const req = contexto.switchToHttp().getRequest<PedidoComPessoa>();
    const aberta = this.refletor.getAllAndOverride<boolean>(ROTA_ABERTA, [contexto.getHandler(), contexto.getClass()]) === true;
    const [tipo, passe] = String(req.headers.authorization ?? '').split(' ');
    if (tipo === 'Bearer' && passe && passe.includes('.')) req.pessoa = (await this.login.pessoaDoPasse(passe)) ?? undefined;
    if (!aberta && !req.pessoa) throw new Recusa(401, SEM_LOGIN, { code: 'sem_login' });
    return true;
  }
}
