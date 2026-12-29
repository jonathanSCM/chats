/**
 * Qué opciones de agenda ve el lead en cada lista de WhatsApp: pocas por vez, con un renglón para pedir otras.
 */
export const OPTIONS_PER_LIST = 2;

/** Id del renglón "Ver otros días". Va con el prefijo "day:" para que llegue por el mismo camino que elegir un día. */
export const MORE_DAYS = "otros";

export interface OptionsPage<T> {
  shown: T[];
  /** Desde dónde sigue "ver más" (al terminar vuelve al principio); null si ya se ve todo. */
  next: number | null;
}

export function optionsPage<T>(items: T[], offset = 0): OptionsPage<T> {
  const from = offset > 0 && offset < items.length ? Math.floor(offset) : 0;
  const end = from + OPTIONS_PER_LIST;
  return {
    shown: items.slice(from, end),
    next: items.length <= OPTIONS_PER_LIST ? null : end < items.length ? end : 0,
  };
}

/** Lo que eligió el lead: un día ("AAAA-MM-DD"), más horarios de un día ("AAAA-MM-DD@N") u otros días ("otros@N"). */
export function parseDaySelection(selection: string): { dateKey: string | null; offset: number } {
  const [key, from] = selection.split("@");
  return { dateKey: key === MORE_DAYS ? null : key, offset: Number(from) || 0 };
}

/** Intercala mañana y tarde, para no ofrecer dos horarios pegados (09:00 y 09:30) si hay de las dos. */
export function alternateDayParts(slots: Date[], timeZone: string): Date[] {
  const hour = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" });
  const morning: Date[] = [];
  const afternoon: Date[] = [];
  for (const slot of slots) (Number(hour.format(slot)) < 12 ? morning : afternoon).push(slot);
  const mixed: Date[] = [];
  for (let i = 0; i < Math.max(morning.length, afternoon.length); i++) {
    if (i < morning.length) mixed.push(morning[i]);
    if (i < afternoon.length) mixed.push(afternoon[i]);
  }
  return mixed;
}
