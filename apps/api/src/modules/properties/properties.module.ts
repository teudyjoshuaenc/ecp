import { Module } from '@nestjs/common';
import { AvailabilityModule } from '../availability/availability.module';
import { AdminPropertiesController, PublicPropertiesController } from './properties.controller';
import { PropertiesService } from './properties.service';

@Module({
  imports: [AvailabilityModule],
  controllers: [PublicPropertiesController, AdminPropertiesController],
  providers: [PropertiesService],
  exports: [PropertiesService],
})
export class PropertiesModule {}
