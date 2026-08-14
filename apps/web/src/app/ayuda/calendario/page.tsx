import type { Metadata } from 'next';
import { SiteFooter, SiteHeader } from '@/components/site-chrome';
import { whatsappLink } from '@/lib/whatsapp';

export const metadata: Metadata = {
  title: 'Cómo compartir tu calendario',
  description:
    'Guía de 1 minuto para enviarnos el enlace de tu calendario de Airbnb, VRBO o Booking.',
};

/**
 * The page staff send over WhatsApp to a non-technical owner. It has one job:
 * get them to copy one link. Everything else is deliberately left out.
 */

const AIRBNB_STEPS = [
  'Entra a airbnb.com desde una computadora e inicia sesión.',
  'Ve al menú "Anuncios" y abre la propiedad.',
  'Entra a la pestaña "Calendario".',
  'En el panel derecho, baja hasta "Disponibilidad" y busca "Sincronizar calendarios".',
  'Haz clic en "Exportar calendario".',
  'Copia el enlace que aparece (termina en .ics) y envíanoslo por WhatsApp.',
];

const VRBO_STEPS = [
  'Entra a tu cuenta de VRBO/Expedia Partner Central.',
  'Abre la propiedad y ve a "Calendario".',
  'Busca "Importar/Exportar calendario" o "Sincronización".',
  'Copia el enlace de exportación (.ics) y envíanoslo.',
];

const BOOKING_STEPS = [
  'Entra al Extranet de Booking.com.',
  'Ve a "Tarifas y disponibilidad" → "Sincronización de calendarios".',
  'Copia el enlace de exportación (.ics) y envíanoslo.',
];

export default function CalendarHelpPage() {
  return (
    <>
      <SiteHeader />

      <main className="mx-auto max-w-3xl px-4 py-12">
        <h1 className="text-3xl font-semibold tracking-tight">
          Cómo compartir tu calendario con nosotros
        </h1>
        <p className="mt-3 text-lg text-[var(--muted)]">
          Con un enlace, tu calendario se actualiza solo: cuando alguien reserva en Airbnb, esa
          fecha deja de aparecer disponible aquí. No tienes que avisarnos cada vez.
        </p>

        <div className="mt-6 rounded-xl border border-[var(--brand)]/30 bg-[var(--brand)]/5 p-4 text-sm">
          <p className="font-medium">Es solo de lectura.</p>
          <p className="mt-1 text-[var(--muted)]">
            El enlace únicamente nos deja ver qué días están ocupados. No da acceso a tu cuenta, ni
            a tus datos, ni nos permite cambiar nada en tu anuncio.
          </p>
        </div>

        <Steps title="Airbnb" steps={AIRBNB_STEPS} highlighted />
        <Steps title="VRBO / Expedia" steps={VRBO_STEPS} />
        <Steps title="Booking.com" steps={BOOKING_STEPS} />

        <section className="mt-10 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6">
          <h2 className="font-semibold">¿No lo encuentras?</h2>
          <p className="mt-2 text-sm text-[var(--muted)]">
            No hay problema. Escríbenos y lo hacemos juntos por WhatsApp en dos minutos — o
            simplemente mándanos una captura de pantalla de tu calendario y nosotros marcamos las
            fechas ocupadas por ti.
          </p>
          <a
            href={whatsappLink('Hola, necesito ayuda para compartir el calendario de mi propiedad.')}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 inline-block rounded-xl bg-[var(--brand)] px-5 py-2.5 font-medium text-white hover:bg-[var(--brand-strong)]"
          >
            Pedir ayuda por WhatsApp
          </a>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}

function Steps({
  title,
  steps,
  highlighted,
}: {
  title: string;
  steps: string[];
  highlighted?: boolean;
}) {
  return (
    <section
      className={`mt-8 rounded-2xl border p-6 ${
        highlighted ? 'border-[var(--brand)]/40 bg-[var(--surface)]' : 'border-[var(--border)] bg-[var(--surface)]'
      }`}
    >
      <h2 className="text-lg font-semibold">{title}</h2>
      <ol className="mt-4 space-y-3">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-3 text-sm">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[var(--brand)]/10 text-xs font-semibold text-[var(--brand)]">
              {i + 1}
            </span>
            <span className="pt-0.5">{step}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
