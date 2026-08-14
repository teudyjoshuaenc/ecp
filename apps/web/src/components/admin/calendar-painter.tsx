'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { adminApi, type AdminProperty, type CalendarDay } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { SyncHealth } from './sync-health';

/**
 * The workflow for owners who cannot produce an iCal feed: staff open the
 * owner's calendar side by side, drag across the busy days, and save the month.
 *
 * Days imported from a feed and days consumed by a real booking are shown but
 * not editable — the feed owns the former and a reservation owns the latter.
 */

const WEEKDAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

interface MonthCell {
  date: string;
  dayOfMonth: number;
  locked: 'BOOKED' | 'EXTERNAL' | null;
  note: string | null;
}

export function CalendarPainter({ token }: { token: string }) {
  const [properties, setProperties] = useState<AdminProperty[]>([]);
  const [propertyId, setPropertyId] = useState<string>('');
  const [monthOffset, setMonthOffset] = useState(0);
  const [cells, setCells] = useState<MonthCell[]>([]);
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const [savedBlocked, setSavedBlocked] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Drag state: painting or erasing is decided by the first cell touched.
  const dragMode = useRef<'add' | 'remove' | null>(null);

  const { from, to, label } = useMemo(() => monthWindow(monthOffset), [monthOffset]);

  useEffect(() => {
    adminApi
      .properties(token, { pageSize: 100 })
      .then((res) => {
        setProperties(res.data);
        setPropertyId((current) => current || (res.data[0]?.id ?? ''));
      })
      .catch((e) => setError(e.message));
  }, [token]);

  const loadMonth = useCallback(async () => {
    if (!propertyId) return;
    setLoading(true);
    setMessage(null);
    try {
      const days = await adminApi.calendar(token, propertyId, from, to);
      setCells(days.map(toCell));

      const alreadyBlocked = new Set(
        days.filter((d) => d.status === 'BLOCKED').map((d) => d.date),
      );
      setBlocked(alreadyBlocked);
      setSavedBlocked(new Set(alreadyBlocked));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos cargar el calendario');
    } finally {
      setLoading(false);
    }
  }, [token, propertyId, from, to]);

  useEffect(() => {
    void loadMonth();
  }, [loadMonth]);

  // A drag that ends outside the grid must still stop painting.
  useEffect(() => {
    const stop = () => {
      dragMode.current = null;
    };
    window.addEventListener('pointerup', stop);
    return () => window.removeEventListener('pointerup', stop);
  }, []);

  const property = properties.find((p) => p.id === propertyId);
  const dirty = !sameSet(blocked, savedBlocked);

  function toggle(cell: MonthCell, mode: 'add' | 'remove') {
    if (cell.locked) return;
    setBlocked((prev) => {
      const next = new Set(prev);
      if (mode === 'add') next.add(cell.date);
      else next.delete(cell.date);
      return next;
    });
  }

  function onPointerDown(cell: MonthCell) {
    if (cell.locked) return;
    const mode = blocked.has(cell.date) ? 'remove' : 'add';
    dragMode.current = mode;
    toggle(cell, mode);
  }

  function onPointerEnter(cell: MonthCell) {
    if (dragMode.current) toggle(cell, dragMode.current);
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      // Only manual blocks are sent; feed-owned days are filtered out because
      // the server refuses to let a hand edit clobber them anyway.
      const manual = [...blocked].filter(
        (date) => !cells.find((c) => c.date === date)?.locked,
      );
      const result = await adminApi.saveCalendarWindow(token, propertyId, {
        from,
        to,
        blockedDates: manual,
      });
      setSavedBlocked(new Set(blocked));
      setMessage(
        `Guardado: ${result.blocked} día(s) bloqueado(s), ${result.released} liberado(s).`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos guardar');
    } finally {
      setSaving(false);
    }
  }

  const leadingBlanks = cells.length ? (new Date(`${cells[0].date}T00:00:00`).getDay() + 6) % 7 : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={propertyId}
          onChange={(e) => setPropertyId(e.target.value)}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
        >
          {properties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <button
          onClick={() => setMonthOffset((m) => m - 1)}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
        >
          ←
        </button>
        <span className="min-w-40 text-center text-sm font-medium capitalize">{label}</span>
        <button
          onClick={() => setMonthOffset((m) => m + 1)}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
        >
          →
        </button>

        <button
          onClick={() => void save()}
          disabled={!dirty || saving}
          className="ml-auto rounded-lg bg-[var(--brand)] px-4 py-1.5 text-sm font-medium text-white hover:bg-[var(--brand-strong)] disabled:opacity-50"
        >
          {saving ? 'Guardando…' : dirty ? 'Guardar cambios' : 'Sin cambios'}
        </button>
      </div>

      <details className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <summary className="cursor-pointer text-sm font-medium">
          Estado de la sincronización automática
        </summary>
        <div className="mt-4">
          <SyncHealth token={token} />
        </div>
      </details>

      {property ? <FeedStatus token={token} property={property} onSynced={loadMonth} /> : null}

      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {message ? <p className="text-sm text-emerald-700">{message}</p> : null}

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <p className="mb-3 text-sm text-[var(--muted)]">
          Arrastra sobre los días ocupados para bloquearlos. Vuelve a arrastrar para liberarlos.
        </p>

        <div
          className="grid grid-cols-7 gap-1 text-center text-sm select-none"
          style={{ touchAction: 'none' }}
        >
          {WEEKDAYS.map((d, i) => (
            <span key={i} className="py-1 text-xs font-medium text-[var(--muted)]">
              {d}
            </span>
          ))}

          {Array.from({ length: leadingBlanks }, (_, i) => (
            <span key={`blank-${i}`} />
          ))}

          {loading
            ? Array.from({ length: 28 }, (_, i) => (
                <span key={`sk-${i}`} className="h-10 animate-pulse rounded-md bg-black/5" />
              ))
            : cells.map((cell) => {
                const isBlocked = blocked.has(cell.date);
                return (
                  <button
                    key={cell.date}
                    onPointerDown={() => onPointerDown(cell)}
                    onPointerEnter={() => onPointerEnter(cell)}
                    disabled={Boolean(cell.locked)}
                    title={cell.note ?? cell.date}
                    className={`h-10 rounded-md border text-sm transition ${cellStyle(cell, isBlocked)}`}
                  >
                    {cell.dayOfMonth}
                  </button>
                );
              })}
        </div>

        <div className="mt-4 flex flex-wrap gap-4 text-xs text-[var(--muted)]">
          <Legend className="border-[var(--border)] bg-white" label="Disponible" />
          <Legend className="border-neutral-400 bg-neutral-200" label="Bloqueo manual" />
          <Legend className="border-indigo-300 bg-indigo-100" label="Calendario externo" />
          <Legend className="border-rose-300 bg-rose-100" label="Reservado aquí" />
        </div>
      </div>
    </div>
  );
}

