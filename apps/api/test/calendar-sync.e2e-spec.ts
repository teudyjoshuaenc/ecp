import { INestApplication, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as crypto from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { CalendarSyncService } from '../src/modules/ical/calendar-sync.service';
import { AvailabilityService } from '../src/modules/availability/availability.service';
import { formatISODate, parseISODate } from '../src/common/date';

/**
 * The two ways a calendar gets filled: an owner's iCal feed, and staff painting
 * days by hand. They share a table, so the rules about which one may overwrite
 * the other are what these tests pin down.
 */
const RUN = crypto.randomUUID().slice(0, 8);

/** A day far enough out that the seed data never touches it. */
function day(offset: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 200 + offset);
  return d.toISOString().slice(0, 10);
}

function feedWith(ranges: Array<[string, string]>): string {
  return [
    'BEGIN:VCALENDAR',
    'PRODID:-//Airbnb Inc//Hosting Calendar 1.0.0//EN',
    'VERSION:2.0',
    ...ranges.flatMap(([start, end], i) => [
      'BEGIN:VEVENT',
      `UID:evt-${RUN}-${i}@airbnb.com`,
      `DTSTART;VALUE=DATE:${start.replace(/-/g, '')}`,
      `DTEND;VALUE=DATE:${end.replace(/-/g, '')}`,
      'SUMMARY:Reserved',
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ].join('\r\n');
}

describe('Calendar sync (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ical: CalendarSyncService;
  let availability: AvailabilityService;
  let propertyId: string;

  const originalFetch = global.fetch;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();

    prisma = app.get(PrismaService);
    ical = app.get(CalendarSyncService);
    availability = app.get(AvailabilityService);

    const property = await prisma.property.create({
      data: {
        slug: `test-sync-${RUN}`,
        name: `Test Sync ${RUN}`,
        type: 'VILLA',
        status: 'ACTIVE',
        capacity: 10,
        basePrice: '10000.00',
        calendarSource: 'ICAL',
        icalImportUrl: 'https://www.airbnb.com/calendar/ical/test.ics',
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

  function mockFeed(body: string, status = 200) {
    global.fetch = jest.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      headers: new Map([['content-length', String(body.length)]]) as never,
      text: () => Promise.resolve(body),
    }) as never;
  }

  describe('iCal import', () => {
    it('blocks every night of a reservation but not the checkout day', async () => {
      // 17th → 20th means the guest sleeps on 17, 18, 19 and leaves on the 20th.
      mockFeed(feedWith([[day(0), day(3)]]));

      const result = await ical.syncProperty(propertyId);
      expect(result.blocks).toBe(3);
      expect(result.daysBlocked).toBe(3);

      const blocked = await prisma.calendarDay.findMany({
        where: { propertyId },
        orderBy: { date: 'asc' },
      });
      expect(blocked.map((d) => formatISODate(d.date))).toEqual([day(0), day(1), day(2)]);
    });

    it('releases days the owner freed on the next sync', async () => {
      mockFeed(feedWith([[day(0), day(3)]]));
      await ical.syncProperty(propertyId);

      // The guest cancelled; the feed no longer lists those nights.
      mockFeed(feedWith([]));
      const result = await ical.syncProperty(propertyId);

      expect(result.daysReleased).toBe(3);
      expect(await prisma.calendarDay.count({ where: { propertyId } })).toBe(0);
    });

    it('never releases a day an admin blocked by hand', async () => {
      // Staff block a maintenance day the external calendar knows nothing about.
      await availability.replaceManualBlocks(
        propertyId,
        parseISODate(day(0)),
        parseISODate(day(5)),
        [day(4)],
      );

      mockFeed(feedWith([[day(0), day(2)]]));
      await ical.syncProperty(propertyId);

      // …and an empty feed must not wipe it out.
      mockFeed(feedWith([]));
      await ical.syncProperty(propertyId);

      const remaining = await prisma.calendarDay.findMany({ where: { propertyId } });
      expect(remaining).toHaveLength(1);
      expect(formatISODate(remaining[0].date)).toBe(day(4));
      expect(remaining[0].externalUid).toBeNull();
    });

    it('records the failure on the property instead of leaving it silently stale', async () => {
      // A wrong URL typically returns an HTML page, not an error status.
      mockFeed('<!doctype html><html>Log in</html>');

      await expect(ical.syncProperty(propertyId)).rejects.toThrow();

      const property = await prisma.property.findUniqueOrThrow({ where: { id: propertyId } });
      expect(property.calendarSyncStatus).toBe('FAILED');
      expect(property.calendarSyncError).toBeTruthy();
    });

    it('refuses a feed URL pointed at our own network', async () => {
      await prisma.property.update({
        where: { id: propertyId },
        data: { icalImportUrl: 'http://169.254.169.254/latest/meta-data/' },
      });

      await expect(ical.syncProperty(propertyId)).rejects.toThrow(/no está permitido/);

      await prisma.property.update({
        where: { id: propertyId },
        data: { icalImportUrl: 'https://www.airbnb.com/calendar/ical/test.ics' },
      });
    });
  });

  describe('manual painting', () => {
    it('saves a window idempotently', async () => {
      const dates = [day(1), day(2), day(6)];

      const first = await availability.replaceManualBlocks(
        propertyId,
        parseISODate(day(0)),
        parseISODate(day(10)),
        dates,
      );
      expect(first.blocked).toBe(3);

      // Saving the same month again is a no-op, not three more writes.
      const second = await availability.replaceManualBlocks(
        propertyId,
        parseISODate(day(0)),
        parseISODate(day(10)),
        dates,
      );
      expect(second.blocked).toBe(0);
      expect(second.released).toBe(0);
      expect(await prisma.calendarDay.count({ where: { propertyId } })).toBe(3);
    });

    it('treats an omitted day as an unblock', async () => {
      await availability.replaceManualBlocks(
        propertyId,
        parseISODate(day(0)),
        parseISODate(day(10)),
        [day(1), day(2)],
      );

      const result = await availability.replaceManualBlocks(
        propertyId,
        parseISODate(day(0)),
        parseISODate(day(10)),
        [day(1)],
      );

      expect(result.released).toBe(1);
      const remaining = await prisma.calendarDay.findMany({ where: { propertyId } });
      expect(remaining.map((d) => formatISODate(d.date))).toEqual([day(1)]);
    });

    it('leaves days owned by the feed alone', async () => {
      mockFeed(feedWith([[day(0), day(2)]]));
      await ical.syncProperty(propertyId);

      // Painting an unrelated day must not release the imported ones.
      await availability.replaceManualBlocks(
        propertyId,
        parseISODate(day(0)),
        parseISODate(day(10)),
        [day(7)],
      );

      const days = await prisma.calendarDay.findMany({
        where: { propertyId },
        orderBy: { date: 'asc' },
      });
      expect(days.map((d) => formatISODate(d.date))).toEqual([day(0), day(1), day(7)]);
    });

    it('rejects dates outside the window being saved', async () => {
      await expect(
        availability.replaceManualBlocks(
          propertyId,
          parseISODate(day(0)),
          parseISODate(day(5)),
          [day(9)],
        ),
      ).rejects.toThrow(/outside the window/);
    });
  });

  describe('showing unavailable properties', () => {
    /**
     * The public site wants a search to surface taken properties so it never
     * comes back empty. The bot must never see them, because everything it
     * lists it quotes — so the default has to stay "available only".
     */
    it('hides taken properties unless explicitly asked for them', async () => {
      mockFeed(feedWith([[day(0), day(3)]]));
      await ical.syncProperty(propertyId);

      const strict = await availability.search({
        checkIn: parseISODate(day(0)),
        checkOut: parseISODate(day(2)),
        guests: 2,
        limit: 50,
      });
      expect(strict.map((r) => r.id)).not.toContain(propertyId);
      expect(strict.every((r) => r.available)).toBe(true);
    });

    it('includes them, flagged, when the site asks', async () => {
      mockFeed(feedWith([[day(0), day(3)]]));
      await ical.syncProperty(propertyId);

      const relaxed = await availability.search({
        checkIn: parseISODate(day(0)),
        checkOut: parseISODate(day(2)),
        guests: 2,
        limit: 50,
        includeUnavailable: true,
      });

      const row = relaxed.find((r) => r.id === propertyId);
      expect(row).toBeDefined();
      expect(row!.available).toBe(false);
      expect(row!.unavailableReason).toBe('BLOCKED');
    });

    it('says when a taken property frees up again', async () => {
      mockFeed(feedWith([[day(0), day(3)]]));
      await ical.syncProperty(propertyId);

      const relaxed = await availability.search({
        checkIn: parseISODate(day(0)),
        checkOut: parseISODate(day(2)),
        guests: 2,
        limit: 50,
        includeUnavailable: true,
      });

      const row = relaxed.find((r) => r.id === propertyId)!;
      // The stay runs through day(2), so the first free 2-night run starts after.
      expect(row.nextAvailableFrom).toBe(day(3));
    });

    it('flags a property that is free but too small, without hiding it', async () => {
      mockFeed(feedWith([]));
      await ical.syncProperty(propertyId);

      const relaxed = await availability.search({
        checkIn: parseISODate(day(0)),
        checkOut: parseISODate(day(2)),
        guests: 500,
        limit: 50,
        includeUnavailable: true,
      });

      const row = relaxed.find((r) => r.id === propertyId)!;
      expect(row.available).toBe(false);
      expect(row.unavailableReason).toBe('CAPACITY');
    });

    it('ranks available results above unavailable ones', async () => {
      mockFeed(feedWith([[day(0), day(3)]]));
      await ical.syncProperty(propertyId);

      const relaxed = await availability.search({
        checkIn: parseISODate(day(0)),
        checkOut: parseISODate(day(2)),
        guests: 1,
        limit: 50,
        includeUnavailable: true,
      });

      const firstUnavailable = relaxed.findIndex((r) => !r.available);
      const lastAvailable = relaxed.map((r) => r.available).lastIndexOf(true);
      if (firstUnavailable !== -1 && lastAvailable !== -1) {
        expect(lastAvailable).toBeLessThan(firstUnavailable);
      }
    });
  });

  describe('availability honours imported blocks', () => {
    it('hides a property whose external calendar covers the dates', async () => {
      mockFeed(feedWith([[day(0), day(3)]]));
      await ical.syncProperty(propertyId);

      const results = await availability.search({
        checkIn: parseISODate(day(0)),
        checkOut: parseISODate(day(2)),
        guests: 2,
        limit: 20,
      });

      expect(results.map((r) => r.id)).not.toContain(propertyId);
    });

    it('still offers it the night after checkout', async () => {
      mockFeed(feedWith([[day(0), day(3)]]));
      await ical.syncProperty(propertyId);

      const results = await availability.search({
        checkIn: parseISODate(day(3)),
        checkOut: parseISODate(day(4)),
        guests: 2,
        limit: 20,
      });

      expect(results.map((r) => r.id)).toContain(propertyId);
    });
  });
});
