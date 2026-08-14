import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { IcalSyncService } from './ical-sync.service';
import { PropertiesService } from '../properties/properties.service';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { Roles } from '../auth/public.decorator';
import { CurrentUser, type AuthUser } from '../auth/current-user';

const setFeedSchema = z.object({
  icalImportUrl: z.string().url().max(2000).nullable(),
});

@ApiTags('admin/calendar-sync')
@Controller('admin/properties/:id/ical')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF, UserRole.PROVIDER)
export class IcalController {
  constructor(
    private readonly ical: IcalSyncService,
    private readonly properties: PropertiesService,
  ) {}

  /** Save the export URL the owner copied from their own listing dashboard. */
  @Post()
  async setFeed(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(setFeedSchema)) body: z.infer<typeof setFeedSchema>,
  ) {
    await this.properties.update(user, id, {
      icalImportUrl: body.icalImportUrl,
      icalSyncStatus: 'NEVER_RUN',
      icalSyncError: null,
    });

    // Sync straight away so the person pasting the link finds out immediately
    // whether it works, instead of discovering it tomorrow.
    if (body.icalImportUrl) {
      return this.ical.syncProperty(id);
    }
    return { propertyId: id, cleared: true };
  }

  @Post('sync')
  async sync(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.properties.getForAdmin(user, id); // scope check
    return this.ical.syncProperty(id);
  }
}

@ApiTags('admin/calendar-sync')
@Controller('admin/calendar-sync')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
export class IcalAdminController {
  constructor(private readonly ical: IcalSyncService) {}

  @Post('run')
  runAll() {
    return this.ical.syncAll();
  }
}
