import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as crypto from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { CalendarSyncService } from '../src/modules/ical/calendar-sync.service';
import { AirbnbSourceService } from '../src/modules/ical/airbnb-source.service';
import { AvailabilityService } from '../src/modules/availability/availability.service';
import { formatISODate, parseISODate } from '../src/common/date';

/**
 * The Airbnb source reads a public availability calendar whose flags do not map
 * one-to-one onto ours. These tests pin the translation, and — more importantly
 * — pin the failure behaviour: every way this source can break must end in a
 * recorded failure, never in "no days are blocked".
 */
const RUN = crypto.randomUUID().slice(0, 8);
const LISTING_ID = '1569305740635108790';

function day(offset: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 60 + offset);
  return d.toISOString().slice(0, 10);
}

interface DayOverrides {
  available?: boolean;
  availableForCheckin?: boolean;
  availableForCheckout?: boolean;
  bookable?: boolean | null;
}

function merlinDay(date: string, o: DayOverrides = {}) {
  return {
    __typename: 'MerlinCalendarDay',
    calendarDate: date,
    available: o.available ?? true,
    maxNights: 365,
    minNights: 1,
    availableForCheckin: o.availableForCheckin ?? o.available ?? true,
    availableForCheckout: o.availableForCheckout ?? o.available ?? true,
    bookable: o.bookable === undefined ? (o.available ?? true) : o.bookable,
    price: { __typename: 'MerlinCalendarDayPrice', localPriceFormatted: null },
  };
}

function merlinResponse(days: ReturnType<typeof merlinDay>[]) {
  return {
    data: {
      merlin: {
        __typename: 'MerlinQuery',
        pdpAvailabilityCalendar: {
          __typename: 'MerlinPdpAvailabilityCalendarResponse',
          calendarMonths: [
            { __typename: 'MerlinCalendarMonth', month: 1, year: 2027, days, listingId: LISTING_ID },
          ],
        },
      },
    },
  };
}

