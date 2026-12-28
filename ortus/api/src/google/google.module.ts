import { Module } from '@nestjs/common';
import { BackupModule } from '../backup/backup.module';
import { SuporteModule } from '../suporte/suporte.module';
import { BloqueiosService } from './bloqueios.service';
import { ConexaoService } from './conexao.service';
import { FilaService } from './fila.service';
import { GoogleController } from './google.controller';
import { RapidaController } from './rapida.controller';

@Module({
  imports: [BackupModule, SuporteModule],
  controllers: [GoogleController, RapidaController],
  providers: [ConexaoService, FilaService, BloqueiosService],
})
export class GoogleModule {}
