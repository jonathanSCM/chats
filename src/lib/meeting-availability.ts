/**
 * Disponibilidad de cada persona para reuniones conjuntas: franjas semanales (en SU zona horaria) y fechas bloqueadas.
 * Funciones puras: validan lo que se guarda y las usa el motor de horarios.
 */

/** day: 0 = domingo … 6 = sábado. start/end: "HH:MM" en la zona horaria de la persona. */
export interface WeeklyRange {
  day: number;
  start: string;
  end: string;
}

export const MEETING_TIMEZONES = [
  { value: "America/Lima", label: "Lima (GMT-5)" },
  { value: "America/La_Paz", label: "La Paz (GMT-4)" },
  { value: "America/Bogota", label: "Bogotá (GMT-5)" },
  { value: "America/Mexico_City", label: "Ciudad de México (GMT-6)" },
  { value: "America/Argentina/Buenos_Aires", label: "Buenos Aires (GMT-3)" },
  { value: "America/Santiago", label: "Santiago (GMT-3/-4)" },
] as const;

const MAX_RANGES = 40;
const MAX_BLOCKED = 200;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const minutesOfDay = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone.length > 0;
  } catch {
    return false;
  }
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Franjas válidas, sin cruces dentro de un mismo día (pegadas sí: 9–12 y 12–13), ordenadas por día y hora. */
export function parseWeeklyRanges(input: unknown): Parsed<WeeklyRange[]> {
  if (!Array.isArray(input)) return { ok: false, error: "Las franjas no tienen un formato válido." };
  if (input.length > MAX_RANGES) return { ok: false, error: "Hay demasiadas franjas." };
  const ranges: WeeklyRange[] = [];
  for (const raw of input) {
    const r = raw as Partial<WeeklyRange> | null;
    if (!r || !Number.isInteger(r.day) || r.day! < 0 || r.day! > 6 || !TIME_RE.test(r.start ?? "") || !TIME_RE.test(r.end ?? "")) {
      return { ok: false, error: "Completa la hora de inicio y de fin de cada franja." };
    }
    if (minutesOfDay(r.end!) <= minutesOfDay(r.start!)) return { ok: false, error: "En cada franja, el fin debe ser posterior al inicio." };
    ranges.push({ day: r.day!, start: r.start!, end: r.end! });
  }
  ranges.sort((a, b) => a.day - b.day || minutesOfDay(a.start) - minutesOfDay(b.start));
  for (let i = 1; i < ranges.length; i++) {
    const prev = ranges[i - 1];
    const next = ranges[i];
    if (prev.day === next.day && minutesOfDay(next.start) < minutesOfDay(prev.end)) {
      return { ok: false, error: "Dos franjas del mismo día se cruzan." };
    }
  }
  return { ok: true, value: ranges };
}

/** Fechas "AAAA-MM-DD" reales, sin repetidas y ordenadas. Las anteriores a `todayKey` se descartan. */
export function parseBlockedDates(input: unknown, todayKey: string): Parsed<string[]> {
  if (!Array.isArray(input)) return { ok: false, error: "Las fechas bloqueadas no tienen un formato válido." };
  const out = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { ok: false, error: "Hay una fecha bloqueada no válida." };
    const date = new Date(`${raw}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) return { ok: false, error: "Hay una fecha bloqueada no válida." };
    if (raw >= todayKey) out.add(raw);
  }
  if (out.size > MAX_BLOCKED) return { ok: false, error: "Hay demasiadas fechas bloqueadas." };
  return { ok: true, value: [...out].sort() };
}

/** La fecha de hoy ("AAAA-MM-DD") en una zona horaria. */
export function dateKeyIn(timeZone: string, at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
