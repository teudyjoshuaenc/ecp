import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { BookingStatus, BookingType, LeadSource, UserRole } from '@prisma/client';
import { z } from 'zod';
import { BookingsService } from './bookings.service';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { IdempotencyService } from '../../common/idempotency.service';
import { paginationSchema } from '../../common/dto/pagination';
import { isoDateSchema } from '../../common/date';
import { Roles } from '../auth/public.decorator';
import { CurrentUser, type AuthUser } from '../auth/current-user';

const money = z.string().regex(/^\d+(\.\d{1,2})?$/, 'Expected an amount like 12500.00');

const createBookingSchema = z.object({
  propertyId: z.string().uuid().optional(),
  guestName: z.string().min(2).max(160),
  guestPhone: z.string().regex(/^\+?\d{8,15}$/, 'Expected an E.164-style phone number'),
  guestEmail: z.string().email().optional(),
  guestCount: z.number().int().min(1).max(1000),
  type: z.nativeEnum(BookingType),
  status: z.nativeEnum(BookingStatus).optional(),
  source: z.nativeEnum(LeadSource).optional(),
  checkIn: isoDateSchema,
  checkOut: isoDateSchema,
  totalAmount: money.optional(),
  depositAmount: money.optional(),
  eventPackageId: z.string().uuid().optional(),
  buffetPlanId: z.string().uuid().optional(),
  notes: z.string().max(2000).optional(),
});

const updateBookingSchema = z.object({
  status: z.nativeEnum(BookingStatus).optional(),
  guestName: z.string().min(2).max(160).optional(),
  guestPhone: z.string().regex(/^\+?\d{8,15}$/).optional(),
  guestEmail: z.string().email().optional(),
  guestCount: z.number().int().min(1).max(1000).optional(),
  checkIn: isoDateSchema.optional(),
  checkOut: isoDateSchema.optional(),
  totalAmount: money.optional(),
  depositAmount: money.optional(),
  depositPaidAt: z.coerce.date().nullable().optional(),
  balancePaidAt: z.coerce.date().nullable().optional(),
  paymentNote: z.string().max(500).optional(),
  ownerUserId: z.string().uuid().nullable().optional(),
  notes: z.string().max(2000).optional(),
  version: z.number().int().min(0).optional(),
});

const listSchema = paginationSchema.extend({
  status: z.nativeEnum(BookingStatus).optional(),
  type: z.nativeEnum(BookingType).optional(),
  propertyId: z.string().uuid().optional(),
  providerId: z.string().uuid().optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  q: z.string().min(1).max(80).optional(),
});

const weekSchema = z.object({
  week: isoDateSchema.optional(),
  propertyId: z.string().uuid().optional(),
  providerId: z.string().uuid().optional(),
});

@ApiTags('admin/bookings')
@Controller('admin/bookings')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF, UserRole.PROVIDER)
export class BookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(listSchema)) q: z.infer<typeof listSchema>,
  ) {
    return this.bookings.list(user, q);
  }

  /** Powers the weekly reservations grid in the ops dashboard. */
  @Get('week')
  week(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(weekSchema)) q: z.infer<typeof weekSchema>,
  ) {
    return this.bookings.weeklyView(user, q.week ?? new Date(), q);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bookings.findOne(user, id);
  }

  @Post()
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF)
  create(
    @Body(new ZodValidationPipe(createBookingSchema)) body: z.infer<typeof createBookingSchema>,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.idempotency.run(idempotencyKey, 'bookings.create', () =>
      this.bookings.create(body),
    );
  }

  /** Send `If-Match: <version>` (or a `version` field) to avoid clobbering. */
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateBookingSchema)) body: z.infer<typeof updateBookingSchema>,
    @Headers('if-match') ifMatch?: string,
  ) {
    const expected = ifMatch ? Number(ifMatch.replace(/"/g, '')) : undefined;
    return this.bookings.update(user, id, body, Number.isNaN(expected!) ? undefined : expected);
  }
}
