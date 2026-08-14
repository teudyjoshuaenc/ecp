import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import {
  CALENDAR_SWEEP_JOB,
  CALENDAR_SWEEP_JOB_ID,
  CALENDAR_SYNC_QUEUE,
  type CalendarSweepJob,
} from './calendar-sync.queue';

/**
 * Owns the repeatable entry for the calendar sweep.
 *
 * The schedule lives in Redis rather than in process memory, so running two API
 * instances does not run the sweep twice: both upsert the same scheduler id, and
 * only one worker picks up each occurrence. An in-process timer would fire on
 * every instance and double the request rate against the same hosts.
 */
@Injectable()
export class CalendarSyncScheduler implements OnModuleInit {
  private readonly logger = new Logger(CalendarSyncScheduler.name);

  constructor(
    @InjectQueue(CALENDAR_SYNC_QUEUE) private readonly queue: Queue<CalendarSweepJob>,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit() {
    const pattern = this.config.get<string>('CALENDAR_SYNC_CRON', '').trim();
    const timezone = this.config.get<string>('TZ', 'America/Santo_Domingo');

    if (!pattern) {
      // Clearing on the way out matters: flipping the cron to empty should stop
      // the sweep, not leave yesterday's schedule running in Redis forever.
      await this.removeSchedule();
      this.logger.log('CALENDAR_SYNC_CRON is empty — scheduled sync disabled');
      return;
    }

    try {
      // Upsert is idempotent on the id, so a restart or a second instance
      // replaces the entry rather than stacking another one beside it.
      await this.queue.upsertJobScheduler(
        CALENDAR_SWEEP_JOB_ID,
        { pattern, tz: timezone },
        {
          name: CALENDAR_SWEEP_JOB,
          data: { trigger: 'cron' },
          opts: {
            removeOnComplete: 50,
            removeOnFail: 50,
            // No retry: every property in a failed sweep already recorded its
            // own error, and the next tick is minutes away.
            attempts: 1,
          },
        },
      );

      this.logger.log(`Calendar sweep scheduled: "${pattern}" (${timezone})`);
    } catch (error) {
      // A bad cron string must not take the whole API down on boot — the manual
      // trigger and per-property sync still work without a schedule.
      this.logger.error(
        `Could not schedule calendar sweep with pattern "${pattern}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async removeSchedule() {
    try {
      await this.queue.removeJobScheduler(CALENDAR_SWEEP_JOB_ID);
    } catch {
      // Nothing scheduled yet — that is the desired state anyway.
    }
  }

  /** Next scheduled run, for the admin health panel. */
  async nextRunAt(): Promise<string | null> {
    const schedulers = await this.queue.getJobSchedulers();
    const ours = schedulers.find((s) => s.key === CALENDAR_SWEEP_JOB_ID);
    return ours?.next ? new Date(ours.next).toISOString() : null;
  }

  /** Queue a sweep now, without waiting for the next tick. */
  async triggerNow() {
    const job = await this.queue.add(
      CALENDAR_SWEEP_JOB,
      { trigger: 'manual' },
      { removeOnComplete: 50, removeOnFail: 50, attempts: 1 },
    );
    return { queued: true, jobId: job.id ?? null };
  }
}
