import type { Metadata } from 'next';
import { publicApi } from '@/lib/api';
import { PropertyCard } from '@/components/property-card';
import { SiteFooter, SiteHeader } from '@/components/site-chrome';

export const revalidate = 300;

export const metadata: Metadata = {
  title: 'Propiedades',
  description: 'Villas, fincas y casas con piscina disponibles para renta y eventos.',
};

export default async function PropertiesPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; minCapacity?: string }>;
}) {
  const params = await searchParams;
  const properties = await publicApi
    .properties({ pageSize: 24, type: params.type, minCapacity: params.minCapacity })
    .catch(() => null);

  return (
    <>
      <SiteHeader />

      <main className="mx-auto max-w-6xl px-4 py-10">
        <h1 className="text-3xl font-semibold tracking-tight">Propiedades</h1>
        <p className="mt-2 text-[var(--muted)]">
          {properties?.meta.total ?? 0} espacio(s) disponibles.
        </p>

        {properties?.data.length ? (
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {properties.data.map((p) => (
              <PropertyCard key={p.id} property={p} />
            ))}
          </div>
        ) : (
          <p className="mt-8 text-[var(--muted)]">No hay propiedades publicadas todavía.</p>
        )}
      </main>

      <SiteFooter />
    </>
  );
}
