const TZ = "America/Sao_Paulo";
const MS_PER_DAY = 86_400_000;

/** Window of "recente": published within the last 30 days. */
export const RECENT_DAYS = 30;

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Calendar day (yyyy-mm-dd) in America/Sao_Paulo.
 * Date-only strings are taken as already being a Brasilia calendar day.
 */
export function dayKey(input: string | Date): string {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input)) return input;
  const d = typeof input === "string" ? new Date(input) : input;
  if (Number.isNaN(d.getTime())) throw new RangeError(`invalid date: ${String(input)}`);
  return dayFormatter.format(d);
}

function dayNumber(key: string): number {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

/** Whole calendar days from `from` to `to` (Brasilia days). */
export function daysBetween(from: string | Date, to: string | Date): number {
  return dayNumber(dayKey(to)) - dayNumber(dayKey(from));
}

/**
 * "Recente" rule:
 * - publicadoEm is 0..30 calendar days before today (Brasilia days). Day 30 is in, day 31 is out.
 * - a publication date after today (future) is not recent.
 * - when inscricoesAte is known, inscricoes must not be closed: the last day itself is still open,
 *   the day after is closed.
 * An unparseable date makes the item not recent (never throws).
 */
export function isRecent(publicadoEm: string, inscricoesAte: string | undefined, now: Date): boolean {
  try {
    const age = daysBetween(publicadoEm, now);
    if (age < 0 || age > RECENT_DAYS) return false;
    if (inscricoesAte !== undefined && daysBetween(now, inscricoesAte) < 0) return false;
    return true;
  } catch {
    return false;
  }
}
