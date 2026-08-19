import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { patchSchema } from '../../common/dto/patch-schema';
import { PrismaService } from '../../prisma/prisma.service';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { Public, Roles } from '../auth/public.decorator';

const money = z.string().regex(/^\d+(\.\d{1,2})?$/, 'Expected an amount like 2500.00');

const eventPackageSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(3).max(160),
  description: z.string().max(4000).optional(),
  isActive: z.boolean().default(true),
  minGuests: z.number().int().min(1).optional(),
  maxGuests: z.number().int().min(1).optional(),
  includes: z.array(z.string()).default([]),
  tiers: z
    .array(
      z.object({
        name: z.string().min(1),
        upToGuests: z.number().int().min(1),
        price: money,
        currency: z.string().length(3).default('DOP'),
      }),
    )
    .default([]),
});

const buffetPlanSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(3).max(160),
  description: z.string().max(4000).optional(),
  isActive: z.boolean().default(true),
  menuItems: z.array(z.string()).default([]),
  pricePerPerson: money,
  currency: z.string().length(3).default('DOP'),
  minGuests: z.number().int().min(1).default(1),
});

@ApiTags('catalog')
@Controller()
export class CatalogController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get('event-packages')
  listEventPackages() {
    return this.prisma.eventPackage.findMany({
      where: { deletedAt: null, isActive: true },
      include: { tiers: { orderBy: { upToGuests: 'asc' } } },
      orderBy: { name: 'asc' },
    });
  }

  @Public()
  @Get('buffet-plans')
  listBuffetPlans() {
    return this.prisma.buffetPlan.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: { pricePerPerson: 'asc' },
    });
  }

  @Post('admin/event-packages')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  createEventPackage(
    @Body(new ZodValidationPipe(eventPackageSchema)) body: z.infer<typeof eventPackageSchema>,
  ) {
    const { tiers, ...pkg } = body;
    return this.prisma.eventPackage.create({
      data: { ...pkg, tiers: { create: tiers } },
      include: { tiers: true },
    });
  }

  @Patch('admin/event-packages/:id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  updateEventPackage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(patchSchema(eventPackageSchema)))
    body: Partial<z.infer<typeof eventPackageSchema>>,
  ) {
    const { tiers, ...pkg } = body;
    return this.prisma.eventPackage.update({
      where: { id },
      // Tiers are replaced wholesale — simpler and safe, since a package has few.
      data: { ...pkg, ...(tiers ? { tiers: { deleteMany: {}, create: tiers } } : {}) },
      include: { tiers: true },
    });
  }

  @Post('admin/buffet-plans')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  createBuffetPlan(
    @Body(new ZodValidationPipe(buffetPlanSchema)) body: z.infer<typeof buffetPlanSchema>,
  ) {
    return this.prisma.buffetPlan.create({ data: body });
  }

  @Patch('admin/buffet-plans/:id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  updateBuffetPlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(patchSchema(buffetPlanSchema)))
    body: Partial<z.infer<typeof buffetPlanSchema>>,
  ) {
    return this.prisma.buffetPlan.update({ where: { id }, data: body });
  }
}
