import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { StatusPedido } from '@/lib/assinaturas';
import { limparTexto } from '@/lib/registro';
import { BancoService, type Consulta } from '../banco/banco.service';
import { origemParaEmail } from '../comum/origemApp';
import { RegistroService } from '../comum/registro.service';
import { enviarEmail, pendenciaDoEmail } from '../email/email';
import { emailAssinaturaAtiva, emailLinkDeAcesso } from '../email/modelos';
import { ContaExiste, ContasService } from '../login/contas.service';
import { fraseDaCompraSemConta, fraseDoAcessoQueNaoSaiu } from '../saude/alertas';
import { AlertasService } from '../saude/alertas.service';
import { mascararEmail, resposta, type Resposta } from './regras';

const MAX_ENVIOS = 8;
/** Cada link novo mata o anterior: entre dois envios, a pessoa precisa de tempo para usar o que recebeu. */
const ESPERA_ENTRE_ENVIOS_S = 2 * 60;

type CompraReservada = { id: string; email: string; responsavel_nome: string };

type Compra = {
  id: string;
  status: StatusPedido;
  clinica_nome: string;
  responsavel_nome: string;
  email: string;
  plano_nome: string;
  valor_centavos: number;
  user_id: string | null;
  email_acesso_em: string | null;
  email_acesso_envios: number;
  proxima_cobranca: string | null;
  sem_senha: boolean;
};

/**
 * A conta de quem pagou: ela nasce junto com a clínica, e o link para criar a
 * senha vai por e-mail. Usam estes métodos o webhook, a página de retorno, a
 * rotina e o painel do dono.
 */
@Injectable()
export class AcessoService {
  constructor(
    private readonly banco: BancoService,
    private readonly contas: ContasService,
    private readonly alertas: AlertasService,
    private readonly registro: RegistroService,
  ) {}

  /**
   * Cria a conta de uma compra paga. Uma execução por vez, porque a compra é
   * reservada antes. Login, rede, clínica, administrador, vínculo e primeira
   * fatura são uma transação só: ou nasce tudo, ou nada. Nunca lança.
   */
  async criarConta(compraId: string): Promise<{ feito: boolean; motivo?: string }> {
    let compra: CompraReservada | null = null;
    try {
      compra = await this.banco.valor<CompraReservada>('SELECT assinatura_pedido_reservar($1)', [compraId]);
    } catch (erro) {
      await this.registro.falha({ origem: 'assinatura/conta', extra: { motivo: 'reserva' } }, erro);
    }
    if (!compra) return { feito: false, motivo: 'sem_reserva' };

    const { id, email, responsavel_nome: nome } = compra;
    try {
      await this.banco.transacao(async (db) => {
        const login = await this.loginDaCompra({ id, email, nome }, db);
        await db.valor('SELECT assinatura_provisionar($1, $2)', [id, login]);
      });
    } catch (erro) {
      const motivo = erro instanceof ContaExiste || (erro as { code?: string }).code === '23505' ? 'email_em_uso' : 'falha_ao_criar_clinica';
      await this.registro.falha({ origem: 'assinatura/conta', extra: { motivo } }, erro);
      if (await this.ficouSemConta(id, motivo)) {
        await this.alertas.alertarDonos(`compra:${id}`, fraseDaCompraSemConta(motivo));
        return { feito: false, motivo };
      }
    }

    // Se o e-mail não sair, a conta continua criada: o motivo fica na compra, e a rotina manda na próxima passada.
    try {
      if (await this.reservarEnvio(id)) await this.enviar(id, 'primeiro');
    } catch (erro) {
      await this.registro.falha({ origem: 'assinatura/acesso', extra: { etapa: 'primeiro' } }, erro);
    }
    return { feito: true };
  }

  /** O login de quem comprou. A senha de nascimento é ao acaso e ninguém a vê: o único caminho de entrada é o link do e-mail. */
  private async loginDaCompra({ id, email, nome }: { id: string; email: string; nome: string }, db: Consulta): Promise<string> {
    const existente = await db.linha<{ id: string; compra: string | null }>(
      `SELECT id, raw_app_meta_data ->> 'pedido_assinatura' AS compra FROM auth.users WHERE lower(email) = lower($1)`, [email],
    );
    // O e-mail ganhou conta por outro caminho (convite, por exemplo) antes do pagamento: não nasce uma segunda.
    if (existente && existente.compra !== id) throw new ContaExiste();
    if (existente) return existente.id;
    const conta = await this.contas.criar(
      { email, senha: randomBytes(24).toString('base64url'), dados: { nome }, marcas: { pedido_assinatura: id } }, db,
    );
    return conta.id;
  }

