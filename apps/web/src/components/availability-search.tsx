'use client';

import { useState } from 'react';
import Link from 'next/link';
import { publicApi, type AvailableProperty } from '@/lib/api';
import { formatDate, money, todayISO } from '@/lib/format';
import { availabilityInquiryLink } from '@/lib/whatsapp';

/**
 * Reads the same live availability the WhatsApp bot does — the web must never
 * show a date the bot would refuse, or vice versa.
 */
export function AvailabilitySearch() {
  const [checkIn, setCheckIn] = useState(todayISO(1));
  const [checkOut, setCheckOut] = useState(todayISO(3));
  const [guests, setGuests] = useState(8);
  const [results, setResults] = useState<AvailableProperty[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      // Show taken properties too: an empty result tells a visitor nothing,
      // and a villa they cannot have this weekend is one they might book next.
      setResults(
        await publicApi.availability({ checkIn, checkOut, guests, includeUnavailable: true }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No pudimos consultar la disponibilidad');
      setResults(null);
    } finally {
      setLoading(false);
    }
  }

  const available = results?.filter((r) => r.available) ?? [];
  const unavailable = results?.filter((r) => !r.available) ?? [];

  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm sm:p-6">
      <form onSubmit={search} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto]">
        <label className="text-sm">
          <span className="mb-1 block font-medium">Llegada</span>
          <input
            type="date"
            value={checkIn}
            min={todayISO()}
            onChange={(e) => setCheckIn(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
            required
          />
        </label>

        <label className="text-sm">
          <span className="mb-1 block font-medium">Salida</span>
          <input
            type="date"
            value={checkOut}
            min={checkIn}
            onChange={(e) => setCheckOut(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
            required
          />
        </label>

        <label className="text-sm">
          <span className="mb-1 block font-medium">Personas</span>
          <input
            type="number"
            min={1}
            max={500}
            value={guests}
            onChange={(e) => setGuests(Number(e.target.value))}
            className="w-24 rounded-lg border border-[var(--border)] px-3 py-2"
          />
        </label>

        <button
          type="submit"
          disabled={loading}
          className="self-end rounded-lg bg-[var(--brand)] px-6 py-2 font-medium text-white transition hover:bg-[var(--brand-strong)] disabled:opacity-60"
        >
          {loading ? 'Buscando…' : 'Buscar'}
        </button>
      </form>

      {error ? <p className="mt-4 text-sm text-red-600">{error}</p> : null}

      {results !== null ? (
        <div className="mt-6 border-t border-[var(--border)] pt-4">
          {results.length === 0 ? (
            <p className="text-sm text-[var(--muted)]">
              No encontramos espacios para esas fechas.{' '}
              <a
                className="font-medium text-[var(--brand)] underline"
                href={availabilityInquiryLink({
                  propertyName: 'cualquier espacio',
                  checkIn,
                  checkOut,
                  guests,
                })}
                target="_blank"
                rel="noopener noreferrer"
              >
                Escríbenos y buscamos alternativas
              </a>
              .
            </p>
          ) : (
            <>
              {available.length > 0 ? (
                <ul className="grid gap-3">
                  {available.map((r) => (
                    <ResultRow
                      key={r.id}
                      result={r}
                      checkIn={checkIn}
                      checkOut={checkOut}
                      guests={guests}
                    />
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-[var(--muted)]">
                  Nada libre para esas fechas exactas, pero estos espacios existen y se pueden
                  reservar para otros días:
                </p>
              )}

              {unavailable.length > 0 ? (
                <div className={available.length > 0 ? 'mt-6' : 'mt-3'}>
                  {available.length > 0 ? (
                    <p className="mb-2 text-sm font-medium text-[var(--muted)]">
                      Ocupados en esas fechas
                    </p>
                  ) : null}
                  <ul className="grid gap-3">
                    {unavailable.map((r) => (
                      <ResultRow
                        key={r.id}
                        result={r}
                        checkIn={checkIn}
                        checkOut={checkOut}
                        guests={guests}
                      />
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

const REASON_LABEL: Record<string, string> = {
  BOOKED: 'Reservado en esas fechas',
  BLOCKED: 'No disponible en esas fechas',
  CAPACITY: 'Capacidad insuficiente',
};

/**
 * One result row. An unavailable property is shown so it can be discovered,
 * but never dressed as bookable: no price for dates it cannot honour, and the
 * call to action asks about other dates instead of claiming these ones.
 */
function ResultRow({
  result,
  checkIn,
  checkOut,
  guests,
}: {
  result: AvailableProperty;
  checkIn: string;
  checkOut: string;
  guests: number;
}) {
  if (result.available) {
    return (
      <li className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] p-3">
        <div>
          <Link href={`/propiedades/${result.slug}`} className="font-medium hover:underline">
            {result.name}
          </Link>
          <p className="text-sm text-[var(--muted)]">
            Hasta {result.capacity} personas · {result.nights} noche(s)
          </p>
        </div>

        <div className="flex items-center gap-3">
          <span className="font-semibold text-[var(--brand)]">
            {money(result.quotedTotal, result.currency)}
          </span>
          <a
            href={availabilityInquiryLink({
              propertyName: result.name,
              checkIn,
              checkOut,
              guests,
            })}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg bg-[var(--brand)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--brand-strong)]"
          >
            Reservar por WhatsApp
          </a>
        </div>
      </li>
    );
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--border)] bg-black/[0.02] p-3">
      <div>
        <Link
          href={`/propiedades/${result.slug}`}
          className="font-medium text-[var(--muted)] hover:underline"
        >
          {result.name}
        </Link>
        <p className="text-sm text-[var(--muted)]">
          {REASON_LABEL[result.unavailableReason ?? ''] ?? 'No disponible'}
          {result.unavailableReason === 'CAPACITY'
            ? ` · admite ${result.capacity}`
            : result.nextAvailableFrom
              ? ` · libre desde el ${formatDate(result.nextAvailableFrom)}`
              : ''}
        </p>
      </div>

      <div className="flex items-center gap-3">
        <Link
          href={`/propiedades/${result.slug}#fechas`}
          className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm font-medium hover:bg-black/5"
        >
          Ver otras fechas
        </Link>
      </div>
    </li>
  );
}
