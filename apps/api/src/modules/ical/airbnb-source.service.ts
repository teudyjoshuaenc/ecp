import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, ErrorCode } from '../../common/errors';
import { parseISODate } from '../../common/date';
import type { CalendarBlock } from './calendar-block';

/**
 * Reads the public availability calendar the listing page itself renders.
 *
 * This is a FALLBACK for owners who cannot produce an iCal export. It is
 * deliberately the less-preferred source, for reasons that are structural
 * rather than stylistic:
 *
 *  - The endpoint is a persisted GraphQL query. Its sha256 hash is pinned to a
 *    deployed frontend build, so it rotates without notice. Both the hash and
 *    the API key therefore live in env: a break is a config change, not a
 *    code change and redeploy.
 *  - Automated reads of this endpoint are outside Airbnb's terms of use. That
 *    is the operator's call to make, but it is why iCal is preferred wherever
 *    the owner can supply one.
 *  - There is no retry-with-a-different-identity here on purpose. If the
 *    request is challenged or the shape changes, the sync FAILS and says so,
 *    and staff fall back to the manual painter. A calendar that silently stops
 *    updating is indistinguishable from a wide-open one, and that is exactly
 *    how a property gets double-booked.
 */

const GRAPHQL_HOST = 'https://www.airbnb.com';
const FETCH_TIMEOUT_MS = 20_000;

/** One call covers this many months; the endpoint caps out around 12. */
const MONTHS_PER_REQUEST = 12;

interface MerlinDay {
  calendarDate: string;
  available: boolean;
  availableForCheckin: boolean;
  availableForCheckout: boolean;
  bookable: boolean | null;
}

interface MerlinResponse {
  data?: {
    merlin?: {
      pdpAvailabilityCalendar?: {
        calendarMonths?: Array<{ month: number; year: number; days: MerlinDay[] }>;
      };
    };
  };
  errors?: Array<{ message: string }>;
}

@Injectable()
export class AirbnbSourceService {
  private readonly logger = new Logger(AirbnbSourceService.name);

  constructor(private readonly config: ConfigService) {}

  get isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('AIRBNB_API_KEY') && this.config.get<string>('AIRBNB_PDP_QUERY_HASH'),
    );
  }

  /**
   * Accepts a full listing URL or a bare id, because staff will paste whichever
   * is in their clipboard.
   */
  static parseListingId(input: string): string | null {
    const trimmed = input.trim();
    if (/^\d{6,20}$/.test(trimmed)) return trimmed;

    const match = trimmed.match(/airbnb\.[a-z.]+\/(?:rooms|h)\/(?:plus\/)?(\d{6,20})/i);
    return match ? match[1] : null;
  }

  async fetchBlocks(listingId: string): Promise<CalendarBlock[]> {
    if (!this.isConfigured) {
      throw new ApiError(
        ErrorCode.INTERNAL,
        'La sincronización con Airbnb no está configurada (AIRBNB_API_KEY / AIRBNB_PDP_QUERY_HASH)',
        503,
      );
    }

    const now = new Date();
    const payload = await this.request(listingId, now.getUTCMonth() + 1, now.getUTCFullYear());

    const months = payload.data?.merlin?.pdpAvailabilityCalendar?.calendarMonths;
    if (!Array.isArray(months) || months.length === 0) {
      // A changed response shape must not read as "nothing is blocked".
      throw new ApiError(
        ErrorCode.INTERNAL,
        'Airbnb devolvió un calendario vacío o con un formato desconocido',
        502,
      );
    }

    const days = months.flatMap((m) => m.days ?? []);
    if (days.length === 0) {
      throw new ApiError(ErrorCode.INTERNAL, 'Airbnb devolvió meses sin días', 502);
    }

    return this.toBlocks(days);
  }

  /**
   * `available: false` means that NIGHT cannot be booked, which is exactly what
   * a CalendarDay represents. A checkout day reads as unavailable-but-
   * availableForCheckout: the departing guest still holds the prior night, so
   * blocking it is correct.
   *
   * The flag conflates a real reservation, an owner block, preparation time and
   * the advance-notice window. We cannot tell them apart, and for availability
   * we do not need to — unavailable is unavailable. It does mean this source can
   * never answer "why", which iCal partially can.
   */
  private toBlocks(days: MerlinDay[]): CalendarBlock[] {
    const today = new Date();
    const todayIso = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()),
    );

    return days
      .filter((day) => {
        if (day.available !== false) return false;
        // Past dates come back as available:false with bookable:null. Importing
        // them would just accumulate dead rows.
        if (day.bookable === null) return false;
        return parseISODate(day.calendarDate) >= todayIso;
      })
      .map((day) => ({
        date: parseISODate(day.calendarDate),
        uid: `airbnb:${day.calendarDate}`,
        note: day.availableForCheckout
          ? 'Salida de huésped (Airbnb)'
          : 'No disponible (Airbnb)',
      }));
  }

  private async request(listingId: string, month: number, year: number): Promise<MerlinResponse> {
    const hash = this.config.getOrThrow<string>('AIRBNB_PDP_QUERY_HASH');

    const variables = JSON.stringify({
      request: {
        count: MONTHS_PER_REQUEST,
        listingId,
        month,
        year,
        returnPropertyLevelCalendarIfApplicable: false,
      },
    });

    const extensions = JSON.stringify({
      persistedQuery: { version: 1, sha256Hash: hash },
    });

    const url =
      `${GRAPHQL_HOST}/api/v3/PdpAvailabilityCalendar/${hash}` +
      `?operationName=PdpAvailabilityCalendar&locale=en&currency=USD` +
      `&variables=${encodeURIComponent(variables)}` +
      `&extensions=${encodeURIComponent(extensions)}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'X-Airbnb-API-Key': this.config.getOrThrow<string>('AIRBNB_API_KEY'),
          'Content-Type': 'application/json',
          'User-Agent': this.config.get<string>(
            'AIRBNB_USER_AGENT',
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
          ),
        },
      });

      if (res.status === 404 || res.status === 400) {
        // The classic failure: the persisted-query hash no longer matches a
        // deployed build. Name it, so nobody spends an afternoon on it.
        throw new ApiError(
          ErrorCode.INTERNAL,
          'Airbnb rechazó la consulta persistida. Es probable que AIRBNB_PDP_QUERY_HASH esté desactualizado.',
          502,
        );
      }

      if (res.status === 403 || res.status === 429) {
        throw new ApiError(
          ErrorCode.INTERNAL,
          `Airbnb bloqueó la solicitud (${res.status}). Usa el calendario manual para esta propiedad.`,
          502,
        );
      }

      if (!res.ok) {
        throw new ApiError(ErrorCode.INTERNAL, `Airbnb respondió ${res.status}`, 502);
      }

      const json = (await res.json()) as MerlinResponse;

      if (json.errors?.length) {
        throw new ApiError(
          ErrorCode.INTERNAL,
          `Airbnb devolvió errores: ${json.errors.map((e) => e.message).join('; ').slice(0, 200)}`,
          502,
        );
      }

      return json;
    } finally {
      clearTimeout(timeout);
    }
  }
}
