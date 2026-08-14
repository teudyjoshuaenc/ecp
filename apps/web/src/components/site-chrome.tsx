import Link from 'next/link';
import { whatsappLink } from '@/lib/whatsapp';

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--surface)]/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-[var(--brand)] text-sm text-white">
            EP
          </span>
          <span className="hidden sm:inline">Espacios Con Piscina</span>
        </Link>

        <nav className="flex items-center gap-1 text-sm">
          <Link className="rounded-md px-3 py-2 hover:bg-black/5" href="/propiedades">
            Propiedades
          </Link>
          <Link className="rounded-md px-3 py-2 hover:bg-black/5" href="/eventos">
            Eventos
          </Link>
          <Link className="rounded-md px-3 py-2 hover:bg-black/5" href="/buffet">
            Buffet
          </Link>
          <a
            href={whatsappLink('Hola, quiero información.')}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-2 rounded-lg bg-[var(--brand)] px-4 py-2 font-medium text-white transition hover:bg-[var(--brand-strong)]"
          >
            WhatsApp
          </a>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-20 border-t border-[var(--border)] bg-[var(--surface)]">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:grid-cols-3">
        <div>
          <p className="font-semibold">Espacios Con Piscina</p>
          <p className="mt-2 text-sm text-[var(--muted)]">
            Villas, fincas y espacios para eventos en República Dominicana.
          </p>
        </div>
        <div className="text-sm">
          <p className="font-medium">Servicios</p>
          <ul className="mt-2 space-y-1 text-[var(--muted)]">
            <li>
              <Link href="/propiedades" className="hover:text-[var(--brand)]">
                Renta de villas
              </Link>
            </li>
            <li>
              <Link href="/eventos" className="hover:text-[var(--brand)]">
                Eventos todo incluido
              </Link>
            </li>
            <li>
              <Link href="/buffet" className="hover:text-[var(--brand)]">
                Cotización de buffet
              </Link>
            </li>
            <li>
              <Link href="/proveedores" className="hover:text-[var(--brand)]">
                Publica tu propiedad
              </Link>
            </li>
          </ul>
        </div>
        <div className="text-sm">
          <p className="font-medium">Reserva</p>
          <p className="mt-2 text-[var(--muted)]">
            Toda reserva se confirma por WhatsApp con un asesor. No procesamos pagos en línea.
          </p>
        </div>
      </div>
      <div className="border-t border-[var(--border)] px-4 py-4 text-center text-xs text-[var(--muted)]">
        © {new Date().getFullYear()} Espacios Con Piscina
      </div>
    </footer>
  );
}
