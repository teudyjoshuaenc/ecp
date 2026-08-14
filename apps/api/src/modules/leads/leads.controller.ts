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
import { LeadSource, LeadStatus, LeadTopic, UserRole } from '@prisma/client';
import { z } from 'zod';
import { LeadsService } from './leads.service';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { IdempotencyService } from '../../common/idempotency.service';
import { paginationSchema } from '../../common/dto/pagination';
import { isoDateSchema } from '../../common/date';
import { Public, Roles } from '../auth/public.decorator';
import { CurrentUser, type AuthUser } from '../auth/current-user';

const listSchema = paginationSchema.extend({
  status: z.nativeEnum(LeadStatus).optional(),
  source: z.nativeEnum(LeadSource).optional(),
  topic: z.nativeEnum(LeadTopic).optional(),
  assignedUserId: z.string().uuid().optional(),
  propertyId: z.string().uuid().optional(),
  unansweredHours: z.coerce.number().int().min(1).max(720).optional(),
});

const updateSchema = z.object({
  status: z.nativeEnum(LeadStatus).optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  contactName: z.string().max(160).optional(),
  message: z.string().max(4000).optional(),
  propertyId: z.string().uuid().nullable().optional(),
  bookingId: z.string().uuid().nullable().optional(),
});

/** Web "contactar" click. Public, so it is deliberately narrow. */
const webLeadSchema = z.object({
  contactName: z.string().min(2).max(160),
  contactPhone: z.string().regex(/^\+?\d{8,15}$/, 'Expected an E.164-style phone number'),
  message: z.string().max(2000).optional(),
  propertyId: z.string().uuid().optional(),
  topic: z.nativeEnum(LeadTopic).default(LeadTopic.VILLA_RENTAL),
});

@ApiTags('leads')
@Controller('leads')
export class PublicLeadsController {
  constructor(
    private readonly leads: LeadsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Public()
  @Post()
  async create(
    @Body(new ZodValidationPipe(webLeadSchema)) body: z.infer<typeof webLeadSchema>,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const lead = await this.idempotency.run(idempotencyKey, 'leads.create', () =>
      this.leads.create({ ...body, source: LeadSource.WEB }),
    );
    // Only echo back what a public caller is allowed to see.
    return { id: lead.id, status: lead.status, createdAt: lead.createdAt };
  }
}

@ApiTags('admin/leads')
@Controller('admin/leads')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF, UserRole.PROVIDER)
export class AdminLeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(listSchema)) q: z.infer<typeof listSchema>,
  ) {
    return this.leads.list(user, q);
  }

  @Get('stats')
  stats(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(z.object({ from: isoDateSchema, to: isoDateSchema })))
    q: { from: Date; to: Date },
  ) {
    return this.leads.stats(user, q.from, q.to);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.leads.findOne(user, id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateSchema)) body: z.infer<typeof updateSchema>,
  ) {
    return this.leads.update(user, id, body);
  }

  @Post(':id/assign')
  assign(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(z.object({ assignedUserId: z.string().uuid().nullable() })))
    body: { assignedUserId: string | null },
  ) {
    return this.leads.assign(user, id, body.assignedUserId);
  }
}
