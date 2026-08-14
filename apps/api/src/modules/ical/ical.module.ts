import { Module } from '@nestjs/common';
import { PropertiesModule } from '../properties/properties.module';
import { CalendarSourceController, CalendarSyncAdminController } from './ical.controller';
import { CalendarSyncService } from './calendar-sync.service';
import { IcalSourceService } from './ical-sync.service';
import { AirbnbSourceService } from './airbnb-source.service';

@Module({
  imports: [PropertiesModule],
  controllers: [CalendarSourceController, CalendarSyncAdminController],
  providers: [CalendarSyncService, IcalSourceService, AirbnbSourceService],
  exports: [CalendarSyncService],
})
export class IcalModule {}
