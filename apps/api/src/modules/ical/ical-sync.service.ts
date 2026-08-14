import { Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../../common/errors';
import { eachDay } from '../../common/date';
import { describeEvent, parseIcal } from './ical-parser';
import type { CalendarBlock } from './calendar-block';

/** Feeds are owner-supplied URLs; treat them as untrusted network input. */
const FETCH_TIMEOUT_MS = 15_000;
const MAX_FEED_BYTES = 5 * 1024 * 1024;

/**
 * The preferred calendar source: an export the owner publishes from their own
 * dashboard. Stable, sanctioned, and it survives frontend redesigns.
 */
@Injectable()
export class IcalSourceService {
  private readonly logger = new Logger(IcalSourceService.name);

  async fetchBlocks(url: string): Promise<CalendarBlock[]> {
    const raw = await this.fetchFeed(url);
    const events = parseIcal(raw);

    return events.flatMap((event) =>
      eachDay(event.start, event.end).map((date) => ({
        date,
        uid: event.uid,
        note: describeEvent(event),
      })),
    );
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

      if (!res.ok) throw new Error(`El calendario respondió ${res.status}`);

      const length = Number(res.headers.get('content-length') ?? 0);
      if (length > MAX_FEED_BYTES) throw new Error('El calendario es demasiado grande');

      const text = await res.text();
      if (text.length > MAX_FEED_BYTES) throw new Error('El calendario es demasiado grande');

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
}
