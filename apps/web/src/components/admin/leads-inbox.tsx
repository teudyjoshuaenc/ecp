'use client';

import { useCallback, useEffect, useState } from 'react';
import { adminApi, type Lead } from '@/lib/api';
import { LEAD_TOPIC_LABEL, relativeTime } from '@/lib/format';

const STATUS_STYLE: Record<Lead['status'], string> = {
  NEW: 'bg-amber-100 text-amber-900',
  ASSIGNED: 'bg-sky-100 text-sky-900',
  IN_PROGRESS: 'bg-indigo-100 text-indigo-900',
  WON: 'bg-emerald-100 text-emerald-900',
  LOST: 'bg-neutral-100 text-neutral-600',
};

const STATUS_LABEL: Record<Lead['status'], string> = {
  NEW: 'Nuevo',
  ASSIGNED: 'Asignado',
  IN_PROGRESS: 'En proceso',
  WON: 'Ganado',
  LOST: 'Perdido',
};

/** Every WhatsApp and web inquiry lands here. */
export function LeadsInbox({ token }: { token: string }) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [status, setStatus] = useState('');
  const [onlyStale, setOnlyStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.leads(token, {
        pageSize: 50,
        status: status || undefined,
        // "Nobody replied in 4 hours" is the filter that gets used daily.
        unansweredHours: onlyStale ? 4 : undefined,
      });
      setLeads(res.data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error cargando leads');
    } finally {
      setLoading(false);
    }
  }, [token, status, onlyStale]);

  useEffect(() => {
    void load();
  }, [load]);

  async function setLeadStatus(lead: Lead, next: Lead['status']) {
    // Optimistic: the row updates immediately, and reloads on failure.
    setLeads((prev) => prev.map((l) => (l.id === lead.id ? { ...l, status: next } : l)));
    try {
      await adminApi.updateLead(token, lead.id, { status: next });
    } catch {
      void load();
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
        >
          <option value="">Todos los estados</option>
          {Object.entries(STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={onlyStale}
            onChange={(e) => setOnlyStale(e.target.checked)}
          />
          Sin respuesta &gt; 4h
        </label>

        <button
          onClick={() => void load()}
          className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
        >
          Actualizar
        </button>
      </div>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="border-b border-[var(--border)] text-left">
            <tr>
              <th className="p-3 font-medium">Contacto</th>
              <th className="p-3 font-medium">Motivo</th>
              <th className="p-3 font-medium">Propiedad</th>
              <th className="p-3 font-medium">Recibido</th>
              <th className="p-3 font-medium">Estado</th>
              <th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {loading && leads.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-6 text-center text-[var(--muted)]">
                  Cargando…
                </td>
              </tr>
            ) : leads.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-6 text-center text-[var(--muted)]">
                  Sin leads con este filtro.
                </td>
              </tr>
            ) : (
              leads.map((lead) => (
                <tr key={lead.id} className="border-b border-[var(--border)] last:border-0">
                  <td className="p-3">
                    <p className="font-medium">{lead.contactName ?? 'Sin nombre'}</p>
                    <a
                      href={`https://wa.me/${lead.contactPhone.replace(/\D/g, '')}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-[var(--brand)] hover:underline"
                    >
                      {lead.contactPhone}
                    </a>
                  </td>
                  <td className="p-3">
                    <p>{LEAD_TOPIC_LABEL[lead.topic] ?? lead.topic}</p>
                    {lead.message ? (
                      <p className="max-w-xs truncate text-xs text-[var(--muted)]">{lead.message}</p>
                    ) : null}
                  </td>
                  <td className="p-3 text-[var(--muted)]">{lead.property?.name ?? '—'}</td>
                  <td className="p-3 text-[var(--muted)]">
                    {relativeTime(lead.createdAt)}
                    {!lead.firstRespondedAt && lead.status === 'NEW' ? (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">
                        sin responder
                      </span>
                    ) : null}
                  </td>
                  <td className="p-3">
                    <span className={`rounded-full px-2.5 py-1 text-xs ${STATUS_STYLE[lead.status]}`}>
                      {STATUS_LABEL[lead.status]}
                    </span>
                  </td>
                  <td className="p-3 text-right">
                    <select
                      value={lead.status}
                      onChange={(e) => void setLeadStatus(lead, e.target.value as Lead['status'])}
                      className="rounded-lg border border-[var(--border)] px-2 py-1 text-xs"
                    >
                      {Object.entries(STATUS_LABEL).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
