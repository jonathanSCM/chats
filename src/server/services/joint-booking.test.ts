import { beforeEach, describe, expect, it, vi } from "vitest";

/** Flujo de agendamiento conjunto: ofrecer, pedir correo (opcional), reverificar y crear una sola cita. */
const m = vi.hoisted(() => ({
  update: vi.fn(),
  updateMany: vi.fn(),
  contact: vi.fn(),
  meetingFind: vi.fn(),
  meetingCreate: vi.fn(),
  accounts: vi.fn(),
  lock: vi.fn(),
  availability: vi.fn(),
  createEvent: vi.fn(),
  cancelEvent: vi.fn(),
  enqueue: vi.fn(),
  cancelJob: vi.fn(),
  alert: vi.fn(),
  timeline: vi.fn(),
}));

vi.mock("@/server/db/client", () => ({
  prisma: {
    conversation: { update: m.update, updateMany: m.updateMany },
    contact: { updateMany: m.contact },
    meeting: { findFirst: m.meetingFind, create: m.meetingCreate },
    googleCalendarAccount: { findMany: m.accounts },
    $transaction: (fn: (tx: unknown) => unknown) => fn({ $executeRaw: m.lock }),
  },
}));
vi.mock("@/server/services/joint-alerts", () => ({ alertJointTeam: m.alert }));
vi.mock("@/server/services/meeting-timeline", () => ({ recordMeetingEvent: m.timeline }));
vi.mock("@/server/jobs/queue", () => ({ enqueueOrReschedule: m.enqueue, cancelJob: m.cancelJob }));
vi.mock("@/server/services/joint-availability", async (original) => ({
  JOINT_PROBLEM_TEXT: (await original<typeof import("./joint-availability")>()).JOINT_PROBLEM_TEXT,
  getJointAvailability: m.availability,
}));
vi.mock("@/server/services/google-calendar-user", () => ({ createUserMeetEvent: m.createEvent, cancelUserMeetEvent: m.cancelEvent }));

import { answerPendingEmail, bookPendingWithoutEmail, chooseJointSlot, offerJointDays, offerJointHours, type BookingChannel } from "./joint-booking";
import { classifyEmailReply } from "@/lib/booking-reply";

const at = (iso: string) => new Date(iso);
const SLOT = at("2027-11-29T14:00:00Z"); // lunes 9:00 en Lima
const available = (slots: Date[] = [SLOT, at("2027-11-29T14:45:00Z"), at("2027-11-30T15:00:00Z")]) => ({
  status: "ok" as const,
  slots,
  warnings: [],
  team: { ownerUserId: "mariana", memberUserIds: ["ivan"], durationMinutes: 30, minSlots: 3, horizonDays: 14, ownerTimezone: "America/Lima" },
});

