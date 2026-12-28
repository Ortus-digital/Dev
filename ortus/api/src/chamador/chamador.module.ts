import { Global, Module } from '@nestjs/common';
import { ChamadorService } from './chamador.service';

@Global()
@Module({ providers: [ChamadorService], exports: [ChamadorService] })
export class ChamadorModule {}
