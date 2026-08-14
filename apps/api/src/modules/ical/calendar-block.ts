/**
 * The one shape every calendar source reduces to: a single occupied night.
 *
 * Sources differ in what they can tell us (iCal carries a real event UID and a
 * summary; the Airbnb page only knows a day is unavailable), so anything richer
 * is flattened here rather than leaking source-specific handling into the
 * reconciliation code.
 */
export interface CalendarBlock {
  /** UTC-midnight calendar day. Blocking a day blocks that night. */
  date: Date;
  /** Stable per-source identifier, used to tell imported days from manual ones. */
  uid: string;
  note: string;
}
