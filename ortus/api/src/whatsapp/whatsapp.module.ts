import { Module } from '@nestjs/common';
import { AgenteWhatsappController } from './agente.controller';
import { AgenteWhatsappService } from './agente.service';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappService } from './whatsapp.service';

@Module({
  controllers: [WhatsappController, AgenteWhatsappController],
  providers: [WhatsappService, AgenteWhatsappService],
  exports: [AgenteWhatsappService],
})
export class WhatsappModule {}
