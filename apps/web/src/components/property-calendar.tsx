import { publicApi } from '@/lib/api';
import { todayISO } from '@/lib/format';
import { BookingPanel } from './booking-panel';

/**
 * Fetches the calendar on the server — so the page still renders and indexes
 * without JS — and hands it to the client panel that owns date selection.
 *
 * Whatever this shows is what the availability endpoint reports, which is the
 * same source the WhatsApp bot quotes from. The web and the bot never disagree.
 */
export async function PropertyCalendar({
  property,
}: {
  property: {
    id: string;
    name: string;
    capacity: number;
    currency: string;
    refCode: string | null;
  };
}) {
  const days = await publicApi.calendar(property.id, todayISO(), todayISO(60)).catch(() => null);
  if (!days?.length) return null;

  return <BookingPanel property={property} days={days} />;
}
