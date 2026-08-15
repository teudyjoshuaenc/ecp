'use client';

import { useCallback, useEffect, useState } from 'react';
import { adminApi, type AdminProperty } from '@/lib/api';
import { PROPERTY_TYPE_LABEL, relativeTime } from '@/lib/format';
import { CalendarPainter } from './calendar-painter';
import { PropertyEditor } from './property-editor';
import { SyncHealth } from './sync-health';

/**
 * Master-detail for the Calendarios tab: the properties first, one calendar
 * after you pick one.
 *
 * The list doubles as the at-a-glance status board — which properties sync
 * themselves, which are kept by hand, and which ones are failing — so staff can
 * see where attention is needed before opening anything.
 */
export function PropertyCalendarList({ token }: { token: string }) {
  const [properties, setProperties] = useState<AdminProperty[]>([]);
  const [selected, setSelected] = useState<AdminProperty | null>(null);
  const [mode, setMode] = useState<'calendar' | 'edit'>('calendar');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.properties(token, { pageSize: 100 });
      setProperties(res.data);
      // Keep the open property in sync after a save or a resync.
      setSelected((current) =>
        current ? (res.data.find((p) => p.id === current.id) ?? current) : null,
      );
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error cargando propiedades');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  if (selected && mode === 'edit') {
    return (
      <PropertyEditor
        token={token}
        property={selected}
        onSaved={load}
        onClose={() => setMode('calendar')}
      />
    );
  }

  if (selected) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => setSelected(null)}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
          >
            ← Todas las propiedades
          </button>
          <div>
            <p className="font-semibold">{selected.name}</p>
            <p className="text-xs text-[var(--muted)]">
              {PROPERTY_TYPE_LABEL[selected.type] ?? selected.type}
              {selected.city ? ` · ${selected.city}` : ''} · hasta {selected.capacity} personas
            </p>
          </div>

          {selected.status === 'DRAFT' ? (
            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs text-amber-900">
              Borrador
            </span>
          ) : null}

          <button
            onClick={() => setMode('edit')}
            className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
          >
            Editar propiedad
          </button>
        </div>

        <CalendarPainter token={token} property={selected} onChanged={load} />
      </div>
    );
  }

  const filtered = query
    ? properties.filter((p) =>
        `${p.name} ${p.city ?? ''}`.toLowerCase().includes(query.toLowerCase()),
      )
    : properties;

  const needsAttention = properties.filter((p) => p.calendarSyncStatus === 'FAILED');

  return (
    <div className="space-y-4">
      <details className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <summary className="cursor-pointer text-sm font-medium">
          Estado de la sincronización automática
          {needsAttention.length > 0 ? (
            <span className="ml-2 rounded-full bg-rose-100 px-2 py-0.5 text-xs text-rose-900">
              {needsAttention.length} con error
            </span>
          ) : null}
        </summary>
        <div className="mt-4">
          <SyncHealth token={token} />
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar propiedad…"
          className="min-w-56 flex-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
        />
        <button
          onClick={() => void load()}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
        >
          Actualizar
        </button>
      </div>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      {loading && properties.length === 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }, (_, i) => (
            <div
              key={i}
              className="h-32 animate-pulse rounded-xl border border-[var(--border)] bg-black/5"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">
          {query ? 'Ninguna propiedad coincide con esa búsqueda.' : 'No hay propiedades todavía.'}
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((property) => (
            <li key={property.id}>
              <button
                onClick={() => setSelected(property)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition hover:border-[var(--brand)] hover:shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">{property.name}</p>
                    <p className="text-xs text-[var(--muted)]">
                      {PROPERTY_TYPE_LABEL[property.type] ?? property.type}
                      {property.city ? ` · ${property.city}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <SourcePill property={property} />
                    {property.status === 'DRAFT' ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">
                        Borrador
                      </span>
                    ) : null}
                  </div>
                </div>

                <p className="mt-3 text-xs text-[var(--muted)]">
                  {property.calendarSource === 'NONE'
                    ? 'Calendario manual'
                    : property.calendarLastSyncAt
                      ? `Sincronizado ${relativeTime(property.calendarLastSyncAt)} · ${property.calendarBlockCount} noche(s) ocupada(s)`
                      : 'Sin sincronizar todavía'}
                </p>

                {property.calendarSyncError ? (
                  <p className="mt-1 line-clamp-2 text-xs text-red-600">
                    {property.calendarSyncError}
                  </p>
                ) : null}

                <p className="mt-3 text-xs font-medium text-[var(--brand)]">Ver calendario →</p>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SourcePill({ property }: { property: AdminProperty }) {
  if (property.calendarSyncStatus === 'FAILED') {
    return (
      <span className="shrink-0 rounded-full bg-rose-100 px-2 py-0.5 text-xs text-rose-900">
        Con error
      </span>
    );
  }

  if (property.calendarSource === 'AIRBNB') {
    return (
      <span className="shrink-0 rounded-full bg-indigo-100 px-2 py-0.5 text-xs text-indigo-900">
        Airbnb
      </span>
    );
  }

  if (property.calendarSource === 'ICAL') {
    return (
      <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900">
        iCal
      </span>
    );
  }

  return (
    <span className="shrink-0 rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600">
      Manual
    </span>
  );
}
