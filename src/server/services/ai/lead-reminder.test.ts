import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ load: vi.fn(), say: vi.fn(), days: vi.fn(), state: vi.fn(), messages: vi.fn(), meeting: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/server/db/client", () => ({
  prisma: { conversation: { findUnique: m.state }, message: { findMany: m.messages }, meeting: { findFirst: m.meeting } },
}));
vi.mock("@/server/jobs/queue", () => ({ enqueueOrReschedule: m.enqueue }));
vi.mock("./qualification-bot", () => ({ loadConversation: m.load, sendAndSave: m.say, sendDayList: m.days }));

import { listRecord } from "@/lib/bot-guards";
import { REMINDER_TEXT } from "@/lib/lead-reminder";
import { scheduleLeadReminder, sendLeadReminder } from "./lead-reminder";

const NOW = new Date("2027-01-06T16:00:00Z"); // 11:00 en Lima
const conversation = (over = {}) => ({
  id: "c", botPaused: false, aiQualificationEnabled: true, aiTestPhone: null, customerPhone: "51999", pendingSlotAt: null, timezone: "America/Lima", contact: { id: "ct" }, ...over,
});
const lastBot = (content: string) =>
  m.messages.mockImplementation(async () => [
    { role: "BOT", content, createdAt: new Date("2027-01-05T20:01:00Z") },
    { role: "CUSTOMER", content: "hola", createdAt: new Date("2027-01-05T20:00:00Z") },
  ]);
const silent = () => {
  expect(m.say).not.toHaveBeenCalled();
  expect(m.days).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  m.load.mockResolvedValue(conversation());
  m.state.mockResolvedValue({ blocked: false, status: "OPEN" });
  m.meeting.mockResolvedValue(null);
  lastBot("¿A qué se dedican?");
});

describe("sendLeadReminder", () => {
  it("le escribe al que dejó una pregunta sin contestar", async () => {
    await sendLeadReminder("c", NOW);
    expect(m.say).toHaveBeenCalledWith(expect.objectContaining({ id: "c" }), REMINDER_TEXT.question);
  });

  it("al que no eligió horario le manda la lista actualizada", async () => {
    lastBot(listRecord("¿Qué día?", ["lunes"]));
    await sendLeadReminder("c", NOW);
    expect(m.days).toHaveBeenCalledWith("c", 0, REMINDER_TEXT.schedule);
    expect(m.say).not.toHaveBeenCalled();
  });

  it.each([
    ["el bot está pausado", { botPaused: true }],
    ["el bot está apagado", { aiQualificationEnabled: false }],
    ["el bot solo atiende a un teléfono de prueba", { aiTestPhone: "1" }],
    ["falta solo su correo", { pendingSlotAt: NOW }],
  ])("no escribe si %s", async (_, over) => {
    m.load.mockResolvedValue(conversation(over));
    await sendLeadReminder("c", NOW);
    silent();
  });

  it("no escribe si está bloqueado, archivado o ya tiene reunión", async () => {
    m.state.mockResolvedValueOnce({ blocked: true, status: "OPEN" });
    await sendLeadReminder("c", NOW);
    m.state.mockResolvedValueOnce({ blocked: false, status: "CLOSED" });
    await sendLeadReminder("c", NOW);
    m.meeting.mockResolvedValueOnce({ id: "r" });
    await sendLeadReminder("c", NOW);
    silent();
  });
});

it("hay un solo aviso por conversación y no se reintenta", async () => {
  await scheduleLeadReminder("c", "America/Lima");
  expect(m.enqueue.mock.calls[0][0]).toMatchObject({ type: "bot_lead_reminder", uniqueKey: "bot_lead_reminder:c", maxAttempts: 1 });
});
