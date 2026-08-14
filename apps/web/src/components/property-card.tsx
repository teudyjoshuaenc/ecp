import Image from 'next/image';
import Link from 'next/link';
import type { Property } from '@/lib/api';
import { money, PROPERTY_TYPE_LABEL } from '@/lib/format';

export function PropertyCard({ property }: { property: Property }) {
  const cover = property.photos[0];

  return (
    <Link
      href={`/propiedades/${property.slug}`}
      className="group overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] transition hover:shadow-lg"
    >
      <div className="relative aspect-[4/3] overflow-hidden bg-black/5">
        {cover ? (
          <Image
            src={cover.url}
            alt={cover.alt ?? property.name}
            fill
            sizes="(max-width: 768px) 100vw, 33vw"
            className="object-cover transition duration-500 group-hover:scale-105"
          />
        ) : null}
        <span className="absolute left-3 top-3 rounded-full bg-black/70 px-2.5 py-1 text-xs font-medium text-white">
          {PROPERTY_TYPE_LABEL[property.type] ?? property.type}
        </span>
      </div>

      <div className="p-4">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="font-semibold">{property.name}</h3>
          {property.city ? (
            <span className="text-xs text-[var(--muted)]">{property.city}</span>
          ) : null}
        </div>

        <p className="mt-1 line-clamp-2 text-sm text-[var(--muted)]">{property.description}</p>

        <div className="mt-3 flex items-center justify-between text-sm">
          <span className="text-[var(--muted)]">Hasta {property.capacity} personas</span>
          <span className="font-semibold text-[var(--brand)]">
            {money(property.basePrice, property.currency)}
            <span className="text-xs font-normal text-[var(--muted)]"> /noche</span>
          </span>
        </div>
      </div>
    </Link>
  );
}
