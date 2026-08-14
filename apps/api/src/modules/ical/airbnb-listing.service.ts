import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, ErrorCode } from '../../common/errors';

/**
 * Reads a listing's own content — title, description, photos — for a property
 * whose owner has signed an agreement with us to publish it here.
 *
 * That authorisation is the whole basis for this service, so the caller must
 * prove it: importing is gated on Property.ownerAgreementAt being set. Without
 * an agreement this is someone else's copyrighted work, and the calendar
 * sources are the only thing that may be read.
 *
 * The page embeds its data in a #data-deferred-state-0 script tag. That shape
 * is Airbnb's internal contract with its own frontend, so it changes without
 * notice — everything here fails loudly rather than importing half a listing.
 */

const FETCH_TIMEOUT_MS = 25_000;
const MAX_HTML_BYTES = 8 * 1024 * 1024;

/** Enough for a gallery; beyond this it is someone dumping their whole roll. */
const MAX_PHOTOS = 24;

export interface AirbnbPhoto {
  url: string;
  caption: string | null;
  /** Airbnb's own image id, used to dedupe across re-imports. */
  ref: string;
}

export interface AirbnbListing {
  listingId: string;
  title: string | null;
  description: string | null;
  capacity: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  city: string | null;
  photos: AirbnbPhoto[];
}

@Injectable()
export class AirbnbListingService {
  private readonly logger = new Logger(AirbnbListingService.name);

  constructor(private readonly config: ConfigService) {}

  async fetchListing(listingId: string): Promise<AirbnbListing> {
    const html = await this.fetchPage(listingId);
    const state = this.extractDeferredState(html);

    const photos = this.collectPhotos(state, listingId);
    if (photos.length === 0) {
      // Photos are the point of the import; none means the page shape moved.
      throw new ApiError(
        ErrorCode.INTERNAL,
        'No encontramos fotos en el anuncio. Es probable que Airbnb haya cambiado el formato de la página.',
        502,
      );
    }

    const meta = this.collectMetadata(state);

    return {
      listingId,
      title: meta.title,
      description: meta.description,
      capacity: meta.capacity,
      bedrooms: meta.bedrooms,
      bathrooms: meta.bathrooms,
      city: meta.city,
      photos: photos.slice(0, MAX_PHOTOS),
    };
  }

  /** Downloads one image. Returned separately so the caller can pace them. */
  async downloadPhoto(url: string): Promise<{ buffer: Buffer; mimeType: string }> {
    if (!/^https:\/\/[a-z0-9.-]*muscache\.com\//i.test(url)) {
      // Only ever fetch from Airbnb's image CDN — the URL came out of parsed
      // HTML, so it is untrusted input pointed at our own network otherwise.
      throw ApiError.validation('URL de imagen no permitida', 'url');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': this.userAgent } });
      if (!res.ok) throw new Error(`La imagen respondió ${res.status}`);

      const buffer = Buffer.from(await res.arrayBuffer());
      return { buffer, mimeType: res.headers.get('content-type') ?? 'image/jpeg' };
    } finally {
      clearTimeout(timeout);
    }
  }

  private get userAgent(): string {
    return this.config.get<string>(
      'AIRBNB_USER_AGENT',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
    );
  }

  private async fetchPage(listingId: string): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      // ?locale=en is load-bearing. Without it Airbnb answers with a
      // JS-driven domain-switch handoff to the regional site (es.airbnb.com)
      // — an 800-byte form that fetch cannot follow, so the page arrives empty.
      const res = await fetch(`https://www.airbnb.com/rooms/${listingId}?locale=en`, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': this.userAgent,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (res.status === 404) {
        throw ApiError.validation('Ese anuncio no existe o ya no está publicado', 'airbnbListing');
      }
      if (res.status === 403 || res.status === 429) {
        throw new ApiError(
          ErrorCode.INTERNAL,
          `Airbnb bloqueó la solicitud (${res.status}). Sube las fotos a mano o inténtalo más tarde.`,
          502,
        );
      }
      if (!res.ok) {
        throw new ApiError(ErrorCode.INTERNAL, `Airbnb respondió ${res.status}`, 502);
      }

