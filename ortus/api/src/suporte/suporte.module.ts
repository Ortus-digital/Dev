import { Module } from '@nestjs/common';
import { SaudeModule } from '../saude/saude.module';
import { AvisoDoSuporteService } from './aviso.service';
import { SuporteController } from './suporte.controller';
import { SuporteService } from './suporte.service';

@Module({
  imports: [SaudeModule],
  controllers: [SuporteController],
  providers: [SuporteService, AvisoDoSuporteService],
  exports: [AvisoDoSuporteService],
})
export class SuporteModule {}
