import {
  parseBookingCode,
  parseDateRange,
  parseGuestCount,
  parseMenuOption,
  parseRefCode,
} from './text-parse';

/**
 * Real bugs in a bot like this live in the parsing of what guests actually
 * type, not in the happy path. These cases came from the shapes the menu invites.
 */
describe('parseMenuOption', () => {
  it.each([
    ['1', 1],
    ['2.', 2],
    ['opcion 3', 3],
    ['menu_4', 4],
    ['6)', 6],
    ['7', 7],
  ])('reads %s as option %i', (input, expected) => {
    expect(parseMenuOption(input)).toBe(expected);
  });

  it('falls back to keywords when no number is given', () => {
    expect(parseMenuOption('quiero rentar una villa')).toBe(1);
    expect(parseMenuOption('vi un reel en instagram')).toBe(2);
    expect(parseMenuOption('quiero cotizar un buffet')).toBe(4);
    expect(parseMenuOption('tengo una villa y quiero promocionarme')).toBe(6);
    expect(parseMenuOption('quiero ver el catalogo')).toBe(7);
    expect(parseMenuOption('que tienen disponible?')).toBe(7);
  });

  it('still reads a rental intent as renting, not as browsing', () => {
    // "villa" is the stronger signal: someone saying they want to rent one is
    // not asking for a catalogue tour.
    expect(parseMenuOption('quiero alquilar una villa')).toBe(1);
  });

  it('handles accents and casing', () => {
    expect(parseMenuOption('OPCIÓN 3')).toBe(3);
  });

  it('returns null when it genuinely cannot tell', () => {
    expect(parseMenuOption('hola buenas tardes')).toBeNull();
    expect(parseMenuOption('9')).toBeNull();
  });
});

describe('parseDateRange', () => {
  const today = new Date(Date.UTC(2026, 7, 14)); // 2026-08-14

  it('reads a slash-separated range', () => {
    const r = parseDateRange('20/08 al 22/08', today)!;
    expect(r.checkIn.toISOString().slice(0, 10)).toBe('2026-08-20');
    expect(r.checkOut.toISOString().slice(0, 10)).toBe('2026-08-22');
  });

  it('reads a written Spanish range', () => {
    const r = parseDateRange('del 20 al 22 de septiembre', today)!;
    expect(r.checkIn.toISOString().slice(0, 10)).toBe('2026-09-20');
    expect(r.checkOut.toISOString().slice(0, 10)).toBe('2026-09-22');
  });

  it('assumes one night when only a single date is given', () => {
    const r = parseDateRange('25/12/2026', today)!;
    expect(r.checkIn.toISOString().slice(0, 10)).toBe('2026-12-25');
    expect(r.checkOut.toISOString().slice(0, 10)).toBe('2026-12-26');
  });

  it('rolls a past bare date into next year', () => {
    // "10/01" typed in August means next January, not eight months ago.
    const r = parseDateRange('10/01', today)!;
    expect(r.checkIn.getUTCFullYear()).toBe(2027);
  });

  it('rejects impossible dates instead of silently rolling them over', () => {
    expect(parseDateRange('31/02', today)).toBeNull();
  });

  it('returns null rather than guessing', () => {
    expect(parseDateRange('el proximo finde', today)).toBeNull();
  });
});

describe('parseGuestCount', () => {
  it('reads counts with and without a noun', () => {
    expect(parseGuestCount('12 personas')).toBe(12);
    expect(parseGuestCount('somos 8')).toBe(8);
    expect(parseGuestCount('45 invitados')).toBe(45);
  });

  it('returns null when there is no number', () => {
    expect(parseGuestCount('bastantes')).toBeNull();
  });
});

describe('code parsing', () => {
  it('reads booking codes in the shapes guests retype them', () => {
    expect(parseBookingCode('mi codigo es ECP-A1B2C3')).toBe('ECP-A1B2C3');
    expect(parseBookingCode('ecp a1b2c3')).toBe('ECP-A1B2C3');
    expect(parseBookingCode('no tengo el codigo')).toBeNull();
  });

  it('reads the ref code carried in from a TikTok/IG bio link', () => {
    expect(parseRefCode('Hola, vengo por REF-VP1')).toBe('REF-VP1');
    expect(parseRefCode('hola')).toBeNull();
  });
});
