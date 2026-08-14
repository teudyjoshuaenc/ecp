'use client';

import { useState } from 'react';
import Link from 'next/link';
import { publicApi, type AvailableProperty } from '@/lib/api';
import { money, todayISO } from '@/lib/format';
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
      setResults(await publicApi.availability({ checkIn, checkOut, guests }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No pudimos consultar la disponibilidad');
      setResults(null);
    } finally {
      setLoading(false);
    }
  }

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
              No hay disponibilidad para esas fechas.{' '}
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
            <ul className="grid gap-3">
              {results.map((r) => (
                <li
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] p-3"
                >
                  <div>
                    <Link href={`/propiedades/${r.slug}`} className="font-medium hover:underline">
                      {r.name}
                    </Link>
                    <p className="text-sm text-[var(--muted)]">
                      Hasta {r.capacity} personas · {r.nights} noche(s)
                    </p>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="font-semibold text-[var(--brand)]">
                      {money(r.quotedTotal, r.currency)}
                    </span>
                    <a
                      href={availabilityInquiryLink({
                        propertyName: r.name,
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
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
