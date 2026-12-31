/**
 * Guardas del bot de calificación que no dependen del modelo: lo que decide
 * el código aunque la IA se equivoque (el modelo rápido a veces marca
 * "listo_para_agendar" en el primer turno, contra la guía).
 */

export interface BotMessageLite {
  role: "CUSTOMER" | "BOT" | "STAFF" | "SYSTEM";
  content: string;
  createdAt: Date;
}

// Una conversación que lleva más de este tiempo sin actividad empieza una
// "sesión" nueva: el tope de mensajes del bot no arrastra lo de días atrás.
export const SESSION_GAP_HOURS = 24;

const INVITATION = /reuni[oó]n|agendar|agendamos|agendemos|videollamada|llamada|google meet/i;
const OFFER_VERB = "(?:pas|mand|env[ií]|compart|muestr|mostr|dej)[a-záéíóú]*";
const SCHEDULE = "(?:horarios|d[ií]as|fechas|opciones|disponibilidad)";
/** "¿Quieres que te pase las opciones?", "Te mando los horarios": ofrecer la agenda también es invitar. */
const SCHEDULE_OFFER = new RegExp(`\\b${OFFER_VERB}\\s+(?:(?:los|las|la|unos|unas|algunos|algunas|nuestros|nuestras|mis)\\s+)?${SCHEDULE}(?![a-záéíóú])`, "i");

/** ¿Este texto del bot habla de agendar una reunión? */
export const invitesToMeeting = (text: string): boolean => INVITATION.test(text) || SCHEDULE_OFFER.test(text);

const SEND_NOW = "(?:paso|mando|env[ií]o|reenv[ií]o|comparto|muestro|dejo|(?:vuelvo a|voy a) (?:pasar|mandar|enviar|compartir|mostrar))";
const PROMISE = new RegExp(`\\bte ${SEND_NOW}(?![a-záéíóú])(?! con\\b)[^.!?\\n]{0,40}?(?:horarios|disponibilidad|(?:d[ií]as|fechas|opciones) (?:disponibles|libres))`, "i");
/** "Te los vuelvo a enviar ahora": no dice qué, así que solo cuenta si se venía hablando de horarios. */
const PROMISE_AGAIN = new RegExp(`\\bte l[oa]s ${SEND_NOW}(?![a-záéíóú])`, "i");
const CONDITIONAL = /(?:^|[\s,¿])(?:si|cuando|apenas)\s/i;

/**
 * ¿El bot le está diciendo al cliente que le manda los horarios AHORA? Entonces la lista tiene que salir: el modelo a
 * veces lo promete sin marcar "listo_para_agendar". Preguntar ("¿Te paso los horarios?") o condicionar ("si quieres, te
 * paso los horarios") no es prometer. `recentTexts`: lo último que se habló.
 */
export function promisesSchedule(reply: string, recentTexts: string[] = []): boolean {
  const statements = (reply.match(/[^.!?\n]+[.!?]*/g) ?? []).filter((s) => !s.includes("?") && !CONDITIONAL.test(s));
  if (statements.some((s) => PROMISE.test(s))) return true;
  return statements.some((s) => PROMISE_AGAIN.test(s)) && recentTexts.some((t) => /horarios/i.test(t));
}

const LIST_RECORD_PREFIX = "📅 ";

/** Cómo queda guardada en el chat una lista de WhatsApp: la pregunta y las opciones, como las vio el cliente. */
export function listRecord(question: string, options: string[]): string {
  return [`${LIST_RECORD_PREFIX}${question}`, ...options.map((o) => `• ${o}`)].join("\n");
}

/** ¿Este mensaje es el registro de una lista? Los de antes se guardaban como "[Lista de días] ...". */
export function isListRecord(content: string): boolean {
  const text = content.trimStart();
  return text.startsWith(LIST_RECORD_PREFIX) || text.startsWith("[");
}

/**
 * Respuesta del modelo lista para mandar. A veces copiaba del historial "[Lista de días] lunes · martes…" como si fuera
 * texto: eso no le llega al cliente, y `imitatedList` avisa que en su lugar corresponde la lista de verdad.
 */
