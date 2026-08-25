import { Injectable, Logger } from '@nestjs/common';
import { CalendarSource, PropertyStatus, PropertyType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiError } from '../../common/errors';
import { MediaStorageService } from '../whatsapp/media-storage.service';
import { AirbnbListingService } from './airbnb-listing.service';
import { AirbnbSourceService } from './airbnb-source.service';
import { CalendarSyncService } from './calendar-sync.service';

export interface ImportInput {
  listingUrl: string;
  /** Free-text record of the agreement with the owner. Required. */
  ownerAgreementNote: string;
  basePrice: string;
  currency?: string;
  type?: PropertyType;
  /** Optional overrides for anything the listing gets wrong for our catalog. */
  name?: string;
  slug?: string;
  dayPassPrice?: string;
  providerId?: string;
}

export interface ImportResult {
  propertyId: string;
  slug: string;
  name: string;
  photosImported: number;
  photosFailed: number;
  nightsBlocked: number;
  warnings: string[];
}

/** Pause between image downloads — a burst is both rude and rate-limit bait. */
const PHOTO_DELAY_MS = 400;

@Injectable()
export class AirbnbImportService {
  private readonly logger = new Logger(AirbnbImportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly listings: AirbnbListingService,
    private readonly media: MediaStorageService,
    private readonly sync: CalendarSyncService,
  ) {}

  /**
   * Creates a catalog property from a listing whose owner has agreed to be
   * published here: details, photos and the availability calendar in one pass.
   *
   * The agreement note is required rather than optional. Once several staff are
   * onboarding dozens of properties, "did this owner actually sign off?" stops
   * being answerable from memory, and this is the only place that records it.
   */
  async importListing(input: ImportInput): Promise<ImportResult> {
    const listingId = AirbnbSourceService.parseListingId(input.listingUrl);
    if (!listingId) {
      throw ApiError.validation(
        'No pudimos leer el ID del anuncio. Pega la URL completa (airbnb.com/rooms/…).',
        'listingUrl',
      );
    }

    if (!input.ownerAgreementNote?.trim()) {
      throw ApiError.validation(
        'Indica con quién es el acuerdo para publicar esta propiedad.',
        'ownerAgreementNote',
      );
    }

    const existing = await this.prisma.property.findFirst({
      where: { airbnbListingId: listingId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (existing) {
      throw ApiError.validation(
        `Ese anuncio ya está vinculado a "${existing.name}".`,
        'listingUrl',
      );
    }

    const listing = await this.listings.fetchListing(listingId);
    const warnings: string[] = [];

    const name = input.name?.trim() || listing.title || `Anuncio ${listingId}`;
    const slug = await this.uniqueSlug(input.slug?.trim() || slugify(name));

    // The listing rarely states a capacity our catalog can trust for events;
    // fall back conservatively and let staff correct it.
    const capacity = listing.capacity ?? 2;
    if (!listing.capacity) warnings.push('El anuncio no indicaba capacidad; quedó en 2, ajústala.');
    if (!listing.description) warnings.push('El anuncio no traía descripción.');

    const property = await this.prisma.property.create({
      data: {
        slug,
        name,
        type: input.type ?? PropertyType.VILLA,
        // Never auto-publish: someone should look at the imported result first.
        status: PropertyStatus.DRAFT,
        description: listing.description,
        city: listing.city,
        capacity,
        bedrooms: listing.bedrooms,
        bathrooms: listing.bathrooms,
        basePrice: input.basePrice,
        dayPassPrice: input.dayPassPrice,
        currency: input.currency ?? 'DOP',
        providerId: input.providerId,
        ownerType: input.providerId ? 'PROVIDER' : 'IN_HOUSE',
        ownerAgreementAt: new Date(),
        ownerAgreementNote: input.ownerAgreementNote.trim(),
        airbnbListingId: listingId,
        calendarSource: CalendarSource.AIRBNB,
      },
    });

    const { imported, failed } = await this.importPhotos(property.id, listing.photos);
    if (failed > 0) warnings.push(`${failed} foto(s) no se pudieron descargar.`);

    let nightsBlocked = 0;
    try {
      const result = await this.sync.syncProperty(property.id);
      nightsBlocked = result.blocks;
    } catch (error) {
      // The property is already created and useful; a failed first sync is
      // recorded on the row and visible in the health panel.
      warnings.push(
        `El calendario no sincronizó: ${error instanceof Error ? error.message : 'error desconocido'}`,
      );
    }

    this.logger.log(
      `Imported listing ${listingId} as "${name}" (${imported} photos, ${nightsBlocked} nights)`,
    );

    return {
      propertyId: property.id,
      slug,
      name,
      photosImported: imported,
      photosFailed: failed,
      nightsBlocked,
      warnings,
    };
  }

  /**
   * Re-runs photo import for an existing property. Safe to call repeatedly:
   * photos are keyed on the listing's own image id, so an image already stored
   * is updated rather than duplicated.
   */
  async importPhotosFor(propertyId: string): Promise<{ imported: number; failed: number }> {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, deletedAt: null },
      select: { id: true, airbnbListingId: true, ownerAgreementAt: true, name: true },
    });

    if (!property) throw ApiError.notFound('Property', propertyId);
    if (!property.airbnbListingId) {
      throw ApiError.validation('Esta propiedad no tiene un anuncio de Airbnb vinculado');
    }
    if (!property.ownerAgreementAt) {
      throw ApiError.validation(
        'Registra primero el acuerdo con el propietario antes de importar su contenido.',
        'ownerAgreementNote',
      );
    }

    const listing = await this.listings.fetchListing(property.airbnbListingId);
    return this.importPhotos(property.id, listing.photos);
  }

