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
import { ProviderStatus, UserRole } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { paginate, paginationSchema, skipTake } from '../../common/dto/pagination';
import { ApiError } from '../../common/errors';
import { Roles } from '../auth/public.decorator';

const listSchema = paginationSchema.extend({
  status: z.nativeEnum(ProviderStatus).optional(),
  q: z.string().min(1).max(80).optional(),
});

const updateSchema = z.object({
  name: z.string().min(2).max(160).optional(),
  contactName: z.string().max(160).optional(),
  email: z.string().email().optional(),
  commissionPct: z.number().min(0).max(100).optional(),
  status: z.nativeEnum(ProviderStatus).optional(),
  notes: z.string().max(2000).optional(),
});

const approveSchema = z.object({
  commissionPct: z.number().min(0).max(100).optional(),
  /** Optionally provision a scoped login so the provider manages their own calendar. */
  createLogin: z.boolean().default(false),
  email: z.string().email().optional(),
  temporaryPassword: z.string().min(8).optional(),
});

@ApiTags('admin/providers')
@Controller('admin/providers')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
export class ProvidersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Query(new ZodValidationPipe(listSchema)) q: z.infer<typeof listSchema>) {
    const where = {
      deletedAt: null,
      ...(q.status ? { status: q.status } : {}),
      ...(q.q
        ? {
            OR: [
              { name: { contains: q.q, mode: 'insensitive' as const } },
              { whatsappPhone: { contains: q.q } },
            ],
          }
        : {}),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.provider.findMany({
        where,
        include: {
          properties: {
            where: { deletedAt: null },
            select: { id: true, name: true, status: true },
          },
          _count: { select: { properties: true } },
        },
        // Pending approvals first: that queue is the manual gate on menu option 6.
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        ...skipTake(q),
      }),
      this.prisma.provider.count({ where }),
    ]);

    return paginate(data, total, q);
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const provider = await this.prisma.provider.findFirst({
      where: { id, deletedAt: null },
      include: {
        properties: { where: { deletedAt: null } },
        user: { select: { id: true, email: true, isActive: true, lastLoginAt: true } },
      },
    });
    if (!provider) throw ApiError.notFound('Provider', id);
    return provider;
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateSchema)) body: z.infer<typeof updateSchema>,
  ) {
    return this.prisma.provider.update({ where: { id }, data: body });
  }

  @Post(':id/approve')
  async approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(approveSchema)) body: z.infer<typeof approveSchema>,
  ) {
    const provider = await this.prisma.provider.update({
      where: { id },
      data: {
        status: ProviderStatus.APPROVED,
        approvedAt: new Date(),
        ...(body.commissionPct !== undefined ? { commissionPct: body.commissionPct } : {}),
      },
    });

    if (body.createLogin) {
      if (!body.email || !body.temporaryPassword) {
        throw ApiError.validation(
          'email and temporaryPassword are required when creating a provider login',
          'email',
        );
      }
      await this.prisma.user.create({
        data: {
          email: body.email.toLowerCase(),
          name: provider.name,
          role: UserRole.PROVIDER,
          providerId: provider.id,
          passwordHash: await AuthService.hashPassword(body.temporaryPassword),
        },
      });
    }

    return provider;
  }

  @Post(':id/reject')
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(z.object({ notes: z.string().max(2000).optional() })))
    body: { notes?: string },
  ) {
    return this.prisma.provider.update({
      where: { id },
      data: { status: ProviderStatus.REJECTED, notes: body.notes },
    });
  }
}
