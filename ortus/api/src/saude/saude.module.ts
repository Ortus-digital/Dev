import { Module } from '@nestjs/common';
import { PagamentoModule } from '../assinaturas/pagamento.module';
import { AlertasService } from './alertas.service';
import { OperacaoController } from './operacao.controller';
import { OperacaoService } from './operacao.service';
import { SaudeController } from './saude.controller';
import { VigiaService } from './vigia.service';

@Module({
  imports: [PagamentoModule],
  controllers: [SaudeController, OperacaoController],
  providers: [AlertasService, VigiaService, OperacaoService],
  exports: [AlertasService],
})
export class SaudeModule {}
