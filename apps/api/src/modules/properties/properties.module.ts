import { Module } from '@nestjs/common';
import { AvailabilityModule } from '../availability/availability.module';
import { AdminPropertiesController, PublicPropertiesController } from './properties.controller';
import { PropertiesService } from './properties.service';
import { PropertyMediaController } from './property-media.controller';
import { MediaStorageService } from '../whatsapp/media-storage.service';

@Module({
  imports: [AvailabilityModule],
  controllers: [PublicPropertiesController, AdminPropertiesController, PropertyMediaController],
  providers: [PropertiesService, MediaStorageService],
  exports: [PropertiesService],
})
export class PropertiesModule {}
