import type { Metadata } from 'next';
import { SiteFooter, SiteHeader } from '@/components/site-chrome';
import { providerSignupLink } from '@/lib/whatsapp';

export const metadata: Metadata = {
  title: 'Publica tu propiedad',
  description: 'Promociona tu villa o finca con Espacios Con Piscina y recibe reservas.',
};

const STEPS = [
  {
    title: 'Escríbenos por WhatsApp',
    body: 'Nuestro asistente te pide nombre, ubicación, capacidad y fotos de la propiedad.',
  },
  {
    title: 'Revisamos tu solicitud',
    body: 'Un miembro del equipo valida la información y coordina contigo la comisión.',
  },
  {
    title: 'Publicamos y promocionamos',
    body: 'Tu propiedad entra al catálogo, al buscador de disponibilidad y a nuestras redes.',
  },
  {
    title: 'Recibes las reservas',
    body: 'Cada lead de tu propiedad te llega directo por WhatsApp, con las fechas ya confirmadas.',
  },
];

export default function ProvidersPage() {
  return (
    <>
      <SiteHeader />

      <main className="mx-auto max-w-4xl px-4 py-12">
        <h1 className="text-3xl font-semibold tracking-tight">
          ¿Tienes una villa o finca? Publícala con nosotros.
        </h1>
        <p className="mt-3 text-lg text-[var(--muted)]">
          Nos encargamos de la promoción, la atención al cliente y la coordinación de la reserva.
        </p>

        <ol className="mt-10 grid gap-4 sm:grid-cols-2">
          {STEPS.map((step, i) => (
            <li
              key={step.title}
              className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5"
            >
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-[var(--brand)]/10 font-semibold text-[var(--brand)]">
                {i + 1}
              </span>
              <h2 className="mt-3 font-semibold">{step.title}</h2>
              <p className="mt-1 text-sm text-[var(--muted)]">{step.body}</p>
            </li>
          ))}
        </ol>

        <a
          href={providerSignupLink()}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-10 inline-block rounded-xl bg-[var(--brand)] px-6 py-3 font-medium text-white hover:bg-[var(--brand-strong)]"
        >
          Empezar por WhatsApp
        </a>
      </main>

      <SiteFooter />
    </>
  );
}
