import { Injectable, Logger } from '@nestjs/common';
import { BookingType, Prisma, PropertyStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { addDays, eachDay, formatISODate, nightsBetween, parseISODate } from '../../common/date';
import { ApiError } from '../../common/errors';

/**
 * Booking statuses that actually consume inventory. A LEAD is an intention, not
 * a reservation — it must never make a date look busy.
 */
export const BLOCKING_STATUSES = ['CONFIRMED', 'PAID_OFFLINE'] as const;

export interface AvailabilityQuery {
  checkIn: Date;
  /** Exclusive. */
  checkOut: Date;
  guests?: number;
  type?: BookingType;
  propertyType?: string;
  limit?: number;
  /**
   * Return properties that are taken for these dates too, flagged rather than
   * filtered out. The public site wants them so a search never comes back
   * empty; the bot must NOT pass this, because anything it lists it quotes.
   */
  includeUnavailable?: boolean;
}

export interface AvailableProperty {
  id: string;
  slug: string;
  name: string;
  type: string;
  capacity: number;
  basePrice: string;
  dayPassPrice: string | null;
  currency: string;
  coverPhotoUrl: string | null;
  /** Sum of nightly prices honouring per-date overrides. */
  quotedTotal: string;
  nights: number;
  /** False only ever appears when includeUnavailable was requested. */
  available: boolean;
  /** Why it is taken, for a useful message instead of a blank result. */
  unavailableReason: 'BOOKED' | 'BLOCKED' | 'CAPACITY' | null;
  /** Next stretch that fits the same number of nights, if we found one. */
  nextAvailableFrom: string | null;
}

@Injectable()
export class AvailabilityService {
  private readonly logger = new Logger(AvailabilityService.name);

  constructor(private readonly prisma: PrismaService) {}

  private assertRange(checkIn: Date, checkOut: Date) {
    if (checkOut <= checkIn) {
      throw ApiError.validation('checkOut must be after checkIn', 'checkOut');
    }
    if (nightsBetween(checkIn, checkOut) > 365) {
      throw ApiError.validation('Range cannot exceed 365 nights', 'checkOut');
    }
  }

  /**
   * The hot path: every "¿tienen disponible el 20?" message runs this.
   * Kept as one SQL round-trip — overlap check, blocked-day check, capacity
   * filter and price computation all happen in the database.
   */
  async search(query: AvailabilityQuery): Promise<AvailableProperty[]> {
    const {
      checkIn,
      checkOut,
      guests,
      type = BookingType.OVERNIGHT,
      limit = 5,
      includeUnavailable = false,
    } = query;
    this.assertRange(checkIn, checkOut);

    const nights = nightsBetween(checkIn, checkOut);
    // A day pass occupies a single calendar day; overnight stays are priced per night.
    const priceUnits = type === BookingType.DAY_PASS ? 1 : nights;

    // Bind dates as 'YYYY-MM-DD' strings, never as JS Dates. A Date is an
    // instant, and casting an instant to ::date resolves it in the session
    // timezone — in America/Santo_Domingo that silently shifts every boundary
    // back a day and makes adjacent stays look like they overlap.
    const [inDate, outDate] = [formatISODate(checkIn), formatISODate(checkOut)];

    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        slug: string;
        name: string;
        type: string;
        capacity: number;
        basePrice: Prisma.Decimal;
        dayPassPrice: Prisma.Decimal | null;
        currency: string;
        coverPhotoUrl: string | null;
        quotedTotal: Prisma.Decimal;
        hasBooking: boolean;
        hasBlock: boolean;
        tooSmall: boolean;
      }>
    >`
      WITH candidate AS (
        SELECT
          p.*,
          EXISTS (
            SELECT 1 FROM "bookings" b
            WHERE b."propertyId" = p."id"
              AND b."deletedAt" IS NULL
              AND b."status" = ANY (ARRAY['CONFIRMED','PAID_OFFLINE']::"BookingStatus"[])
              AND b."type" = ${type}::"BookingType"
              AND daterange(b."checkIn", b."checkOut", '[)')
                  && daterange(${inDate}::date, ${outDate}::date, '[)')
          ) AS "hasBooking",
          EXISTS (
            SELECT 1 FROM "calendar_days" c
            WHERE c."propertyId" = p."id"
              AND c."status" <> 'AVAILABLE'::"CalendarStatus"
              AND c."date" >= ${inDate}::date
              AND c."date" <  ${outDate}::date
          ) AS "hasBlock",
          (${guests ?? null}::int IS NOT NULL AND p."capacity" < ${guests ?? null}::int) AS "tooSmall"
        FROM "properties" p
        WHERE p."deletedAt" IS NULL
          AND p."status" = ${PropertyStatus.ACTIVE}::"PropertyStatus"
      )
      SELECT
        c."id"::text,
        c."slug",
        c."name",
        c."type"::text,
        c."capacity",
        c."basePrice",
        c."dayPassPrice",
        c."currency",
        (
          SELECT ph."url" FROM "property_photos" ph
          WHERE ph."propertyId" = c."id"
          ORDER BY ph."position" ASC LIMIT 1
        ) AS "coverPhotoUrl",
        COALESCE(
          (
            SELECT SUM(COALESCE(cd."priceOverride", base.unit))
            FROM generate_series(
              ${inDate}::date,
              ${outDate}::date - INTERVAL '1 day',
              INTERVAL '1 day'
            ) AS g(day)
            LEFT JOIN "calendar_days" cd
              ON cd."propertyId" = c."id" AND cd."date" = g.day::date
            CROSS JOIN LATERAL (
              SELECT CASE
                WHEN ${type}::"BookingType" = 'DAY_PASS'
                  THEN COALESCE(c."dayPassPrice", c."basePrice")
                ELSE c."basePrice"
              END AS unit
            ) AS base
          ),
          c."basePrice" * ${priceUnits}
        ) AS "quotedTotal",
        c."hasBooking",
        c."hasBlock",
        c."tooSmall"
      FROM candidate c
      WHERE ${includeUnavailable}::boolean
         OR (NOT c."hasBooking" AND NOT c."hasBlock" AND NOT c."tooSmall")
      -- Available first, then cheapest: an unavailable match is a suggestion,
      -- never something that outranks a real one.
      ORDER BY (c."hasBooking" OR c."hasBlock" OR c."tooSmall") ASC, c."basePrice" ASC
      LIMIT ${limit}
    `;

    const results = rows.map((r) => {
      const available = !r.hasBooking && !r.hasBlock && !r.tooSmall;
      return {
        id: r.id,
        slug: r.slug,
        name: r.name,
        type: r.type,
        capacity: r.capacity,
        basePrice: r.basePrice.toFixed(2),
        dayPassPrice: r.dayPassPrice?.toFixed(2) ?? null,
        currency: r.currency,
        coverPhotoUrl: r.coverPhotoUrl,
        quotedTotal: r.quotedTotal.toFixed(2),
        nights,
        available,
        unavailableReason: available
          ? null
          : r.tooSmall
            ? ('CAPACITY' as const)
            : r.hasBooking
              ? ('BOOKED' as const)
              : ('BLOCKED' as const),
        nextAvailableFrom: null as string | null,
      };
    });

    // Telling someone "taken" is half an answer; telling them when it frees up
    // is the other half. Only worth the extra query for the ones we will show.
    if (includeUnavailable) {
      await Promise.all(
        results
          .filter((r) => !r.available && r.unavailableReason !== 'CAPACITY')
          .map(async (r) => {
            r.nextAvailableFrom = await this.nextOpening(r.id, checkOut, nights, type);
          }),
      );
    }

    return results;
  }

  /**
   * First date on or after `from` where this property has `nights` free nights
   * in a row. Used to turn "no disponible" into "libre desde el 3 de octubre".
   *
   * Scans a bounded window in one query rather than probing date by date, and
   * gives up rather than paging forever — a suggestion is a nicety, so it must
   * never cost more than the answer it decorates.
   */
  private async nextOpening(
    propertyId: string,
    from: Date,
    nights: number,
    type: BookingType,
    horizonDays = 120,
  ): Promise<string | null> {
    const start = formatISODate(from);
    const end = formatISODate(addDays(from, horizonDays));

    const rows = await this.prisma.$queryRaw<Array<{ day: Date; free: boolean }>>`
      SELECT g.day::date AS day,
        NOT (
          EXISTS (
            SELECT 1 FROM "bookings" b
            WHERE b."propertyId" = ${propertyId}::uuid
              AND b."deletedAt" IS NULL
              AND b."status" = ANY (ARRAY['CONFIRMED','PAID_OFFLINE']::"BookingStatus"[])
              AND b."type" = ${type}::"BookingType"
              AND g.day::date >= b."checkIn" AND g.day::date < b."checkOut"
          )
          OR EXISTS (
            SELECT 1 FROM "calendar_days" c
            WHERE c."propertyId" = ${propertyId}::uuid
              AND c."status" <> 'AVAILABLE'::"CalendarStatus"
              AND c."date" = g.day::date
          )
        ) AS free
      FROM generate_series(${start}::date, ${end}::date, INTERVAL '1 day') AS g(day)
      ORDER BY g.day
    `;

    let run = 0;
    for (const row of rows) {
      run = row.free ? run + 1 : 0;
      if (run >= nights) {
        // The run ends here, so it started `nights` days earlier.
        const startIndex = rows.indexOf(row) - nights + 1;
        return formatISODate(rows[startIndex].day);
      }
    }

    return null;
  }

  /** Single-property check used before converting a lead into a booking. */
  async isAvailable(
    propertyId: string,
    checkIn: Date,
    checkOut: Date,
    type: BookingType = BookingType.OVERNIGHT,
    opts: { tx?: Prisma.TransactionClient; excludeBookingId?: string } = {},
  ): Promise<boolean> {
    this.assertRange(checkIn, checkOut);
    const db = opts.tx ?? this.prisma;
    const [inDate, outDate] = [formatISODate(checkIn), formatISODate(checkOut)];

    const [{ available }] = await db.$queryRaw<Array<{ available: boolean }>>`
      SELECT NOT EXISTS (
        SELECT 1 FROM "bookings" b
        WHERE b."propertyId" = ${propertyId}::uuid
          AND b."deletedAt" IS NULL
          AND b."status" = ANY (ARRAY['CONFIRMED','PAID_OFFLINE']::"BookingStatus"[])
          AND b."type" = ${type}::"BookingType"
          AND (${opts.excludeBookingId ?? null}::uuid IS NULL OR b."id" <> ${opts.excludeBookingId ?? null}::uuid)
          AND daterange(b."checkIn", b."checkOut", '[)')
              && daterange(${inDate}::date, ${outDate}::date, '[)')
      ) AND NOT EXISTS (
        SELECT 1 FROM "calendar_days" c
        WHERE c."propertyId" = ${propertyId}::uuid
          AND c."status" <> 'AVAILABLE'::"CalendarStatus"
          AND c."date" >= ${inDate}::date
          AND c."date" <  ${outDate}::date
      ) AS available
    `;

    return available;
  }

  /**
   * Day-by-day view for the public property page and the admin calendar editor.
   * Bounded to 180 days so a crafted query can't ask for a decade.
   */
  async calendar(propertyId: string, from: Date, to: Date) {
    this.assertRange(from, to);
    if (nightsBetween(from, to) > 180) {
      throw ApiError.validation('Calendar range cannot exceed 180 days', 'to');
    }

    const [days, bookings, property] = await Promise.all([
      this.prisma.calendarDay.findMany({
        where: { propertyId, date: { gte: from, lt: to } },
        orderBy: { date: 'asc' },
      }),
      this.prisma.booking.findMany({
        where: {
          propertyId,
          deletedAt: null,
          status: { in: ['CONFIRMED', 'PAID_OFFLINE'] },
          checkIn: { lt: to },
          checkOut: { gt: from },
        },
        select: { id: true, checkIn: true, checkOut: true, status: true, type: true },
      }),
      this.prisma.property.findFirst({
        where: { id: propertyId, deletedAt: null },
        select: { basePrice: true, currency: true },
      }),
    ]);

    if (!property) throw ApiError.notFound('Property', propertyId);

    const overrides = new Map(days.map((d) => [formatISODate(d.date), d]));

    return eachDay(from, to).map((day) => {
      const key = formatISODate(day);
      const override = overrides.get(key);
      const booking = bookings.find((b) => day >= b.checkIn && day < b.checkOut);

      return {
        date: key,
        status: booking ? 'BOOKED' : (override?.status ?? 'AVAILABLE'),
        price: (override?.priceOverride ?? property.basePrice).toFixed(2),
        currency: property.currency,
        bookingId: booking?.id ?? null,
        note: override?.note ?? null,
      };
    });
  }

  /**
   * Replace the manual blocks inside a window with exactly `blockedDates`.
   *
   * This is what the calendar painter posts: staff look at the owner's calendar,
   * paint the busy days, and save the whole month at once. Idempotent by design —
   * saving the same month twice changes nothing.
   *
   * Two kinds of day are deliberately left alone:
   *   - days owned by an iCal feed (externalUid set), which resync owns
   *   - days consumed by a real Booking, which are not calendar rows at all
   */
  async replaceManualBlocks(propertyId: string, from: Date, to: Date, blockedDates: string[]) {
    this.assertRange(from, to);
    if (nightsBetween(from, to) > 180) {
      throw ApiError.validation('Range cannot exceed 180 days', 'to');
    }

    const windowDays = new Set(eachDay(from, to).map(formatISODate));
    const wanted = new Set(blockedDates);

    for (const date of wanted) {
      if (!windowDays.has(date)) {
        throw ApiError.validation(`${date} is outside the window being saved`, 'blockedDates');
      }
    }

    const existing = await this.prisma.calendarDay.findMany({
      where: { propertyId, date: { gte: from, lt: to }, externalUid: null },
      select: { id: true, date: true, status: true },
    });

    const existingBlocked = new Set(
      existing.filter((d) => d.status !== 'AVAILABLE').map((d) => formatISODate(d.date)),
    );

    const toRelease = existing
      .filter((d) => d.status !== 'AVAILABLE' && !wanted.has(formatISODate(d.date)))
      .map((d) => d.id);

    const toBlock = [...wanted].filter((d) => !existingBlocked.has(d));

    await this.prisma.$transaction([
      this.prisma.calendarDay.deleteMany({ where: { id: { in: toRelease } } }),
      ...toBlock.map((date) =>
        this.prisma.calendarDay.upsert({
          where: { propertyId_date: { propertyId, date: parseISODate(date) } },
          create: {
            propertyId,
            date: parseISODate(date),
            status: 'BLOCKED',
            note: 'Bloqueo manual',
          },
          update: { status: 'BLOCKED' },
        }),
      ),
    ]);

    return {
      propertyId,
      from: formatISODate(from),
      to: formatISODate(addDays(to, -1)),
      blocked: toBlock.length,
      released: toRelease.length,
      totalBlocked: wanted.size,
    };
  }

  /** Block or unblock a span of days; used by the admin calendar editor. */
  async setRangeStatus(
    propertyId: string,
    from: Date,
    to: Date,
    status: 'AVAILABLE' | 'BLOCKED',
    opts: { priceOverride?: string | null; note?: string | null } = {},
  ) {
    this.assertRange(from, to);

    const days = eachDay(from, to);
    await this.prisma.$transaction(
      days.map((date) =>
        this.prisma.calendarDay.upsert({
          where: { propertyId_date: { propertyId, date } },
          create: {
            propertyId,
            date,
            status,
            priceOverride: opts.priceOverride ?? null,
            note: opts.note ?? null,
          },
          update: {
            status,
            ...(opts.priceOverride !== undefined ? { priceOverride: opts.priceOverride } : {}),
            ...(opts.note !== undefined ? { note: opts.note } : {}),
          },
        }),
      ),
    );

    return { propertyId, from: formatISODate(from), to: formatISODate(addDays(to, -1)), status, days: days.length };
  }
}
