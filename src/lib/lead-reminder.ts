import { invitesToMeeting, isListRecord, type BotMessageLite } from "@/lib/bot-guards";
import { getZonedParts, zonedTimeToUtc } from "@/lib/timezone";

/**
 * Recordatorio del bot al lead que dejó de contestar. WhatsApp solo deja escribir texto libre durante las 24 horas
 * siguientes al último mensaje del cliente: el aviso sale antes de que se cierre esa ventana y en horario razonable.
 */
const HOUR_MS = 3_600_000;
const REMIND_AFTER_MS = 20 * HOUR_MS;
/** Con margen: pasado esto ya no se manda, porque Meta podría rechazarlo. */
const WINDOW_LIMIT_MS = 23.5 * HOUR_MS;
const FIRST_HOUR = 9;
const LAST_HOUR = 20;
const EVENING_HOUR = 19;

const isDaytime = (hour: number) => hour >= FIRST_HOUR && hour < LAST_HOUR;

/** Cuándo recordarle: a las 20 h de su último mensaje o, si eso cae de noche, a las 19:00 anteriores. */
export function reminderTime(lastCustomerAt: Date, timeZone: string): Date {
  const target = new Date(lastCustomerAt.getTime() + REMIND_AFTER_MS);
  const { hour } = getZonedParts(target, timeZone);
  if (isDaytime(hour)) return target;
  const day = getZonedParts(hour < FIRST_HOUR ? new Date(target.getTime() - 24 * HOUR_MS) : target, timeZone);
  return zonedTimeToUtc(day.year, day.month, day.day, EVENING_HOUR, 0, timeZone);
}

export type ReminderKind = "schedule" | "invitation" | "question";

/**
 * Qué recordarle, o null si no corresponde: contestó el cliente, escribió una persona del equipo, el bot no había dejado
 * nada pendiente (p. ej. se despidió) o ya no es hora. Espera los mensajes en orden cronológico.
 */
export function reminderKind(messages: BotMessageLite[], now: Date, timeZone: string): ReminderKind | null {
  const last = messages.at(-1);
  const lastCustomer = messages.findLast((m) => m.role === "CUSTOMER");
  if (!last || last.role !== "BOT" || !lastCustomer) return null;
  if (now.getTime() - lastCustomer.createdAt.getTime() > WINDOW_LIMIT_MS) return null;
  if (!isDaytime(getZonedParts(now, timeZone).hour)) return null;
  if (isListRecord(last.content)) return "schedule";
  if (!last.content.includes("?")) return null;
  return invitesToMeeting(last.content) ? "invitation" : "question";
}

/** La invitación vuelve a nombrar la reunión: así un "sí" del cliente alcanza para mandarle los horarios. */
export const REMINDER_TEXT: Record<ReminderKind, string> = {
  schedule: "Hola 👋 Quedó pendiente elegir el día de tu reunión. ¿Cuál te queda mejor?",
  invitation: "Hola 👋 Quedó pendiente tu respuesta. ¿Te gustaría que agendemos la reunión?",
  question: "Hola 👋 Te escribo por si se te pasó mi último mensaje. ¿Quieres que sigamos?",
};
