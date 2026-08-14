'use client';

import { useCallback, useEffect, useState } from 'react';
import { adminApi, type Provider } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

const STATUS_LABEL: Record<Provider['status'], string> = {
  PENDING: 'Pendiente',
  APPROVED: 'Activo',
  REJECTED: 'Rechazado',
  INACTIVE: 'Inactivo',
};

const STATUS_STYLE: Record<Provider['status'], string> = {
  PENDING: 'bg-amber-100 text-amber-900',
  APPROVED: 'bg-emerald-100 text-emerald-900',
  REJECTED: 'bg-rose-100 text-rose-900',
  INACTIVE: 'bg-neutral-100 text-neutral-600',
};

/**
 * Approval queue first — it is the manual gate on the bot's option 6, and the
 * only step that blocks a provider from being listed.
 */
export function ProvidersPanel({ token }: { token: string }) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await adminApi.providers(token, { pageSize: 50 });
      setProviders(res.data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error cargando proveedores');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(provider: Provider, action: 'approve' | 'reject') {
    setBusyId(provider.id);
    try {
      if (action === 'approve') await adminApi.approveProvider(token, provider.id);
      else await adminApi.rejectProvider(token, provider.id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'La acción falló');
    } finally {
      setBusyId(null);
    }
  }

  const pending = providers.filter((p) => p.status === 'PENDING');
  const rest = providers.filter((p) => p.status !== 'PENDING');

  return (
    <div className="space-y-6">
      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <section>
        <h3 className="font-semibold">
          Pendientes de aprobación {pending.length ? `(${pending.length})` : ''}
        </h3>

        {pending.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--muted)]">Nada pendiente.</p>
        ) : (
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {pending.map((provider) => (
              <li
                key={provider.id}
                className="rounded-xl border border-amber-300 bg-amber-50/60 p-4"
              >
                <p className="font-medium">{provider.name}</p>
                <p className="text-sm text-[var(--muted)]">
                  {provider.contactName ?? 'Sin contacto'} · {provider.whatsappPhone}
                </p>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  Solicitado {formatDateTime(provider.createdAt)}
                </p>

                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => void act(provider, 'approve')}
                    disabled={busyId === provider.id}
                    className="rounded-lg bg-[var(--brand)] px-3 py-1.5 text-sm font-medium text-white hover:bg-[var(--brand-strong)] disabled:opacity-60"
                  >
                    Aprobar
                  </button>
                  <button
                    onClick={() => void act(provider, 'reject')}
                    disabled={busyId === provider.id}
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5 disabled:opacity-60"
                  >
                    Rechazar
                  </button>
                  <a
                    href={`https://wa.me/${provider.whatsappPhone.replace(/\D/g, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
                  >
                    WhatsApp
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="font-semibold">Todos los proveedores</h3>
        <div className="mt-3 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="border-b border-[var(--border)] text-left">
              <tr>
                <th className="p-3 font-medium">Proveedor</th>
                <th className="p-3 font-medium">WhatsApp</th>
                <th className="p-3 font-medium">Propiedades</th>
                <th className="p-3 font-medium">Comisión</th>
                <th className="p-3 font-medium">Estado</th>
              </tr>
            </thead>
            <tbody>
              {rest.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-[var(--muted)]">
                    Sin proveedores registrados.
                  </td>
                </tr>
              ) : (
                rest.map((provider) => (
                  <tr key={provider.id} className="border-b border-[var(--border)] last:border-0">
                    <td className="p-3 font-medium">{provider.name}</td>
                    <td className="p-3 text-[var(--muted)]">{provider.whatsappPhone}</td>
                    <td className="p-3 text-[var(--muted)]">
                      {provider.properties.map((p) => p.name).join(', ') || '—'}
                    </td>
                    <td className="p-3 text-[var(--muted)]">
                      {provider.commissionPct ? `${Number(provider.commissionPct)}%` : '—'}
                    </td>
                    <td className="p-3">
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs ${STATUS_STYLE[provider.status]}`}
                      >
                        {STATUS_LABEL[provider.status]}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
