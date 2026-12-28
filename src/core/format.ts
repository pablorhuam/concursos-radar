const TZ = "America/Sao_Paulo";
const MS_PER_HOUR = 3_600_000;

/** Data older than this (since lastSuccessAt) shows the stale warning. */
export const STALE_AFTER_HOURS = 12;

const formatter = new Intl.DateTimeFormat("pt-BR", {
  timeZone: TZ,
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "Atualizado em dd/mm hh:mm (horário de Brasília)". The label text is the owner's literal wording. */
export function formatAtualizadoEm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new RangeError(`invalid date: ${iso}`);
  const parts = Object.fromEntries(formatter.formatToParts(d).map((p) => [p.type, p.value]));
  return `Atualizado em ${parts["day"]}/${parts["month"]} ${parts["hour"]}:${parts["minute"]} (horário de Brasília)`;
}

/**
 * True when lastSuccessAt is strictly older than 12h (exactly 12h is not stale).
 * A missing or unparseable lastSuccessAt counts as stale.
 */
export function isStale(lastSuccessAt: string | null | undefined, now: Date): boolean {
  if (!lastSuccessAt) return true;
  const t = new Date(lastSuccessAt).getTime();
  if (Number.isNaN(t)) return true;
  return now.getTime() - t > STALE_AFTER_HOURS * MS_PER_HOUR;
}
