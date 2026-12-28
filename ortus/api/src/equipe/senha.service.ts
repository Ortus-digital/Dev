import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { Recusa } from '../comum/erros';
import { LimitesService, resumoDaOrigem, resumoDoEmail } from '../comum/limites.service';
import { origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { emailValido, enviarEmail, pendenciaDoEmail } from '../email/email';
import { emailRedefinirSenha } from '../email/modelos';
import { ContasService } from '../login/contas.service';

const ORIGEM = 'api/public/recuperar-senha';

/** A mesma para e-mail com e sem conta: a rota não serve para descobrir quem tem cadastro. */
const RESPOSTA = {
  enviado: true,
  mensagem: 'Se houver uma conta com este e-mail, enviamos um link para criar uma nova senha.',
};

/** Mais do que a Resend costuma levar. As duas respostas esperam isto, para o tempo também não dizer quem tem conta. */
const TEMPO_DA_RESPOSTA_MS = 2_000;

/**
 * "Esqueci a senha": manda para o e-mail da conta um link de uso único que
 * abre /acesso?tipo=senha.
 *
 * Os limites e a configuração do e-mail são conferidos antes de procurar a
 * conta. Só a recusa da Resend (502) depende de a conta existir: dizer que
 * saiu um e-mail que não saiu deixaria a pessoa esperando à toa. O registro de
 * falhas nunca leva e-mail nem link.
 */
@Injectable()
export class SenhaService {
  constructor(
    private readonly contas: ContasService,
    private readonly limites: LimitesService,
    private readonly registro: RegistroService,
  ) {}

  async recuperar(req: Request, email: string): Promise<typeof RESPOSTA> {
    if (!(await this.limites.consumir(`senha:ip:${resumoDaOrigem(req)}`, 10, 3600))) {
      throw new Recusa(429, 'Muitos pedidos em pouco tempo. Tente de novo mais tarde.');
    }
    if (!emailValido(email)) throw new Recusa(400, 'Informe um e-mail válido.');
    const dono = resumoDoEmail(email);
    // O de 2 minutos vem antes: um clique repetido não gasta um dos 3 envios da hora.
    if (!(await this.limites.consumir(`senha:email2m:${dono}`, 1, 120))) throw new Recusa(429, 'Aguarde dois minutos antes de pedir outro link.');
    if (!(await this.limites.consumir(`senha:email:${dono}`, 3, 3600))) throw new Recusa(429, 'Muitos pedidos para este e-mail. Tente de novo mais tarde.');

    const origem = origemParaEmail();
    const pendencia = pendenciaDoEmail() || (origem ? null : 'NEXT_PUBLIC_APP_URL não configurada');
    if (pendencia) {
      await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'configuracao' } }, `Recuperação de senha sem configuração: ${pendencia}.`);
      throw new Recusa(503, 'A recuperação de senha está indisponível no momento. Fale com o suporte do Ortus.');
    }

    await Promise.all([
      this.mandarLink(email, origem),
      new Promise((seguir) => setTimeout(seguir, TEMPO_DA_RESPOSTA_MS)),
    ]);
    return RESPOSTA;
  }

  private async mandarLink(email: string, origem: string): Promise<void> {
    const conta = await this.contas.porEmail(email);
    if (!conta) return;
    const segredo = await this.contas.criarLinkDeSenha(conta.id);
    const envio = await enviarEmail({
      para: conta.email,
      ...emailRedefinirSenha({
        nome: typeof conta.dados?.nome === 'string' ? conta.dados.nome : null,
        linkAcesso: `${origem}/acesso?token=${encodeURIComponent(segredo)}&tipo=senha`,
      }),
      categoria: 'recuperar_senha',
    });
    if (envio.ok) return;
    await this.registro.falha({ origem: ORIGEM, extra: { etapa: 'envio', status: envio.status ?? null } }, envio.erro);
    throw new Recusa(502, 'O e-mail não saiu agora. Tente de novo em alguns minutos.');
  }
}
