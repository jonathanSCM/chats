import { createHash } from "node:crypto";

/**
 * Copia de cada reunión de la organización en el calendario PROPIO de cada miembro (sin invitación ni correo). Parte pura:
 * cómo se ve la copia, desde cuándo se copia y con qué id.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Se copian las reuniones desde ayer en adelante: las ya pasadas hace tiempo no se agregan a nadie. */
export function copyWindowStart(now: Date): Date {
  return new Date(now.getTime() - DAY_MS);
}

/**
 * Id fijo del evento copia para cada reunión + persona: si el trabajo se corta entre crear y anotar, el reintento
 * encuentra el mismo y no duplica. Google admite letras a-v y dígitos; el hexadecimal de un hash cumple.
 */
export function copyEventId(meetingId: string, userId: string): string {
  return createHash("sha1").update(`proshop-copy:${meetingId}:${userId}`).digest("hex");
}

export interface CopyMeeting {
  id: string;
  title: string | null;
  /** Nombre del contacto de la oportunidad; sin él el título queda genérico (nunca el teléfono). */
  contactName: string | null;
  scheduledAt: Date;
  durationMinutes: number;
  meetingUrl: string | null;
  location: string | null;
  opportunityId: string | null;
  organizerName: string | null;
}

export interface CopyEvent {
  summary: string;
  description: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  /** "opaque" bloquea el horario; "transparent" la muestra como disponible. */
  transparency: "opaque" | "transparent";
  hash: string;
}

/**
 * Solo lo que ya ve cualquier miembro en el CRM: ni notas, ni contexto, ni teléfono o correo del cliente. Bloquea el
 * horario únicamente a quien atiende ese cliente (`busy`); para el resto es informativa.
 */
export function buildCopy(meeting: CopyMeeting, options: { timeZone: string; appUrl: string | null; busy: boolean }): CopyEvent {
  const summary = meeting.title?.trim() || (meeting.contactName?.trim() ? `Reunión con ${meeting.contactName.trim()}` : "Reunión");
  const end = new Date(meeting.scheduledAt.getTime() + meeting.durationMinutes * 60_000);
  const description = [
    "Reunión del CRM: para cambiarla o cancelarla, hazlo desde el CRM.",
    meeting.organizerName ? `Organiza: ${meeting.organizerName}` : null,
    meeting.meetingUrl ? `Enlace de la reunión: ${meeting.meetingUrl}` : null,
    meeting.location ? `Lugar: ${meeting.location}` : null,
    meeting.opportunityId && options.appUrl
      ? `Ficha en el CRM: ${options.appUrl.replace(/\/$/, "")}/dashboard/seguimiento?open=${meeting.opportunityId}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  const start = { dateTime: meeting.scheduledAt.toISOString(), timeZone: options.timeZone };
  const endTime = { dateTime: end.toISOString(), timeZone: options.timeZone };
  const transparency = options.busy ? "opaque" : "transparent";
  const hash = createHash("sha1").update(JSON.stringify([summary, description, start, endTime, transparency])).digest("hex");
  return { summary, description, start, end: endTime, transparency, hash };
}
