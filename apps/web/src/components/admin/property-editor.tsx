'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import { adminApi, type AdminProperty } from '@/lib/api';
import { money } from '@/lib/format';

/**
 * Edit a property: the fields staff actually change after an import — name,
 * price, capacity, description — plus publishing and photo cleanup.
 *
 * Imported properties land as DRAFT, so publishing here is the deliberate
 * "someone looked at this" step between pulling a listing and showing it.
 */

const TYPES = [
  { value: 'VILLA', label: 'Villa' },
  { value: 'FINCA', label: 'Finca' },
  { value: 'CASA', label: 'Casa' },
  { value: 'SALON_EVENTOS', label: 'Salón de eventos' },
] as const;

export function PropertyEditor({
  token,
  property,
  onSaved,
  onClose,
}: {
  token: string;
  property: AdminProperty;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState({
    name: property.name,
    description: property.description ?? '',
    city: property.city ?? '',
    type: property.type as string,
    status: property.status,
    capacity: String(property.capacity),
    bedrooms: property.bedrooms != null ? String(property.bedrooms) : '',
    bathrooms: property.bathrooms != null ? String(property.bathrooms) : '',
    basePrice: property.basePrice,
    dayPassPrice: property.dayPassPrice ?? '',
    cleaningFee: property.cleaningFee ?? '',
    amenities: property.amenities.join(', '),
  });
  const [photos, setPhotos] = useState(property.photos);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    setPhotos(property.photos);
  }, [property.photos]);

  function set<K extends keyof typeof form>(key: K, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function save() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await adminApi.updateProperty(token, property.id, {
        name: form.name,
        description: form.description || undefined,
        city: form.city || undefined,
        type: form.type,
        status: form.status,
        capacity: Number(form.capacity),
        bedrooms: form.bedrooms ? Number(form.bedrooms) : undefined,
        bathrooms: form.bathrooms ? Number(form.bathrooms) : undefined,
        basePrice: form.basePrice,
        dayPassPrice: form.dayPassPrice || undefined,
        cleaningFee: form.cleaningFee || undefined,
        amenities: form.amenities
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean),
      });
      setMessage('Guardado.');
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos guardar');
    } finally {
      setBusy(false);
    }
  }

  async function refreshPhotos() {
    setBusy(true);
    setError(null);
    try {
      const res = await adminApi.refreshAirbnbPhotos(token, property.id);
      setMessage(`${res.imported} foto(s) actualizadas, ${res.failed} fallaron.`);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos importar las fotos');
    } finally {
      setBusy(false);
    }
  }

  async function removePhoto(photoId: string) {
    // Optimistic: the grid updates now and reverts if the request fails.
    const previous = photos;
    setPhotos((prev) => prev.filter((p) => p.id !== photoId));
    try {
      await adminApi.deletePropertyPhoto(token, property.id, photoId);
      onSaved();
    } catch (e) {
      setPhotos(previous);
      setError(e instanceof Error ? e.message : 'No pudimos eliminar la foto');
    }
  }

  const isDraft = form.status === 'DRAFT';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={onClose}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
        >
          ← Volver
        </button>
        <p className="font-semibold">Editar {property.name}</p>

        {isDraft ? (
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs text-amber-900">
            Borrador — no visible en el sitio
          </span>
        ) : (
          <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs text-emerald-900">
            Publicada
          </span>
        )}

        <button
          onClick={() => void save()}
          disabled={busy}
          className="ml-auto rounded-lg bg-[var(--brand)] px-4 py-1.5 text-sm font-medium text-white hover:bg-[var(--brand-strong)] disabled:opacity-50"
        >
          {busy ? 'Guardando…' : 'Guardar cambios'}
        </button>
      </div>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {message ? <p className="text-sm text-emerald-700">{message}</p> : null}

      <div className="grid gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-2">
        <Field label="Nombre" value={form.name} onChange={(v) => set('name', v)} />
        <Field label="Ciudad" value={form.city} onChange={(v) => set('city', v)} />

        <Select
          label="Tipo"
          value={form.type}
          onChange={(v) => set('type', v)}
          options={TYPES.map((t) => ({ value: t.value, label: t.label }))}
        />
        <Select
          label="Estado"
          value={form.status}
          onChange={(v) => set('status', v)}
          options={[
            { value: 'DRAFT', label: 'Borrador (oculta)' },
            { value: 'ACTIVE', label: 'Publicada' },
            { value: 'INACTIVE', label: 'Inactiva' },
          ]}
        />

        <Field
          label="Capacidad"
          type="number"
          value={form.capacity}
          onChange={(v) => set('capacity', v)}
        />
        <Field
          label="Habitaciones"
          type="number"
          value={form.bedrooms}
          onChange={(v) => set('bedrooms', v)}
        />
        <Field
          label="Baños"
          type="number"
          value={form.bathrooms}
          onChange={(v) => set('bathrooms', v)}
        />
        <Field
          label={`Precio por noche (${property.currency})`}
          value={form.basePrice}
          onChange={(v) => set('basePrice', v)}
        />
        <Field
          label="Precio pase de día"
          value={form.dayPassPrice}
          onChange={(v) => set('dayPassPrice', v)}
        />
        <Field
          label="Cargo de limpieza"
          value={form.cleaningFee}
          onChange={(v) => set('cleaningFee', v)}
        />

        <label className="text-sm sm:col-span-2">
          <span className="mb-1 block font-medium">Amenidades (separadas por coma)</span>
          <input
            value={form.amenities}
            onChange={(e) => set('amenities', e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
          />
        </label>

        <label className="text-sm sm:col-span-2">
          <span className="mb-1 block font-medium">Descripción</span>
          <textarea
            value={form.description}
            onChange={(e) => set('description', e.target.value)}
            rows={5}
            className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
          />
        </label>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm font-medium">Fotos ({photos.length})</p>
          {property.airbnbListingId ? (
            <button
              onClick={() => void refreshPhotos()}
              disabled={busy}
              className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5 disabled:opacity-50"
            >
              Volver a importar del anuncio
            </button>
          ) : null}
        </div>

        {photos.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--muted)]">
            Sin fotos. El propietario puede enviarlas por WhatsApp, o se importan del anuncio.
          </p>
        ) : (
          <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {photos.map((photo) => (
              <li key={photo.id} className="group relative aspect-[4/3] overflow-hidden rounded-lg">
                <Image
                  src={photo.url}
                  alt={photo.alt ?? ''}
                  fill
                  sizes="120px"
                  className="object-cover"
                />
                <button
                  onClick={() => void removePhoto(photo.id)}
                  title="Eliminar foto"
                  className="absolute right-1 top-1 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-white opacity-0 transition group-hover:opacity-100"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="text-xs text-[var(--muted)]">
        Precio actual publicado: {money(property.basePrice, property.currency)} por noche.
      </p>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
}) {
  return (
    <label className="text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
      />
    </label>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