function FeedStatus({
  token,
  property,
  onSynced,
}: {
  token: string;
  property: AdminProperty;
  onSynced: () => void;
}) {
  const [source, setSource] = useState<AdminProperty['calendarSource']>(property.calendarSource);
  const [icalUrl, setIcalUrl] = useState(property.icalImportUrl ?? '');
  const [listing, setListing] = useState(property.airbnbListingId ?? '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSource(property.calendarSource);
    setIcalUrl(property.icalImportUrl ?? '');
    setListing(property.airbnbListingId ?? '');
    setResult(null);
    setError(null);
  }, [property.id, property.calendarSource, property.icalImportUrl, property.airbnbListingId]);

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const body =
        source === 'ICAL'
          ? ({ source: 'ICAL', icalImportUrl: icalUrl } as const)
          : source === 'AIRBNB'
            ? ({ source: 'AIRBNB', airbnbListing: listing } as const)
            : ({ source: 'NONE' } as const);

      const res = await adminApi.setCalendarSource(token, property.id, body);
      setResult(
        source === 'NONE'
          ? 'Calendario externo desconectado.'
          : `Conectado: ${res.blocks ?? 0} noche(s) ocupada(s) importada(s).`,
      );
      onSynced();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos conectar el calendario');
    } finally {
      setBusy(false);
    }
  }

  async function resync() {
    setBusy(true);
    setError(null);
    try {
      const res = await adminApi.syncCalendar(token, property.id);
      setResult(`Actualizado: +${res.daysBlocked} / -${res.daysReleased} día(s).`);
      onSynced();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'La sincronización falló');
    } finally {
      setBusy(false);
    }
  }

  const connected = property.calendarSource !== 'NONE';

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">Calendario externo</span>
        <StatusPill property={property} />
        <a
          href="/ayuda/calendario"
          target="_blank"
          rel="noopener noreferrer"
          className="ml-auto text-xs font-medium text-[var(--brand)] hover:underline"
        >
          ¿Cómo lo obtiene el propietario? →
        </a>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select
          value={source}
          onChange={(e) => setSource(e.target.value as AdminProperty['calendarSource'])}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
        >
          <option value="NONE">Sin calendario externo</option>
          <option value="ICAL">Enlace iCal del propietario</option>
          <option value="AIRBNB">Anuncio de Airbnb</option>
        </select>

        {source === 'ICAL' ? (
          <input
            type="url"
            value={icalUrl}
            onChange={(e) => setIcalUrl(e.target.value)}
            placeholder="https://www.airbnb.com/calendar/ical/12345.ics?s=…"
            className="min-w-64 flex-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
          />
        ) : null}

        {source === 'AIRBNB' ? (
          <input
            type="text"
            value={listing}
            onChange={(e) => setListing(e.target.value)}
            placeholder="https://www.airbnb.com/rooms/1234567890"
            className="min-w-64 flex-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
          />
        ) : null}

        <button
          onClick={() => void connect()}
          disabled={busy}
          className="rounded-lg bg-[var(--brand)] px-3 py-1.5 text-sm font-medium text-white hover:bg-[var(--brand-strong)] disabled:opacity-50"
        >
          {busy ? '…' : 'Guardar'}
        </button>

        {connected ? (
          <button
            onClick={() => void resync()}
            disabled={busy}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5 disabled:opacity-50"
          >
            Sincronizar ahora
          </button>
        ) : null}
      </div>

      {source === 'ICAL' ? (
        <p className="mt-2 text-xs text-[var(--muted)]">
          Opción preferida: el propietario la publica desde su panel y no se rompe.
        </p>
      ) : null}

      {source === 'AIRBNB' ? (
        <p className="mt-2 text-xs text-amber-700">
          Alternativa para propietarios que no pueden dar el enlace iCal. Lee la disponibilidad
          pública del anuncio, así que solo sabe si un día está ocupado, no por qué — y puede dejar
          de funcionar cuando Airbnb cambie su web. Si falla, verás el error aquí y podrás marcar las
          fechas a mano.
        </p>
      ) : null}

      {property.calendarSyncError ? (
        <p className="mt-2 text-xs text-red-600">Último error: {property.calendarSyncError}</p>
      ) : null}
      {result ? <p className="mt-2 text-xs text-emerald-700">{result}</p> : null}
      {error ? <p className="mt-2 text-xs text-red-600">{error}</p> : null}
    </div>
  );
}

