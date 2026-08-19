import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ProspectStatus, ProviderStatus, UserRole } from '@prisma/client';
import { z } from 'zod';
import { patchSchema } from '../../common/dto/patch-schema';
import { PrismaService } from '../../prisma/prisma.service';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { paginate, paginationSchema, skipTake } from '../../common/dto/pagination';
import { ApiError } from '../../common/errors';
import { Roles } from '../auth/public.decorator';
import { CurrentUser, type AuthUser } from '../auth/current-user';

/**
 * Outreach pipeline for properties we want to carry but do not represent yet.
 *
 * A prospect is never published and holds no imported media: the source URL is a
 * bookmark for the person making the call. Once the owner agrees, `convert`
 * turns it into a real Provider, and the listing is built from what the owner
 * gives us — photos included.
 */

const createSchema = z.object({
  sourceUrl: z.string().url().max(2000),
  title: z.string().min(3).max(200),
  city: z.string().max(120).optional(),
  estimatedCapacity: z.number().int().min(1).max(1000).optional(),
  contactName: z.string().max(160).optional(),
  contactPhone: z.string().regex(/^\+?\d{8,15}$/).optional(),
  contactEmail: z.string().email().optional(),
  notes: z.string().max(4000).optional(),
});

const updateSchema = patchSchema(createSchema).extend({
  status: z.nativeEnum(ProspectStatus).optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  lastContactedAt: z.coerce.date().nullable().optional(),
});

const listSchema = paginationSchema.extend({
  status: z.nativeEnum(ProspectStatus).optional(),
  q: z.string().min(1).max(80).optional(),
});

const convertSchema = z.object({
  whatsappPhone: z.string().regex(/^\+?\d{8,15}$/),
  providerName: z.string().min(2).max(160).optional(),
  commissionPct: z.number().min(0).max(100).optional(),
});

@ApiTags('admin/prospects')
@Controller('admin/prospects')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF)
export class ProspectsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Query(new ZodValidationPipe(listSchema)) q: z.infer<typeof listSchema>) {
    const where = {
      deletedAt: null,
      ...(q.status ? { status: q.status } : {}),
      ...(q.q
        ? {
            OR: [
              { title: { contains: q.q, mode: 'insensitive' as const } },
              { city: { contains: q.q, mode: 'insensitive' as const } },
              { contactName: { contains: q.q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.propertyProspect.findMany({
        where,
        include: {
          assignedUser: { select: { id: true, name: true } },
          convertedProvider: { select: { id: true, name: true } },
        },
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        ...skipTake(q),
      }),
      this.prisma.propertyProspect.count({ where }),
    ]);

    return paginate(data, total, q);
  }

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createSchema)) body: z.infer<typeof createSchema>,
  ) {
    return this.prisma.propertyProspect.create({
      data: {
        ...body,
        sourceSite: hostOf(body.sourceUrl),
        assignedUserId: user.id,
      },
    });
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateSchema)) body: z.infer<typeof updateSchema>,
  ) {
    return this.prisma.propertyProspect.update({
      where: { id },
      data: {
        ...body,
        // Marking someone contacted without stamping when is how follow-ups
        // get lost; do it automatically.
        ...(body.status === ProspectStatus.CONTACTED && !body.lastContactedAt
          ? { lastContactedAt: new Date() }
          : {}),
      },
    });
  }

  /**
   * The owner said yes. Create the Provider so the normal onboarding path takes
   * over — the listing itself is built from what they send us.
   */
  @Post(':id/convert')
  async convert(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(convertSchema)) body: z.infer<typeof convertSchema>,
  ) {
    const prospect = await this.prisma.propertyProspect.findFirst({
      where: { id, deletedAt: null },
    });
    if (!prospect) throw ApiError.notFound('Prospect', id);
    if (prospect.convertedProviderId) {
      throw ApiError.validation('This prospect was already converted');
    }

    const provider = await this.prisma.provider.upsert({
      where: { whatsappPhone: body.whatsappPhone },
      create: {
        name: body.providerName ?? prospect.title,
        contactName: prospect.contactName,
        whatsappPhone: body.whatsappPhone,
        email: prospect.contactEmail,
        status: ProviderStatus.APPROVED,
        approvedAt: new Date(),
        commissionPct: body.commissionPct?.toString(),
        notes: `Convertido desde prospecto: ${prospect.sourceUrl}`,
      },
      update: { status: ProviderStatus.APPROVED, approvedAt: new Date() },
    });

    await this.prisma.propertyProspect.update({
      where: { id },
      data: {
        status: ProspectStatus.WON,
        convertedProviderId: provider.id,
        convertedAt: new Date(),
      },
    });

    return provider;
  }
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}
