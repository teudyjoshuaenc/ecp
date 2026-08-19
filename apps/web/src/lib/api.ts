/**
 * Single place that knows how to talk to the API. Errors come back in one
 * machine-readable shape, so callers branch on `error_code`, never on a string.
 */

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3333/api/v1';

export interface ApiErrorBody {
  error_code: string;
  message: string;
  field?: string;
}

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
  }
}

interface FetchOptions extends RequestInit {
  token?: string | null;
  /** Seconds of ISR caching for public GETs; omit for no caching. */
  revalidate?: number;
}

export async function apiFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { token, revalidate, headers, ...init } = options;

  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(revalidate !== undefined ? { next: { revalidate } } : { cache: 'no-store' }),
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => ({
      error_code: 'INTERNAL',
      message: res.statusText,
    }))) as ApiErrorBody;
    throw new ApiRequestError(res.status, body);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Domain types (mirrors the API responses we actually consume)
// ---------------------------------------------------------------------------

export interface Photo {
  id: string;
  url: string;
  alt: string | null;
  position: number;
}

export interface Property {
  id: string;
  slug: string;
  name: string;
  type: 'VILLA' | 'FINCA' | 'CASA' | 'SALON_EVENTOS';
  description: string | null;
  city: string | null;
  capacity: number;
  bedrooms: number | null;
  bathrooms: number | null;
  amenities: string[];
  basePrice: string;
  dayPassPrice: string | null;
  cleaningFee: string | null;
  currency: string;
  refCode: string | null;
  photos: Photo[];
}

export interface Paginated<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface AvailableProperty {
  id: string;
  slug: string;
  name: string;
  type: string;
  capacity: number;
  basePrice: string;
  dayPassPrice: string | null;
  currency: string;
  coverPhotoUrl: string | null;
  quotedTotal: string;
  nights: number;
  available: boolean;
  unavailableReason: 'BOOKED' | 'BLOCKED' | 'CAPACITY' | null;
  nextAvailableFrom: string | null;
}

export interface CalendarDay {
  date: string;
  status: 'AVAILABLE' | 'BLOCKED' | 'BOOKED';
  price: string;
  currency: string;
  bookingId: string | null;
  note: string | null;
}

export interface EventPackage {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  minGuests: number | null;
  maxGuests: number | null;
  includes: string[];
  tiers: Array<{ id: string; name: string; upToGuests: number; price: string; currency: string }>;
}

export interface BuffetPlan {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  menuItems: string[];
  pricePerPerson: string;
  currency: string;
  minGuests: number;
}

export interface WeeklyBooking {
  id: string;
  code: string;
  propertyId: string | null;
  propertyName: string | null;
  guestName: string;
  guestCount: number;
  status: 'LEAD' | 'CONFIRMED' | 'PAID_OFFLINE' | 'CANCELLED' | 'NO_SHOW';
  type: 'OVERNIGHT' | 'DAY_PASS' | 'EVENT' | 'BUFFET';
  source: string;
  checkIn: string;
  checkOut: string;
  totalAmount: string;
  depositAmount: string;
  currency: string;
}

export interface WeeklyView {
  weekStart: string;
  weekEnd: string;
  days: string[];
  bookings: WeeklyBooking[];
  needsAttention: Array<{ bookingId: string; code: string; reason: string; checkIn: string }>;
}

export interface Lead {
  id: string;
  source: string;
  topic: string;
  status: 'NEW' | 'ASSIGNED' | 'IN_PROGRESS' | 'WON' | 'LOST';
  contactName: string | null;
  contactPhone: string;
  message: string | null;
  createdAt: string;
  firstRespondedAt: string | null;
  property: { id: string; name: string; slug: string } | null;
  assignedUser: { id: string; name: string } | null;
  booking: { id: string; code: string; status: string } | null;
}

export interface Provider {
  id: string;
  name: string;
  contactName: string | null;
  whatsappPhone: string;
  email: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'INACTIVE';
  commissionPct: string | null;
  createdAt: string;
  properties: Array<{ id: string; name: string; status: string }>;
}

export interface AdminProperty extends Property {
  status: string;
  providerId: string | null;
  calendarSource: 'NONE' | 'ICAL' | 'AIRBNB';
  icalImportUrl: string | null;
  airbnbListingId: string | null;
  calendarLastSyncAt: string | null;
  calendarSyncStatus: 'OK' | 'FAILED' | 'NEVER_RUN';
  calendarSyncError: string | null;
  calendarBlockCount: number;
  provider?: { id: string; name: string } | null;
}

export interface SyncResult {
  propertyId: string;
  source: 'ICAL' | 'AIRBNB';
  blocks: number;
  daysBlocked: number;
  daysReleased: number;
  syncedAt: string;
}

