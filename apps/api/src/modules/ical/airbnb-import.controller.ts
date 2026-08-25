import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PropertyType, UserRole } from '@prisma/client';
import { z } from 'zod';
import { AirbnbImportService } from './airbnb-import.service';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { Roles } from '../auth/public.decorator';

const money = z.string().regex(/^\d+(\.\d{1,2})?$/, 'Monto inválido, ejemplo: 18500.00');

const importSchema = z.object({
  listingUrl: z.string().min(6).max(500),
  /**
   * Who agreed, and when. Required by the service, not just the form: this is
   * the only record that the owner authorised publishing their content here.
   */
  ownerAgreementNote: z.string().min(3).max(500),
  basePrice: money,
  dayPassPrice: money.optional(),
  currency: z.string().length(3).optional(),
  type: z.nativeEnum(PropertyType).optional(),
  name: z.string().min(3).max(160).optional(),
  slug: z
    .string()
    .regex(/^[a-z0-9-]+$/, 'Solo minúsculas, números y guiones')
    .optional(),
  providerId: z.string().uuid().optional(),
});

@ApiTags('admin/airbnb-import')
@Controller('admin/properties')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
export class AirbnbImportController {
  constructor(private readonly importer: AirbnbImportService) {}

  /** Creates a catalog property from a listing: details, photos and calendar. */
  @Post('import-from-airbnb')
  create(@Body(new ZodValidationPipe(importSchema)) body: z.infer<typeof importSchema>) {
    return this.importer.importListing(body);
  }

  /** Re-pulls photos for every property linked to a listing. */
  @Post('airbnb/sync-photos')
  syncAllPhotos() {
    return this.importer.syncAllPhotos();
  }

  /** Re-pulls photos for a property already linked to a listing. */
  @Post(':id/airbnb/photos')
  refreshPhotos(@Param('id', ParseUUIDPipe) id: string) {
    return this.importer.importPhotosFor(id);
  }
}
