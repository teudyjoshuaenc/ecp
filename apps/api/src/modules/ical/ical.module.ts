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

@Module({
  imports: [BullModule.registerQueue({ name: CALENDAR_SYNC_QUEUE }), PropertiesModule],
  controllers: [CalendarSourceController, CalendarSyncAdminController],
  providers: [
    CalendarSyncService,
    CalendarSyncScheduler,
    CalendarSyncProcessor,
    IcalSourceService,
    AirbnbSourceService,
  ],
  exports: [CalendarSyncService],
})
export class IcalModule {}