  /**
   * Anota por que a conta não nasceu. `false` = ela nasceu, e só a resposta do
   * banco se perdeu no caminho. Como a transação é tudo ou nada, quem diz de
   * que lado ela terminou é a própria compra (a trava da linha espera a
   * transação antiga acabar). Por isso nada é desfeito à mão: apagar o login
   * nessa hora deixaria de fora quem pagou.
   */
  private async ficouSemConta(compraId: string, motivo: string): Promise<boolean> {
    try {
      return (await this.banco.executar(
        `UPDATE assinatura_pedidos SET provisionamento_erro = $2, atualizado_em = now() WHERE id = $1 AND status <> 'provisionado'`,
        [compraId, motivo],
      )) > 0;
    } catch (erro) {
      // Continua sem resposta: a próxima passada da rotina vê como ficou e segue dali.
      await this.registro.falha({ origem: 'assinatura/conta', extra: { motivo: 'anotar' } }, erro);
      return true;
    }
  }

  /**
   * Reserva o envio numa operação só: no máximo `maximo` envios, e um a cada
   * `esperaS` segundos. Dois pedidos ao mesmo tempo não mandam dois e-mails
   * (cada um invalidaria o link do outro).
   */
  async reservarEnvio(compraId: string, maximo = MAX_ENVIOS, esperaS = ESPERA_ENTRE_ENVIOS_S): Promise<boolean> {
    return (await this.banco.executar(
      `UPDATE assinatura_pedidos SET email_acesso_tentado_em = now()
        WHERE id = $1 AND email_acesso_envios < $2
          AND (email_acesso_tentado_em IS NULL OR email_acesso_tentado_em <= now() - make_interval(secs => $3))`,
      [compraId, maximo, esperaS],
    )) > 0;
  }

  /** Compras com a conta criada e o link que nunca saiu. A que tentou há mais tempo primeiro: uma que nunca sai não toma a vez das outras. */
  esperandoAcesso(): Promise<{ id: string }[]> {
    return this.banco.linhas<{ id: string }>(
      `SELECT id FROM assinatura_pedidos
        WHERE status = 'provisionado' AND email_acesso_em IS NULL AND email_acesso_envios < $1
        ORDER BY email_acesso_tentado_em NULLS FIRST
        LIMIT 10`,
      [MAX_ENVIOS],
    );
  }

  /** Cria um link novo e manda. `primeiro` = o e-mail de pagamento confirmado; `reenvio` = só o link. Reserve antes. */
  async enviar(compraId: string, tipo: 'primeiro' | 'reenvio'): Promise<{ ok: true } | { ok: false; erro: string }> {
    const compra = await this.ler(compraId);
    if (!compra?.user_id) return { ok: false, erro: 'Conta ainda não criada.' };
    const origem = origemParaEmail();
    if (!origem) return this.naoSaiu(compra, 'NEXT_PUBLIC_APP_URL não configurada: sem endereço para o link de acesso.');
    const faltaEmail = pendenciaDoEmail();
    if (faltaEmail) return this.naoSaiu(compra, `E-mail não configurado (${faltaEmail}).`);

    let segredo: string;
    try {
      segredo = await this.contas.criarLinkDeSenha(compra.user_id);
    } catch (erro) {
      await this.registro.falha({ origem: 'assinatura/acesso' }, erro);
      return this.naoSaiu(compra, 'O serviço de login não gerou o link de acesso.');
    }
    const linkAcesso = `${origem}/acesso?token=${encodeURIComponent(segredo)}&pedido=${compraId}`;
    const mensagem = tipo === 'primeiro'
      ? emailAssinaturaAtiva({
        nome: compra.responsavel_nome, clinica: compra.clinica_nome, plano: compra.plano_nome,
        valorCentavos: compra.valor_centavos, proximoVencimento: compra.proxima_cobranca, linkAcesso,
      })
      : emailLinkDeAcesso({ nome: compra.responsavel_nome, clinica: compra.clinica_nome, linkAcesso });
    const envio = await enviarEmail({ para: compra.email, ...mensagem, categoria: 'assinatura' });
    // Só conta como envio o que a Resend recebeu ou recusou por causa deste e-mail: falta de configuração, cota esgotada e
    // serviço fora não gastam as tentativas da pessoa, e a rotina manda na próxima passada.
    if (!envio.ok) return this.naoSaiu(compra, envio.erro, Boolean(envio.recusado || envio.incerto));
    await this.anotarEnvio(compraId, null, true);
    return { ok: true };
  }

