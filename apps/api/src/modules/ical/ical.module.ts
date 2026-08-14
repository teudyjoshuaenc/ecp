import { Module } from '@nestjs/common';
import { PropertiesModule } from '../properties/properties.module';
import { IcalAdminController, IcalController } from './ical.controller';
import { IcalSyncService } from './ical-sync.service';

@Module({
  imports: [PropertiesModule],
  controllers: [IcalController, IcalAdminController],
  providers: [IcalSyncService],
  exports: [IcalSyncService],
})
export class IcalModule {}
