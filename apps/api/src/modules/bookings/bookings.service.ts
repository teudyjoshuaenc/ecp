import { Injectable, Logger } from '@nestjs/common';
import {
  BookingStatus,
  BookingType,
  LeadSource,
  Prisma,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AvailabilityService } from '../availability/availability.service';
import { ApiError, ErrorCode } from '../../common/errors';
import { paginate, skipTake, type Pagination } from '../../common/dto/pagination';
import { addDays, formatISODate, nightsBetween, startOfISOWeek } from '../../common/date';
import type { AuthUser } from '../auth/current-user';

export interface CreateBookingInput {
  propertyId?: string;
  guestName: string;
  guestPhone: string;
  guestEmail?: string;
  guestCount: number;
  type: BookingType;
  status?: BookingStatus;
  source?: LeadSource;
  checkIn: Date;
  checkOut: Date;
  totalAmount?: string;
  depositAmount?: string;
  eventPackageId?: string;
  buffetPlanId?: string;
  notes?: string;
}

export interface BookingFilters extends Pagination {
  status?: BookingStatus;
  type?: BookingType;
  propertyId?: string;
  providerId?: string;
  from?: Date;
  to?: Date;
  q?: string;
}

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: AvailabilityService,
  ) {}

  private scopeFor(user: AuthUser): Prisma.BookingWhereInput {
    if (user.role === UserRole.PROVIDER) {
      if (!user.providerId) throw ApiError.forbidden('Provider account is not linked to a provider');
      return { property: { providerId: user.providerId } };
    }
    return {};
  }

  /** Short, unambiguous, and readable over a voice note. No 0/O or 1/I. */
  private generateCode(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return `ECP-${code}`;
  }

  /**
   * Creating a booking is the one write where being "roughly right" is not an
   * option. Two guests can message about the same date within the same second:
   *
   *   1. lock the property row so concurrent confirmations serialise
   *   2. re-check availability *inside* the transaction
   *   3. let the DB exclusion constraint be the final backstop
   */
  async create(input: CreateBookingInput) {
    if (input.checkOut <= input.checkIn) {
      throw new ApiError(
        ErrorCode.INVALID_DATE_RANGE,
        'checkOut must be after checkIn',
        422,
        'checkOut',
      );
    }

    const blocking =
      (input.status ?? BookingStatus.LEAD) === BookingStatus.CONFIRMED ||
      input.status === BookingStatus.PAID_OFFLINE;

    return this.prisma.$transaction(async (tx) => {
      let totalAmount = input.totalAmount;

      if (input.propertyId) {
        const [property] = await tx.$queryRaw<
          Array<{ id: string; capacity: number; basePrice: Prisma.Decimal; dayPassPrice: Prisma.Decimal | null }>
        >`
          SELECT "id", "capacity", "basePrice", "dayPassPrice"
          FROM "properties"
          WHERE "id" = ${input.propertyId}::uuid AND "deletedAt" IS NULL
          FOR UPDATE
        `;

        if (!property) throw ApiError.notFound('Property', input.propertyId);

        if (input.guestCount > property.capacity) {
          throw new ApiError(
            ErrorCode.CAPACITY_EXCEEDED,
            `Esta propiedad admite hasta ${property.capacity} personas`,
            422,
            'guestCount',
          );
        }

        if (blocking) {
          const free = await this.availability.isAvailable(
            input.propertyId,
            input.checkIn,
            input.checkOut,
            input.type,
            { tx },
          );
          if (!free) throw ApiError.dateUnavailable();
        }

        if (!totalAmount) {
          const units =
            input.type === BookingType.DAY_PASS ? 1 : nightsBetween(input.checkIn, input.checkOut);
          const unitPrice =
            input.type === BookingType.DAY_PASS
              ? (property.dayPassPrice ?? property.basePrice)
              : property.basePrice;
          totalAmount = unitPrice.mul(units).toFixed(2);
        }
      }

      // Code collisions are astronomically unlikely but not impossible; retry.
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          return await tx.booking.create({
            data: {
              code: this.generateCode(),
              propertyId: input.propertyId,
              guestName: input.guestName,
              guestPhone: input.guestPhone,
              guestEmail: input.guestEmail,
              guestCount: input.guestCount,
              type: input.type,
              status: input.status ?? BookingStatus.LEAD,
              source: input.source ?? LeadSource.WHATSAPP,
              checkIn: input.checkIn,
              checkOut: input.checkOut,
              totalAmount: totalAmount ?? '0',
              depositAmount: input.depositAmount ?? '0',
              eventPackageId: input.eventPackageId,
              buffetPlanId: input.buffetPlanId,
              notes: input.notes,
            },
            include: { property: { select: { id: true, name: true, slug: true } } },
          });
        } catch (e) {
          const isCodeCollision =
            e instanceof Prisma.PrismaClientKnownRequestError &&
            e.code === 'P2002' &&
            (e.meta?.target as string[] | undefined)?.includes('code');
          if (!isCodeCollision) throw e;
        }
      }

      throw new ApiError(ErrorCode.INTERNAL, 'Could not allocate a booking code', 500);
    });
  }

  async list(user: AuthUser, filters: BookingFilters) {
    const where: Prisma.BookingWhereInput = {
      deletedAt: null,
      ...this.scopeFor(user),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.type ? { type: filters.type } : {}),
      ...(filters.propertyId ? { propertyId: filters.propertyId } : {}),
      ...(filters.providerId && user.role !== UserRole.PROVIDER
        ? { property: { providerId: filters.providerId } }
        : {}),
      // Overlap, not containment: a stay straddling the week boundary must show.
      ...(filters.from ? { checkOut: { gt: filters.from } } : {}),
      ...(filters.to ? { checkIn: { lt: filters.to } } : {}),
      ...(filters.q
        ? {
            OR: [
              { code: { contains: filters.q, mode: 'insensitive' } },
              { guestName: { contains: filters.q, mode: 'insensitive' } },
              { guestPhone: { contains: filters.q } },
            ],
          }
        : {}),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.booking.findMany({
        where,
        include: {
          property: { select: { id: true, name: true, slug: true, providerId: true } },
          ownerUser: { select: { id: true, name: true } },
        },
        orderBy: { checkIn: 'asc' },
        ...skipTake(filters),
      }),
      this.prisma.booking.count({ where }),
    ]);

    return paginate(data, total, filters);
  }

  async findOne(user: AuthUser, id: string) {
    const booking = await this.prisma.booking.findFirst({
      where: { id, deletedAt: null, ...this.scopeFor(user) },
      include: {
        property: true,
        ownerUser: { select: { id: true, name: true } },
        lead: true,
        vendorAssignments: { include: { vendor: true } },
        chefAssignments: { include: { chef: true } },
      },
    });
    if (!booking) throw ApiError.notFound('Booking', id);
    return booking;
  }

  /** Guest-facing lookup for menu option 5 — code or phone + date. */
  async lookupForGuest(params: { code?: string; phone?: string }) {
    if (!params.code && !params.phone) {
      throw ApiError.validation('Provide a booking code or a phone number');
    }

    return this.prisma.booking.findMany({
      where: {
        deletedAt: null,
        ...(params.code ? { code: params.code.toUpperCase() } : {}),
        ...(params.phone ? { guestPhone: params.phone } : {}),
      },
      select: {
        id: true,
        code: true,
        status: true,
        type: true,
        checkIn: true,
        checkOut: true,
        guestCount: true,
        totalAmount: true,
        depositAmount: true,
        currency: true,
        property: { select: { name: true, address: true } },
      },
      orderBy: { checkIn: 'desc' },
      take: 5,
    });
  }

  /**
   * Optimistic concurrency at the API layer: two admins editing the same
   * booking must not silently clobber each other.
   */
  async update(
    user: AuthUser,
    id: string,
    data: Prisma.BookingUncheckedUpdateInput & { version?: number },
    expectedVersion?: number,
  ) {
    const current = await this.findOne(user, id);
    const version = expectedVersion ?? (data.version as number | undefined);

    if (version !== undefined && version !== current.version) {
      throw ApiError.versionConflict(
        `Booking was modified by someone else (expected v${version}, found v${current.version})`,
      );
    }

    delete data.version;

    // Re-validate availability whenever a change would start consuming inventory.
    const nextStatus = (data.status as BookingStatus | undefined) ?? current.status;
    const nextCheckIn = (data.checkIn as Date | undefined) ?? current.checkIn;
    const nextCheckOut = (data.checkOut as Date | undefined) ?? current.checkOut;
    const nextType = (data.type as BookingType | undefined) ?? current.type;
    const willBlock = nextStatus === BookingStatus.CONFIRMED || nextStatus === BookingStatus.PAID_OFFLINE;

    if (willBlock && current.propertyId) {
      const free = await this.availability.isAvailable(
        current.propertyId,
        nextCheckIn,
        nextCheckOut,
        nextType,
        { excludeBookingId: id },
      );
      if (!free) throw ApiError.dateUnavailable();
    }

    return this.prisma.booking.update({
      where: { id },
      data: {
        ...data,
        version: { increment: 1 },
        ...(nextStatus === BookingStatus.CANCELLED && !current.cancelledAt
          ? { cancelledAt: new Date() }
          : {}),
      },
    });
  }

  /**
   * Week grid for the operations dashboard: one row per property, seven cells.
   */
  async weeklyView(user: AuthUser, anchor: Date, filters: { propertyId?: string; providerId?: string } = {}) {
    const weekStart = startOfISOWeek(anchor);
    const weekEnd = addDays(weekStart, 7);

    const bookings = await this.prisma.booking.findMany({
      where: {
        deletedAt: null,
        ...this.scopeFor(user),
        ...(filters.propertyId ? { propertyId: filters.propertyId } : {}),
        ...(filters.providerId && user.role !== UserRole.PROVIDER
          ? { property: { providerId: filters.providerId } }
          : {}),
        checkIn: { lt: weekEnd },
        checkOut: { gt: weekStart },
      },
      include: { property: { select: { id: true, name: true } } },
      orderBy: { checkIn: 'asc' },
    });

    const now = new Date();
    const in48h = new Date(now.getTime() + 48 * 3600_000);

    return {
      weekStart: formatISODate(weekStart),
      weekEnd: formatISODate(addDays(weekEnd, -1)),
      days: Array.from({ length: 7 }, (_, i) => formatISODate(addDays(weekStart, i))),
      bookings: bookings.map((b) => ({
        id: b.id,
        code: b.code,
        propertyId: b.propertyId,
        propertyName: b.property?.name ?? null,
        guestName: b.guestName,
        guestCount: b.guestCount,
        status: b.status,
        type: b.type,
        source: b.source,
        checkIn: formatISODate(b.checkIn),
        checkOut: formatISODate(b.checkOut),
        totalAmount: b.totalAmount.toFixed(2),
        depositAmount: b.depositAmount.toFixed(2),
        currency: b.currency,
      })),
      // The strip that turns a report into something staff open every morning.
      needsAttention: bookings
        .filter(
          (b) =>
            b.status !== BookingStatus.CANCELLED &&
            b.checkIn <= in48h &&
            b.checkIn >= now &&
            b.status !== BookingStatus.PAID_OFFLINE &&
            b.depositAmount.equals(0),
        )
        .map((b) => ({
          bookingId: b.id,
          code: b.code,
          reason: 'UNPAID_WITHIN_48H' as const,
          checkIn: formatISODate(b.checkIn),
        })),
    };
  }
}
