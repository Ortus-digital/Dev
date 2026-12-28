import { Module } from '@nestjs/common';
import { SaudeModule } from '../saude/saude.module';
import { FilaDeRelatosController, RelatosController } from './relatos.controller';
import { RelatosService } from './relatos.service';

@Module({ imports: [SaudeModule], controllers: [RelatosController, FilaDeRelatosController], providers: [RelatosService] })
export class RelatosModule {}
