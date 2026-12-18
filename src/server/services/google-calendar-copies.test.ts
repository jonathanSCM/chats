import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  account: vi.fn(),
  accountDelete: vi.fn(),
  copies: vi.fn(),
  copiesDeleteMany: vi.fn(),
  get: vi.fn(),
  insert: vi.fn(),
  patch: vi.fn(),
  update: vi.fn(),
  del: vi.fn(),
}));

vi.mock("@/server/db/client", () => ({
  prisma: {
    googleCalendarAccount: { findUnique: m.account, delete: m.accountDelete, update: vi.fn() },
    meetingMemberCopy: { findMany: m.copies, deleteMany: m.copiesDeleteMany },
    user: { findUnique: vi.fn().mockResolvedValue({ organization: { timezone: "America/Lima" } }) },
  },
}));
vi.mock("googleapis", () => ({
  google: {
    auth: { OAuth2: class { setCredentials() {} on() {} } },
    calendar: () => ({ events: { get: m.get, insert: m.insert, patch: m.patch, update: m.update, delete: m.del } }),
  },
}));

import { createUserMeetEvent, disconnectGoogleCalendar, saveUserCopy, userHasEvent } from "./google-calendar-user";

const googleError = (code: number) => Object.assign(new Error(`google ${code}`), { code });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.GOOGLE_CALENDAR_CLIENT_ID = "id";
  process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "secret";
  m.account.mockResolvedValue({ id: "a", userId: "mariana", refreshToken: "r", accessToken: "a", tokenExpiresAt: new Date(), destinationCalendarId: "proshop" });
  m.accountDelete.mockResolvedValue({});
  m.copies.mockResolvedValue([]);
  m.copiesDeleteMany.mockResolvedValue({});
});

describe("equipo en la cita, sin correo de invitación", () => {
  const base = { userId: "mariana", summary: "Reunión", scheduledAt: new Date("2026-12-15T19:00:00Z"), durationMinutes: 30 };

  it("al cliente le llega el correo; al equipo se lo agrega después, ya aceptado y sin avisos", async () => {
    m.insert.mockResolvedValue({ data: { id: "ev1", attendees: [{ email: "lead@x.com" }] } });
    m.patch.mockResolvedValue({});
    await createUserMeetEvent({ ...base, attendeeEmails: ["lead@x.com"], silentAttendeeEmails: ["ivan@g.com"] });

    expect(m.insert.mock.calls[0][0].sendUpdates).toBe("all");
    expect(m.insert.mock.calls[0][0].requestBody.attendees).toEqual([{ email: "lead@x.com" }]);
    expect(m.patch).toHaveBeenCalledWith({
      calendarId: "proshop",
      eventId: "ev1",
      sendUpdates: "none",
      requestBody: { attendees: [{ email: "lead@x.com" }, { email: "ivan@g.com", responseStatus: "accepted" }] },
    });
  });

  it("sin correo del cliente no se manda ningún correo", async () => {
    m.insert.mockResolvedValue({ data: { id: "ev1" } });
    m.patch.mockResolvedValue({});
    await createUserMeetEvent({ ...base, attendeeEmails: [], silentAttendeeEmails: ["ivan@g.com"] });
    expect(m.insert.mock.calls[0][0].sendUpdates).toBe("none");
    expect(m.patch.mock.calls[0][0].sendUpdates).toBe("none");
  });

  it("si no se pudo agregar al equipo se reintenta y la cita no se pierde", async () => {
    m.insert.mockResolvedValue({ data: { id: "ev1" } });
    m.patch.mockRejectedValue(new Error("500"));
    await expect(createUserMeetEvent({ ...base, silentAttendeeEmails: ["ivan@g.com"] })).resolves.toMatchObject({ eventId: "ev1" });
    expect(m.patch).toHaveBeenCalledTimes(2);
  });
});

describe("copias en el calendario de cada persona", () => {
  it("sabe si la persona ya tiene el evento (es invitada)", async () => {
    m.get.mockResolvedValueOnce({ data: { status: "confirmed" } });
    expect(await userHasEvent("ivan", "ev")).toBe(true);
    m.get.mockRejectedValueOnce(googleError(404));
    expect(await userHasEvent("ivan", "ev")).toBe(false);
    m.get.mockResolvedValueOnce({ data: { status: "cancelled" } });
    expect(await userHasEvent("ivan", "ev")).toBe(false);
    m.get.mockRejectedValueOnce(googleError(500));
    await expect(userHasEvent("ivan", "ev")).rejects.toThrow();
  });

  it("actualiza la copia; si no existe la crea con su id; si la borraron la restaura", async () => {
    m.patch.mockResolvedValueOnce({});
    await saveUserCopy("ana", "primary", "copia", { summary: "x" });
    expect(m.insert).not.toHaveBeenCalled();

    m.patch.mockRejectedValueOnce(googleError(404));
    await saveUserCopy("ana", "primary", "copia", { summary: "x" });
    expect(m.insert).toHaveBeenCalledWith({ calendarId: "primary", sendUpdates: "none", requestBody: { summary: "x", id: "copia" } });

    m.patch.mockRejectedValueOnce(googleError(410));
    m.insert.mockRejectedValueOnce(googleError(409));
    await saveUserCopy("ana", "primary", "copia", { summary: "x" });
    expect(m.update).toHaveBeenCalled();
  });

  it("al desconectar Google se quitan antes las copias de su calendario", async () => {
    m.copies.mockResolvedValue([{ calendarId: "primary", eventId: "copia" }]);
    m.del.mockResolvedValue({});
    await disconnectGoogleCalendar("mariana");
    expect(m.del).toHaveBeenCalledWith({ calendarId: "primary", eventId: "copia", sendUpdates: "none" });
    expect(m.copiesDeleteMany).toHaveBeenCalledWith({ where: { userId: "mariana" } });
    expect(m.accountDelete).toHaveBeenCalled();
  });
});
