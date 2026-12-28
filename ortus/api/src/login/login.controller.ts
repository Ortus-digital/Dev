import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Recusa } from '../comum/erros';
import { ContasService } from './contas.service';
import { LoginService, type Entrada } from './login.service';
import { Aberta, Quem, type Pessoa } from './pessoa';

const texto = (valor: unknown, maximo: number): string => (typeof valor === 'string' && valor.length <= maximo ? valor : '');

@Controller('login')
export class LoginController {
  constructor(private readonly login: LoginService, private readonly contas: ContasService) {}

  @Aberta()
  @Post('entrar')
  @HttpCode(200)
  entrar(@Req() req: Request, @Body() corpo: { email?: unknown; senha?: unknown }): Promise<Entrada> {
    const email = texto(corpo?.email, 254).trim();
    const senha = texto(corpo?.senha, 200);
    if (!email || !senha) throw new Recusa(400, 'Informe o e-mail e a senha.', { code: 'invalid_credentials' });
    return this.login.entrar(req, email, senha);
  }

  @Aberta()
  @Post('renovar')
  @HttpCode(200)
  renovar(@Body() corpo: { refresh_token?: unknown }): Promise<Entrada> {
    const chave = texto(corpo?.refresh_token, 200);
    if (!chave) throw new Recusa(400, 'Entre de novo.', { code: 'refresh_token_not_found' });
    return this.login.renovar(chave);
  }

  @Aberta()
  @Post('link')
  @HttpCode(200)
  link(@Req() req: Request, @Body() corpo: { token?: unknown }): Promise<Entrada> {
    return this.login.entrarPeloLink(req, texto(corpo?.token, 200));
  }

  /** A conta ainda existe e o acesso ainda vale? */
  @Get('eu')
  async eu(@Quem() pessoa: Pessoa): Promise<{ user: { id: string; email: string } }> {
    const conta = await this.contas.porId(pessoa.id);
    if (!conta) throw new Recusa(401, 'Esta conta não existe mais.', { code: 'user_not_found' });
    return { user: { id: conta.id, email: conta.email } };
  }

  /** Aberta porque o passe pode já ter vencido: a chave guardada no aparelho também diz que sessão encerrar. */
  @Aberta()
  @Post('sair')
  @HttpCode(204)
  async sair(@Quem() pessoa: Pessoa | null, @Body() corpo: { todos?: unknown; refresh_token?: unknown }): Promise<void> {
    if (pessoa) await this.login.sair(pessoa, { todos: corpo?.todos === true });
    else await this.login.sairPelaChave(texto(corpo?.refresh_token, 200));
  }

  @Post('senha')
  @HttpCode(204)
  async senha(@Quem() pessoa: Pessoa, @Body() corpo: { senha?: unknown }): Promise<void> {
    await this.login.trocarSenha(pessoa, texto(corpo?.senha, 200));
  }
}
