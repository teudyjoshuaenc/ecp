import { Injectable, Logger } from '@nestjs/common';
import { CalendarStatus, CalendarSyncStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiError } from '../../common/errors';
import { eachDay, formatISODate } from '../../common/date';
import { describeEvent, IcalParseError, parseIcal, type IcalEvent } from './ical-parser';

export interface SyncResult {
  propertyId: string;
  events: number;
  daysBlocked: number;
  daysReleased: number;
  syncedAt: string;
}

/** Feeds are owner-supplied URLs; treat them as untrusted network input. */
const FETCH_TIMEOUT_MS = 15_000;
const MAX_FEED_BYTES = 5 * 1024 * 1024;

/** Nothing beyond this horizon is worth importing or storing. */
const HORIZON_DAYS = 540;

@Injectable()
export class IcalSyncService {
  private readonly logger = new Logger(IcalSyncService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * A host pastes the export URL from their own Airbnb/VRBO dashboard. Only
   * that published feed is ever fetched — no listing page is read or parsed.
   */
  async syncProperty(propertyId: string): Promise<SyncResult> {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, deletedAt: null },
      select: { id: true, name: true, icalImportUrl: true },
    });

    if (!property) throw ApiError.notFound('Property', propertyId);
    if (!property.icalImportUrl) {
      throw ApiError.validation('This property has no iCal feed configured', 'icalImportUrl');
    }

    try {
      const raw = await this.fetchFeed(property.icalImportUrl);
      const events = parseIcal(raw);
      const result = await this.applyEvents(property.id, events);

      await this.prisma.property.update({
        where: { id: property.id },
        data: {
          icalLastSyncAt: new Date(),
          icalSyncStatus: CalendarSyncStatus.OK,
          icalSyncError: null,
          icalEventCount: events.length,
        },
      });

      this.logger.log(
        `Synced ${property.name}: ${events.length} events, +${result.daysBlocked} / -${result.daysReleased} days`,
      );

      return { propertyId: property.id, events: events.length, ...result, syncedAt: new Date().toISOString() };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';

      // A broken feed must be visible in the admin, not silently stale — a
      // calendar that stopped updating looks exactly like a free calendar.
      await this.prisma.property.update({
        where: { id: property.id },
        data: { icalSyncStatus: CalendarSyncStatus.FAILED, icalSyncError: message.slice(0, 500) },
      });

      this.logger.error(`Sync failed for ${property.name}: ${message}`);

      if (error instanceof IcalParseError) {
        throw ApiError.validation(
          'El enlace no devolvió un calendario válido. Verifica que sea la URL de exportación iCal.',
          'icalImportUrl',
        );
      }
      throw error;
    }
  }

  /** Sweeps every property with a feed. Run on a schedule. */
  async syncAll(): Promise<{ synced: number; failed: number }> {
    const properties = await this.prisma.property.findMany({
      where: { deletedAt: null, icalImportUrl: { not: null } },
      select: { id: true },
    });

    let synced = 0;
    let failed = 0;

    for (const { id } of properties) {
      try {
        await this.syncProperty(id);
        synced++;
      } catch {
        // syncProperty already recorded the failure on the property row.
        failed++;
      }
    }

    return { synced, failed };
  }

  private async fetchFeed(url: string): Promise<string> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw ApiError.validation('El enlace del calendario no es una URL válida', 'icalImportUrl');
    }

    // The URL comes from a form. Without this, it is a server-side request
    // forgery hole pointed at our own network.
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw ApiError.validation('El calendario debe usar http o https', 'icalImportUrl');
    }
    if (this.isPrivateHost(parsed.hostname)) {
      throw ApiError.validation('Ese host no está permitido', 'icalImportUrl');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(parsed.toString(), {
        signal: controller.signal,
        redirect: 'follow',
        headers: { Accept: 'text/calendar, text/plain' },
      });

      if (!res.ok) {
        throw new Error(`El calendario respondió ${res.status}`);
      }

      const length = Number(res.headers.get('content-length') ?? 0);
      if (length > MAX_FEED_BYTES) {
        throw new Error('El calendario es demasiado grande');
      }

      const text = await res.text();
      if (text.length > MAX_FEED_BYTES) {
        throw new Error('El calendario es demasiado grande');
      }

      return text;
    } finally {
      clearTimeout(timeout);
    }
  }

  private isPrivateHost(hostname: string): boolean {
    const host = hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) return true;

    // Literal private/loopback/link-local addresses.
    if (/^127\./.test(host) || host === '::1' || host === '0.0.0.0') return true;
    if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
    if (/^169\.254\./.test(host)) return true;

    return false;
  }

  /**
   * External blocks are replaced wholesale on every sync, but only the ones this
   * feed owns: a day an admin blocked by hand has no externalUid and survives
   * untouched. Otherwise a resync would quietly unblock manual maintenance days.
   */
  private async applyEvents(propertyId: string, events: IcalEvent[]) {
    const horizon = new Date();
    horizon.setUTCDate(horizon.getUTCDate() + HORIZON_DAYS);

    const wanted = new Map<string, { date: Date; uid: string; note: string }>();

    for (const event of events) {
      for (const day of eachDay(event.start, event.end)) {
        if (day > horizon) continue;
        const key = formatISODate(day);
        if (!wanted.has(key)) {
          wanted.set(key, { date: day, uid: event.uid, note: describeEvent(event) });
        }
      }
    }

    const existing = await this.prisma.calendarDay.findMany({
      where: { propertyId, externalUid: { not: null } },
      select: { id: true, date: true },
    });

    const existingKeys = new Set(existing.map((d) => formatISODate(d.date)));
    const staleIds = existing
      .filter((d) => !wanted.has(formatISODate(d.date)))
      .map((d) => d.id);

    const toAdd = [...wanted.values()].filter((d) => !existingKeys.has(formatISODate(d.date)));

    await this.prisma.$transaction([
      // Days the external calendar released.
      this.prisma.calendarDay.deleteMany({ where: { id: { in: staleIds } } }),
      ...[...wanted.values()].map((day) =>
        this.prisma.calendarDay.upsert({
          where: { propertyId_date: { propertyId, date: day.date } },
          create: {
            propertyId,
            date: day.date,
            status: CalendarStatus.BLOCKED,
            externalUid: day.uid,
            note: day.note,
          },
          update: {
            status: CalendarStatus.BLOCKED,
            externalUid: day.uid,
            note: day.note,
          },
        }),
      ),
    ]);

    return { daysBlocked: toAdd.length, daysReleased: staleIds.length };
  }
}
