import { publicApi, type CalendarDay } from '@/lib/api';
import { todayISO } from '@/lib/format';

const DAY_LABELS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

const STATUS_STYLE: Record<CalendarDay['status'], string> = {
  AVAILABLE: 'bg-emerald-50 text-emerald-800',
  BLOCKED: 'bg-neutral-100 text-neutral-400 line-through',
  BOOKED: 'bg-rose-50 text-rose-700 line-through',
};

/**
 * Read-only calendar for the public page. It renders exactly what the
 * availability endpoint reports, so a date shown free here is a date the bot
 * will also quote.
 */
export async function PropertyCalendar({ propertyId }: { propertyId: string }) {
  const from = todayISO();
  const to = todayISO(60);

  const days = await publicApi.calendar(propertyId, from, to).catch(() => null);
  if (!days?.length) return null;

  // Pad the first week so day columns line up with Monday-first labels.
  const firstDate = new Date(`${days[0].date}T00:00:00`);
  const leadingBlanks = (firstDate.getDay() + 6) % 7;

  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <h3 className="font-semibold">Disponibilidad — próximos 60 días</h3>

      <div className="mt-4 grid grid-cols-7 gap-1 text-center text-xs">
        {DAY_LABELS.map((label, i) => (
          <span key={i} className="py-1 font-medium text-[var(--muted)]">
            {label}
          </span>
        ))}

        {Array.from({ length: leadingBlanks }, (_, i) => (
          <span key={`blank-${i}`} />
        ))}

        {days.map((day) => (
          <span
            key={day.date}
            title={`${day.date}${day.note ? ` — ${day.note}` : ''}`}
            className={`rounded-md py-1.5 ${STATUS_STYLE[day.status]}`}
          >
            {Number(day.date.slice(8, 10))}
          </span>
        ))}
      </div>

      <div className="mt-4 flex gap-4 text-xs text-[var(--muted)]">
        <Legend className="bg-emerald-50" label="Disponible" />
        <Legend className="bg-rose-50" label="Reservado" />
        <Legend className="bg-neutral-100" label="No disponible" />
      </div>
    </div>
  );
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-3 w-3 rounded ${className}`} />
      {label}
    </span>
  );
}