function StatusPill({ property }: { property: AdminProperty }) {
  if (property.calendarSyncStatus === 'OK') {
    const label = property.calendarSource === 'AIRBNB' ? 'Airbnb' : 'iCal';
    return (
      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900">
        {label} · sincronizado{' '}
        {property.calendarLastSyncAt ? formatDate(property.calendarLastSyncAt.slice(0, 10)) : ''}
      </span>
    );
  }
  if (property.calendarSyncStatus === 'FAILED') {
    return <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs text-rose-900">Con error</span>;
  }
  return (
    <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600">
      Sin conectar
    </span>
  );
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-3 w-3 rounded border ${className}`} />
      {label}
    </span>
  );
}

function cellStyle(cell: MonthCell, isBlocked: boolean): string {
  if (cell.locked === 'BOOKED') return 'cursor-not-allowed border-rose-300 bg-rose-100 text-rose-900';
  if (cell.locked === 'EXTERNAL')
    return 'cursor-not-allowed border-indigo-300 bg-indigo-100 text-indigo-900';
  if (isBlocked) return 'border-neutral-400 bg-neutral-200 text-neutral-700';
  return 'border-[var(--border)] bg-white hover:border-[var(--brand)]';
}

function toCell(day: CalendarDay): MonthCell {
  // A booking made in this system is not a calendar row, so the API reports it
  // as BOOKED; an imported block carries a note naming the external calendar.
  const locked: MonthCell['locked'] =
    day.status === 'BOOKED'
      ? 'BOOKED'
      : day.note?.match(/calendario externo|Airbnb/)
        ? 'EXTERNAL'
        : null;

  return {
    date: day.date,
    dayOfMonth: Number(day.date.slice(8, 10)),
    locked,
    note: day.note,
  };
}

function monthWindow(offset: number) {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));

  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
    label: new Intl.DateTimeFormat('es-DO', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(start),
  };
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((v) => b.has(v));
}
