import { describeEvent, IcalParseError, parseIcal } from './ical-parser';

/**
 * Fixtures follow the shape Airbnb actually exports: all-day VEVENTs, folded
 * lines, and SUMMARY text that distinguishes a guest reservation from an
 * owner-side block.
 */
const AIRBNB_FEED = [
  'BEGIN:VCALENDAR',
  'PRODID:-//Airbnb Inc//Hosting Calendar 1.0.0//EN',
  'CALSCALE:GREGORIAN',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'DTEND;VALUE=DATE:20260820',
  'DTSTART;VALUE=DATE:20260817',
  'UID:1a2b3c@airbnb.com',
  'SUMMARY:Reserved',
  'DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/de',
  ' tails/HMABCDEFGH',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTEND;VALUE=DATE:20260902',
  'DTSTART;VALUE=DATE:20260901',
  'UID:4d5e6f@airbnb.com',
  'SUMMARY:Airbnb (Not available)',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('parseIcal', () => {
  it('reads all-day events with exclusive DTEND', () => {
    const events = parseIcal(AIRBNB_FEED);
    expect(events).toHaveLength(2);

    const [reservation] = events;
    expect(reservation.uid).toBe('1a2b3c@airbnb.com');
    expect(reservation.start.toISOString().slice(0, 10)).toBe('2026-08-17');
    // DTEND is exclusive: the guest checks out on the 20th, so the 20th is free.
    expect(reservation.end.toISOString().slice(0, 10)).toBe('2026-08-20');
  });

  it('unfolds continuation lines', () => {
    const [reservation] = parseIcal(AIRBNB_FEED);
    expect(reservation.description).toContain('HMABCDEFGH');
  });

  it('handles CRLF and bare LF feeds alike', () => {
    expect(parseIcal(AIRBNB_FEED.replace(/\r\n/g, '\n'))).toHaveLength(2);
  });

  it('rejects a document that is not a calendar', () => {
    // A wrong URL usually returns an HTML login page, not an error status.
    expect(() => parseIcal('<!doctype html><html><body>Log in</body></html>')).toThrow(
      IcalParseError,
    );
  });

  it('skips recurring events rather than under-reporting their days', () => {
    const feed = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:recurring@example.com',
      'DTSTART;VALUE=DATE:20260901',
      'DTEND;VALUE=DATE:20260902',
      'RRULE:FREQ=WEEKLY;COUNT=10',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    expect(parseIcal(feed)).toHaveLength(0);
  });

  it('skips events with a missing or inverted range', () => {
    const feed = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:no-end@example.com',
      'DTSTART;VALUE=DATE:20260901',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:inverted@example.com',
      'DTSTART;VALUE=DATE:20260905',
      'DTEND;VALUE=DATE:20260901',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    expect(parseIcal(feed)).toHaveLength(0);
  });

  it('accepts DATE-TIME values by collapsing them to the day', () => {
    const feed = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:timed@example.com',
      'DTSTART:20260901T150000Z',
      'DTEND:20260903T110000Z',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const [event] = parseIcal(feed);
    expect(event.start.toISOString().slice(0, 10)).toBe('2026-09-01');
    expect(event.end.toISOString().slice(0, 10)).toBe('2026-09-03');
  });
});

describe('describeEvent', () => {
  it('labels reservations and owner blocks distinctly', () => {
    const [reservation, block] = parseIcal(AIRBNB_FEED);
    expect(describeEvent(reservation)).toMatch(/Reservado/);
    expect(describeEvent(block)).toMatch(/No disponible/);
  });
});
