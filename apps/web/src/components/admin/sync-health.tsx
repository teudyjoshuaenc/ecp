'use client';

import { useCallback, useEffect, useState } from 'react';
import { adminApi, type CalendarHealth } from '@/lib/api';
import { formatDateTime, relativeTime } from '@/lib/format';

/**
 * Fleet view of the scheduled sync.
 *
 * The failure this exists to catch is the loud one — a rotated Airbnb query
 * hash takes every AIRBNB property down at once — and the quiet one: a sweep
 * that stopped running, which no single property's error would ever show.
 */
export function SyncHealth({ token }: { token: string }) {
  const [health, setHealth] = useState<CalendarHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setHealth(await adminApi.calendarHealth(token));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error cargando el estado de sincronización');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runNow() {
    setBusy(true);
    setMessage(null);
    try {
      await adminApi.runCalendarSweep(token);
      setMessage('Sincronización encolada. Actualiza en unos segundos.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos encolar la sincronización');
    } finally {
      setBusy(false);
    }
  }

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!health) return <div className="h-32 animate-pulse rounded-xl border border-[var(--border)] bg-black/5" />;

  if (health.total === 0) {
    return (
      <p className="text-sm text-[var(--muted)]">
        Ninguna propiedad tiene calendario externo configurado todavía.
      </p>
    );
  }

  const needsAttention = health.properties.filter((p) => p.status === 'FAILED' || p.stale);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Stat label="Con calendario" value={health.total} />
        <Stat label="Al día" value={health.ok} tone={health.ok === health.total ? 'good' : 'plain'} />
        <Stat label="Con error" value={health.failed} tone={health.failed > 0 ? 'bad' : 'plain'} />
        <Stat
          label={`Sin actualizar >${health.staleAfterHours}h`}
          value={health.staleCount}
          tone={health.staleCount > 0 ? 'warn' : 'plain'}
        />

        <div className="ml-auto flex items-center gap-3">
          <span className="text-xs text-[var(--muted)]">
            {health.nextScheduledRun
              ? `Próxima corrida: ${formatDateTime(health.nextScheduledRun)}`
              : 'Sin corrida programada'}
          </span>
          <button
            onClick={() => void runNow()}
            disabled={busy}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5 disabled:opacity-50"
          >
            {busy ? 'Encolando…' : 'Sincronizar todo'}
          </button>
          <button
            onClick={() => void load()}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
          >
            Actualizar
          </button>
        </div>
      </div>

      {message ? <p className="text-sm text-emerald-700">{message}</p> : null}

      {needsAttention.length > 0 ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
          <p className="text-sm font-semibold text-amber-900">
            Requiere atención ({needsAttention.length})
          </p>
          <ul className="mt-2 space-y-1 text-sm text-amber-900">
            {needsAttention.map((p) => (
              <li key={p.id}>
                <span className="font-medium">{p.name}</span> ({p.source}) —{' '}
                {p.error ?? `sin actualizar desde hace más de ${health.staleAfterHours}h`}
              </li>
            ))}
          </ul>
          {health.properties.some((p) => p.source === 'AIRBNB' && p.status === 'FAILED') ? (
            <p className="mt-2 text-xs text-amber-900">
              Si fallan varias propiedades de Airbnb a la vez, lo más probable es que el valor de{' '}
              <code className="font-mono">AIRBNB_PDP_QUERY_HASH</code> haya caducado.
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="border-b border-[var(--border)] text-left">
            <tr>
              <th className="p-3 font-medium">Propiedad</th>
              <th className="p-3 font-medium">Fuente</th>
              <th className="p-3 font-medium">Noches bloqueadas</th>
              <th className="p-3 font-medium">Última sincronización</th>
              <th className="p-3 font-medium">Estado</th>
            </tr>
          </thead>
          <tbody>
            {health.properties.map((p) => (
              <tr key={p.id} className="border-b border-[var(--border)] last:border-0">
                <td className="p-3 font-medium">{p.name}</td>
                <td className="p-3 text-[var(--muted)]">
                  {p.source === 'AIRBNB' ? 'Airbnb' : 'iCal'}
                </td>
                <td className="p-3 text-[var(--muted)]">{p.blocks}</td>
                <td className="p-3 text-[var(--muted)]">
                  {p.lastSyncAt ? relativeTime(p.lastSyncAt) : 'nunca'}
                </td>
                <td className="p-3">
                  <StatusPill status={p.status} stale={p.stale} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  tone = 'plain',
}: {
  label: string;
  value: number;
  tone?: 'plain' | 'good' | 'bad' | 'warn';
}) {
  const toneClass =
    tone === 'good'
      ? 'text-emerald-700'
      : tone === 'bad'
        ? 'text-rose-700'
        : tone === 'warn'
          ? 'text-amber-700'
          : '';

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2">
      <p className="text-xs text-[var(--muted)]">{label}</p>
      <p className={`text-lg font-semibold ${toneClass}`}>{value}</p>
    </div>
  );
}

function StatusPill({ status, stale }: { status: string; stale: boolean }) {
  if (status === 'FAILED') {
    return <span className="rounded-full bg-rose-100 px-2.5 py-1 text-xs text-rose-900">Con error</span>;
  }
  if (stale) {
    return <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs text-amber-900">Desactualizado</span>;
  }
  if (status === 'NEVER_RUN') {
    return <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-xs text-neutral-600">Sin correr</span>;
  }
  return <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs text-emerald-900">Al día</span>;
}
