import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { CalendarSyncScheduler } from '../src/modules/ical/calendar-sync.scheduler';
import {
  CALENDAR_SWEEP_JOB,
  CALENDAR_SWEEP_JOB_ID,
  CALENDAR_SYNC_QUEUE,
} from '../src/modules/ical/calendar-sync.queue';

/**
 * The scheduler's job is to leave exactly one repeatable entry in Redis. The
 * failure modes are quiet ones — a restart that stacks a second schedule, or a
 * cron change that leaves the old cadence running beside the new one — so these
 * assert on what actually ended up in Redis rather than on call counts.
 */
describe('Calendar sweep schedule (e2e)', () => {
  const redisUrl = new URL(process.env.REDIS_URL ?? 'redis://localhost:6380');
  const connection = {
    host: redisUrl.hostname,
    port: Number(redisUrl.port || 6379),
  };

  // A queue of its own, so the test never disturbs the app's real schedule.
  const QUEUE = `${CALENDAR_SYNC_QUEUE}-test`;

  let queue: Queue;

  async function makeScheduler(pattern: string): Promise<CalendarSyncScheduler> {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BullModule.forRoot({ connection }),
        BullModule.registerQueue({ name: QUEUE }),
      ],
      providers: [
        CalendarSyncScheduler,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string, fallback?: string) =>
              key === 'CALENDAR_SYNC_CRON'
                ? pattern
                : key === 'TZ'
                  ? 'America/Santo_Domingo'
                  : fallback,
          },
        },
        { provide: getQueueToken(CALENDAR_SYNC_QUEUE), useExisting: getQueueToken(QUEUE) },
      ],
    }).compile();

    return moduleRef.get(CalendarSyncScheduler);
  }

  beforeAll(() => {
    queue = new Queue(QUEUE, { connection });
  });

  afterEach(async () => {
    for (const scheduler of await queue.getJobSchedulers()) {
      await queue.removeJobScheduler(scheduler.key);
    }
    await queue.obliterate({ force: true }).catch(() => undefined);
  });

  afterAll(async () => {
    await queue.close();
  });

  it('registers a single schedule with the configured cron and timezone', async () => {
    const scheduler = await makeScheduler('17 * * * *');
    await scheduler.onModuleInit();

    const schedulers = await queue.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0].key).toBe(CALENDAR_SWEEP_JOB_ID);
    expect(schedulers[0].name).toBe(CALENDAR_SWEEP_JOB);
    expect(schedulers[0].pattern).toBe('17 * * * *');
    expect(schedulers[0].tz).toBe('America/Santo_Domingo');
  });

  it('does not stack a second schedule when the app restarts', async () => {
    // Two boots of the same config — the classic way a sweep ends up running twice.
    await (await makeScheduler('17 * * * *')).onModuleInit();
    await (await makeScheduler('17 * * * *')).onModuleInit();

    expect(await queue.getJobSchedulers()).toHaveLength(1);
  });

  it('replaces the old cadence when the cron changes', async () => {
    await (await makeScheduler('17 * * * *')).onModuleInit();
    await (await makeScheduler('*/30 * * * *')).onModuleInit();

    const schedulers = await queue.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0].pattern).toBe('*/30 * * * *');
  });

  it('stops scheduling entirely when the cron is cleared', async () => {
    await (await makeScheduler('17 * * * *')).onModuleInit();
    expect(await queue.getJobSchedulers()).toHaveLength(1);

    await (await makeScheduler('')).onModuleInit();
    expect(await queue.getJobSchedulers()).toHaveLength(0);
  });

  it('reports when the next run is due', async () => {
    const scheduler = await makeScheduler('17 * * * *');
    await scheduler.onModuleInit();

    const next = await scheduler.nextRunAt();
    expect(next).toBeTruthy();
    expect(new Date(next!).getTime()).toBeGreaterThan(Date.now());
  });

  it('survives an invalid cron instead of taking the API down on boot', async () => {
    const scheduler = await makeScheduler('not a cron');

    // Manual sync and per-property sync must keep working without a schedule.
    await expect(scheduler.onModuleInit()).resolves.not.toThrow();
  });

  it('queues an immediate sweep on manual trigger, separate from the schedule', async () => {
    const scheduler = await makeScheduler('17 * * * *');
    await scheduler.onModuleInit();

    const result = await scheduler.triggerNow();
    expect(result.queued).toBe(true);

    // The manual run is a normal job; the schedule is untouched.
    expect(await queue.getWaitingCount()).toBe(1);
    expect(await queue.getJobSchedulers()).toHaveLength(1);
  });
});
