import type { Metadata } from 'next';
import { publicApi } from '@/lib/api';
import { SiteFooter, SiteHeader } from '@/components/site-chrome';
import { money } from '@/lib/format';
import { buffetInquiryLink } from '@/lib/whatsapp';

export const revalidate = 600;

export const metadata: Metadata = {
  title: 'Buffet',
  description: 'Planes de buffet criollo y premium con precio por persona.',
};

export default async function BuffetPage() {
  const plans = await publicApi.buffetPlans().catch(() => []);

  return (
    <>
      <SiteHeader />

      <main className="mx-auto max-w-6xl px-4 py-10">
        <h1 className="text-3xl font-semibold tracking-tight">Cotiza tu buffet</h1>
        <p className="mt-2 max-w-2xl text-[var(--muted)]">
          Servicio de buffet para tu evento, con opción de llevarlo a la villa que reserves.
        </p>

        {plans.length ? (
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {plans.map((plan) => (
              <article
                key={plan.id}
                className="flex flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5"
              >
                <h2 className="text-lg font-semibold">{plan.name}</h2>
                <p className="mt-1 text-2xl font-semibold text-[var(--brand)]">
                  {money(plan.pricePerPerson, plan.currency)}
                  <span className="text-sm font-normal text-[var(--muted)]"> /persona</span>
                </p>
                <p className="mt-2 text-sm text-[var(--muted)]">{plan.description}</p>

                <ul className="mt-4 flex-1 space-y-1 text-sm">
                  {plan.menuItems.map((item) => (
                    <li key={item} className="flex gap-2">
                      <span className="text-[var(--brand)]">•</span>
                      {item}
                    </li>
                  ))}
                </ul>

                <p className="mt-4 text-xs text-[var(--muted)]">
                  Mínimo {plan.minGuests} personas
                </p>

                <a
                  href={buffetInquiryLink(plan.name)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 rounded-xl bg-[var(--brand)] px-4 py-2.5 text-center font-medium text-white hover:bg-[var(--brand-strong)]"
                >
                  Cotizar por WhatsApp
                </a>
              </article>
            ))}
          </div>
        ) : (
          <p className="mt-8 text-[var(--muted)]">
            Estamos actualizando los planes.{' '}
            <a className="text-[var(--brand)] underline" href={buffetInquiryLink()}>
              Escríbenos
            </a>{' '}
            y te cotizamos.
          </p>
        )}
      </main>

      <SiteFooter />
    </>
  );
}
