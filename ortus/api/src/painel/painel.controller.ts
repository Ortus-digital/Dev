import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { QuemChama, SoDono } from '../chamador/chamador.guard';
import type { Chamador } from '../chamador/chamador.service';
import { Recusa } from '../comum/erros';
import { emailValido } from '../email/email';
import { numero, numeros, texto } from '../equipe/pedido';
import { Quem, type Pessoa } from '../login/pessoa';
import { COBRANCAS, PainelService, type Cobranca } from './painel.service';

type Campos = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Em `/painel`, quem recusa quem não é dono é a função do banco (42501): é por esse código que a tela sai do painel. */
@Controller()
export class PainelController {
  constructor(private readonly painel: PainelService) {}

  @Get('painel/resumo')
  resumo(@Quem() pessoa: Pessoa) {
    return this.painel.visaoGeral(pessoa);
  }

  @Get('painel/redes/planos')
  planos(@Quem() pessoa: Pessoa) {
    return this.painel.planos(pessoa);
  }

  @Get('painel/redes/:id')
  rede(@Quem() pessoa: Pessoa, @Param('id', ParseUUIDPipe) id: string) {
    return this.painel.rede(pessoa, id);
  }

  @Patch('painel/redes/:id')
  mudarRede(@Quem() pessoa: Pessoa, @Param('id', ParseUUIDPipe) id: string, @Body() dados: Campos) {
    return this.painel.mudarRede(pessoa, id, dados);
  }

  /** `clinicas`: a lista inteira de onde a pessoa entra nesta rede. Vazia, ela sai. */
  @Put('painel/redes/:id/acessos/:profissional')
  definirAcesso(
    @Quem() pessoa: Pessoa,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('profissional', ParseIntPipe) profissional: number,
    @Body() corpo: { clinicas?: unknown; antes?: unknown },
  ) {
    return this.painel.definirAcesso(pessoa, id, profissional, { clinicas: numeros(corpo?.clinicas), antes: numeros(corpo?.antes) });
  }

  @Post('painel/clinicas')
  @HttpCode(200)
  criarUnidade(@Quem() pessoa: Pessoa, @Body() corpo: { rede?: unknown; dados?: Campos }) {
    const rede = texto(corpo?.rede, 36);
    if (!UUID.test(rede)) throw new Recusa(400, 'Informe a clínica.');
    return this.painel.criarUnidade(pessoa, rede, corpo.dados ?? {});
  }

  @Patch('painel/clinicas/:id')
  mudarUnidade(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number, @Body() corpo: { dados?: Campos; rede_junto?: unknown }) {
    return this.painel.mudarUnidade(pessoa, id, corpo?.dados ?? {}, { redeJunto: corpo?.rede_junto === true });
  }

  /** Para outra rede (`rede`) ou para uma nova (`nova`: o nome dela). */
  @Post('painel/clinicas/:id/mover')
  @HttpCode(200)
  moverUnidade(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number, @Body() corpo: { rede?: unknown; nova?: unknown }) {
    return this.painel.moverUnidade(pessoa, id, { rede: texto(corpo?.rede, 36) || null, nova: texto(corpo?.nova, 120) || null });
  }

  @Delete('painel/clinicas/:id')
  apagarUnidade(@Quem() pessoa: Pessoa, @Param('id', ParseIntPipe) id: number) {
    return this.painel.apagarUnidade(pessoa, id);
  }

  /** Cliente novo. A senha temporária do dentista volta uma vez só. */
  @SoDono()
  @Post('super-admin/criar-cliente')
  @HttpCode(200)
  criarCliente(@QuemChama() chamador: Chamador, @Body() corpo: Campos) {
    const rede = texto(corpo?.nomeRede, 120);
    const dono = texto(corpo?.nomeDono, 120);
    const email = texto(corpo?.emailDono, 255).toLowerCase();
    if (!rede || !dono || !emailValido(email)) throw new Recusa(400, 'Informe o nome da clínica, o nome do dentista e um e-mail válido.');

    // A decisão de cobrança é de quem cria: sem ela, a clínica nasceria sem ninguém cobrar e sem ninguém saber.
    const cobranca = corpo.cobranca as Cobranca;
    if (!COBRANCAS.includes(cobranca)) throw new Recusa(400, 'Escolha como esta clínica será cobrada.');
    const valorCentavos = cobranca === 'sem_cobranca' ? 0 : Math.round(Number(corpo.valorCentavos));
    if (cobranca !== 'sem_cobranca' && !(valorCentavos > 0 && valorCentavos <= 100_000_000)) throw new Recusa(400, 'Informe o valor mensal.');
    const diaVencimento = numero(corpo.diaVencimento ?? 10);
    if (diaVencimento === null || diaVencimento > 28) throw new Recusa(400, 'Escolha um dia de vencimento entre 1 e 28.');

    return this.painel.criarCliente(chamador, {
      rede, dono, email, cobranca, valorCentavos, diaVencimento,
      filial: texto(corpo.nomeFilial, 120) || null,
      telefone: texto(corpo.telefone, 40) || null,
      plano: texto(corpo.plano, 40),
    });
  }

  @SoDono()
  @Delete('super-admin/rede')
  apagarRede(@QuemChama() chamador: Chamador, @Body() corpo: { id?: unknown }) {
    const id = texto(corpo?.id, 40);
    if (!UUID.test(id)) throw new Recusa(400, 'Informe a clínica.');
    return this.painel.apagarRede(chamador, id);
  }
}
