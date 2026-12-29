import { prisma } from "@/server/db/client";
import { cancelJob, enqueueOrReschedule } from "@/server/jobs/queue";
import { getJointAvailability, JOINT_PROBLEM_TEXT, type JointAvailability } from "@/server/services/joint-availability";
import { alertJointTeam } from "@/server/services/joint-alerts";
import { recordMeetingEvent } from "@/server/services/meeting-timeline";
import { cancelUserMeetEvent, createUserMeetEvent } from "@/server/services/google-calendar-user";
import type { InteractiveListRow } from "@/server/services/whatsapp";
import { zoneLabel } from "@/lib/timezone";
import { alternateDayParts, MORE_DAYS, optionsPage, parseDaySelection } from "@/lib/booking-options";
import { listRecord } from "@/lib/bot-guards";
import { classifyEmailReply } from "@/lib/booking-reply";
import { queueMeetingConference } from "@/server/services/meeting-conference";

/**
 * Agendamiento conjunto por WhatsApp (números con equipo de reunión): ofrece solo horarios en común, pide el correo del
 * lead (opcional: sin correo se agenda igual) y crea un único evento en el calendario de destino de quien organiza, con
 * los demás y el lead como invitados.
 *
 * Quien llama aporta el «canal» (cómo hablarle al lead), así este módulo no depende del bot.
 */
export interface BookingChannel {
  conversationId: string;
  botId: string;
  organizationId: string;
  lead: { name: string; phone: string; contactId: string | null; email: string | null };
  say(text: string): Promise<void>;
  list(params: { bodyText: string; buttonText: string; sectionTitle: string; rows: InteractiveListRow[] }, recordedAs: string): Promise<void>;
  /** Pasa la conversación a una persona del equipo. */
  handOff(reason: string): Promise<void>;
  notify(preview: string): Promise<void>;
  ensureOpportunity(): Promise<string | null>;
}

/** Si el lead no contesta la pregunta del correo, pasado este tiempo se agenda sin él. */
export const EMAIL_WAIT_MS = 15 * 60 * 1000;
export const TIMEOUT_JOB = "joint_booking_timeout";
const jobKey = (conversationId: string) => `${TIMEOUT_JOB}:${conversationId}`;
const FALLBACK_ZONE = "America/Lima";

type Available = Extract<JointAvailability, { status: "ok" }>;

