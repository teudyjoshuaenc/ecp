import { z } from 'zod';

/**
 * Calendar dates are dates, not instants. Everything here treats 'YYYY-MM-DD'
 * as a plain day and pins it to UTC midnight so that a server running in any
 * timezone stores the same day Postgres will read back as DATE.
 */

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const isoDateSchema = z
  .string()
  .regex(ISO_DATE, 'Expected date in YYYY-MM-DD format')
  .transform(parseISODate);

export function parseISODate(value: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid date: ${value}`);
  }
  return date;
}

export function formatISODate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

/** Inclusive start, exclusive end — same convention as Postgres daterange '[)'. */
export function eachDay(start: Date, endExclusive: Date): Date[] {
  const days: Date[] = [];
  for (let d = new Date(start); d < endExclusive; d = addDays(d, 1)) {
    days.push(new Date(d));
  }
  return days;
}

export function nightsBetween(checkIn: Date, checkOut: Date): number {
  return Math.round((checkOut.getTime() - checkIn.getTime()) / 86_400_000);
}

export function startOfISOWeek(date: Date): Date {
  const d = new Date(date);
  const day = d.getUTCDay(); // 0 = Sunday
  const diff = day === 0 ? -6 : 1 - day; // shift back to Monday
  return addDays(d, diff);
}
