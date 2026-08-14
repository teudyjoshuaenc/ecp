'use client';

import { useEffect, useState } from 'react';
import { adminApi, type WeeklyBooking, type WeeklyView } from '@/lib/api';
import { BOOKING_STATUS_LABEL, formatDate, money, todayISO } from '@/lib/format';

/**
 * The weekly reservations grid: one row per property, one column per day,
 * cells coloured by status. This is the screen the team lives in.
 */
const STATUS_STYLE: Record<WeeklyBooking['status'], string> = {
  LEAD: 'bg-amber-100 text-amber-900 border-amber-300',
  CONFIRMED: 'bg-sky-100 text-sky-900 border-sky-300',
  PAID_OFFLINE: 'bg-emerald-100 text-emerald-900 border-emerald-300',
  CANCELLED: 'bg-neutral-100 text-neutral-500 border-neutral-300',
  NO_SHOW: 'bg-rose-100 text-rose-900 border-rose-300',
};

export function WeekGrid({ token }: { token: string }) {
  const [week, setWeek] = useState(todayISO());
  const [data, setData] = useState<WeeklyView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<WeeklyBooking | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');

  useEffect(() => {
    let active = true;
    adminApi
      .week(token, { week })
      .then((res) => active && setData(res))
      .catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [token, week]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return <Skeleton />;

  const visible = statusFilter
    ? data.bookings.filter((b) => b.status === statusFilter)
    : data.bookings;

  // One row per property that actually has something this week.
  const properties = Array.from(
    new Map(
      visible.map((b) => [b.propertyId ?? 'sin-propiedad', b.propertyName ?? 'Sin propiedad']),
    ),
  );

  return (
    <div className="space-y-4">
      {data.needsAttention.length ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
          <p className="text-sm font-semibold text-amber-900">
            Requiere atención ({data.needsAttention.length})
          </p>
          <ul className="mt-2 space-y-1 text-sm text-amber-900">
            {data.needsAttention.map((item) => (
              <li key={item.bookingId}>
                <span className="font-mono">{item.code}</span> — sin depósito y entra el{' '}
                {formatDate(item.checkIn)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={() => setWeek(shiftWeek(week, -7))}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
        >
          ← Semana anterior
        </button>
        <span className="text-sm font-medium">
          {formatDate(data.weekStart, { day: 'numeric', month: 'long' })} –{' '}
          {formatDate(data.weekEnd, { day: 'numeric', month: 'long' })}
        </span>
        <button
          onClick={() => setWeek(shiftWeek(week, 7))}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
        >
          Semana siguiente →
        </button>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
        >
          <option value="">Todos los estados</option>
          {Object.entries(BOOKING_STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full min-w-[720px] border-collapse text-sm">
          <thead>
            <tr>
              <th className="w-48 border-b border-[var(--border)] p-3 text-left font-medium">
                Propiedad
              </th>
              {data.days.map((d) => (
                <th
                  key={d}
                  className="border-b border-l border-[var(--border)] p-3 text-center font-medium"
                >
                  {formatDate(d, { weekday: 'short', day: 'numeric' })}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {properties.length === 0 ? (
              <tr>
                <td colSpan={8} className="p-6 text-center text-[var(--muted)]">
                  Sin reservas esta semana.
                </td>
              </tr>
            ) : (
              properties.map(([propertyId, propertyName]) => (
                <tr key={propertyId}>
                  <td className="border-b border-[var(--border)] p-3 font-medium">{propertyName}</td>
                  {data.days.map((day) => {
                    const booking = visible.find(
                      (b) =>
                        (b.propertyId ?? 'sin-propiedad') === propertyId &&
                        day >= b.checkIn &&
                        day < b.checkOut,
                    );
                    return (
                      <td
                        key={day}
                        className="border-b border-l border-[var(--border)] p-1 align-middle"
                      >
                        {booking ? (
                          <button
                            onClick={() => setSelected(booking)}
                            className={`w-full truncate rounded-md border px-2 py-1.5 text-left text-xs ${STATUS_STYLE[booking.status]}`}
                            title={`${booking.code} — ${booking.guestName}`}
                          >
                            {booking.guestName}
                          </button>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Legend />

      {selected ? <BookingDetail booking={selected} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}

function BookingDetail({ booking, onClose }: { booking: WeeklyBooking; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="w-full max-w-md rounded-2xl bg-[var(--surface)] p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-start justify-between">
          <div>
            <p className="font-mono text-sm text-[var(--muted)]">{booking.code}</p>
            <h3 className="text-lg font-semibold">{booking.guestName}</h3>
          </div>
          <span
            className={`rounded-full border px-2.5 py-1 text-xs ${STATUS_STYLE[booking.status]}`}
          >
            {BOOKING_STATUS_LABEL[booking.status]}
          </span>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <Field label="Propiedad" value={booking.propertyName ?? '—'} />
          <Field label="Origen" value={booking.source} />
          <Field label="Entrada" value={formatDate(booking.checkIn, { dateStyle: undefined })} />
          <Field label="Salida" value={formatDate(booking.checkOut)} />
          <Field label="Personas" value={String(booking.guestCount)} />
          <Field label="Tipo" value={booking.type} />
          <Field label="Total" value={money(booking.totalAmount, booking.currency)} />
          <Field
            label="Depósito"
            value={money(booking.depositAmount, booking.currency)}
          />
        </dl>

        <button
          onClick={onClose}
          className="mt-6 w-full rounded-lg border border-[var(--border)] px-4 py-2 font-medium hover:bg-black/5"
        >
          Cerrar
        </button>
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-[var(--muted)]">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-4 text-xs text-[var(--muted)]">
      {Object.entries(BOOKING_STATUS_LABEL).map(([status, label]) => (
        <span key={status} className="flex items-center gap-1.5">
          <span
            className={`h-3 w-3 rounded border ${STATUS_STYLE[status as WeeklyBooking['status']]}`}
          />
          {label}
        </span>
      ))}
    </div>
  );
}

function Skeleton() {
  return <div className="h-64 animate-pulse rounded-xl border border-[var(--border)] bg-black/5" />;
}

function shiftWeek(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
