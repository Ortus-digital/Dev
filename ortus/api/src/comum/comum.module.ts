import { Global, Module } from '@nestjs/common';
import { EscritaService } from './escrita.service';
import { LimitesService } from './limites.service';
import { RegistroService } from './registro.service';
import { RotinasService } from './rotinas.service';

/** O que todos os assuntos usam. */
@Global()
@Module({
  providers: [RegistroService, LimitesService, EscritaService, RotinasService],
  exports: [RegistroService, LimitesService, EscritaService, RotinasService],
})
export class ComumModule {}
