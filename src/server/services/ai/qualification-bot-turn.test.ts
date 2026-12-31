import { beforeEach, describe, expect, it, vi } from "vitest";

/** Un turno del bot cuando el lead está por agendar: no se corta, y lo que ve son 2 opciones reales. */
const m = vi.hoisted(() => ({
  conversation: vi.fn(),
  update: vi.fn(),
  messages: vi.fn(),
  saved: vi.fn(),
  meeting: vi.fn(),
  text: vi.fn(),
  list: vi.fn(),
  days: vi.fn(),
  slots: vi.fn(),
  model: vi.fn(),
}));

vi.mock("@/server/db/client", () => ({
  prisma: {
    conversation: { findUnique: m.conversation, update: m.update },
    message: { findMany: m.messages, create: m.saved },
    knowledgeItem: { findMany: vi.fn().mockResolvedValue([]) },
    opportunity: { findFirst: vi.fn().mockResolvedValue({ id: "op1", assignedToId: null }) },
    meeting: { findFirst: m.meeting },
    $transaction: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock("@/lib/crypto", () => ({ decrypt: (v: string) => v }));
vi.mock("@/server/services/whatsapp", () => ({ sendTextMessage: m.text, sendInteractiveListMessage: m.list }));
vi.mock("@/server/services/push", () => ({ notifyNewMessage: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/server/services/joint-availability", () => ({ JOINT_PROBLEM_TEXT: {}, getJointAvailability: vi.fn().mockResolvedValue({ status: "disabled" }) }));
vi.mock("@/server/services/availability", async (original) => ({
  ...(await original<typeof import("@/server/services/availability")>()),
  getAvailableDays: m.days,
  getAvailableSlots: m.slots,
}));
vi.mock("./client", () => ({ MODELS: { fast: () => "x" }, runStructured: m.model }));

import { listRecord } from "@/lib/bot-guards";
import { runQualificationTurn, sendHourList } from "./qualification-bot";

let t = 0;
const msg = (role: "CUSTOMER" | "BOT", content: string) => ({ role, content, createdAt: new Date((t += 60_000)) });
const talk = (n: number) => Array.from({ length: n }, (_, i) => [msg("BOT", `¿Pregunta ${i}?`), msg("CUSTOMER", "respuesta")]).flat();
const LIST = listRecord("¿Qué día te queda mejor para la reunión?", ["martes 5/1", "miércoles 6/1"]);
const history = (chat: unknown[]) => m.messages.mockImplementation(async () => [...chat].reverse());
const answer = (over: object = {}) =>
  m.model.mockResolvedValue({ respuesta: "Dale 🙂", listo_para_agendar: false, debe_escalar: false, motivo_escalar: "", memoria: "m", ...over });
const paused = () => m.update.mock.calls.some((c) => c[0].data.botPaused === true);
const rows = () => m.list.mock.calls.at(-1)![0].rows as { id: string; title: string }[];

beforeEach(() => {
  vi.clearAllMocks();
  m.conversation.mockResolvedValue({
    id: "c", botId: "b", pendingSlotAt: null, botPaused: false, botMemory: null, assignedToId: null, customerName: "Ana", customerPhone: "51999",
    contact: { id: "ct", fullName: "Ana", phone: "51999", jobTitle: null, email: null },
    bot: {
      organizationId: "o", aiQualificationEnabled: true, aiTestPhone: null, whatsappConnection: { verified: true, phoneNumberId: "p", accessToken: "t" },
      organization: { name: "Acme", timezone: "America/Lima", parent: null, bookingDays: [1], bookingStartHour: 9, bookingEndHour: 18, bookingDurationMinutes: 30 },
    },
  });
  m.meeting.mockResolvedValue(null);
  m.text.mockResolvedValue({ messageId: "w" });
  m.list.mockResolvedValue({ messageId: "w" });
  m.days.mockResolvedValue(["04", "05", "06", "07", "08"].map((d) => ({ dateKey: `2027-01-${d}`, label: `día ${d}` })));
  answer();
});

describe("tope de mensajes", () => {
  it("el lead que contesta con los horarios a la vista no se corta aunque ya hubo 12 mensajes", async () => {
    history([...talk(11), msg("BOT", "¿Agendamos una reunión?"), msg("CUSTOMER", "sí"), msg("BOT", LIST), msg("CUSTOMER", "el martes")]);
    await runQualificationTurn("c");
    expect(paused()).toBe(false);
    expect(m.text.mock.calls[0][0].body).toBe("Dale 🙂");
  });

  it("el que acepta la reunión justo en el mensaje 12 recibe la lista", async () => {
    history([...talk(11), msg("BOT", "¿Agendamos una reunión?"), msg("CUSTOMER", "sí, dale")]);
    answer({ listo_para_agendar: true });
    await runQualificationTurn("c");
    expect(paused()).toBe(false);
    expect(m.list).toHaveBeenCalledTimes(1);
  });

  it("una charla que no avanza se sigue cortando a los 12", async () => {
    history(talk(12));
    await runQualificationTurn("c");
    expect(paused()).toBe(true);
    expect(m.model).not.toHaveBeenCalled();
  });

  it("también hay un máximo después de la lista y mientras se insiste con la invitación", async () => {
    history([msg("BOT", LIST), ...talk(12)]);
    await runQualificationTurn("c");
    expect(paused()).toBe(true);
    vi.clearAllMocks();
    history([...talk(15), msg("BOT", "¿Agendamos una reunión?"), msg("CUSTOMER", "mmm")]);
    await runQualificationTurn("c");
    expect(paused()).toBe(true);
  });
});

describe("si el bot promete los horarios, la lista sale", () => {
  const offer = msg("BOT", "La coordinamos según los horarios disponibles. ¿Quieres que te pase las opciones?");
  const promise = "Perfecto 😊 Te paso los horarios disponibles 👇";

  it("el cliente acepta «¿Quieres que te pase las opciones?»", async () => {
    history([offer, msg("CUSTOMER", "Claro")]);
    answer({ respuesta: "Genial 😊", listo_para_agendar: true });
    await runQualificationTurn("c");
    expect(m.list).toHaveBeenCalledTimes(1);
  });

  it("aunque el modelo no marque listo_para_agendar", async () => {
    history([msg("BOT", "¿Seguimos?"), msg("CUSTOMER", "Claro")]);
    answer({ respuesta: promise });
    await runQualificationTurn("c");
    expect(m.text.mock.calls[0][0].body).toBe(promise);
    expect(m.list).toHaveBeenCalledTimes(1);
  });

  it("«No me mandaste los horarios» → «Te los vuelvo a enviar» manda la lista", async () => {
    history([msg("BOT", "¿Pudiste revisar los horarios disponibles?"), msg("CUSTOMER", "No me mandaste los horarios")]);
    answer({ respuesta: "Te los vuelvo a enviar ahora 👇" });
    await runQualificationTurn("c");
    expect(m.list).toHaveBeenCalledTimes(1);
  });

  it("con una reunión pendiente no los promete; las pasadas no cuentan", async () => {
    history([offer, msg("CUSTOMER", "Claro")]);
    answer({ respuesta: promise, listo_para_agendar: true });
    m.meeting.mockResolvedValue({ id: "r" });
    await runQualificationTurn("c");
    expect(m.list).not.toHaveBeenCalled();
    expect(m.text.mock.calls.map((c) => c[0].body)).toEqual([expect.stringContaining("Ya tienes una reunión agendada")]);
    expect(m.meeting.mock.calls[0][0].where.scheduledAt.gte).toBeInstanceOf(Date);
  });

  it("una pregunta de calificación no manda la lista aunque el modelo se apure", async () => {
    history([msg("BOT", "¿Cómo manejan los horarios de tu personal?"), msg("CUSTOMER", "En Excel")]);
    answer({ respuesta: "Entiendo. ¿Qué problema les genera?", listo_para_agendar: true });
    await runQualificationTurn("c");
    expect(m.list).not.toHaveBeenCalled();
  });
});

describe("opciones que ve el lead", () => {
  it("si el modelo copia «[Lista de días]…», ese texto no sale y se manda la lista real con 2 días", async () => {
    history([msg("BOT", "¿Agendamos una reunión?"), msg("CUSTOMER", "sí")]);
    answer({ respuesta: "Perfecto 😊\n[Lista de días] lunes 4/1 · martes 5/1 · miércoles 6/1" });
    await runQualificationTurn("c");
    expect(m.text.mock.calls.map((c) => c[0].body)).toEqual(["Perfecto 😊"]);
    expect(rows().map((r) => r.id)).toEqual(["day:2027-01-04", "day:2027-01-05", "day:otros@2"]);
  });

  it("el modelo no ve las opciones de listas anteriores, ni las del formato viejo", async () => {
    history([msg("BOT", "[Lista de días] lunes 4/1 · martes 5/1"), msg("BOT", LIST), msg("CUSTOMER", "hola")]);
    await runQualificationTurn("c");
    const conversation = (m.model.mock.calls[0][0].input as string).split("CONVERSACIÓN DE WHATSAPP")[1];
    expect(conversation).not.toMatch(/Lista de|martes/);
    expect(conversation).toContain("Sistema: ya se le envió");
  });

  it("«Ver otros días» trae los 2 siguientes", async () => {
    await sendHourList("c", "otros@2");
    expect(rows().map((r) => r.id)).toEqual(["day:2027-01-06", "day:2027-01-07", "day:otros@4"]);
    expect(m.saved.mock.calls[0][0].data.content).toBe("📅 ¿Qué día te queda mejor para la reunión?\n• día 06\n• día 07\n• Ver otros días");
  });

  it("horarios: uno a la mañana y otro a la tarde, y «Ver más horarios»", async () => {
    // 9:00, 9:30, 15:00 en Lima
    m.slots.mockResolvedValue(["14:00", "14:30", "20:00"].map((h) => ({ label: "", date: new Date(`2027-01-04T${h}:00Z`) })));
    await sendHourList("c", "2027-01-04");
    expect(rows().map((r) => r.id)).toEqual(["slot:2027-01-04T14:00:00.000Z", "slot:2027-01-04T20:00:00.000Z", "day:2027-01-04@2"]);
    await sendHourList("c", "2027-01-04@2");
    expect(rows().map((r) => r.id)).toEqual(["slot:2027-01-04T14:30:00.000Z", "day:2027-01-04@0"]);
  });
});
