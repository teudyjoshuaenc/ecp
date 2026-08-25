import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { AirbnbImportService } from './airbnb-import.service';
import { CalendarSyncService } from './calendar-sync.service';
import { CALENDAR_SYNC_QUEUE, type CalendarSweepJob } from './calendar-sync.queue';

/**
 * Runs the scheduled sweep.
 *
 * concurrency: 1 matters here. The sweep walks properties sequentially with a
 * pause between them; if a slow run were still going when the next hour fired,
 * a second worker would double the request rate against the same hosts — which
 * is exactly how the Airbnb source gets rate-limited.
 */
@Processor(CALENDAR_SYNC_QUEUE, { concurrency: 1 })
export class CalendarSyncProcessor extends WorkerHost {
  private readonly logger = new Logger(CalendarSyncProcessor.name);

  constructor(
    private readonly sync: CalendarSyncService,
    private readonly airbnb: AirbnbImportService,
  ) {
    super();
  }

  async process(job: Job<CalendarSweepJob>) {
    const trigger = job.data?.trigger ?? 'cron';
    const startedAt = Date.now();

    const result = await this.sync.syncAll();

    // Dates and photos come from the same listing, so a sweep that refreshed
    // only the calendar would leave an imported property sitting photoless in
    // the catalogue forever. Only the ones with no photos yet are pulled here:
    // re-downloading every image hourly is a lot of traffic for content that
    // barely changes, and staff can force a full pass from the panel.
    let photos = { properties: 0, photosImported: 0, photosFailed: 0, failedProperties: [] as string[] };
    try {
      photos = await this.airbnb.syncAllPhotos({ onlyMissing: true });
    } catch (error) {
      this.logger.warn(
        `Photo sweep failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }

    const seconds = Math.round((startedAt ? Date.now() - startedAt : 0) / 1000);

    // Failures are already recorded per property; this line is what someone
    // greps when they ask "did the sweep run last night?".
    const summary =
      `Calendar sweep (${trigger}): ${result.synced} ok, ${result.failed} failed, ` +
      `${photos.photosImported} photo(s) imported for ${photos.properties} property(ies), ${seconds}s`;
    if (result.failed > 0 || photos.failedProperties.length > 0) this.logger.warn(summary);
    else this.logger.log(summary);

    return { ...result, photos, trigger, durationSeconds: seconds };
  }
}