function formats(timeZone: string) {
  const parts = (date: Date) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("es", { timeZone, weekday: "long", day: "numeric", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .formatToParts(date)
        .map((p) => [p.type, p.value]),
    );
  return {
    dateKey: (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date),
    day: (date: Date) => `${parts(date).weekday} ${parts(date).day}/${parts(date).month}`,
    time: (date: Date) => `${parts(date).hour}:${parts(date).minute}`,
    full: (date: Date) => `${parts(date).weekday} ${parts(date).day}/${parts(date).month}, ${parts(date).hour}:${parts(date).minute}`,
  };
}
const zoneOf = (a: Available) => a.team.ownerTimezone ?? FALLBACK_ZONE;

/** Disponibilidad lista para ofrecer; si no se puede, avisa al lead, pasa la conversación al equipo y devuelve null. */
async function usable(channel: BookingChannel, availability: JointAvailability): Promise<Available | null> {
  if (availability.status === "ok" && availability.slots.length > 0) return availability;
  await alertJointTeam(channel.botId, availability); // el equipo se entera en el momento
  const reason =
    availability.status === "unavailable"
      ? `No se pueden ofrecer horarios: ${availability.problems.map((p) => `${p.name} (${p.detail ?? JOINT_PROBLEM_TEXT[p.reason]})`).join("; ")}.`
      : "No quedan horarios en común para ofrecer al lead.";
  await channel.say("Mmm, por ahora no tengo horarios para ofrecerte 🙏 Te paso con alguien del equipo para coordinar directamente.");
  await channel.handOff(reason);
  return null;
}


/** El lead volvió a mirar horarios: la elección anterior (a la espera del correo) ya no vale. */
async function dropPending(conversationId: string): Promise<void> {
  const { count } = await prisma.conversation.updateMany({ where: { id: conversationId, pendingSlotAt: { not: null } }, data: { pendingSlotAt: null } });
  if (count > 0) await cancelJob(jobKey(conversationId));
}

export async function offerJointDays(channel: BookingChannel, availability: JointAvailability, intro?: string, offset = 0): Promise<void> {
  await dropPending(channel.conversationId);
  const ok = await usable(channel, availability);
  if (!ok) return;
  const f = formats(zoneOf(ok));
  const days = new Map<string, string>();
  for (const slot of ok.slots) if (!days.has(f.dateKey(slot))) days.set(f.dateKey(slot), f.day(slot));
  const { shown, next } = optionsPage([...days], offset);
  const rows: InteractiveListRow[] = shown.map(([key, label]) => ({ id: `day:${key}`, title: label.slice(0, 24) }));
  if (next !== null) rows.push({ id: `day:${MORE_DAYS}@${next}`, title: "Ver otros días" });
  const bodyText = intro ?? "¿Qué día te queda mejor para la reunión?";
  await channel.list(
    { bodyText, buttonText: "Ver días", sectionTitle: "Días disponibles", rows },
    listRecord(bodyText, rows.map((r) => r.title)),
  );
}

/** `selection`: ver parseDaySelection. */
export async function offerJointHours(channel: BookingChannel, availability: JointAvailability, selection: string): Promise<void> {
  const { dateKey, offset } = parseDaySelection(selection);
  if (!dateKey) return offerJointDays(channel, availability, undefined, offset);
  await dropPending(channel.conversationId);
  const ok = await usable(channel, availability);
  if (!ok) return;
  const zone = zoneOf(ok);
  const f = formats(zone);
  const ofDay = ok.slots.filter((s) => f.dateKey(s) === dateKey);
  if (ofDay.length === 0) {
    await offerJointDays(channel, ok, "Uy, ese día ya no tiene horarios libres 🙈 ¿Probamos con otro?");
    return;
  }
  const { shown, next } = optionsPage(alternateDayParts(ofDay, zone), offset);
  const rows: InteractiveListRow[] = shown.map((s) => ({ id: `slot:${s.toISOString()}`, title: f.time(s) }));
  if (next !== null) rows.push({ id: `day:${dateKey}@${next}`, title: "Ver más horarios" });
  const bodyText = `Perfecto 👍 ¿Qué horario prefieres el ${f.day(ofDay[0])}? (hora de ${zoneLabel(zone, ofDay[0])})`;
  await channel.list(
    {
      bodyText,
      buttonText: "Ver horarios",
      sectionTitle: "Horarios disponibles",
      rows,
    },
    listRecord(bodyText, rows.map((r) => r.title)),
  );
}

/** El lead tocó un horario: si ya tenemos su correo se agenda; si no, se le pide (opcional). */
export async function chooseJointSlot(channel: BookingChannel, availability: JointAvailability, slot: Date): Promise<void> {
  const ok = await usable(channel, availability);
  if (!ok) return;
  if (!ok.slots.some((s) => s.getTime() === slot.getTime())) return offerAlternatives(channel, ok, slot);
  if (channel.lead.email) {
    await bookJointSlot(channel, slot, channel.lead.email);
    return;
  }
  const f = formats(zoneOf(ok));
  await prisma.conversation.update({ where: { id: channel.conversationId }, data: { pendingSlotAt: slot } });
  await enqueueOrReschedule({
    type: TIMEOUT_JOB,
    uniqueKey: jobKey(channel.conversationId),
    payload: { conversationId: channel.conversationId, slot: slot.toISOString() },
    runAfter: new Date(Date.now() + EMAIL_WAIT_MS),
  });
  await channel.say(
    `Genial, ${f.full(slot)} (hora de ${zoneLabel(zoneOf(ok), slot)}) 👌 ¿Me pasas tu correo para enviarte la invitación? Si prefieres no darlo, responde «sin correo» y te mando el enlace por aquí.`,
  );
}

/**
 * Toma la reserva pendiente de la conversación (solo uno puede: el mensaje del lead o el temporizador) y la devuelve.
 */
async function claimPending(conversationId: string, slot: Date): Promise<boolean> {
  const { count } = await prisma.conversation.updateMany({ where: { id: conversationId, pendingSlotAt: slot }, data: { pendingSlotAt: null } });
  return count === 1;
}

/** Mensaje de texto del lead mientras se esperaba su correo. */
export async function answerPendingEmail(channel: BookingChannel, slot: Date, text: string): Promise<void> {
  const reply = classifyEmailReply(text);
  if (reply.kind === "malformed") {
    await channel.say("Ese correo no me quedó claro 🤔 ¿Lo escribes de nuevo? O responde «sin correo» y te mando el enlace por aquí.");
    return;
  }
  if (!(await claimPending(channel.conversationId, slot))) return;
  await cancelJob(jobKey(channel.conversationId));
  if (reply.kind === "change") {
    await offerJointDays(channel, await getJointAvailability(channel.botId), "Sin problema. ¿Qué otro día te queda mejor?");
    return;
  }
  const email = reply.kind === "email" ? reply.email : null;
  if (email && channel.lead.contactId) {
    await prisma.contact.updateMany({ where: { id: channel.lead.contactId, email: null }, data: { email } });
  }
  await bookJointSlot(channel, slot, email);
}

/** Venció la espera del correo: se agenda sin él. */
export async function bookPendingWithoutEmail(channel: BookingChannel, slot: Date): Promise<void> {
  if (await claimPending(channel.conversationId, slot)) await bookJointSlot(channel, slot, null);
}

async function offerAlternatives(channel: BookingChannel, availability: Available, taken: Date): Promise<void> {
  const f = formats(zoneOf(availability));
  const intro = "Uy, ese horario se acaba de ocupar 🙈";
  if (availability.slots.some((s) => f.dateKey(s) === f.dateKey(taken))) {
    await channel.say(`${intro} Estos siguen libres:`);
    await offerJointHours(channel, availability, f.dateKey(taken));
  } else {
    await offerJointDays(channel, availability, `${intro} ¿Probamos con otro día?`);
  }
}

type Outcome =
  | { kind: "booked"; meetingUrl: string | null; zone: string; meetingId: string }
  | { kind: "already" }
  | { kind: "retry"; availability: JointAvailability }
  | { kind: "failed"; reason: string };

/**
 * Crea la cita. Bajo un candado por organización (dos leads no pueden tomar el mismo hueco a la vez) se vuelve a consultar
 * la disponibilidad justo antes de crear el evento.
 */
export async function bookJointSlot(channel: BookingChannel, slot: Date, leadEmail: string | null): Promise<void> {
  const opportunityId = await channel.ensureOpportunity();

  const outcome = await prisma.$transaction(
    async (tx): Promise<Outcome> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`joint-booking:${channel.organizationId}`}))`;

      if (opportunityId) {
        const existing = await prisma.meeting.findFirst({
          where: { opportunityId, status: { not: "CANCELED" }, scheduledAt: { gte: new Date() } },
          select: { id: true },
        });
        if (existing) return { kind: "already" };
      }

      const availability = await getJointAvailability(channel.botId);
      if (availability.status !== "ok" || !availability.slots.some((s) => s.getTime() === slot.getTime())) {
        return { kind: "retry", availability };
      }

      const { ownerUserId, memberUserIds, durationMinutes } = availability.team;
      const zone = zoneOf(availability);
      const members = await prisma.googleCalendarAccount.findMany({ where: { userId: { in: memberUserIds } }, select: { googleEmail: true } });
      const guests = [...new Set([...members.map((m) => m.googleEmail), ...(leadEmail ? [leadEmail] : [])])];
      const title = `Reunión — ${channel.lead.name}`;
      // Solo datos que el lead puede ver (también es invitado): nada de notas internas.
      const description = [
        `Lead: ${channel.lead.name}`,
        `WhatsApp: +${channel.lead.phone.replace(/^\+/, "")}`,
        leadEmail ? `Correo: ${leadEmail}` : null,
        opportunityId && process.env.NEXTAUTH_URL ? `Ficha en el CRM: ${process.env.NEXTAUTH_URL}/dashboard/seguimiento?open=${opportunityId}` : null,
      ]
        .filter(Boolean)
        .join("\n");

      let event;
      try {
        event = await createUserMeetEvent({
          userId: ownerUserId,
          summary: title,
          description,
          scheduledAt: slot,
          durationMinutes,
          // Solo el cliente recibe la invitación por correo; el equipo queda en la cita ya aceptada y sin avisos.
          attendeeEmails: leadEmail ? [leadEmail] : [],
          silentAttendeeEmails: members.map((m) => m.googleEmail).filter((email) => email !== leadEmail),
          generateMeetLink: true,
          requireDestination: true,
          timeZone: zone,
        });
      } catch (error) {
        console.error("[joint-booking] No se pudo crear el evento:", error);
        return { kind: "failed", reason: "Google Calendar no dejó crear el evento." };
      }

      let meetingId: string;
      try {
        const meeting = await prisma.meeting.create({
          data: {
            organizationId: channel.organizationId,
            opportunityId,
            title,
            scheduledAt: slot,
            durationMinutes,
            meetingUrl: event.meetingUrl,
            guestEmails: guests,
            googleEventId: event.eventId,
            googleCalendarOwnerId: ownerUserId,
            googleCalendarId: event.calendarId,
            status: "SCHEDULED",
            botEnabled: false,
            notes: "Agendada automáticamente por el bot (reunión conjunta).",
          },
        });
        meetingId = meeting.id;
      } catch (error) {
        // Sin registro en el CRM no debe quedar un evento suelto en el calendario.
        await cancelUserMeetEvent({ userId: ownerUserId, eventId: event.eventId, calendarId: event.calendarId }).catch(() => {});
        throw error;
      }
      return { kind: "booked", meetingUrl: event.meetingUrl, zone, meetingId };
    },
    { maxWait: 30_000, timeout: 60_000 },
  ).catch((error): Outcome => {
    console.error("[joint-booking] Error agendando:", error);
    return { kind: "failed", reason: "Hubo un error al guardar la cita." };
  });

  if (outcome.kind === "already") {
    await channel.say("Ya tienes una reunión agendada 👍 Cualquier cambio, escríbeme por aquí y lo vemos.");
    return;
  }
  if (outcome.kind === "retry") {
    const ok = await usable(channel, outcome.availability);
    if (ok) await offerAlternatives(channel, ok, slot);
    return;
  }
  const f = formats(outcome.kind === "booked" ? outcome.zone : FALLBACK_ZONE);
  if (outcome.kind === "failed") {
    await channel.say("No pude confirmar la reunión en este momento 🙏 Alguien del equipo te escribe para dejarla lista.");
    await channel.handOff(`No se pudo agendar el ${f.full(slot)}: ${outcome.reason}`);
    return;
  }
  if (!outcome.meetingUrl) {
    await queueMeetingConference(outcome.meetingId, channel.conversationId).catch((error) =>
      console.error("[joint-booking] No se pudo programar la recuperación del enlace:", error));
  }
  await channel.say(
    [
      `Listo 🙌 Quedó agendada para el ${f.full(slot)} (hora de ${zoneLabel(outcome.zone, slot)}).`,
      outcome.meetingUrl ? `Enlace de la reunión: ${outcome.meetingUrl}` : "En un momento te compartimos el enlace por aquí.",
      leadEmail ? `También te llegará la invitación a ${leadEmail}.` : null,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  await recordMeetingEvent({ opportunityId, conversationId: channel.conversationId }, { kind: "booked", scheduledAt: slot }, outcome.zone);
  await channel.notify(
    outcome.meetingUrl ? `📅 El bot agendó una reunión para ${f.full(slot)}` : `⚠️ Reunión agendada para ${f.full(slot)} sin enlace de Meet — revisar`,
  );
}