export interface CalendarHealth {
  total: number;
  ok: number;
  failed: number;
  neverRun: number;
  staleCount: number;
  staleAfterHours: number;
  nextScheduledRun: string | null;
  properties: Array<{
    id: string;
    name: string;
    source: 'ICAL' | 'AIRBNB';
    status: 'OK' | 'FAILED' | 'NEVER_RUN';
    error: string | null;
    lastSyncAt: string | null;
    blocks: number;
    stale: boolean;
  }>;
}

export interface Prospect {
  id: string;
  status: 'NEW' | 'CONTACTED' | 'NEGOTIATING' | 'WON' | 'LOST';
  sourceUrl: string;
  sourceSite: string | null;
  title: string;
  city: string | null;
  estimatedCapacity: number | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  notes: string | null;
  lastContactedAt: string | null;
  createdAt: string;
  assignedUser: { id: string; name: string } | null;
  convertedProvider: { id: string; name: string } | null;
}

// ---------------------------------------------------------------------------
// Public endpoints
// ---------------------------------------------------------------------------

export const publicApi = {
  properties: (params: Record<string, string | number | undefined> = {}) =>
    apiFetch<Paginated<Property>>(`/properties${qs(params)}`, { revalidate: 300 }),

  property: (slug: string) => apiFetch<Property>(`/properties/${slug}`, { revalidate: 300 }),

  availability: (params: {
    checkIn: string;
    checkOut: string;
    guests?: number;
    includeUnavailable?: boolean;
  }) =>
    apiFetch<AvailableProperty[]>(
      `/availability/search${qs({
        ...params,
        includeUnavailable: params.includeUnavailable ? 'true' : undefined,
      })}`,
    ),

  calendar: (propertyId: string, from: string, to: string) =>
    apiFetch<CalendarDay[]>(`/availability/properties/${propertyId}/calendar${qs({ from, to })}`, {
      revalidate: 60,
    }),

  eventPackages: () => apiFetch<EventPackage[]>('/event-packages', { revalidate: 600 }),

  buffetPlans: () => apiFetch<BuffetPlan[]>('/buffet-plans', { revalidate: 600 }),

  createLead: (body: {
    contactName: string;
    contactPhone: string;
    message?: string;
    propertyId?: string;
    topic?: string;
  }) =>
    apiFetch<{ id: string; status: string; createdAt: string }>('/leads', {
      method: 'POST',
      body: JSON.stringify(body),
      // A retried submit must not create a second lead.
      headers: { 'Idempotency-Key': crypto.randomUUID() },
    }),
};

// ---------------------------------------------------------------------------
// Admin endpoints
// ---------------------------------------------------------------------------

export interface SimMessage {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  type: string;
  body: string | null;
  imageUrl: string | null;
  createdAt: string;
}

export interface SimThread {
  phone: string;
  state: string | null;
  context: Record<string, unknown>;
  /** Once a lead exists the bot goes quiet on purpose, not by accident. */
  assignedToHuman: boolean;
  messages: SimMessage[];
}

export interface LeadWhatsappWindow {
  phone: string | null;
  canReply: boolean;
  windowExpiresAt: string | null;
  lastInboundAt?: string | null;
  /** Why a reply is refused: no thread at all, or the 24h window has closed. */
  reason: 'NO_CONVERSATION' | 'WINDOW_CLOSED' | null;
}