describe('Airbnb availability source (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sync: CalendarSyncService;
  let availability: AvailabilityService;
  let propertyId: string;

  const originalFetch = global.fetch;

  beforeAll(async () => {
    process.env.AIRBNB_API_KEY = 'test-key';
    process.env.AIRBNB_PDP_QUERY_HASH = 'test-hash';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    prisma = app.get(PrismaService);
    sync = app.get(CalendarSyncService);
    availability = app.get(AvailabilityService);

    const property = await prisma.property.create({
      data: {
        slug: `test-abnb-${RUN}`,
        name: `Test Airbnb ${RUN}`,
        type: 'VILLA',
        status: 'ACTIVE',
        capacity: 10,
        basePrice: '10000.00',
        calendarSource: 'AIRBNB',
        airbnbListingId: LISTING_ID,
      },
    });
    propertyId = property.id;
  });

  afterAll(async () => {
    await prisma.calendarDay.deleteMany({ where: { propertyId } });
    await prisma.property.delete({ where: { id: propertyId } });
    global.fetch = originalFetch;
    await app.close();
  });

  beforeEach(async () => {
    await prisma.calendarDay.deleteMany({ where: { propertyId } });
  });

  function mockResponse(body: unknown, status = 200) {
    global.fetch = jest.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
      headers: new Map() as never,
    }) as never;
  }

  describe('listing id parsing', () => {
    it.each([
      ['https://www.airbnb.com/rooms/1569305740635108790', '1569305740635108790'],
      ['https://www.airbnb.com/rooms/1569305740635108790?check_in=2026-08-28', '1569305740635108790'],
      ['https://airbnb.com.do/rooms/plus/12345678', '12345678'],
      ['1569305740635108790', '1569305740635108790'],
    ])('reads %s', (input, expected) => {
      expect(AirbnbSourceService.parseListingId(input)).toBe(expected);
    });

    it('rejects anything it cannot read rather than guessing', () => {
      expect(AirbnbSourceService.parseListingId('https://www.airbnb.com/s/Santo-Domingo')).toBeNull();
      expect(AirbnbSourceService.parseListingId('villa paraiso')).toBeNull();
    });
  });

  describe('availability mapping', () => {
    it('blocks unavailable nights and leaves available ones alone', async () => {
      mockResponse(
        merlinResponse([
          merlinDay(day(0), { available: true }),
          merlinDay(day(1), { available: false }),
          merlinDay(day(2), { available: false }),
          merlinDay(day(3), { available: true }),
        ]),
      );

      const result = await sync.syncProperty(propertyId);
      expect(result.source).toBe('AIRBNB');
      expect(result.daysBlocked).toBe(2);

      const blocked = await prisma.calendarDay.findMany({
        where: { propertyId },
        orderBy: { date: 'asc' },
      });
      expect(blocked.map((d) => formatISODate(d.date))).toEqual([day(1), day(2)]);
    });

    it('still blocks a checkout day, because the departing guest holds that night', async () => {
      // available:false + availableForCheckout:true is the morning a stay ends.
      // The night itself is not bookable, so it must stay blocked.
      mockResponse(
        merlinResponse([
          merlinDay(day(0), { available: false, availableForCheckout: false }),
          merlinDay(day(1), { available: false, availableForCheckin: false, availableForCheckout: true }),
          merlinDay(day(2), { available: true }),
        ]),
      );

      await sync.syncProperty(propertyId);

      const blocked = await prisma.calendarDay.findMany({
        where: { propertyId },
        orderBy: { date: 'asc' },
      });
      expect(blocked.map((d) => formatISODate(d.date))).toEqual([day(0), day(1)]);
      expect(blocked[1].note).toMatch(/Salida/);
    });

    it('ignores past days, which come back unavailable with bookable:null', async () => {
      const past = new Date();
      past.setUTCDate(past.getUTCDate() - 5);

      mockResponse(
        merlinResponse([
          merlinDay(past.toISOString().slice(0, 10), { available: false, bookable: null }),
          merlinDay(day(1), { available: false }),
        ]),
      );

      const result = await sync.syncProperty(propertyId);
      expect(result.daysBlocked).toBe(1);
    });

    it('releases days the host freed on the next sync', async () => {
      mockResponse(
        merlinResponse([merlinDay(day(1), { available: false }), merlinDay(day(2), { available: false })]),
      );
      await sync.syncProperty(propertyId);

      mockResponse(merlinResponse([merlinDay(day(1), { available: false })]));
      const result = await sync.syncProperty(propertyId);

      expect(result.daysReleased).toBe(1);
      const remaining = await prisma.calendarDay.findMany({ where: { propertyId } });
      expect(remaining.map((d) => formatISODate(d.date))).toEqual([day(1)]);
    });

    it('never releases a day an admin blocked by hand', async () => {
      await availability.replaceManualBlocks(
        propertyId,
        parseISODate(day(0)),
        parseISODate(day(9)),
        [day(8)],
      );

      mockResponse(merlinResponse([merlinDay(day(1), { available: false })]));
      await sync.syncProperty(propertyId);

      mockResponse(merlinResponse([merlinDay(day(1), { available: true })]));
      await sync.syncProperty(propertyId);

      const remaining = await prisma.calendarDay.findMany({ where: { propertyId } });
      expect(remaining).toHaveLength(1);
      expect(formatISODate(remaining[0].date)).toBe(day(8));
      expect(remaining[0].externalUid).toBeNull();
    });
  });

  describe('failure behaviour', () => {
    /**
     * Every case here would, if mishandled, leave the property looking wide
     * open. That is the failure that double-books a villa, so each one must
     * throw and be recorded.
     */
    async function expectRecordedFailure(match: RegExp) {
      await expect(sync.syncProperty(propertyId)).rejects.toThrow(match);

      const property = await prisma.property.findUniqueOrThrow({ where: { id: propertyId } });
      expect(property.calendarSyncStatus).toBe('FAILED');
      expect(property.calendarSyncError).toBeTruthy();
    }

    it('names a rotated persisted-query hash instead of a generic 404', async () => {
      mockResponse({}, 404);
      await expectRecordedFailure(/consulta persistida/i);
    });

    it('tells staff to use the manual painter when Airbnb blocks the request', async () => {
      mockResponse({}, 403);
      await expectRecordedFailure(/manual/i);
    });

    it('fails on a 429 rather than treating it as an empty calendar', async () => {
      mockResponse({}, 429);
      await expectRecordedFailure(/429|manual/i);
    });

    it('fails when the response shape changes', async () => {
      // A schema change must never be read as "nothing is blocked".
      mockResponse({ data: { merlin: {} } });
      await expectRecordedFailure(/vacío|formato/i);
    });

    it('fails on a GraphQL error payload returned with HTTP 200', async () => {
      mockResponse({ errors: [{ message: 'Airlock challenge required' }] });
      await expectRecordedFailure(/Airlock|errores/i);
    });

    it('keeps previously imported blocks when a sync fails', async () => {
      mockResponse(merlinResponse([merlinDay(day(1), { available: false })]));
      await sync.syncProperty(propertyId);
      expect(await prisma.calendarDay.count({ where: { propertyId } })).toBe(1);

      mockResponse({}, 403);
      await expect(sync.syncProperty(propertyId)).rejects.toThrow();

      // The old block survives: a failed refresh must not free up a night.
      expect(await prisma.calendarDay.count({ where: { propertyId } })).toBe(1);
    });
  });

  describe('effect on public availability', () => {
    it('hides the property for nights the listing reports as taken', async () => {
      mockResponse(
        merlinResponse([merlinDay(day(1), { available: false }), merlinDay(day(2), { available: false })]),
      );
      await sync.syncProperty(propertyId);

      const taken = await availability.search({
        checkIn: parseISODate(day(1)),
        checkOut: parseISODate(day(3)),
        guests: 2,
        limit: 50,
      });
      expect(taken.map((r) => r.id)).not.toContain(propertyId);

      const free = await availability.search({
        checkIn: parseISODate(day(3)),
        checkOut: parseISODate(day(4)),
        guests: 2,
        limit: 50,
      });
      expect(free.map((r) => r.id)).toContain(propertyId);
    });
  });
});
