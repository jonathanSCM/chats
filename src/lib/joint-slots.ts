/**
 * Motor de horarios para reuniones conjuntas (función pura):
 *   horarios = (franjas de A ∩ franjas de B ∩ …) − (ocupado de A ∪ ocupado de B ∪ …)
 * aplicando duración, tiempo libre entre reuniones, anticipación mínima y horizonte. Todo se calcula en instantes UTC; cada
 * franja se interpreta en la zona horaria de su dueño.
 */
import { getZonedParts, zonedTimeToUtc } from "@/lib/timezone";
import { minutesOfDay, type WeeklyRange } from "@/lib/meeting-availability";

export interface Interval {
  start: number; // epoch ms, incluido
  end: number; // epoch ms, excluido
}

export interface PersonAvailability {
  timezone: string;
  weekly: WeeklyRange[];
  blockedDates: string[];
  /** Ocupado según su calendario. */
  busy: Interval[];
}

export interface SlotRules {
  durationMinutes: number;
  bufferMinutes: number;
  leadHours: number;
  horizonDays: number;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Ordena y une los intervalos que se tocan o se pisan (9–12 y 12–13 son una sola ventana 9–13). */
export function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const next of sorted) {
    const last = out.at(-1);
    if (last && next.start <= last.end) last.end = Math.max(last.end, next.end);
    else out.push({ ...next });
  }
  return out;
}

export function intersectIntervals(a: Interval[], b: Interval[]): Interval[] {
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i].start, b[j].start);
    const end = Math.min(a[i].end, b[j].end);
    if (end > start) out.push({ start, end });
    if (a[i].end < b[j].end) i++;
    else j++;
  }
  return out;
}

/** Las franjas de una persona convertidas a instantes reales entre `from` y `to`, sin sus fechas bloqueadas. */
export function availabilityWindows(person: Pick<PersonAvailability, "timezone" | "weekly" | "blockedDates">, from: Date, to: Date): Interval[] {
  const { timezone, weekly } = person;
  const blocked = new Set(person.blockedDates);
  const first = getZonedParts(from, timezone);
  // Se recorre por fechas de calendario (ancla al mediodía UTC: sumar un día nunca salta ni repite fecha).
  let cursor = Date.UTC(first.year, first.month - 1, first.day, 12) - DAY;
  const out: Interval[] = [];
  for (; cursor <= to.getTime() + 2 * DAY; cursor += DAY) {
    const date = new Date(cursor);
    if (blocked.has(date.toISOString().slice(0, 10))) continue;
    for (const range of weekly) {
      if (range.day !== date.getUTCDay()) continue;
      const at = (time: string) => {
        const m = minutesOfDay(time);
        return zonedTimeToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), Math.floor(m / 60), m % 60, timezone).getTime();
      };
      out.push({ start: at(range.start), end: at(range.end) });
    }
  }
  return mergeIntervals(out);
}

/** Si una reunión en `start` choca con algo ocupado, contando el tiempo libre antes y después. */
export function isBusyAt(start: number, durationMinutes: number, bufferMinutes: number, busy: Interval[]): boolean {
  const end = start + durationMinutes * MINUTE;
  const buffer = bufferMinutes * MINUTE;
  return busy.some((b) => start < b.end + buffer && end > b.start - buffer);
}

/**
 * Horarios de inicio ofrecibles, en orden. Dentro de cada ventana común se avanza de a `duración + tiempo libre` desde su
 * comienzo, así los horarios son estables (no cambian según la hora en que se consulte).
 */
export function jointSlots(people: PersonAvailability[], rules: SlotRules, now: Date): Date[] {
  if (people.length === 0 || rules.durationMinutes <= 0) return [];
  const earliest = now.getTime() + rules.leadHours * 60 * MINUTE;
  const latest = now.getTime() + rules.horizonDays * DAY;
  const common = people
    .map((p) => availabilityWindows(p, now, new Date(latest)))
    .reduce((acc, windows) => intersectIntervals(acc, windows));
  const busy = mergeIntervals(people.flatMap((p) => p.busy));

  const duration = rules.durationMinutes * MINUTE;
  const step = (rules.durationMinutes + Math.max(0, rules.bufferMinutes)) * MINUTE;
  const out: Date[] = [];
  for (const window of common) {
    for (let start = window.start; start + duration <= window.end && start <= latest; start += step) {
      if (start < earliest) continue;
      if (!isBusyAt(start, rules.durationMinutes, rules.bufferMinutes, busy)) out.push(new Date(start));
    }
  }
  return out;
}
