import { Module } from '@nestjs/common';
import { SaudeModule } from '../saude/saude.module';
import { AcessoService } from './acesso.service';
import { AssinaturaController } from './assinatura.controller';
import { AvisosService } from './avisos.service';
import { CompraController } from './compra.controller';
import { CompraService } from './compra.service';
import { IntegracoesController } from './integracoes.controller';
import { IntegracoesService } from './integracoes.service';
import { MensalidadeService } from './mensalidade.service';
import { PagamentoModule } from './pagamento.module';
import { PainelAssinaturasController } from './painel.controller';
import { PainelAssinaturasService } from './painel.service';
import { RecebimentoService } from './recebimento.service';
import { RotinaAssinaturasController } from './rotina.controller';
import { RotinaAssinaturasService } from './rotina.service';
import { WebhookController } from './webhook.controller';

/**
 * A assinatura do Ortus: a compra pela página pública, a mensalidade, os
 * avisos de cobrança e o que o dono da plataforma vê e faz com tudo isso.
 */
@Module({
  imports: [PagamentoModule, SaudeModule],
  controllers: [
    CompraController, AssinaturaController, WebhookController, RotinaAssinaturasController,
    PainelAssinaturasController, IntegracoesController,
  ],
  providers: [
    RecebimentoService, AcessoService, AvisosService, CompraService, MensalidadeService, RotinaAssinaturasService,
    PainelAssinaturasService, IntegracoesService,
  ],
})
export class AssinaturasModule {}