export const adminApi = {
  login: (email: string, password: string) =>
    apiFetch<{ accessToken: string; user: { id: string; name: string; email: string; role: string } }>(
      '/auth/login',
      { method: 'POST', body: JSON.stringify({ email, password }) },
    ),

  week: (token: string, params: { week?: string; propertyId?: string } = {}) =>
    apiFetch<WeeklyView>(`/admin/bookings/week${qs(params)}`, { token }),

  leads: (token: string, params: Record<string, string | number | undefined> = {}) =>
    apiFetch<Paginated<Lead>>(`/admin/leads${qs(params)}`, { token }),

  updateLead: (token: string, id: string, body: Record<string, unknown>) =>
    apiFetch<Lead>(`/admin/leads/${id}`, { token, method: 'PATCH', body: JSON.stringify(body) }),

  providers: (token: string, params: Record<string, string | number | undefined> = {}) =>
    apiFetch<Paginated<Provider>>(`/admin/providers${qs(params)}`, { token }),

  approveProvider: (token: string, id: string, commissionPct?: number) =>
    apiFetch<Provider>(`/admin/providers/${id}/approve`, {
      token,
      method: 'POST',
      body: JSON.stringify({ createLogin: false, ...(commissionPct ? { commissionPct } : {}) }),
    }),

  rejectProvider: (token: string, id: string, notes?: string) =>
    apiFetch<Provider>(`/admin/providers/${id}/reject`, {
      token,
      method: 'POST',
      body: JSON.stringify({ notes }),
    }),

  properties: (token: string, params: Record<string, string | number | undefined> = {}) =>
    apiFetch<Paginated<AdminProperty>>(`/admin/properties${qs(params)}`, { token }),

  updateProperty: (token: string, id: string, body: Record<string, unknown>) =>
    apiFetch<AdminProperty>(`/admin/properties/${id}`, {
      token,
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deletePropertyPhoto: (token: string, propertyId: string, photoId: string) =>
    apiFetch<{ deleted: boolean }>(`/admin/properties/${propertyId}/photos/${photoId}`, {
      token,
      method: 'DELETE',
    }),

  refreshAirbnbPhotos: (token: string, propertyId: string) =>
    apiFetch<{ imported: number; failed: number }>(
      `/admin/properties/${propertyId}/airbnb/photos`,
      { token, method: 'POST' },
    ),

  importFromAirbnb: (token: string, body: Record<string, unknown>) =>
    apiFetch<{
      propertyId: string;
      slug: string;
      name: string;
      photosImported: number;
      nightsBlocked: number;
      warnings: string[];
    }>('/admin/properties/import-from-airbnb', {
      token,
      method: 'POST',
      body: JSON.stringify(body),
    }),

  calendar: (token: string, propertyId: string, from: string, to: string) =>
    apiFetch<CalendarDay[]>(`/availability/properties/${propertyId}/calendar${qs({ from, to })}`, {
      token,
    }),

  /** Save a whole window's manual blocks at once; omission means available. */
  saveCalendarWindow: (
    token: string,
    propertyId: string,
    body: { from: string; to: string; blockedDates: string[] },
  ) =>
    apiFetch<{ blocked: number; released: number; totalBlocked: number }>(
      `/admin/properties/${propertyId}/calendar/bulk`,
      { token, method: 'POST', body: JSON.stringify(body) },
    ),

  setCalendarSource: (
    token: string,
    propertyId: string,
    body:
      | { source: 'NONE' }
      | { source: 'ICAL'; icalImportUrl: string }
      | { source: 'AIRBNB'; airbnbListing: string },
  ) =>
    apiFetch<SyncResult & { cleared?: boolean }>(
      `/admin/properties/${propertyId}/calendar-source`,
      { token, method: 'POST', body: JSON.stringify(body) },
    ),

  syncCalendar: (token: string, propertyId: string) =>
    apiFetch<SyncResult>(`/admin/properties/${propertyId}/calendar-source/sync`, {
      token,
      method: 'POST',
    }),

  calendarHealth: (token: string) =>
    apiFetch<CalendarHealth>('/admin/calendar-sync/health', { token }),

  runCalendarSweep: (token: string) =>
    apiFetch<{ queued: boolean; jobId: string | null }>('/admin/calendar-sync/run', {
      token,
      method: 'POST',
    }),

  prospects: (token: string, params: Record<string, string | number | undefined> = {}) =>
    apiFetch<Paginated<Prospect>>(`/admin/prospects${qs(params)}`, { token }),

  createProspect: (token: string, body: Record<string, unknown>) =>
    apiFetch<Prospect>('/admin/prospects', { token, method: 'POST', body: JSON.stringify(body) }),

  updateProspect: (token: string, id: string, body: Record<string, unknown>) =>
    apiFetch<Prospect>(`/admin/prospects/${id}`, {
      token,
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  convertProspect: (token: string, id: string, body: { whatsappPhone: string; commissionPct?: number }) =>
    apiFetch<Provider>(`/admin/prospects/${id}/convert`, {
      token,
      method: 'POST',
      body: JSON.stringify(body),
    }),

  setCalendar: (
    token: string,
    propertyId: string,
    body: { from: string; to: string; status: 'AVAILABLE' | 'BLOCKED'; note?: string },
  ) =>
    apiFetch(`/admin/properties/${propertyId}/calendar`, {
      token,
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateBooking: (token: string, id: string, body: Record<string, unknown>, version?: number) =>
    apiFetch(`/admin/bookings/${id}`, {
      token,
      method: 'PATCH',
      body: JSON.stringify(body),
      // Two admins editing the same booking must not clobber each other.
      ...(version !== undefined ? { headers: { 'If-Match': String(version) } } : {}),
    }),

  leadWhatsapp: (token: string, id: string) =>
    apiFetch<LeadWhatsappWindow>(`/admin/leads/${id}/whatsapp`, { token }),

  replyToLead: (token: string, id: string, text: string) =>
    apiFetch<{ lead: Lead; message: SimMessage }>(`/admin/leads/${id}/reply`, {
      token,
      method: 'POST',
      body: JSON.stringify({ text }),
    }),

  simThread: (token: string, phone: string) =>
    apiFetch<SimThread>(`/admin/whatsapp-sim/thread${qs({ phone })}`, { token }),

  simSend: (token: string, phone: string, text: string) =>
    apiFetch<SimThread>('/admin/whatsapp-sim/send', {
      token,
      method: 'POST',
      body: JSON.stringify({ phone, text }),
    }),

  simReset: (token: string, phone: string) =>
    apiFetch<SimThread>('/admin/whatsapp-sim/reset', {
      token,
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),
};

function qs(params: Record<string, string | number | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== '');
  if (!entries.length) return '';
  return `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`;
}
