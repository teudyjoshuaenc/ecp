import { Controller, Get, Header, Param, ParseUUIDPipe, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiError } from '../../common/errors';
import { PrismaService } from '../../prisma/prisma.service';
import { MediaStorageService } from '../whatsapp/media-storage.service';
import { Public } from '../auth/public.decorator';

/**
 * Serves catalog photos out of private storage.
 *
 * The alternative — making the media bucket public — would also expose the
 * photos guests send over WhatsApp, which live in the same bucket. So the
 * bucket stays closed and exactly one class of object is published: rows in
 * `property_photos`, addressed by property and the listing's own image ref.
 * Nothing here takes a storage key from the caller, so no path can be talked
 * into serving something else.
 */
@ApiTags('media')
@Controller('media/property-photos')
export class PropertyMediaController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaStorageService,
  ) {}

  @Public()
  @Get(':propertyId/:sourceRef')
  // Catalog photos change when an owner replaces them, which also changes the
  // ref — so a long cache is safe, and the public list is ISR-cached anyway.
  @Header('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800')
  async photo(
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Param('sourceRef') sourceRef: string,
    @Res() res: Response,
  ) {
    const photo = await this.prisma.propertyPhoto.findUnique({
      where: { propertyId_sourceRef: { propertyId, sourceRef } },
      select: { storageKey: true, property: { select: { deletedAt: true } } },
    });

    if (!photo?.storageKey || photo.property.deletedAt) {
      throw ApiError.notFound('Photo');
    }

    const file = await this.media.get(photo.storageKey);
    if (!file) throw ApiError.notFound('Photo');

    res.setHeader('Content-Type', file.contentType);
    res.send(file.buffer);
  }
}
