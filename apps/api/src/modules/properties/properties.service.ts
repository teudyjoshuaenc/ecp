import { Injectable } from '@nestjs/common';
import { Prisma, PropertyStatus, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiError } from '../../common/errors';
import { paginate, skipTake, type Pagination } from '../../common/dto/pagination';
import type { AuthUser } from '../auth/current-user';

export interface PropertyFilters extends Pagination {
  type?: Prisma.EnumPropertyTypeFilter['equals'];
  status?: PropertyStatus;
  minCapacity?: number;
  city?: string;
  providerId?: string;
}

const publicSelect = {
  id: true,
  slug: true,
  name: true,
  type: true,
  description: true,
  city: true,
  capacity: true,
  bedrooms: true,
  bathrooms: true,
  amenities: true,
  basePrice: true,
  dayPassPrice: true,
  cleaningFee: true,
  currency: true,
  refCode: true,
  photos: {
    select: { id: true, url: true, alt: true, position: true },
    orderBy: { position: 'asc' as const },
  },
} satisfies Prisma.PropertySelect;

@Injectable()
export class PropertiesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * A provider must never see or touch another provider's rows. Enforced here,
   * at the query layer — not by hiding a button in the UI.
   */
  private scopeFor(user: AuthUser): Prisma.PropertyWhereInput {
    if (user.role === UserRole.PROVIDER) {
      if (!user.providerId) throw ApiError.forbidden('Provider account is not linked to a provider');
      return { providerId: user.providerId };
    }
    return {};
  }

  async listPublic(filters: PropertyFilters) {
    const where: Prisma.PropertyWhereInput = {
      deletedAt: null,
      status: PropertyStatus.ACTIVE,
      ...(filters.type ? { type: filters.type } : {}),
      ...(filters.minCapacity ? { capacity: { gte: filters.minCapacity } } : {}),
      ...(filters.city ? { city: { contains: filters.city, mode: 'insensitive' } } : {}),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.property.findMany({
        where,
        select: publicSelect,
        orderBy: { basePrice: 'asc' },
        ...skipTake(filters),
      }),
      this.prisma.property.count({ where }),
    ]);

    return paginate(data, total, filters);
  }

  async findBySlug(slug: string) {
    const property = await this.prisma.property.findFirst({
      where: { slug, deletedAt: null, status: PropertyStatus.ACTIVE },
      select: publicSelect,
    });
    if (!property) throw ApiError.notFound('Property', slug);
    return property;
  }

  /** Resolves the short code embedded in TikTok/IG bio links. */
  async findByRefCode(refCode: string) {
    return this.prisma.property.findFirst({
      where: { refCode: refCode.toUpperCase(), deletedAt: null },
      select: publicSelect,
    });
  }

  async listForAdmin(user: AuthUser, filters: PropertyFilters) {
    const where: Prisma.PropertyWhereInput = {
      deletedAt: null,
      ...this.scopeFor(user),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.type ? { type: filters.type } : {}),
      ...(filters.providerId && user.role !== UserRole.PROVIDER
        ? { providerId: filters.providerId }
        : {}),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.property.findMany({
        where,
        include: { photos: { orderBy: { position: 'asc' } }, provider: { select: { id: true, name: true } } },
        orderBy: { updatedAt: 'desc' },
        ...skipTake(filters),
      }),
      this.prisma.property.count({ where }),
    ]);

    return paginate(data, total, filters);
  }

  async getForAdmin(user: AuthUser, id: string) {
    const property = await this.prisma.property.findFirst({
      where: { id, deletedAt: null, ...this.scopeFor(user) },
      include: { photos: { orderBy: { position: 'asc' } }, provider: true },
    });
    if (!property) throw ApiError.notFound('Property', id);
    return property;
  }

  async create(user: AuthUser, data: Prisma.PropertyUncheckedCreateInput) {
    if (user.role === UserRole.PROVIDER) {
      data.providerId = user.providerId!;
      data.ownerType = 'PROVIDER';
    }
    return this.prisma.property.create({ data });
  }

  async update(user: AuthUser, id: string, data: Prisma.PropertyUncheckedUpdateInput) {
    await this.getForAdmin(user, id); // scope check
    // A provider can never reassign a property away from itself.
    if (user.role === UserRole.PROVIDER) {
      delete data.providerId;
      delete data.ownerType;
    }
    return this.prisma.property.update({
      where: { id },
      // Recording the note is what dates the agreement. Without this, a
      // property not created through the Airbnb import can never satisfy the
      // content-import gate, no matter what the owner actually agreed to.
      data: { ...data, ...(data.ownerAgreementNote ? { ownerAgreementAt: new Date() } : {}) },
    });
  }

  /**
   * Photos are hard-deleted, unlike properties. A soft-deleted photo would keep
   * being served from storage, and "remove this photo" usually means the owner
   * asked us to stop showing it.
   */
  async removePhoto(user: AuthUser, propertyId: string, photoId: string) {
    await this.getForAdmin(user, propertyId); // scope check
    await this.prisma.propertyPhoto.delete({
      where: { id: photoId, propertyId },
    });
    return { id: photoId, deleted: true };
  }

  /** Soft delete — history matters for reporting and disputes. */
  async remove(user: AuthUser, id: string) {
    await this.getForAdmin(user, id);
    await this.prisma.property.update({
      where: { id },
      data: { deletedAt: new Date(), status: PropertyStatus.INACTIVE },
    });
    return { id, deleted: true };
  }
}