function channel(email: string | null = null) {
  const c = {
    conversationId: "conv",
    botId: "bot-pe",
    organizationId: "org",
    lead: { name: "Ana Pérez", phone: "51999888777", contactId: "c1", email },
    say: vi.fn(),
    list: vi.fn(),
    handOff: vi.fn(),
    notify: vi.fn(),
    ensureOpportunity: vi.fn().mockResolvedValue("op1"),
  } satisfies BookingChannel;
  return c;
}
const said = (c: ReturnType<typeof channel>) => c.say.mock.calls.map((x) => x[0] as string).join("\n");
const rows = (c: ReturnType<typeof channel>) => (c.list.mock.calls.at(-1)![0] as { rows: { id: string; title: string }[] }).rows;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_URL = "https://crm.test";
  m.updateMany.mockResolvedValue({ count: 1 });
  m.meetingFind.mockResolvedValue(null);
  m.meetingCreate.mockResolvedValue({});
  m.accounts.mockResolvedValue([{ googleEmail: "ivan@x.com" }]);
  m.availability.mockResolvedValue(available());
  m.createEvent.mockResolvedValue({ eventId: "ev", calendarId: "proshop", meetingUrl: "https://meet.google.com/abc" });
  m.cancelEvent.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("ofrecer horarios", () => {
  it("días y horas en la zona de quien organiza (Lima)", async () => {
    const c = channel();
    await offerJointDays(c, available());
    expect(rows(c).map((r) => r.id)).toEqual(["day:2027-11-29", "day:2027-11-30"]);
    await offerJointHours(c, available(), "2027-11-29");
    expect(rows(c).map((r) => r.title)).toEqual(["09:00", "09:45"]);
    expect((c.list.mock.calls.at(-1)![0] as { bodyText: string }).bodyText).toContain("Lima");
  });

  it("los horarios de un día se ofrecen de a 2 y se puede recorrer todos", async () => {
    const many = Array.from({ length: 14 }, (_, i) => new Date(SLOT.getTime() + i * 45 * 60_000));
    const c = channel();
    await offerJointHours(c, available(many), "2027-11-29");
    expect(rows(c).map((r) => r.title)).toEqual(["09:00", "12:00", "Ver más horarios"]);
    const seen = new Set<string>();
    for (let selection = "2027-11-29"; ; ) {
      await offerJointHours(c, available(many), selection);
      expect(rows(c).filter((r) => r.id.startsWith("slot:")).length).toBeLessThanOrEqual(2);
      rows(c).filter((r) => r.id.startsWith("slot:")).forEach((r) => seen.add(r.id));
      selection = rows(c).at(-1)!.id.slice("day:".length);
      if (selection.endsWith("@0")) break;
    }
    expect(seen.size).toBe(14);
  });

  it("los días se ofrecen de a 2, con «Ver otros días»", async () => {
    const days = Array.from({ length: 3 }, (_, i) => new Date(SLOT.getTime() + i * 24 * 60 * 60_000));
    const c = channel();
    await offerJointDays(c, available(days));
    expect(rows(c).map((r) => r.id)).toEqual(["day:2027-11-29", "day:2027-11-30", "day:otros@2"]);
    await offerJointHours(c, available(days), "otros@2");
    expect(rows(c).map((r) => r.id)).toEqual(["day:2027-12-01", "day:otros@0"]);
  });

  it("sin horarios posibles no ofrece nada y pasa la conversación al equipo diciendo por qué", async () => {
    const c = channel();
    await offerJointDays(c, { status: "unavailable", team: available().team, problems: [{ userId: "ivan", name: "Iván", reason: "calendar_disconnected" }] });
    expect(c.list).not.toHaveBeenCalled();
    expect(c.handOff.mock.calls[0][0]).toContain("Iván (su Google Calendar se desconectó)");
    expect(m.alert).toHaveBeenCalledWith("bot-pe", expect.objectContaining({ status: "unavailable" }));
  });
});

