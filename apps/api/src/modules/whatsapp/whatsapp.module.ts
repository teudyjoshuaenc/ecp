import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AvailabilityModule } from '../availability/availability.module';
import { BookingsModule } from '../bookings/bookings.module';
import { LeadsModule } from '../leads/leads.module';
import { ConversationService } from './conversation.service';
import { MediaStorageService } from './media-storage.service';
import { WhatsappApiService } from './whatsapp-api.service';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappProcessor } from './whatsapp.processor';
import { WHATSAPP_QUEUE } from './whatsapp.queue';

@Module({
  imports: [
    BullModule.registerQueue({
      name: WHATSAPP_QUEUE,
    }),
    AvailabilityModule,
    BookingsModule,
    LeadsModule,
  ],
  controllers: [WhatsappController],
  providers: [WhatsappApiService, ConversationService, WhatsappProcessor, MediaStorageService],
  exports: [WhatsappApiService],
})
export class WhatsappModule {}
