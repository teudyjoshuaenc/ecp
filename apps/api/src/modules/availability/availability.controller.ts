import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { BookingType } from '@prisma/client';
import { z } from 'zod';
import { AvailabilityService } from './availability.service';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { isoDateSchema } from '../../common/date';
import { Public } from '../auth/public.decorator';

const searchSchema = z.object({
  checkIn: isoDateSchema,
  checkOut: isoDateSchema,
  guests: z.coerce.number().int().min(1).max(500).optional(),
  type: z.nativeEnum(BookingType).default(BookingType.OVERNIGHT),
  limit: z.coerce.number().int().min(1).max(20).default(5),
  /**
   * Public site only. The bot must never send this: everything it lists, it
   * quotes, so an unavailable row there would become a promise we cannot keep.
   */
  includeUnavailable: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

const calendarSchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
});

@ApiTags('availability')
@Controller('availability')
export class AvailabilityController {
  constructor(private readonly availability: AvailabilityService) {}

  @Public()
  @Get('search')
  search(@Query(new ZodValidationPipe(searchSchema)) q: z.infer<typeof searchSchema>) {
    return this.availability.search(q);
  }

  @Public()
  @Get('properties/:id/calendar')
  calendar(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(calendarSchema)) q: z.infer<typeof calendarSchema>,
  ) {
    return this.availability.calendar(id, q.from, q.to);
  }
}
