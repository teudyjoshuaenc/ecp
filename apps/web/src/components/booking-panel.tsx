'use client';

import { useMemo, useState } from 'react';
import { publicApi, type CalendarDay } from '@/lib/api';
import { formatDate, money } from '@/lib/format';
import { availabilityInquiryLink, propertyInquiryLink } from '@/lib/whatsapp';

const DAY_LABELS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

interface Props {
  property: {
    id: string;
    name: string;
    capacity: number;
    currency: string;
    refCode: string | null;
  };
  days: CalendarDay[];
}

/**
 * Pick check-in and check-out straight off the calendar, get a real total, and
 * carry both into WhatsApp.
 *
 * The rule that shapes everything here: a stay occupies the nights in
 * [checkIn, checkOut) — the checkout day itself is free, because the guest
 * leaves that morning. So a range is valid when every NIGHT in it is available;
 * whether the checkout day is available is irrelevant.
 */
export function BookingPanel({ property, days }: Props) {
  const [checkIn, setCheckIn] = useState<string | null>(null);
  const [checkOut, setCheckOut] = useState<string | null>(null);
  const [guests, setGuests] = useState(2);
  const [hovered, setHovered] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);

  const byDate = useMemo(() => new Map(days.map((d) => [d.date, d])), [days]);

  /** Nights in [from, to) — the days a guest actually sleeps there. */
  const nightsBetween = useMemo(
    () => (from: string, to: string) => days.filter((d) => d.date >= from && d.date < to),
    [days],
  );

  const quote = useMemo(() => {
    if (!checkIn || !checkOut) return null;
    const nights = nightsBetween(checkIn, checkOut);
    const total = nights.reduce((sum, n) => sum + Number(n.price), 0);
    return { nights: nights.length, total };
  }, [checkIn, checkOut, nightsBetween]);

  /** The provisional range while the pointer moves, so dragging reads clearly. */
  const previewEnd = checkIn && !checkOut && hovered && hovered > checkIn ? hovered : null;

  function isInRange(date: string): boolean {
    const end = checkOut ?? previewEnd;
    if (!checkIn || !end) return false;
    return date >= checkIn && date < end;
  }

  function rangeIsBookable(from: string, to: string): boolean {
    return nightsBetween(from, to).every((n) => n.status === 'AVAILABLE');
  }

  async function select(date: string) {
    setConflict(null);

    // No selection yet, or restarting: this becomes the check-in.
    if (!checkIn || checkOut || date <= checkIn) {
      if (byDate.get(date)?.status !== 'AVAILABLE') return;
      setCheckIn(date);
      setCheckOut(null);
      return;
    }

    if (!rangeIsBookable(checkIn, date)) {
      setConflict('Esas fechas incluyen días que ya están ocupados.');
      return;
    }

    setCheckOut(date);

    // The calendar is cached for a minute, so re-check against the same
    // endpoint the WhatsApp bot uses before telling anyone it is free.
    setVerifying(true);
    try {
      const matches = await publicApi.availability({ checkIn, checkOut: date, guests });
      if (!matches.some((m) => m.id === property.id)) {
        setConflict('Estas fechas se acaban de ocupar. Prueba con otras.');
        setCheckOut(null);
      }
    } catch {
      // A failed check should not block the lead; the advisor confirms anyway.
    } finally {
      setVerifying(false);
    }
  }

  function reset() {
    setCheckIn(null);
    setCheckOut(null);
    setConflict(null);
  }

  const leadingBlanks = days.length
    ? (new Date(`${days[0].date}T00:00:00`).getDay() + 6) % 7
    : 0;

  const overCapacity = guests > property.capacity;

  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">Elige tus fechas</h3>
        {checkIn ? (
          <button onClick={reset} className="text-xs text-[var(--brand)] hover:underline">
            Limpiar
          </button>
        ) : null}
      </div>

      <p className="mt-1 text-sm text-[var(--muted)]">
        {!checkIn
          ? 'Toca el día de llegada.'
          : !checkOut
            ? 'Ahora toca el día de salida.'
            : `${formatDate(checkIn)} → ${formatDate(checkOut)}`}
      </p>

      <div className="mt-4 grid grid-cols-7 gap-1 text-center text-sm">
        {DAY_LABELS.map((label, i) => (
          <span key={i} className="py-1 text-xs font-medium text-[var(--muted)]">
            {label}
          </span>
        ))}

        {Array.from({ length: leadingBlanks }, (_, i) => (
          <span key={`blank-${i}`} />
        ))}

        {days.map((day) => {
          const available = day.status === 'AVAILABLE';
          const selected = day.date === checkIn || day.date === checkOut;
          const inRange = isInRange(day.date);

          return (
            <button
              key={day.date}
              type="button"
              disabled={!available && !inRange}
              onClick={() => void select(day.date)}
              onMouseEnter={() => setHovered(day.date)}
              onMouseLeave={() => setHovered(null)}
              title={day.note ?? day.date}
              className={`rounded-md py-2 text-sm transition ${cellStyle(available, selected, inRange)}`}
            >
              {Number(day.date.slice(8, 10))}
            </button>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-[var(--border)] pt-4">
        <label className="text-sm">
          <span className="mb-1 block font-medium">Personas</span>
          <input
            type="number"
            min={1}
            max={property.capacity}
            value={guests}
            onChange={(e) => setGuests(Number(e.target.value))}
            className="w-24 rounded-lg border border-[var(--border)] px-3 py-2"
          />
        </label>

        {quote ? (
          <div className="ml-auto text-right">
            <p className="text-sm text-[var(--muted)]">
              {quote.nights} noche{quote.nights === 1 ? '' : 's'}
            </p>
            <p className="text-xl font-semibold text-[var(--brand)]">
              {money(quote.total, property.currency)}
            </p>
          </div>
        ) : null}
      </div>

      {overCapacity ? (
        <p className="mt-3 text-sm text-amber-700">
          Esta propiedad admite hasta {property.capacity} personas. Escríbenos y buscamos una
          opción más grande.
        </p>
      ) : null}

      {conflict ? <p className="mt-3 text-sm text-red-600">{conflict}</p> : null}

      <a
        href={
          checkIn && checkOut
            ? availabilityInquiryLink({
                propertyName: property.name,
                refCode: property.refCode,
                checkIn,
                checkOut,
                guests,
              })
            : propertyInquiryLink(property)
        }
        target="_blank"
        rel="noopener noreferrer"
        className="mt-4 block rounded-xl bg-[var(--brand)] px-4 py-3 text-center font-medium text-white transition hover:bg-[var(--brand-strong)]"
      >
        {verifying
          ? 'Verificando…'
          : checkIn && checkOut
            ? 'Reservar estas fechas por WhatsApp'
            : 'Consultar por WhatsApp'}
      </a>

      <p className="mt-3 text-center text-xs text-[var(--muted)]">
        Un asesor confirma disponibilidad y coordina el pago. No se cobra en línea.
      </p>

      <div className="mt-4 flex flex-wrap gap-4 text-xs text-[var(--muted)]">
        <Legend className="bg-white border border-[var(--border)]" label="Disponible" />
        <Legend className="bg-[var(--brand)]" label="Tu selección" />
        <Legend className="bg-neutral-100" label="Ocupado" />
      </div>
    </div>
  );
}

function cellStyle(available: boolean, selected: boolean, inRange: boolean): string {
  if (selected) return 'bg-[var(--brand)] text-white font-semibold';
  if (inRange) return 'bg-[var(--brand)]/15 text-[var(--brand-strong)]';
  if (!available) return 'cursor-not-allowed bg-neutral-100 text-neutral-400 line-through';
  return 'border border-[var(--border)] bg-white hover:border-[var(--brand)]';
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-3 w-3 rounded ${className}`} />
      {label}
    </span>
  );
}
