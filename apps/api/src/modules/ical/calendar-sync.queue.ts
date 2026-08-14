export const CALENDAR_SYNC_QUEUE = 'calendar-sync';

/** Job name for the scheduled sweep over every property with a source. */
export const CALENDAR_SWEEP_JOB = 'sweep';

/**
 * Fixed id for the repeatable entry. Re-registering with the same id replaces
 * the schedule instead of stacking a second one on top of it.
 */
export const CALENDAR_SWEEP_JOB_ID = 'calendar-sweep';

export interface CalendarSweepJob {
  /** 'cron' for the scheduled run, 'manual' when staff pressed the button. */
  trigger: 'cron' | 'manual';
}
