'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { WeekGrid } from '@/components/admin/week-grid';
import { LeadsInbox } from '@/components/admin/leads-inbox';
import { ProvidersPanel } from '@/components/admin/providers-panel';
import { PropertyCalendarList } from '@/components/admin/property-calendar-list';
import { ProspectsPanel } from '@/components/admin/prospects-panel';
import { WhatsappSim } from '@/components/admin/whatsapp-sim';

const TABS = [
  { id: 'reservas', label: 'Reservas' },
  { id: 'calendarios', label: 'Calendarios' },
  { id: 'leads', label: 'Leads' },
  { id: 'proveedores', label: 'Proveedores' },
  { id: 'prospectos', label: 'Prospectos' },
  // Development affordance: the API refuses these endpoints in production, so
  // the tab would only ever show errors there.
  ...(process.env.NODE_ENV === 'production'
    ? []
    : ([{ id: 'simulador', label: 'Simulador' }] as const)),
] as const;

type TabId = (typeof TABS)[number]['id'];

/**
 * One dashboard with tabs over the same Lead/Booking data, sliced per team —
 * not four separate tools.
 */
export default function AdminDashboard() {
  const { token, user, ready, logout } = useAuth();
  const router = useRouter();
  const [tab, setTab] = useState<TabId>('reservas');

  useEffect(() => {
    if (ready && !token) router.replace('/admin/login');
  }, [ready, token, router]);

  if (!ready || !token) {
    return <main className="grid min-h-screen place-items-center text-[var(--muted)]">Cargando…</main>;
  }

  // Providers get their own calendar, but none of the pipeline screens.
  const tabs =
    user?.role === 'PROVIDER'
      ? TABS.filter(
          (t) => t.id !== 'proveedores' && t.id !== 'prospectos' && t.id !== 'simulador',
        )
      : TABS;

  return (
    <div className="min-h-screen">
      <header className="border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3">
          <div>
            <p className="font-semibold">Panel de operaciones</p>
            <p className="text-xs text-[var(--muted)]">
              {user?.name} · {user?.role}
            </p>
          </div>
          <button
            onClick={logout}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5"
          >
            Salir
          </button>
        </div>

        <nav className="mx-auto flex max-w-7xl gap-1 px-4">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition ${
                tab === t.id
                  ? 'border-[var(--brand)] text-[var(--brand)]'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--foreground)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6">
        {tab === 'reservas' ? <WeekGrid token={token} /> : null}
        {tab === 'leads' ? <LeadsInbox token={token} /> : null}
        {tab === 'calendarios' ? <PropertyCalendarList token={token} /> : null}
        {tab === 'proveedores' ? <ProvidersPanel token={token} /> : null}
        {tab === 'prospectos' ? <ProspectsPanel token={token} /> : null}
        {tab === 'simulador' ? <WhatsappSim token={token} /> : null}
      </main>
    </div>
  );
}
