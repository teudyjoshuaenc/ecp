/**
 * Minimal iCalendar (RFC 5545) reader, scoped deliberately to what booking-site
 * calendar exports actually contain: a flat list of VEVENTs with all-day
 * DTSTART/DTEND and no recurrence rules.
 *
 * Airbnb, VRBO and Booking.com all export in that shape. Anything richer
 * (RRULE, timezone components, alarms) is ignored rather than half-supported,
 * because a calendar we half-understand is worse than one we reject: a missed
 * block becomes a double booking.
 */

export interface IcalEvent {
  uid: string;
  /** Inclusive first blocked night. */
  start: Date;
  /** Exclusive — matches DTEND semantics for all-day events, and our daterange. */
  end: Date;
  summary?: string;
  description?: string;
}

export class IcalParseError extends Error {}

/**
 * Long lines are split with CRLF + a single leading space or tab. Unfolding has
 * to happen before anything else, or a URL in DESCRIPTION arrives truncated.
 */
function unfold(raw: string): string[] {
  const lines = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out: string[] = [];

  for (const line of lines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else {
      out.push(line);
    }
  }

  return out;
}

/** `DTSTART;VALUE=DATE:20260817` → { name, params, value } */
function parseLine(line: string): { name: string; params: Record<string, string>; value: string } | null {
  const colon = line.indexOf(':');
  if (colon === -1) return null;

  const left = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const [name, ...paramParts] = left.split(';');

  const params: Record<string, string> = {};
  for (const part of paramParts) {
    const eq = part.indexOf('=');
    if (eq !== -1) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1);
  }

  return { name: name.toUpperCase(), params, value };
}

/**
 * Calendar blocks are days, not instants — so both DATE (20260817) and
 * DATE-TIME (20260817T150000Z) forms collapse to a UTC-midnight day, the same
 * convention the rest of the system uses for @db.Date columns.
 */
function parseIcalDate(value: string): Date | null {
  const dateOnly = value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  }

  const dateTime = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/);
  if (dateTime) {
    const [, y, m, d] = dateTime;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  }

  return null;
}

export function parseIcal(raw: string): IcalEvent[] {
  if (!raw.includes('BEGIN:VCALENDAR')) {
    throw new IcalParseError('Response is not an iCalendar document');
  }

  const events: IcalEvent[] = [];
  let current: Partial<IcalEvent> & { hasRrule?: boolean } | null = null;

  for (const line of unfold(raw)) {
    const parsed = parseLine(line);
    if (!parsed) continue;

    const { name, value } = parsed;

    if (name === 'BEGIN' && value === 'VEVENT') {
      current = {};
      continue;
    }

    if (name === 'END' && value === 'VEVENT') {
      if (current?.uid && current.start && current.end) {
        // A recurring block would silently under-report blocked days.
        if (!current.hasRrule && current.end > current.start) {
          events.push({
            uid: current.uid,
            start: current.start,
            end: current.end,
            summary: current.summary,
            description: current.description,
          });
        }
      }
      current = null;
      continue;
    }

    if (!current) continue;

    switch (name) {
      case 'UID':
        current.uid = value;
        break;
      case 'DTSTART': {
        const d = parseIcalDate(value);
        if (d) current.start = d;
        break;
      }
      case 'DTEND': {
        const d = parseIcalDate(value);
        if (d) current.end = d;
        break;
      }
      case 'SUMMARY':
        current.summary = unescapeText(value);
        break;
      case 'DESCRIPTION':
        current.description = unescapeText(value);
        break;
      case 'RRULE':
        current.hasRrule = true;
        break;
    }
  }

  return events;
}

function unescapeText(value: string): string {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

/**
 * Airbnb marks genuine reservations and owner-side blocks differently in
 * SUMMARY ("Reserved" vs "Airbnb (Not available)"). Both make the date
 * unbookable for us, so both import — this only labels them for the admin.
 */
export function describeEvent(event: IcalEvent): string {
  const summary = event.summary?.trim();
  if (!summary) return 'Bloqueo externo';
  if (/not available|blocked/i.test(summary)) return 'No disponible (calendario externo)';
  if (/reserved|booked/i.test(summary)) return 'Reservado (calendario externo)';
  return summary.slice(0, 200);
}
