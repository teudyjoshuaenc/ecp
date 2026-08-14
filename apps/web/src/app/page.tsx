import Link from 'next/link';
import { publicApi } from '@/lib/api';
import { AvailabilitySearch } from '@/components/availability-search';
import { PropertyCard } from '@/components/property-card';
import { SiteFooter, SiteHeader } from '@/components/site-chrome';
import { buffetInquiryLink, eventInquiryLink, providerSignupLink } from '@/lib/whatsapp';

// Listing data changes rarely; serve it from the edge instead of hitting
// Postgres on every visitor.
export const revalidate = 300;

export default async function HomePage() {
  const properties = await publicApi.properties({ pageSize: 6 }).catch(() => null);

  return (
    <>
      <SiteHeader />

      <main>
        <section className="border-b border-[var(--border)] bg-gradient-to-b from-[var(--brand)]/10 to-transparent">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:py-20">
            <h1 className="max-w-2xl text-4xl font-semibold tracking-tight sm:text-5xl">
              Villas y fincas con piscina, listas para tu próxima celebración.
            </h1>
            <p className="mt-4 max-w-xl text-lg text-[var(--muted)]">
              Consulta disponibilidad real y reserva directamente con un asesor por WhatsApp.
            </p>

            <div className="mt-8">
              <AvailabilitySearch />
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 py-14">
          <div className="flex items-end justify-between">
            <h2 className="text-2xl font-semibold tracking-tight">Nuestros espacios</h2>
            <Link href="/propiedades" className="text-sm font-medium text-[var(--brand)] hover:underline">
              Ver todos →
            </Link>
          </div>

          {properties?.data.length ? (
            <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {properties.data.map((p) => (
                <PropertyCard key={p.id} property={p} />
              ))}
            </div>
          ) : (
            <p className="mt-6 text-[var(--muted)]">
              El catálogo se está actualizando. Escríbenos por WhatsApp y te enviamos las opciones
              disponibles.
            </p>
          )}
        </section>

        <section className="mx-auto max-w-6xl px-4 pb-14">
          <div className="grid gap-4 sm:grid-cols-3">
            <ServiceCard
              title="Eventos todo incluido"
              body="Local, decoración, DJ, buffet y personal — en un solo paquete."
              href="/eventos"
              cta="Ver paquetes"
              whatsapp={eventInquiryLink()}
            />
            <ServiceCard
              title="Cotiza tu buffet"
              body="Menús criollos o premium, con precio por persona."
              href="/buffet"
              cta="Ver planes"
              whatsapp={buffetInquiryLink()}
            />
            <ServiceCard
              title="¿Tienes una villa?"
              body="Publícala con nosotros y recibe reservas por WhatsApp."
              href="/proveedores"
              cta="Cómo funciona"
              whatsapp={providerSignupLink()}
            />
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}

function ServiceCard({
  title,
  body,
  href,
  cta,
  whatsapp,
}: {
  title: string;
  body: string;
  href: string;
  cta: string;
  whatsapp: string;
}) {
  return (
    <div className="flex flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h3 className="font-semibold">{title}</h3>
      <p className="mt-2 flex-1 text-sm text-[var(--muted)]">{body}</p>
      <div className="mt-4 flex items-center gap-3 text-sm">
        <Link href={href} className="font-medium text-[var(--brand)] hover:underline">
          {cta}
        </Link>
        <a
          href={whatsapp}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 font-medium hover:bg-black/5"
        >
          WhatsApp
        </a>
      </div>
    </div>
  );
}
