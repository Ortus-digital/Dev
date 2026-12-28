import { Injectable } from '@nestjs/common';
import { BancoService, json } from '../banco/banco.service';
import { cifraDisponivel, cifrar, decifrar, SemChaveDeCifra } from '../comum/cifra';
import { Recusa } from '../comum/erros';
import { ehClienteDeTeste, urlDeRetorno } from '../google/regras';
import { lerSegredos, PagamentoService } from './pagamento.service';

const CLIENT_ID = /^[A-Za-z0-9._-]{6,200}$/;
const TOKEN_RECUSADO = 'O Mercado Pago não aceitou este Access Token, e nada foi salvo. Copie de novo o Access Token das credenciais de produção (a Public Key é outra).';
const SEM_CHAVE = 'Este servidor ainda não tem a chave que protege os segredos, então a credencial não foi guardada. Peça a quem cuida do servidor para definir a chave e salve de novo.';

type Chave = 'google' | 'mercadopago';
type Integracao = { chave: Chave; ativo: boolean; config: { client_id?: string }; segredo_cifrado: string | null; updated_at: string };

const final = (valor: string) => valor.slice(-4);

/**
 * As credenciais que a equipe da Ortus cola em Painel SaaS → Integrações
 * (tabela `plataforma_integracoes`). Os segredos são cifrados antes de ir ao
 * banco e nunca voltam ao navegador: a tela mostra só os 4 últimos caracteres.
 */
@Injectable()
export class IntegracoesService {
  constructor(private readonly banco: BancoService, private readonly pagamento: PagamentoService) {}

  private linha(chave: Chave): Promise<Integracao | null> {
    return this.banco.linha<Integracao>('SELECT chave, ativo, config, segredo_cifrado, updated_at FROM plataforma_integracoes WHERE chave = $1', [chave]);
  }

  /** Como está cada integração. `site` é o endereço do Ortus; vazio, as URLs para cadastrar lá fora voltam vazias. */
  async ler(site: string) {
    const [google, mp, emUso, pendencia] = await Promise.all([
      this.linha('google'), this.linha('mercadopago'), this.pagamento.credenciais(), this.pagamento.pendencia(),
    ]);
    const clientId = google?.config.client_id ?? '';
    const doPainel = lerSegredos(mp?.segredo_cifrado) ?? { accessToken: '', webhookSecret: '' };
    const conta = await this.pagamento.conta(emUso?.accessToken ?? '');
    return {
      google: {
        ativo: google?.ativo ?? false,
        clientId,
        segredoDefinido: Boolean(google?.segredo_cifrado),
        segredoFinal: finalDoCifrado(google?.segredo_cifrado),
        modoTeste: ehClienteDeTeste(clientId),
        atualizadoEm: google?.updated_at ?? null,
        urlRetorno: site && urlDeRetorno(site),
      },
      mercadopago: {
        ativo: mp?.ativo ?? false,
        pronto: pendencia === null,
        origem: emUso?.origem ?? null,
        tokenDefinido: Boolean(emUso?.accessToken),
        tokenFinal: final(emUso?.accessToken ?? ''),
        webhookDefinido: Boolean(emUso?.webhookSecret),
        webhookFinal: final(emUso?.webhookSecret ?? ''),
        modoTeste: conta.deTeste,
        tokenRecusado: conta.recusada,
        urlWebhook: site && `${site}/api/pagamentos/webhook`,
        atualizadoEm: mp?.updated_at ?? null,
        painelTokenDefinido: Boolean(doPainel.accessToken),
        painelTokenFinal: final(doPainel.accessToken),
        painelWebhookDefinido: Boolean(doPainel.webhookSecret),
        painelWebhookFinal: final(doPainel.webhookSecret),
      },
      cifraDisponivel: cifraDisponivel(),
    };
  }

  /** Segredo vazio mantém o que está guardado. */
  async salvarGoogle(quem: string, { ativo, clientId, segredo }: { ativo: boolean; clientId: string; segredo: string }): Promise<void> {
    if (clientId && !CLIENT_ID.test(clientId)) throw new Recusa(400, 'O Client ID não parece válido.');
    if (ativo && !clientId) throw new Recusa(400, 'Para ligar, informe o Client ID.');
    if (segredo.length > 300) throw new Recusa(400, 'O Client Secret é longo demais.');
    if (ativo && !segredo && !ehClienteDeTeste(clientId) && !(await this.linha('google'))?.segredo_cifrado) {
      throw new Recusa(400, 'Para ligar, informe também o Client Secret.');
    }
    await this.gravar('google', quem, ativo, { client_id: clientId }, segredo && proteger(segredo));
  }

  /** O token e o segredo do webhook ficam juntos: o que vier vazio mantém o guardado. */
  async salvarMercadoPago(quem: string, { ativo, token, segredo }: { ativo: boolean; token: string; segredo: string }): Promise<void> {
    if (token.length > 500) throw new Recusa(400, 'O Access Token é longo demais.');
    if (segredo.length > 300) throw new Recusa(400, 'O segredo do webhook é longo demais.');
    const guardados = lerSegredos((await this.linha('mercadopago'))?.segredo_cifrado);
    const accessToken = token || (guardados?.accessToken ?? '');
    const webhookSecret = segredo || (guardados?.webhookSecret ?? '');
    if (ativo && !accessToken) throw new Recusa(400, 'Para ligar, informe o Access Token do Mercado Pago.');
    if (ativo && !webhookSecret) throw new Recusa(400, 'Para ligar, informe o segredo do webhook do Mercado Pago.');
    // Com um token recusado ninguém paga: não fica ligado.
    if (ativo && (await this.pagamento.conta(accessToken)).recusada) throw new Recusa(400, TOKEN_RECUSADO);
    await this.gravar('mercadopago', quem, ativo, {}, (token || segredo) && proteger(JSON.stringify({ access_token: accessToken, webhook_secret: webhookSecret })));
  }

  private async gravar(chave: Chave, quem: string, ativo: boolean, config: Integracao['config'], cifrado: string): Promise<void> {
    await this.banco.executar(
      `INSERT INTO plataforma_integracoes AS atual (chave, ativo, config, segredo_cifrado, atualizado_por, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (chave) DO UPDATE
          SET ativo = EXCLUDED.ativo, config = EXCLUDED.config, atualizado_por = EXCLUDED.atualizado_por, updated_at = EXCLUDED.updated_at,
              segredo_cifrado = coalesce(EXCLUDED.segredo_cifrado, atual.segredo_cifrado)`,
      [chave, ativo, json(config), cifrado || null, quem],
    );
  }
}

function proteger(segredo: string): string {
  try {
    return cifrar(segredo);
  } catch (erro) {
    if (erro instanceof SemChaveDeCifra) throw new Recusa(409, SEM_CHAVE);
    throw erro;
  }
}

/** `????` = a chave de cifra do servidor mudou, e o guardado não abre. */
function finalDoCifrado(cifrado: string | null | undefined): string {
  if (!cifrado) return '';
  try {
    return final(decifrar(cifrado));
  } catch {
    return '????';
  }
}
