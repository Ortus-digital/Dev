import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { FiltroDeErros } from './comum/erros';
import { AnamneseModule } from './anamnese/anamnese.module';
import { AplicativoModule } from './aplicativo/aplicativo.module';
import { ArquivosModule } from './arquivos/arquivos.module';
import { AssinaturasModule } from './assinaturas/assinaturas.module';
import { BackupModule } from './backup/backup.module';
import { BancoModule } from './banco/banco.module';
import { ChamadasModule } from './chamadas/chamadas.module';
import { ChamadorModule } from './chamador/chamador.module';
import { CobrancasModule } from './cobrancas/cobrancas.module';
import { ComumModule } from './comum/comum.module';
import { ConversasModule } from './conversas/conversas.module';
import { DadosModule } from './dados/dados.module';
import { EquipeModule } from './equipe/equipe.module';
import { GoogleModule } from './google/google.module';
import { LembretesModule } from './lembretes/lembretes.module';
import { LoginModule } from './login/login.module';
import { MusicaModule } from './musica/musica.module';
import { PainelModule } from './painel/painel.module';
import { ProntuarioModule } from './prontuario/prontuario.module';
import { RelatosModule } from './relatos/relatos.module';
import { SaudeModule } from './saude/saude.module';
import { SuporteModule } from './suporte/suporte.module';
import { WhatsappModule } from './whatsapp/whatsapp.module';

@Module({
  imports: [
    // A base: banco, login, quem está chamando e o que todos usam.
    BancoModule, ComumModule, LoginModule, ChamadorModule,
    // A porta de dados das telas.
    DadosModule,
    // Um módulo por assunto.
    AnamneseModule, AplicativoModule, ArquivosModule, AssinaturasModule, BackupModule, ChamadasModule,
    CobrancasModule, ConversasModule, EquipeModule, GoogleModule, LembretesModule, MusicaModule,
    PainelModule, ProntuarioModule, RelatosModule, SaudeModule, SuporteModule, WhatsappModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: FiltroDeErros }],
})
export class AppModule {}