  private async naoSaiu(compra: Compra, erro: string, contou = false): Promise<{ ok: false; erro: string }> {
    await this.anotarEnvio(compra.id, limparTexto(erro, 240), contou);
    // Quem pagou e nunca recebeu o link não tem como entrar: o dono precisa saber.
    if (!compra.email_acesso_em) await this.alertas.alertarDonos(`acesso:${compra.id}`, fraseDoAcessoQueNaoSaiu(limparTexto(erro, 200)));
    return { ok: false, erro };
  }

  private async anotarEnvio(compraId: string, erro: string | null, contou: boolean): Promise<void> {
    await this.banco
      .executar(
        `UPDATE assinatura_pedidos
            SET email_acesso_em = CASE WHEN $2::text IS NULL THEN now() ELSE email_acesso_em END,
                email_acesso_erro = $2,
                email_acesso_envios = email_acesso_envios + $3::int,
                email_acesso_tentado_em = now(), atualizado_em = now()
          WHERE id = $1`,
        [compraId, erro, contou ? 1 : 0],
      )
      .catch((falha) => this.registro.falha({ origem: 'assinatura/acesso', extra: { etapa: 'anotar' } }, falha));
  }

  /**
   * Outro link para criar a senha. Quem comprou pede na página de retorno ou
   * na tela de acesso (rota aberta); o dono, no painel, sem a espera.
   *
   * Só enquanto a senha não foi escolhida, e quem diz isso é o perfil, não o
   * último login: quem abriu o link e parou antes de criar a senha continua
   * podendo pedir outro.
   */
  async reenviar(compraId: string, { peloDono = false } = {}): Promise<Resposta> {
    const compra = await this.ler(compraId);
    if (compra?.status !== 'provisionado' || !compra.user_id) return resposta(404, { error: 'Compra não encontrada ou conta ainda não criada.' });
    if (!compra.sem_senha) {
      return peloDono
        ? resposta(409, { error: 'Esta conta já tem senha. Para trocar, a pessoa usa "Esqueci a senha" na tela de login.' })
        : resposta(409, { error: 'Esta conta já tem senha. Entre com o seu e-mail e a sua senha, ou use "Esqueci a senha" na tela de login.', ja_acessou: true });
    }
    if (!(peloDono ? await this.reservarEnvio(compraId, MAX_ENVIOS * 2, 0) : await this.reservarEnvio(compraId))) {
      if (peloDono) return resposta(429, { error: 'Limite de envios atingido para esta compra.' });
      return resposta(429, {
        error: compra.email_acesso_envios >= MAX_ENVIOS
          ? 'Limite de envios atingido. Fale com o suporte do Ortus.'
          : 'Acabamos de enviar um link. Aguarde dois minutos antes de pedir outro.',
      });
    }
    const email = mascararEmail(compra.email);
    const envio = await this.enviar(compraId, 'reenvio');
    if (envio.ok) return resposta(200, { enviado: true, email });
    // O motivo (recusa da Resend, configuração faltando) é assunto do dono: a página aberta só diz que não saiu.
    return peloDono
      ? resposta(502, { enviado: false, error: `O e-mail não saiu: ${envio.erro}` })
      : resposta(502, { enviado: false, error: 'O e-mail não saiu agora. O Ortus tenta de novo sozinho; se tiver pressa, fale com o suporte.', email });
  }

  /** Painel do dono: refaz a criação da conta de uma compra paga que parou no caminho. */
  async reprocessar(compraId: string): Promise<Resposta> {
    const compra = await this.ler(compraId);
    if (!compra) return resposta(404, { error: 'Compra não encontrada.' });
    if (compra.status === 'provisionado') return resposta(409, { error: 'A conta desta compra já foi criada.' });
    if (compra.status !== 'pago') return resposta(409, { error: 'Só compra com pagamento confirmado gera conta.' });
    await this.banco.executar(
      `UPDATE assinatura_pedidos SET provisionamento_tentativas = 0, provisionando_em = NULL, atualizado_em = now() WHERE id = $1 AND status = 'pago'`,
      [compraId],
    );
    const { feito, motivo } = await this.criarConta(compraId);
    return feito ? resposta(200, { feito }) : resposta(502, { feito, error: 'A conta não foi criada. Veja o motivo na compra.', motivo: motivo ?? null });
  }

  private ler(compraId: string): Promise<Compra | null> {
    return this.banco.linha<Compra>(
      `SELECT p.id, p.status, p.clinica_nome, p.responsavel_nome, p.email, p.plano_nome, p.valor_centavos, p.user_id,
              p.email_acesso_em, p.email_acesso_envios,
              assinatura_proxima_cobranca(p.rede_id) AS proxima_cobranca,
              coalesce(pr.precisa_trocar_senha, false) AS sem_senha
         FROM assinatura_pedidos p
         LEFT JOIN profissionais pr ON pr.user_id = p.user_id
        WHERE p.id = $1`,
      [compraId],
    );
  }
}
