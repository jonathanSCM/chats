import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  find: vi.fn(), update: vi.fn(), get: vi.fn(), client: vi.fn(),
  load: vi.fn(), send: vi.fn(), inbound: vi.fn(), message: vi.fn(), bot: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({
  prisma: {
    meeting: { findUnique: m.find, updateMany: m.update },
    message: { findFirst: m.inbound, create: m.message },
  },
}));
vi.mock("@/server/services/google-calendar-user", () => ({ getCalendarForSync: m.client }));
vi.mock("@/server/services/ai/qualification-bot", () => ({ loadConversation: m.load, sendAndSave: m.send }));
vi.mock("@/server/services/meeting-bot", () => ({ scheduleMeetingBotJoin: m.bot }));
import { handleMeetingConference } from "./meeting-conference";

beforeEach(() => {
  vi.resetAllMocks();
  m.find.mockResolvedValue({ id: "m", organizationId: "org", googleEventId: "ev", googleCalendarId: "cal",
    googleCalendarOwnerId: "u", meetingUrl: null, status: "SCHEDULED", botEnabled: false });
  m.client.mockResolvedValue({ calendar: { events: { get: m.get } } });
  m.update.mockResolvedValue({ count: 1 });
});

describe("recuperación del enlace de Meet", () => {
  it("reintenta si Google aún no devuelve el enlace", async () => {
    m.get.mockResolvedValue({ data: {} });
    await expect(handleMeetingConference({ meetingId: "m" })).rejects.toThrow("todavía");
    expect(m.update).not.toHaveBeenCalled();
  });

  it("guarda el enlace y lo comparte en una conversación activa", async () => {
    m.get.mockResolvedValue({ data: { conferenceData: { entryPoints: [{ entryPointType: "video", uri: "https://meet.google.com/abc" }] } } });
    m.load.mockResolvedValue({ organizationId: "org", aiQualificationEnabled: true, botPaused: false });
    m.inbound.mockResolvedValue({ createdAt: new Date() });
    await handleMeetingConference({ meetingId: "m", conversationId: "c" });
    expect(m.get).toHaveBeenCalledWith({ calendarId: "cal", eventId: "ev" });
    expect(m.update).toHaveBeenCalledWith(expect.objectContaining({ data: { meetingUrl: "https://meet.google.com/abc" } }));
    expect(m.send).toHaveBeenCalledWith(expect.anything(), "Enlace de la reunión: https://meet.google.com/abc");
  });

  it("omite una reunión cancelada", async () => {
    m.find.mockResolvedValue({ status: "CANCELED" });
    await handleMeetingConference({ meetingId: "m" });
    expect(m.client).not.toHaveBeenCalled();
  });
});
