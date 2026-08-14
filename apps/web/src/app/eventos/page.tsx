import type { Metadata } from 'next';
import { publicApi } from '@/lib/api';
import { SiteFooter, SiteHeader } from '@/components/site-chrome';
import { money } from '@/lib/format';
import { eventInquiryLink } from '@/lib/whatsapp';

export const revalidate = 600;

export const metadata: Metadata = {
  title: 'Eventos todo incluido',
  description: 'Paquetes de eventos con local, decoración, DJ, buffet y personal de servicio.',
};

export default async function EventsPage() {
  const packages = await publicApi.eventPackages().catch(() => []);

  return (
    <>
      <SiteHeader />

      <main className="mx-auto max-w-6xl px-4 py-10">
        <h1 className="text-3xl font-semibold tracking-tight">Eventos todo incluido</h1>
        <p className="mt-2 max-w-2xl text-[var(--muted)]">
          Cumpleaños, bodas, aniversarios y eventos de empresa. Nos encargamos del local, la
          decoración, la música y la comida.
        </p>

        {packages.length ? (
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {packages.map((pkg) => (
              <article
                key={pkg.id}
                className="flex flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5"
              >
                <h2 className="text-lg font-semibold">{pkg.name}</h2>
                <p className="mt-2 text-sm text-[var(--muted)]">{pkg.description}</p>

                {pkg.includes.length ? (
                  <ul className="mt-4 space-y-1 text-sm">
                    {pkg.includes.map((item) => (
                      <li key={item} className="flex gap-2">
                        <span className="text-[var(--brand)]">✓</span>
                        {item}
                      </li>
                    ))}
                  </ul>
                ) : null}

                {pkg.tiers.length ? (
                  <table className="mt-5 w-full text-sm">
                    <tbody>
                      {pkg.tiers.map((tier) => (
                        <tr key={tier.id} className="border-t border-[var(--border)]">
                          <td className="py-2 text-[var(--muted)]">{tier.name}</td>
                          <td className="py-2 text-right font-medium">
                            {money(tier.price, tier.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}

                <a
                  href={eventInquiryLink(pkg.name)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-5 rounded-xl bg-[var(--brand)] px-4 py-2.5 text-center font-medium text-white hover:bg-[var(--brand-strong)]"
                >
                  Cotizar por WhatsApp
                </a>
              </article>
            ))}
          </div>
        ) : (
          <p className="mt-8 text-[var(--muted)]">
            Estamos actualizando los paquetes.{' '}
            <a className="text-[var(--brand)] underline" href={eventInquiryLink()}>
              Escríbenos
            </a>{' '}
            y armamos una propuesta a tu medida.
          </p>
        )}
      </main>

      <SiteFooter />
    </>
  );
}