      const html = await res.text();
      if (html.length > MAX_HTML_BYTES) {
        throw new ApiError(ErrorCode.INTERNAL, 'La página del anuncio es demasiado grande', 502);
      }
      return html;
    } finally {
      clearTimeout(timeout);
    }
  }

  private extractDeferredState(html: string): unknown {
    const match = html.match(
      /<script[^>]*id="data-deferred-state-0"[^>]*>([\s\S]*?)<\/script>/,
    );
    if (!match) {
      throw new ApiError(
        ErrorCode.INTERNAL,
        'No pudimos leer los datos del anuncio. Es probable que Airbnb haya cambiado el formato de la página.',
        502,
      );
    }

    try {
      return JSON.parse(match[1]);
    } catch {
      throw new ApiError(ErrorCode.INTERNAL, 'Los datos del anuncio no son JSON válido', 502);
    }
  }

  /**
   * The listing's own photos live under a Hosting-{listingId} path. Filtering
   * on that is what separates them from the generic illustrations Airbnb ships
   * on every page — without it an import picks up ~50 stock images.
   */
  private collectPhotos(state: unknown, listingId: string): AirbnbPhoto[] {
    const marker = `Hosting-${listingId}`;
    const found = new Map<string, AirbnbPhoto>();

    walk(state, (node) => {
      const url = pickString(node, ['baseUrl', 'picture', 'url']);
      if (!url || !url.includes(marker) || found.has(url)) return;

      const caption =
        pickString(node, ['accessibilityLabel']) ??
        pickString(node.caption as Record<string, unknown> | undefined, ['title']) ??
        null;

      found.set(url, {
        url,
        caption,
        // Prefer Airbnb's image id; fall back to the file uuid in the path.
        ref: pickString(node, ['id']) ?? url.split('/').pop()?.split('.')[0] ?? url,
      });
    });

    return [...found.values()];
  }

  private collectMetadata(state: unknown) {
    let title: string | null = null;
    let description: string | null = null;
    let capacity: number | null = null;
    let bedrooms: number | null = null;
    let bathrooms: number | null = null;
    let city: string | null = null;

    walk(state, (node) => {
      const sharing = node.sharingConfig as Record<string, unknown> | undefined;
      if (sharing) {
        const raw = pickString(sharing, ['title']);
        if (raw) {
          // Airbnb's title is really a summary line:
          //   "Home in Punta Cana · ★4.94 · 4 bedrooms · 7 beds · 4.5 baths"
          // The first segment is the only part that reads as a name, and the
          // rest is structured data worth keeping rather than discarding.
          const [head, ...tail] = raw.split('·').map((part) => part.trim());
          title ??= head || raw;
          for (const segment of tail) {
            bedrooms ??= matchCount(segment, /^(\d+)\s*bedroom/i);
            bathrooms ??= matchCount(segment, /^(\d+(?:\.\d+)?)\s*bath/i);
          }
        }
        capacity ??= pickNumber(sharing, ['personCapacity']);
        city ??= pickString(sharing, ['location']);
      }

      // Room counts arrive as display strings like "2 bedrooms" / "2 baths".
      const label = pickString(node, ['title', 'label']);
      if (label) {
        bedrooms ??= matchCount(label, /(\d+)\s*(?:bedroom|habitaci)/i);
        bathrooms ??= matchCount(label, /(\d+(?:\.\d+)?)\s*(?:bath|baño)/i);
      }

      // The long description sits in an htmlDescription block.
      const htmlDescription = node.htmlDescription as Record<string, unknown> | undefined;
      if (htmlDescription && !description) {
        const body = pickString(htmlDescription, ['htmlText']);
        if (body) description = stripHtml(body);
      }
    });

    return { title, description, capacity, bedrooms, bathrooms, city };
  }
}

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

/** Depth-bounded so a cyclic or absurdly deep payload cannot hang the worker. */
function walk(node: unknown, visit: (obj: Record<string, unknown>) => void, depth = 0): void {
  if (!node || depth > 20) return;

  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, depth + 1);
    return;
  }
  if (typeof node !== 'object') return;

  const obj = node as Record<string, unknown>;
  visit(obj);
  for (const value of Object.values(obj)) walk(value, visit, depth + 1);
}

function pickString(obj: Record<string, unknown> | undefined, keys: string[]): string | null {
  if (!obj) return null;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function pickNumber(obj: Record<string, unknown> | undefined, keys: string[]): number | null {
  if (!obj) return null;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

function matchCount(text: string, pattern: RegExp): number | null {
  const match = text.match(pattern);
  if (!match) return null;
  const value = Math.round(Number(match[1]));
  return Number.isFinite(value) && value > 0 && value < 100 ? value : null;
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000);
}