  /**
   * Fleet-wide photo refresh for every property linked to a listing whose owner
   * signed off.
   *
   * Sequential and paced for the same reason the calendar sweep is: a burst of
   * parallel downloads against the same host is how the source starts refusing
   * us. `onlyMissing` is what the scheduled sweep passes — re-downloading every
   * image of every property every hour would be a lot of traffic for content
   * that changes rarely; staff refreshing by hand get the full pass.
   */
  async syncAllPhotos(options: { onlyMissing?: boolean } = {}) {
    const properties = await this.prisma.property.findMany({
      where: {
        deletedAt: null,
        airbnbListingId: { not: null },
        ownerAgreementAt: { not: null },
        ...(options.onlyMissing ? { photos: { none: {} } } : {}),
      },
      select: { id: true, name: true },
    });

    let imported = 0;
    let failed = 0;
    const failedProperties: string[] = [];

    for (const [index, property] of properties.entries()) {
      if (index > 0) await sleep(PHOTO_DELAY_MS);
      try {
        const result = await this.importPhotosFor(property.id);
        imported += result.imported;
        failed += result.failed;
      } catch (error) {
        failedProperties.push(property.name);
        this.logger.warn(
          `Photo sync failed for ${property.name}: ${
            error instanceof Error ? error.message : 'unknown'
          }`,
        );
      }
    }

    return {
      properties: properties.length,
      photosImported: imported,
      photosFailed: failed,
      failedProperties,
    };
  }

  private async importPhotos(
    propertyId: string,
    photos: Array<{ url: string; caption: string | null; ref: string }>,
  ) {
    const startPosition = await this.prisma.propertyPhoto.count({ where: { propertyId } });

    let imported = 0;
    let failed = 0;

    for (const [index, photo] of photos.entries()) {
      if (index > 0) await sleep(PHOTO_DELAY_MS);

      try {
        const file = await this.listings.downloadPhoto(photo.url);
        const storageKey = await this.media.put(
          `properties/${propertyId}/${photo.ref}`,
          file.buffer,
          file.mimeType,
        );

        await this.prisma.propertyPhoto.upsert({
          where: { propertyId_sourceRef: { propertyId, sourceRef: photo.ref } },
          create: {
            propertyId,
            storageKey,
            // A storage key is not something a browser can fetch, and the
            // bucket is private. Point at the API route that serves it.
            url: this.media.propertyPhotoUrl(propertyId, photo.ref),
            alt: photo.caption,
            position: startPosition + index,
            sourceUrl: photo.url,
            sourceRef: photo.ref,
          },
          update: {
            storageKey,
            url: this.media.propertyPhotoUrl(propertyId, photo.ref),
            alt: photo.caption,
            sourceUrl: photo.url,
          },
        });

        imported++;
      } catch (error) {
        failed++;
        this.logger.warn(
          `Photo ${photo.ref} failed: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }

    return { imported, failed };
  }

  private async uniqueSlug(base: string): Promise<string> {
    const clean = base || 'propiedad';
    for (let attempt = 0; attempt < 50; attempt++) {
      const candidate = attempt === 0 ? clean : `${clean}-${attempt + 1}`;
      const taken = await this.prisma.property.findUnique({
        where: { slug: candidate },
        select: { id: true },
      });
      if (!taken) return candidate;
    }
    throw ApiError.validation('No pudimos generar un slug único', 'slug');
  }
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
