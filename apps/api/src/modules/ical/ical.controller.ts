import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CalendarSource, UserRole } from '@prisma/client';
import { z } from 'zod';
import { CalendarSyncService } from './calendar-sync.service';
import { AirbnbSourceService } from './airbnb-source.service';
import { PropertiesService } from '../properties/properties.service';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ApiError } from '../../common/errors';
import { Roles } from '../auth/public.decorator';
import { CurrentUser, type AuthUser } from '../auth/current-user';

const setSourceSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('NONE') }),
  z.object({ source: z.literal('ICAL'), icalImportUrl: z.string().url().max(2000) }),
  z.object({
    source: z.literal('AIRBNB'),
    /** Full listing URL or bare id — staff paste whichever they have. */
    airbnbListing: z.string().min(6).max(300),
  }),
]);

@ApiTags('admin/calendar-sync')
@Controller('admin/properties/:id/calendar-source')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF, UserRole.PROVIDER)
export class CalendarSourceController {
  constructor(
    private readonly sync: CalendarSyncService,
    private readonly properties: PropertiesService,
  ) {}

  @Post()
  async setSource(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(setSourceSchema)) body: z.infer<typeof setSourceSchema>,
  ) {
    const data =
      body.source === 'ICAL'
        ? {
            calendarSource: CalendarSource.ICAL,
            icalImportUrl: body.icalImportUrl,
            airbnbListingId: null,
          }
        : body.source === 'AIRBNB'
          ? {
              calendarSource: CalendarSource.AIRBNB,
              airbnbListingId: requireListingId(body.airbnbListing),
              icalImportUrl: null,
            }
          : {
              calendarSource: CalendarSource.NONE,
              icalImportUrl: null,
              airbnbListingId: null,
            };

    await this.properties.update(user, id, {
      ...data,
      calendarSyncStatus: 'NEVER_RUN',
      calendarSyncError: null,
    });

    // Sync straight away so whoever configured it finds out now whether it
    // works, rather than discovering the failure tomorrow.
    if (body.source === 'NONE') return { propertyId: id, cleared: true };
    return this.sync.syncProperty(id);
  }

  @Post('sync')
  async syncOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.properties.getForAdmin(user, id); // scope check
    return this.sync.syncProperty(id);
  }
}

@ApiTags('admin/calendar-sync')
@Controller('admin/calendar-sync')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
export class CalendarSyncAdminController {
  constructor(private readonly sync: CalendarSyncService) {}

  @Post('run')
  runAll() {
    return this.sync.syncAll();
  }
}

function requireListingId(input: string): string {
  const listingId = AirbnbSourceService.parseListingId(input);
  if (!listingId) {
    throw ApiError.validation(
      'No pudimos leer el ID del anuncio. Pega la URL completa (airbnb.com/rooms/…) o el número.',
      'airbnbListing',
    );
  }
  return listingId;
}
