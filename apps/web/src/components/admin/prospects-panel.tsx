'use client';

import { useCallback, useEffect, useState } from 'react';
import { adminApi, type Prospect } from '@/lib/api';
import { relativeTime } from '@/lib/format';

/**
 * Outreach list for properties we want to carry but do not represent yet.
 * The source link is a bookmark for whoever makes the call — nothing here is
 * published, and the listing is only built once the owner says yes.
 */

const STATUS_LABEL: Record<Prospect['status'], string> = {
  NEW: 'Por contactar',
  CONTACTED: 'Contactado',
  NEGOTIATING: 'Negociando',
  WON: 'Cerrado',
  LOST: 'Descartado',
};

const STATUS_STYLE: Record<Prospect['status'], string> = {
  NEW: 'bg-amber-100 text-amber-900',
  CONTACTED: 'bg-sky-100 text-sky-900',
  NEGOTIATING: 'bg-indigo-100 text-indigo-900',
  WON: 'bg-emerald-100 text-emerald-900',
  LOST: 'bg-neutral-100 text-neutral-600',
};

export function ProspectsPanel({ token }: { token: string }) {
  const [prospects, setProspects] = useState<Prospect[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await adminApi.prospects(token, { pageSize: 50 });
      setProspects(res.data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error cargando prospectos');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function setStatus(prospect: Prospect, status: Prospect['status']) {
    setProspects((prev) => prev.map((p) => (p.id === prospect.id ? { ...p, status } : p)));
    try {
      await adminApi.updateProspect(token, prospect.id, { status });
    } catch {
      void load();
    }
  }

  async function convert(prospect: Prospect) {
    if (!prospect.contactPhone) {
      setError('Agrega el WhatsApp del propietario antes de convertirlo en proveedor.');
      return;
    }
    try {
      await adminApi.convertProspect(token, prospect.id, { whatsappPhone: prospect.contactPhone });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos convertir el prospecto');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <p className="text-sm text-[var(--muted)]">
          Propiedades que queremos representar. El enlace es solo referencia para la llamada.
        </p>
        <button
          onClick={() => setShowForm((v) => !v)}
          className="ml-auto rounded-lg bg-[var(--brand)] px-3 py-1.5 text-sm font-medium text-white hover:bg-[var(--brand-strong)]"
        >
          {showForm ? 'Cancelar' : 'Agregar prospecto'}
        </button>
      </div>

      {showForm ? (
        <ProspectForm
          token={token}
          onCreated={() => {
            setShowForm(false);
            void load();
          }}
        />
      ) : null}

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full min-w-[820px] text-sm">
          <thead className="border-b border-[var(--border)] text-left">
            <tr>
              <th className="p-3 font-medium">Propiedad</th>
              <th className="p-3 font-medium">Contacto</th>
              <th className="p-3 font-medium">Origen</th>
              <th className="p-3 font-medium">Último contacto</th>
              <th className="p-3 font-medium">Estado</th>
              <th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {prospects.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-6 text-center text-[var(--muted)]">
                  Sin prospectos todavía.
                </td>
              </tr>
            ) : (
              prospects.map((prospect) => (
                <tr key={prospect.id} className="border-b border-[var(--border)] last:border-0">
                  <td className="p-3">
                    <p className="font-medium">{prospect.title}</p>
                    <p className="text-xs text-[var(--muted)]">
                      {prospect.city ?? '—'}
                      {prospect.estimatedCapacity ? ` · ~${prospect.estimatedCapacity} pers.` : ''}
                    </p>
                  </td>
                  <td className="p-3">
                    {prospect.contactName ?? '—'}
                    {prospect.contactPhone ? (
                      <a
                        href={`https://wa.me/${prospect.contactPhone.replace(/\D/g, '')}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block text-xs text-[var(--brand)] hover:underline"
                      >
                        {prospect.contactPhone}
                      </a>
                    ) : null}
                  </td>
                  <td className="p-3">
                    <a
                      href={prospect.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="text-[var(--brand)] hover:underline"
                    >
                      {prospect.sourceSite ?? 'Ver anuncio'} ↗
                    </a>
                  </td>
                  <td className="p-3 text-[var(--muted)]">
                    {prospect.lastContactedAt
                      ? relativeTime(prospect.lastContactedAt)
                      : `creado ${relativeTime(prospect.createdAt)}`}
                  </td>
                  <td className="p-3">
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs ${STATUS_STYLE[prospect.status]}`}
                    >
                      {STATUS_LABEL[prospect.status]}
                    </span>
                  </td>
                  <td className="p-3 text-right">
                    {prospect.convertedProvider ? (
                      <span className="text-xs text-[var(--muted)]">
                        → {prospect.convertedProvider.name}
                      </span>
                    ) : (
                      <div className="flex justify-end gap-2">
                        <select
                          value={prospect.status}
                          onChange={(e) =>
                            void setStatus(prospect, e.target.value as Prospect['status'])
                          }
                          className="rounded-lg border border-[var(--border)] px-2 py-1 text-xs"
                        >
                          {Object.entries(STATUS_LABEL).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() => void convert(prospect)}
                          className="rounded-lg border border-[var(--border)] px-2 py-1 text-xs hover:bg-black/5"
                          title="Crear proveedor a partir de este prospecto"
                        >
                          Convertir
                        </button>
                      </div>
                    )}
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

function ProspectForm({ token, onCreated }: { token: string; onCreated: () => void }) {
  const [form, setForm] = useState({
    sourceUrl: '',
    title: '',
    city: '',
    estimatedCapacity: '',
    contactName: '',
    contactPhone: '',
    notes: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await adminApi.createProspect(token, {
        sourceUrl: form.sourceUrl,
        title: form.title,
        city: form.city || undefined,
        estimatedCapacity: form.estimatedCapacity ? Number(form.estimatedCapacity) : undefined,
        contactName: form.contactName || undefined,
        contactPhone: form.contactPhone || undefined,
        notes: form.notes || undefined,
      });
      onCreated();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos guardar el prospecto');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="grid gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-2"
    >
      <label className="text-sm sm:col-span-2">
        <span className="mb-1 block font-medium">Enlace del anuncio</span>
        <input
          type="url"
          required
          value={form.sourceUrl}
          onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })}
          placeholder="https://www.airbnb.com/rooms/…"
          className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
        />
      </label>

      <Input
        label="Nombre de la propiedad"
        value={form.title}
        onChange={(v) => setForm({ ...form, title: v })}
        required
      />
      <Input label="Ciudad" value={form.city} onChange={(v) => setForm({ ...form, city: v })} />
      <Input
        label="Capacidad estimada"
        type="number"
        value={form.estimatedCapacity}
        onChange={(v) => setForm({ ...form, estimatedCapacity: v })}
      />
      <Input
        label="Nombre del propietario"
        value={form.contactName}
        onChange={(v) => setForm({ ...form, contactName: v })}
      />
      <Input
        label="WhatsApp"
        value={form.contactPhone}
        onChange={(v) => setForm({ ...form, contactPhone: v })}
        placeholder="18095551234"
      />

      <label className="text-sm sm:col-span-2">
        <span className="mb-1 block font-medium">Notas</span>
        <textarea
          value={form.notes}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
          rows={2}
          className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
        />
      </label>

      {error ? <p className="text-sm text-red-600 sm:col-span-2">{error}</p> : null}

      <button
        type="submit"
        disabled={busy}
        className="rounded-lg bg-[var(--brand)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--brand-strong)] disabled:opacity-50 sm:col-span-2"
      >
        {busy ? 'Guardando…' : 'Guardar prospecto'}
      </button>
    </form>
  );
}

function Input({
  label,
  value,
  onChange,
  type = 'text',
  required,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
  placeholder?: string;
}) {
  return (
    <label className="text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <input
        type={type}
        required={required}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
      />
    </label>
  );
}
