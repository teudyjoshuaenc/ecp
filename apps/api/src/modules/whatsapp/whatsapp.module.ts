import { BullModule } from '@nestjs/bullmq';
import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AvailabilityModule } from '../availability/availability.module';
import { BookingsModule } from '../bookings/bookings.module';
import { LeadsModule } from '../leads/leads.module';
import { ConversationService } from './conversation.service';
import { MediaStorageService } from './media-storage.service';
import { TwilioApiService } from './twilio-api.service';
import { TwilioPollerService } from './twilio-poller.service';
import { TwilioWebhookController } from './twilio-webhook.controller';
import { WhatsappApiService } from './whatsapp-api.service';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappSimController } from './whatsapp-sim.controller';
import { LeadReplyController } from './lead-reply.controller';
import { WhatsappProcessor } from './whatsapp.processor';
import { WHATSAPP_QUEUE } from './whatsapp.queue';
import { WHATSAPP_TRANSPORT, type WhatsappTransport } from './whatsapp-transport';

/**
 * Which provider sends is one setting, resolved once at boot and logged, so
 * "why did nothing arrive on my phone" has an answer in the startup output
 * rather than in a debugger.
 */
const transportProvider = {
  provide: WHATSAPP_TRANSPORT,
  inject: [ConfigService, WhatsappApiService, TwilioApiService],
  useFactory: (
    config: ConfigService,
    meta: WhatsappApiService,
    twilio: TwilioApiService,
  ): WhatsappTransport => {
    const choice = config.get<string>('WHATSAPP_TRANSPORT', 'meta').toLowerCase();
    new Logger('WhatsappModule').log(`WhatsApp transport: ${choice}`);
    return choice === 'twilio' ? twilio : meta;
  },
};

@Module({
  imports: [
    BullModule.registerQueue({
      name: WHATSAPP_QUEUE,
    }),
    AvailabilityModule,
    BookingsModule,
    LeadsModule,
  ],
  controllers: [
    WhatsappController,
    TwilioWebhookController,
    WhatsappSimController,
    LeadReplyController,
  ],
  providers: [
    WhatsappApiService,
    TwilioApiService,
    TwilioPollerService,
    transportProvider,
    ConversationService,
    WhatsappProcessor,
    MediaStorageService,
  ],
  exports: [WhatsappApiService, WHATSAPP_TRANSPORT],
})
export class WhatsappModule {}
