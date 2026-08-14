import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { PropertiesModule } from '../properties/properties.module';
import { CalendarSourceController, CalendarSyncAdminController } from './ical.controller';
import { CalendarSyncService } from './calendar-sync.service';
import { CalendarSyncScheduler } from './calendar-sync.scheduler';
import { CalendarSyncProcessor } from './calendar-sync.processor';
import { CALENDAR_SYNC_QUEUE } from './calendar-sync.queue';
import { IcalSourceService } from './ical-sync.service';
import { AirbnbSourceService } from './airbnb-source.service';
import { AirbnbListingService } from './airbnb-listing.service';
import { AirbnbImportService } from './airbnb-import.service';
import { AirbnbImportController } from './airbnb-import.controller';
import { MediaStorageService } from '../whatsapp/media-storage.service';

@Module({
  imports: [BullModule.registerQueue({ name: CALENDAR_SYNC_QUEUE }), PropertiesModule],
  controllers: [CalendarSourceController, CalendarSyncAdminController, AirbnbImportController],
  providers: [
    CalendarSyncService,
    CalendarSyncScheduler,
    CalendarSyncProcessor,
    IcalSourceService,
    AirbnbSourceService,
    AirbnbListingService,
    AirbnbImportService,
    MediaStorageService,
  ],
  exports: [CalendarSyncService],
})
export class IcalModule {}
