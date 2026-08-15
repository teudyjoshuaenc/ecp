import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { PropertiesService } from './properties.service';
import {
  createPropertySchema,
  propertyFiltersSchema,
  updatePropertySchema,
  type CreatePropertyDto,
  type PropertyFiltersDto,
  type UpdatePropertyDto,
} from './properties.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { isoDateSchema } from '../../common/date';
import { AvailabilityService } from '../availability/availability.service';
import { Public, Roles } from '../auth/public.decorator';
import { CurrentUser, type AuthUser } from '../auth/current-user';

const bulkCalendarSchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
  /** Every day that should be blocked in [from, to). Omission = available. */
  blockedDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(200),
});

const blockRangeSchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
  status: z.enum(['AVAILABLE', 'BLOCKED']),
  priceOverride: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

/** Public catalog. Cached at the edge — these pages don't change per second. */
@ApiTags('properties')
@Controller('properties')
export class PublicPropertiesController {
  constructor(private readonly properties: PropertiesService) {}

  @Public()
  @Get()
  list(@Query(new ZodValidationPipe(propertyFiltersSchema)) q: PropertyFiltersDto) {
    return this.properties.listPublic(q);
  }

  @Public()
  @Get('ref/:refCode')
  byRef(@Param('refCode') refCode: string) {
    return this.properties.findByRefCode(refCode);
  }

  @Public()
  @Get(':slug')
  bySlug(@Param('slug') slug: string) {
    return this.properties.findBySlug(slug);
  }
}

/** Everything that mutates lives under an auth-gated namespace. */
@ApiTags('admin/properties')
@Controller('admin/properties')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF, UserRole.PROVIDER)
export class AdminPropertiesController {
  constructor(
    private readonly properties: PropertiesService,
    private readonly availability: AvailabilityService,
  ) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(propertyFiltersSchema)) q: PropertyFiltersDto,
  ) {
    return this.properties.listForAdmin(user, q);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.properties.getForAdmin(user, id);
  }

  @Post()
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createPropertySchema)) body: CreatePropertyDto,
  ) {
    return this.properties.create(user, body);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updatePropertySchema)) body: UpdatePropertyDto,
  ) {
    return this.properties.update(user, id, body);
  }

  @Delete(':id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.properties.remove(user, id);
  }

  /** Hard delete: a photo we should not be showing must actually stop being served. */
  @Delete(':id/photos/:photoId')
  removePhoto(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
  ) {
    return this.properties.removePhoto(user, id, photoId);
  }

  /**
   * Calendar painter: save a whole window's manual blocks in one request.
   *
   * This is the workflow for owners who cannot produce an iCal feed — staff read
   * the owner's calendar, paint the busy days, and save the month. Sending the
   * full set (rather than deltas) makes it idempotent and makes an unblock just
   * an omission.
   */
  @Post(':id/calendar/bulk')
  async saveCalendarWindow(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(bulkCalendarSchema)) body: z.infer<typeof bulkCalendarSchema>,
  ) {
    await this.properties.getForAdmin(user, id);
    return this.availability.replaceManualBlocks(id, body.from, body.to, body.blockedDates);
  }

  /** Calendar editor: block/unblock a span, optionally overriding price. */
  @Post(':id/calendar')
  async setCalendar(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(blockRangeSchema)) body: z.infer<typeof blockRangeSchema>,
  ) {
    await this.properties.getForAdmin(user, id); // scope check before mutating
    return this.availability.setRangeStatus(id, body.from, body.to, body.status, {
      priceOverride: body.priceOverride ?? undefined,
      note: body.note ?? undefined,
    });
  }
}
