export function money(amount: string | number, currency = 'DOP'): string {
  const value = typeof amount === 'string' ? Number(amount) : amount;
  return new Intl.NumberFormat('es-DO', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(value);
}

/**
 * Calendar dates arrive as 'YYYY-MM-DD'. Parsing them with `new Date(str)` would
 * treat them as UTC instants and render the previous day in Santo Domingo, so
 * they are split by hand instead.
 */
export function formatDate(isoDate: string, opts: Intl.DateTimeFormatOptions = {}): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  return new Intl.DateTimeFormat('es-DO', {
    day: 'numeric',
    month: 'short',
    ...opts,
  }).format(new Date(y, m - 1, d));
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('es-DO', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Santo_Domingo',
  }).format(new Date(iso));
}

export function todayISO(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 1) return 'hace minutos';
  if (hours < 24) return `hace ${hours}h`;
  return `hace ${Math.floor(hours / 24)}d`;
}

export const PROPERTY_TYPE_LABEL: Record<string, string> = {
  VILLA: 'Villa',
  FINCA: 'Finca',
  CASA: 'Casa',
  SALON_EVENTOS: 'Salón de eventos',
};

export const BOOKING_STATUS_LABEL: Record<string, string> = {
  LEAD: 'Lead',
  CONFIRMED: 'Confirmada',
  PAID_OFFLINE: 'Pagada',
  CANCELLED: 'Cancelada',
  NO_SHOW: 'No show',
};

export const LEAD_TOPIC_LABEL: Record<string, string> = {
  VILLA_RENTAL: 'Renta de villa',
  SOCIAL_POST: 'Publicación social',
  EVENT: 'Evento',
  BUFFET: 'Buffet',
  EXISTING_RESERVATION: 'Reservación existente',
  PROVIDER_SIGNUP: 'Alta de proveedor',
  OTHER: 'Otro',
};
