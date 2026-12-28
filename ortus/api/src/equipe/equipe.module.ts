import { Module } from '@nestjs/common';
import { ConvitesController } from './convites.controller';
import { ConvitesService } from './convites.service';
import { EquipeController } from './equipe.controller';
import { EquipeService } from './equipe.service';
import { SenhaController } from './senha.controller';
import { SenhaService } from './senha.service';

/** Quem entra na clínica: cadastro, convite, acesso, saída e "Esqueci a senha". */
@Module({
  controllers: [EquipeController, ConvitesController, SenhaController],
  providers: [EquipeService, ConvitesService, SenhaService],
  exports: [EquipeService],
})
export class EquipeModule {}
