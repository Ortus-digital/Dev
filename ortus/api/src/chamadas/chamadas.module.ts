import { Module } from '@nestjs/common';
import { ChamadasController } from './chamadas.controller';
import { ChamadasService } from './chamadas.service';

@Module({ controllers: [ChamadasController], providers: [ChamadasService] })
export class ChamadasModule {}
