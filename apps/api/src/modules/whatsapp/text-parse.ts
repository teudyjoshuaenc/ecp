import { addDays } from '../../common/date';

/**
 * Deterministic parsing for the shapes guests actually type. Menu choices and
 * dates are matched with plain code — no LLM call to work out that "1" means 1.
 * Anything genuinely free-form (option 2's "vi algo en TikTok") is what a model
 * would be worth paying for later.
 */

const MONTHS: Record<string, number> = {
  enero: 1, ene: 1,
  febrero: 2, feb: 2,
  marzo: 3, mar: 3,
  abril: 4, abr: 4,
  mayo: 5,
  junio: 6, jun: 6,
  julio: 7, jul: 7,
  agosto: 8, ago: 8,
  septiembre: 9, setiembre: 9, sep: 9, sept: 9,
  octubre: 10, oct: 10,
  noviembre: 11, nov: 11,
  diciembre: 12, dic: 12,
};

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/** Menu selection: "1", "1.", "opcion 1", or the interactive list id "menu_1". */
export function parseMenuOption(text: string): number | null {
  const t = normalize(text);
  const byId = t.match(/^menu_(\d)$/);
  if (byId) return Number(byId[1]);

  const direct = t.match(/^(?:opcion\s*)?([1-7])[.)]?$/);
  if (direct) return Number(direct[1]);

  // Keyword fallbacks, so someone who types "quiero rentar" still lands somewhere.
  if (/\b(rentar|alquilar|villa|finca|casa)\b/.test(t) && !/promocion|publicar/.test(t)) return 1;
  if (/\b(tiktok|instagram|publicacion|post|reel)\b/.test(t)) return 2;
  if (/\b(evento|cumpleanos|boda|todo incluido)\b/.test(t)) return 3;
  if (/\b(buffet|bufet|comida|catering|menu)\b/.test(t)) return 4;
  if (/\b(reservacion|reserva|duda|codigo)\b/.test(t)) return 5;
  if (/\b(promocionar|promocion|publicar mi|tengo una villa|soy propietario)\b/.test(t)) return 6;
  // Browsing beats renting when someone asks to *see* what exists, so this is
  // checked after the specific intents but still catches "que tienen".
  if (/\b(catalogo|todas las propiedades|todas sus|ver todo|que tienen|opciones)\b/.test(t)) return 7;

  return null;
}

export function parseGuestCount(text: string): number | null {
  const t = normalize(text);
  const m = t.match(/(\d{1,3})\s*(?:personas?|invitados?|pax|gente)?/);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 1000 ? n : null;
}

interface ParsedDates {
  checkIn: Date;
  checkOut: Date;
}

/**
 * Accepts "20/08/2026 al 22/08/2026", "20 al 22 de agosto", "20/08" (assumes a
 * one-night stay). Returns null rather than guessing when it can't be sure —
 * a wrong date quote is worse than one more question.
 */
export function parseDateRange(text: string, today = new Date()): ParsedDates | null {
  const t = normalize(text);

  const numeric = [...t.matchAll(/(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?/g)];
  if (numeric.length >= 1) {
    const dates = numeric.map((m) => buildDate(Number(m[1]), Number(m[2]), m[3], today));
    if (dates.every(Boolean)) {
      const [first, second] = dates as Date[];
      return { checkIn: first, checkOut: second && second > first ? second : addDays(first, 1) };
    }
  }

  // "20 al 22 de agosto" / "20 de agosto"
  const spanish = t.match(/(\d{1,2})(?:\s*(?:al|a|hasta)\s*(\d{1,2}))?\s*de\s*([a-z]+)(?:\s*(?:de\s*)?(\d{4}))?/);
  if (spanish) {
    const month = MONTHS[spanish[3]];
    if (month) {
      const year = spanish[4] ? Number(spanish[4]) : inferYear(Number(spanish[1]), month, today);
      const start = new Date(Date.UTC(year, month - 1, Number(spanish[1])));
      const end = spanish[2]
        ? new Date(Date.UTC(year, month - 1, Number(spanish[2])))
        : addDays(start, 1);
      if (isValid(start) && isValid(end)) {
        return { checkIn: start, checkOut: end > start ? end : addDays(start, 1) };
      }
    }
  }

  return null;
}

function buildDate(day: number, month: number, rawYear: string | undefined, today: Date): Date | null {
  const year = rawYear
    ? Number(rawYear.length === 2 ? `20${rawYear}` : rawYear)
    : inferYear(day, month, today);
  const date = new Date(Date.UTC(year, month - 1, day));
  // Reject 31/02 and friends: Date rolls them over instead of failing.
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

/** A bare "20/08" in December means next year, not eight months ago. */
function inferYear(day: number, month: number, today: Date): number {
  const year = today.getUTCFullYear();
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return candidate < new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()))
    ? year + 1
    : year;
}

function isValid(d: Date) {
  return !Number.isNaN(d.getTime());
}

/** Booking codes the bot hands out: ECP-XXXXXX. */
export function parseBookingCode(text: string): string | null {
  const m = normalize(text).match(/ecp[-\s]?([a-z0-9]{6})/i);
  return m ? `ECP-${m[1].toUpperCase()}` : null;
}

/** Ref code embedded in TikTok/IG bio links: wa.me/...?text=REF-A12 */
export function parseRefCode(text: string): string | null {
  const m = text.match(/\bREF-([A-Z0-9]{2,10})\b/i);
  return m ? `REF-${m[1].toUpperCase()}` : null;
}
