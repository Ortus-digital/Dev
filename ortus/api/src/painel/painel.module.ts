import { Module } from '@nestjs/common';
import { EquipeModule } from '../equipe/equipe.module';
import { PainelController } from './painel.controller';
import { PainelService } from './painel.service';

/** O painel do dono da plataforma: clientes, unidades e acessos. Cobrança fica em `assinaturas`. */
@Module({ imports: [EquipeModule], controllers: [PainelController], providers: [PainelService] })
export class PainelModule {}
