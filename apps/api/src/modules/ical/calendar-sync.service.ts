import { Injectable, Logger } from '@nestjs/common';
import { CalendarSource, CalendarStatus, CalendarSyncStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiError } from '../../common/errors';
import { formatISODate } from '../../common/date';
import { IcalSourceService } from './ical-sync.service';
import { AirbnbSourceService } from './airbnb-source.service';
import { IcalParseError } from './ical-parser';
import type { CalendarBlock } from './calendar-block';

export interface SyncResult {
  propertyId: string;
  source: CalendarSource;
  blocks: number;
  daysBlocked: number;
  daysReleased: number;
  syncedAt: string;
}

/** Nothing beyond this horizon is worth importing or storing. */
const HORIZON_DAYS = 540;

/** Politeness gap between properties during a sweep. */
const SWEEP_DELAY_MS = 1_500;

@Injectable()
export class CalendarSyncService {
  private readonly logger = new Logger(CalendarSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ical: IcalSourceService,
    private readonly airbnb: AirbnbSourceService,
  ) {}

  async syncProperty(propertyId: string): Promise<SyncResult> {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, deletedAt: null },
      select: {
        id: true,
        name: true,
        calendarSource: true,
        icalImportUrl: true,
        airbnbListingId: true,
      },
    });

    if (!property) throw ApiError.notFound('Property', propertyId);
    if (property.calendarSource === CalendarSource.NONE) {
      throw ApiError.validation(
        'Esta propiedad no tiene calendario externo configurado',
        'calendarSource',
      );
    }

    try {
      const blocks = await this.fetchFrom(property);
      const result = await this.applyBlocks(property.id, blocks);

      await this.prisma.property.update({
        where: { id: property.id },
        data: {
          calendarLastSyncAt: new Date(),
          calendarSyncStatus: CalendarSyncStatus.OK,
          calendarSyncError: null,
          calendarBlockCount: blocks.length,
        },
      });

      this.logger.log(
        `Synced ${property.name} via ${property.calendarSource}: ` +
          `${blocks.length} blocked night(s), +${result.daysBlocked} / -${result.daysReleased}`,
      );

      return {
        propertyId: property.id,
        source: property.calendarSource,
        blocks: blocks.length,
        ...result,
        syncedAt: new Date().toISOString(),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';

      // A stale calendar is worse than a missing one: it looks exactly like a
      // free calendar. Record the failure so the admin shows it, and leave the
      // previously imported days in place rather than releasing them.
      await this.prisma.property.update({
        where: { id: property.id },
        data: {
          calendarSyncStatus: CalendarSyncStatus.FAILED,
          calendarSyncError: message.slice(0, 500),
        },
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

  private fetchFrom(property: {
    calendarSource: CalendarSource;
    icalImportUrl: string | null;
    airbnbListingId: string | null;
  }): Promise<CalendarBlock[]> {
    if (property.calendarSource === CalendarSource.ICAL) {
      if (!property.icalImportUrl) {
        throw ApiError.validation('Falta la URL del calendario iCal', 'icalImportUrl');
      }
      return this.ical.fetchBlocks(property.icalImportUrl);
    }

    if (!property.airbnbListingId) {
      throw ApiError.validation('Falta el ID del anuncio de Airbnb', 'airbnbListingId');
    }
    return this.airbnb.fetchBlocks(property.airbnbListingId);
  }

  /**
   * Sweeps every property with a source configured. Sequential and spaced on
   * purpose — a burst of parallel requests is both rude and the fastest way to
   * get rate-limited.
   */
  async syncAll(): Promise<{ synced: number; failed: number }> {
    const properties = await this.prisma.property.findMany({
      where: { deletedAt: null, calendarSource: { not: CalendarSource.NONE } },
      select: { id: true },
    });

    let synced = 0;
    let failed = 0;

    for (const [index, { id }] of properties.entries()) {
      if (index > 0) await sleep(SWEEP_DELAY_MS);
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

  /**
   * Fleet-wide sync health.
   *
   * The failure this is built to surface is a rotated Airbnb query hash: every
   * AIRBNB property starts failing at once, while iCal ones stay fine. `stale`
   * catches the quieter version — a sweep that stopped running at all, which no
   * per-property error would ever reveal.
   */
  async health(staleAfterHours = 26) {
    const staleCutoff = new Date(Date.now() - staleAfterHours * 3600_000);

    const properties = await this.prisma.property.findMany({
      where: { deletedAt: null, calendarSource: { not: CalendarSource.NONE } },
      select: {
        id: true,
        name: true,
        calendarSource: true,
        calendarSyncStatus: true,
        calendarSyncError: true,
        calendarLastSyncAt: true,
        calendarBlockCount: true,
      },
      orderBy: { calendarLastSyncAt: 'asc' },
    });

    const stale = properties.filter(
      (p) => !p.calendarLastSyncAt || p.calendarLastSyncAt < staleCutoff,
    );

    return {
      total: properties.length,
      ok: properties.filter((p) => p.calendarSyncStatus === CalendarSyncStatus.OK).length,
      failed: properties.filter((p) => p.calendarSyncStatus === CalendarSyncStatus.FAILED).length,
      neverRun: properties.filter((p) => p.calendarSyncStatus === CalendarSyncStatus.NEVER_RUN)
        .length,
      staleCount: stale.length,
      staleAfterHours,
      properties: properties.map((p) => ({
        id: p.id,
        name: p.name,
        source: p.calendarSource,
        status: p.calendarSyncStatus,
        error: p.calendarSyncError,
        lastSyncAt: p.calendarLastSyncAt?.toISOString() ?? null,
        blocks: p.calendarBlockCount,
        stale: !p.calendarLastSyncAt || p.calendarLastSyncAt < staleCutoff,
      })),
    };
  }

  /**
   * External blocks are replaced wholesale on every sync, but only the ones an
   * import owns: a day an admin blocked by hand has no externalUid and survives
   * untouched. Otherwise a resync would quietly unblock manual maintenance days.
   */
  private async applyBlocks(propertyId: string, blocks: CalendarBlock[]) {
    const horizon = new Date();
    horizon.setUTCDate(horizon.getUTCDate() + HORIZON_DAYS);

    const wanted = new Map<string, CalendarBlock>();
    for (const block of blocks) {
      if (block.date > horizon) continue;
      const key = formatISODate(block.date);
      if (!wanted.has(key)) wanted.set(key, block);
    }

    const existing = await this.prisma.calendarDay.findMany({
      where: { propertyId, externalUid: { not: null } },
      select: { id: true, date: true },
    });

    const existingKeys = new Set(existing.map((d) => formatISODate(d.date)));
    const staleIds = existing
      .filter((d) => !wanted.has(formatISODate(d.date)))
      .map((d) => d.id);

    const toAdd = [...wanted.values()].filter((b) => !existingKeys.has(formatISODate(b.date)));

    await this.prisma.$transaction([
      // Days the external calendar released.
      this.prisma.calendarDay.deleteMany({ where: { id: { in: staleIds } } }),
      ...[...wanted.values()].map((block) =>
        this.prisma.calendarDay.upsert({
          where: { propertyId_date: { propertyId, date: block.date } },
          create: {
            propertyId,
            date: block.date,
            status: CalendarStatus.BLOCKED,
            externalUid: block.uid,
            note: block.note,
          },
          update: {
            status: CalendarStatus.BLOCKED,
            externalUid: block.uid,
            note: block.note,
          },
        }),
      ),
    ]);

    return { daysBlocked: toAdd.length, daysReleased: staleIds.length };
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