describe("correo del lead", () => {
  it("sin correo guardado lo pide, deja la elección pendiente y programa el plazo", async () => {
    const c = channel();
    await chooseJointSlot(c, available(), SLOT);
    expect(m.update.mock.calls[0][0].data).toEqual({ pendingSlotAt: SLOT });
    expect(m.enqueue.mock.calls[0][0]).toMatchObject({ type: "joint_booking_timeout", payload: { conversationId: "conv", slot: SLOT.toISOString() } });
    expect(said(c)).toContain("sin correo");
    expect(m.createEvent).not.toHaveBeenCalled();
  });

  it("con correo: lo guarda en el contacto y agenda invitando a todos, en el calendario de destino", async () => {
    const c = channel();
    await answerPendingEmail(c, SLOT, "claro, es Ana@Empresa.pe");
    expect(m.contact.mock.calls[0][0].data).toEqual({ email: "ana@empresa.pe" });
    expect(m.createEvent.mock.calls[0][0]).toMatchObject({
      userId: "mariana",
      attendeeEmails: ["ana@empresa.pe"],
      silentAttendeeEmails: ["ivan@x.com"],
      generateMeetLink: true,
      requireDestination: true,
    });
    expect(m.createEvent.mock.calls[0][0].description).toContain("https://crm.test/dashboard/seguimiento?open=op1");
    expect(m.meetingCreate.mock.calls[0][0].data).toMatchObject({ googleCalendarId: "proshop", meetingUrl: "https://meet.google.com/abc", opportunityId: "op1" });
    expect(said(c)).toContain("https://meet.google.com/abc");
    expect(m.timeline).toHaveBeenCalledWith({ opportunityId: "op1", conversationId: "conv" }, { kind: "booked", scheduledAt: SLOT }, "America/Lima");
  });

  it("si no quiere darlo se agenda igual y el enlace le llega por WhatsApp", async () => {
    const c = channel();
    await answerPendingEmail(c, SLOT, "sin correo, gracias");
    expect(m.createEvent.mock.calls[0][0].attendeeEmails).toEqual([]);
    expect(m.createEvent.mock.calls[0][0].silentAttendeeEmails).toEqual(["ivan@x.com"]);
    expect(said(c)).toContain("https://meet.google.com/abc");
    expect(said(c)).not.toContain("invitación a");
  });

  it("si no contesta, al vencer el plazo se agenda sin correo; si ya contestó, no se repite", async () => {
    const c = channel();
    await bookPendingWithoutEmail(c, SLOT);
    expect(m.createEvent).toHaveBeenCalledTimes(1);
    m.updateMany.mockResolvedValue({ count: 0 });
    await bookPendingWithoutEmail(c, SLOT);
    expect(m.createEvent).toHaveBeenCalledTimes(1);
  });

  it("correo mal escrito: vuelve a preguntar sin agendar; si pide otro horario, no agenda", async () => {
    const c = channel();
    await answerPendingEmail(c, SLOT, "ana@gmail");
    expect(m.createEvent).not.toHaveBeenCalled();
    expect(m.updateMany).not.toHaveBeenCalled();
    await answerPendingEmail(c, SLOT, "mejor otro día");
    expect(m.createEvent).not.toHaveBeenCalled();
    expect(c.list).toHaveBeenCalled();
  });

  it("clasifica respuestas", () => {
    expect(classifyEmailReply("no")).toEqual({ kind: "skip" });
    expect(classifyEmailReply("prefiero no darlo")).toEqual({ kind: "skip" });
    expect(classifyEmailReply("ok ana.p+x@mail.com.pe.")).toEqual({ kind: "email", email: "ana.p+x@mail.com.pe" });
    expect(classifyEmailReply("ana gmail.com")).toEqual({ kind: "malformed" });
    expect(classifyEmailReply("cancela, ya no puedo")).toEqual({ kind: "change" });
  });
});

describe("al crear la cita", () => {
  it("si el horario se ocupó entre tanto, ofrece otros y no crea nada", async () => {
    m.availability.mockResolvedValue(available([at("2027-11-29T14:45:00Z")]));
    const c = channel("ana@x.com");
    await chooseJointSlot(c, available(), SLOT);
    expect(m.createEvent).not.toHaveBeenCalled();
    expect(said(c)).toContain("se acaba de ocupar");
    expect(rows(c).map((r) => r.title)).toEqual(["09:45"]);
  });

  it("toma el candado antes de reverificar", async () => {
    await chooseJointSlot(channel("ana@x.com"), available(), SLOT);
    expect(m.lock.mock.invocationCallOrder[0]).toBeLessThan(m.availability.mock.invocationCallOrder[0]);
    expect(m.availability.mock.invocationCallOrder[0]).toBeLessThan(m.createEvent.mock.invocationCallOrder[0]);
  });

  it("no duplica si ya tiene una reunión futura", async () => {
    m.meetingFind.mockResolvedValue({ id: "x" });
    const c = channel("ana@x.com");
    await chooseJointSlot(c, available(), SLOT);
    expect(m.createEvent).not.toHaveBeenCalled();
    expect(said(c)).toContain("Ya tienes una reunión");
  });

  it("si Google falla no queda cita fantasma y avisa al equipo", async () => {
    m.createEvent.mockRejectedValue(new Error("boom"));
    const c = channel("ana@x.com");
    await chooseJointSlot(c, available(), SLOT);
    expect(m.meetingCreate).not.toHaveBeenCalled();
    expect(c.handOff).toHaveBeenCalled();
  });

  it("si falla el guardado en el CRM, borra el evento recién creado", async () => {
    m.meetingCreate.mockRejectedValue(new Error("db"));
    const c = channel("ana@x.com");
    await chooseJointSlot(c, available(), SLOT);
    expect(m.cancelEvent).toHaveBeenCalledWith({ userId: "mariana", eventId: "ev", calendarId: "proshop" });
    expect(c.handOff).toHaveBeenCalled();
  });
});
