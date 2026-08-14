import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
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

  constructor(private readonly sync: CalendarSyncService) {
    super();
  }

  async process(job: Job<CalendarSweepJob>) {
    const trigger = job.data?.trigger ?? 'cron';
    const startedAt = Date.now();

    const result = await this.sync.syncAll();
    const seconds = Math.round((startedAt ? Date.now() - startedAt : 0) / 1000);

    // Failures are already recorded per property; this line is what someone
    // greps when they ask "did the sweep run last night?".
    const summary = `Calendar sweep (${trigger}): ${result.synced} ok, ${result.failed} failed, ${seconds}s`;
    if (result.failed > 0) this.logger.warn(summary);
    else this.logger.log(summary);

    return { ...result, trigger, durationSeconds: seconds };
  }
}