export function cleanBotReply(reply: string): { text: string; imitatedList: boolean } {
  const marker = reply.search(/\[\s*lista de\b/i);
  const text = (marker === -1 ? reply : reply.slice(0, marker)).trim();
  // El 📅 inicial queda reservado para los registros de listas.
  return { text: text.replace(/^(?:📅\s*)+/u, ""), imitatedList: marker !== -1 };
}

/**
 * ¿El último mensaje de texto del bot invitó a una reunión y el cliente
 * contestó después? Solo entonces corresponde mandar la lista de días: así un
 * "listo_para_agendar" del modelo sin que el cliente haya aceptado no manda
 * horarios de golpe. Espera los mensajes en orden cronológico.
 */
export function clientAnsweredMeetingInvitation(messages: BotMessageLite[]): boolean {
  let lastBotText = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "BOT" && !isListRecord(m.content)) {
      lastBotText = i;
      break;
    }
  }
  if (lastBotText === -1) return false;
  if (!invitesToMeeting(messages[lastBotText].content)) return false;
  return messages.slice(lastBotText + 1).some((m) => m.role === "CUSTOMER");
}

/** Mensajes de la sesión actual (desde el último hueco de `gapHours` sin actividad). Espera orden cronológico. */
function currentSession(messages: BotMessageLite[], gapHours: number): BotMessageLite[] {
  const gapMs = gapHours * 3_600_000;
  let start = 0;
  for (let i = 1; i < messages.length; i++) {
    if (messages[i].createdAt.getTime() - messages[i - 1].createdAt.getTime() > gapMs) start = i;
  }
  return messages.slice(start);
}

/** Cantidad de mensajes escritos por el bot en la sesión actual. Las listas de días y horarios no cuentan. */
export function countBotMessagesInSession(
  messages: BotMessageLite[],
  gapHours = SESSION_GAP_HOURS,
): number {
  return currentSession(messages, gapHours).filter((m) => m.role === "BOT" && !isListRecord(m.content)).length;
}

/** Mensajes de más para un lead que está contestando la invitación a la reunión. */
export const INVITATION_GRACE = 4;

/**
 * ¿El bot ya escribió demasiado y tiene que seguir una persona? El tope es para charlas que no avanzan, así que no corta
 * a quien está agendando: al recibir la primera lista la cuenta empieza de nuevo, y quien contesta la invitación tiene
 * INVITATION_GRACE mensajes más. En los dos casos sigue habiendo un máximo.
 */
export function botLimitReached(messages: BotMessageLite[], max: number): "qualifying" | "booking" | null {
  const session = currentSession(messages, SESSION_GAP_HOURS);
  const firstList = session.findIndex((m) => m.role === "BOT" && isListRecord(m.content));
  if (firstList !== -1) return countBotMessagesInSession(session.slice(firstList)) >= max ? "booking" : null;
  const limit = clientAnsweredMeetingInvitation(session) ? max + INVITATION_GRACE : max;
  return countBotMessagesInSession(session) >= limit ? "qualifying" : null;
}

const DAY_NAMES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/**
 * Horario de reuniones de la organización (Organización > Ventas) en texto,
 * para que el bot pueda contestar "¿en qué horario atienden?" sin inventar.
 * Solo el rango general: los horarios puntuales los manda la lista del sistema.
 */
export function describeBookingWindow(s: {
  bookingDays: number[];
  bookingStartHour: number;
  bookingEndHour: number;
  bookingDurationMinutes: number;
  timezone: string;
}): string {
  const days = [...new Set(s.bookingDays)].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
  if (days.length === 0) return "(No hay días habilitados para reuniones.)";
  // Semana corrida de lunes a domingo para decir "de lunes a viernes" cuando son consecutivos.
  const order = days.map((d) => (d + 6) % 7).sort((a, b) => a - b);
  const consecutive = order.every((d, i) => i === 0 || d === order[i - 1] + 1);
  const names = days.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAY_NAMES[d]);
  const dayText =
    consecutive && names.length > 2
      ? `de ${names[0]} a ${names[names.length - 1]}`
      : names.length === 1
        ? names[0]
        : `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]}`;
  const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
  return `Reuniones ${dayText}, de ${hh(s.bookingStartHour)} a ${hh(s.bookingEndHour)} (hora ${s.timezone}), de ${s.bookingDurationMinutes} minutos.`;
}
