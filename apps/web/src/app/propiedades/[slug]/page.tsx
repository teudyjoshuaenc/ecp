import type { Metadata } from 'next';
import Image from 'next/image';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { publicApi } from '@/lib/api';
import { PropertyCalendar } from '@/components/property-calendar';
import { SiteFooter, SiteHeader } from '@/components/site-chrome';
import { money, PROPERTY_TYPE_LABEL } from '@/lib/format';
import { propertyInquiryLink } from '@/lib/whatsapp';

export const revalidate = 300;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const property = await publicApi.property(slug).catch(() => null);
  if (!property) return { title: 'Propiedad no encontrada' };

  return {
    title: property.name,
    description: property.description ?? undefined,
    openGraph: {
      title: property.name,
      description: property.description ?? undefined,
      images: property.photos[0] ? [property.photos[0].url] : undefined,
    },
  };
}

export default async function PropertyPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const property = await publicApi.property(slug).catch(() => null);
  if (!property) notFound();

  const [cover, ...rest] = property.photos;

  return (
    <>
      <SiteHeader />

      <main className="mx-auto max-w-6xl px-4 py-8">
        <nav className="text-sm text-[var(--muted)]">
          {PROPERTY_TYPE_LABEL[property.type]} {property.city ? `· ${property.city}` : ''}
        </nav>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">{property.name}</h1>

        <div className="mt-6 grid gap-3 sm:grid-cols-4 sm:grid-rows-2">
          {cover ? (
            <div className="relative aspect-[4/3] overflow-hidden rounded-2xl sm:col-span-2 sm:row-span-2 sm:aspect-auto">
              <Image
                src={cover.url}
                alt={cover.alt ?? property.name}
                fill
                priority
                sizes="(max-width: 640px) 100vw, 50vw"
                className="object-cover"
              />
            </div>
          ) : null}

          {rest.slice(0, 4).map((photo) => (
            <div key={photo.id} className="relative aspect-[4/3] overflow-hidden rounded-xl">
              <Image
                src={photo.url}
                alt={photo.alt ?? property.name}
                fill
                sizes="25vw"
                className="object-cover"
              />
            </div>
          ))}
        </div>

        <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_360px]">
          <div>
            <p className="text-lg leading-relaxed">{property.description}</p>

            <dl className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="Capacidad" value={`${property.capacity} personas`} />
              {property.bedrooms ? <Stat label="Habitaciones" value={property.bedrooms} /> : null}
              {property.bathrooms ? <Stat label="Baños" value={property.bathrooms} /> : null}
              {property.dayPassPrice ? (
                <Stat label="Pase de día" value={money(property.dayPassPrice, property.currency)} />
              ) : null}
            </dl>

            {property.amenities.length ? (
              <section className="mt-8">
                <h2 className="font-semibold">Incluye</h2>
                <ul className="mt-3 flex flex-wrap gap-2">
                  {property.amenities.map((a) => (
                    <li
                      key={a}
                      className="rounded-full border border-[var(--border)] px-3 py-1 text-sm"
                    >
                      {a}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section id="fechas" className="mt-8 scroll-mt-24">
              <Suspense
                fallback={
                  <div className="h-64 animate-pulse rounded-2xl border border-[var(--border)] bg-black/5" />
                }
              >
                <PropertyCalendar property={property} />
              </Suspense>
            </section>
          </div>

          <aside className="lg:sticky lg:top-24 lg:self-start">
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-sm">
              <p className="text-2xl font-semibold text-[var(--brand)]">
                {money(property.basePrice, property.currency)}
                <span className="text-sm font-normal text-[var(--muted)]"> /noche</span>
              </p>
              {property.cleaningFee ? (
                <p className="mt-1 text-sm text-[var(--muted)]">
                  + {money(property.cleaningFee, property.currency)} de limpieza
                </p>
              ) : null}

              <a
                href="#fechas"
                className="mt-5 block rounded-xl bg-[var(--brand)] px-4 py-3 text-center font-medium text-white transition hover:bg-[var(--brand-strong)]"
              >
                Ver fechas disponibles
              </a>

              <a
                href={propertyInquiryLink(property)}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 block rounded-xl border border-[var(--border)] px-4 py-2.5 text-center text-sm font-medium transition hover:bg-black/5"
              >
                Preguntar por WhatsApp
              </a>

              <p className="mt-3 text-center text-xs text-[var(--muted)]">
                Un asesor confirma disponibilidad y coordina el pago. No se cobra en línea.
              </p>
            </div>
          </aside>
        </div>
      </main>

      <SiteFooter />
    </>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
      <dt className="text-xs text-[var(--muted)]">{label}</dt>
      <dd className="mt-1 font-medium">{value}</dd>
    </div>
  );
}
