import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  orgFind: vi.fn(),
  members: vi.fn(),
  copies: vi.fn(),
  upsert: vi.fn(),
  del: vi.fn(),
  meetings: vi.fn(),
  queryRaw: vi.fn(),
  has: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  calendarOf: vi.fn(),
  enabled: vi.fn(),
}));

vi.mock("@/server/db/client", () => ({
  prisma: {
    organization: { findUnique: m.orgFind },
    organizationMembership: { findMany: m.members },
    meetingMemberCopy: { findMany: m.copies, upsert: m.upsert, delete: m.del },
    meeting: { findMany: m.meetings },
    $queryRaw: m.queryRaw,
  },
}));
vi.mock("@/generated/prisma/client", () => ({ Prisma: { sql: (s: TemplateStringsArray) => s.join("?") } }));
vi.mock("@/server/services/google-calendar-user", () => ({
  userHasEvent: m.has,
  saveUserCopy: m.save,
  deleteUserCopy: m.remove,
  userCopyCalendarId: m.calendarOf,
  isGoogleCalendarOAuthEnabled: m.enabled,
}));

import { findOrgsNeedingCopies, resetCopiesBackoff, syncMemberCopies } from "./member-copies";
import { copyEventId } from "@/lib/member-copies";

const person = (userId: string, connected = true) => ({ userId, user: { googleCalendarAccount: connected ? { userId } : null } });
const soon = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
const meeting = (extra: object = {}) => ({
  id: "m1",
  title: "Reunión de diagnóstico — Alarcón",
  scheduledAt: soon,
  durationMinutes: 30,
  meetingUrl: "https://meet.google.com/abc",
  location: null,
  opportunityId: "opp1",
  googleEventId: "ev1",
  googleCalendarOwnerId: "mariana",
  updatedAt: new Date(Date.now() - 1000),
  googleCalendarOwner: { name: "Mariana" },
  opportunity: { assignedToId: null, contact: { fullName: "Alarcón" } },
  ...extra,
});
const copy = (userId: string, extra: object = {}) => ({
  id: `c-${userId}`,
  meetingId: "m1",
  userId,
  calendarId: "cal-" + userId,
  eventId: "ev-" + userId,
  hash: "h",
  syncedAt: new Date(),
  ...extra,
});
// La primera consulta de reuniones es la de "cuáles siguen vivas"; la segunda, las que hay que copiar.
const withMeetings = (upcoming: ReturnType<typeof meeting>[], aliveIds = upcoming.map((u) => u.id)) =>
  m.meetings.mockReset().mockResolvedValueOnce(aliveIds.map((id) => ({ id }))).mockResolvedValueOnce(upcoming);

beforeEach(() => {
  vi.clearAllMocks();
  resetCopiesBackoff();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  m.enabled.mockReturnValue(true);
  m.orgFind.mockResolvedValue({ suspended: false, timezone: "America/La_Paz" });
  m.members.mockResolvedValue([person("mariana"), person("ivan"), person("ana")]);
  m.copies.mockResolvedValue([]);
  m.has.mockResolvedValue(false);
  m.save.mockResolvedValue(undefined);
  m.remove.mockResolvedValue(undefined);
  m.calendarOf.mockImplementation(async (id: string) => (id === "ana" ? "ana-destino" : "primary"));
  withMeetings([meeting()]);
});

describe("copias de las reuniones del equipo", () => {
  it("continúa después de las primeras 200 reuniones ya sincronizadas", async () => {
    const first = Array.from({ length: 200 }, (_, i) => meeting({ id: `m${i}` }));
    m.members.mockResolvedValue([person("ana")]);
    m.copies.mockResolvedValue(first.map((m) => copy("ana", { meetingId: m.id })));
    m.meetings.mockReset()
      .mockResolvedValueOnce(first.map(({ id }) => ({ id })))
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce([meeting({ id: "next" })]);
    const result = await syncMemberCopies("org");
    expect(m.meetings.mock.calls[2][0]).toMatchObject({ cursor: { id: "m199" }, skip: 1 });
    expect(result.saved).toBe(1);
  });
  it("quien organiza y quien ya es invitado no reciben copia; los demás sí, en su calendario y sin bloquearles", async () => {
    m.has.mockImplementation(async (userId: string) => userId === "ivan");
    const result = await syncMemberCopies("org");

    expect(m.save).toHaveBeenCalledTimes(1);
    const [userId, calendarId, eventId, body] = m.save.mock.calls[0];
    expect([userId, calendarId, eventId]).toEqual(["ana", "ana-destino", copyEventId("m1", "ana")]);
    expect(body.transparency).toBe("transparent");
    expect(body.attendees).toBeUndefined();
    expect(body.summary).toBe("Reunión de diagnóstico — Alarcón");
    expect(m.has).not.toHaveBeenCalledWith("mariana", expect.anything());
    // se anota a los tres, para no volver a preguntarle a Google en cada pasada
    expect(m.upsert.mock.calls.map((c) => [c[0].create.userId, c[0].create.eventId === null])).toEqual([
      ["mariana", true],
      ["ivan", true],
      ["ana", false],
    ]);
    expect(result.saved).toBe(1);
  });

  it("a quien atiende ese cliente la copia sí le bloquea el horario", async () => {
    withMeetings([meeting({ opportunity: { assignedToId: "ana", contact: { fullName: "Alarcón" } }, googleEventId: null })]);
    await syncMemberCopies("org");
    const forAna = m.save.mock.calls.find((c) => c[0] === "ana")!;
    expect(forAna[3].transparency).toBe("opaque");
  });

  it("si ya está al día no habla con Google", async () => {
    m.copies.mockResolvedValue([copy("mariana", { eventId: null }), copy("ivan", { eventId: null }), copy("ana")]);
    withMeetings([meeting({ updatedAt: new Date(Date.now() - 60_000) })]);
    await syncMemberCopies("org");
    expect(m.save).not.toHaveBeenCalled();
    expect(m.has).not.toHaveBeenCalled();
  });

  it("si cambia la hora, se actualiza la misma copia", async () => {
    m.copies.mockResolvedValue([copy("ana", { syncedAt: new Date(Date.now() - 60_000), hash: "viejo" })]);
    m.members.mockResolvedValue([person("ana")]);
    await syncMemberCopies("org");
    expect(m.save).toHaveBeenCalledWith("ana", "cal-ana", "ev-ana", expect.anything());
  });

  it("una reunión cancelada o borrada quita las copias de todos", async () => {
    m.copies.mockResolvedValue([copy("ana"), copy("ivan"), copy("mariana", { eventId: null })]);
    withMeetings([], []);
    const result = await syncMemberCopies("org");
    expect(m.remove.mock.calls.map((c) => c[0])).toEqual(["ana", "ivan"]);
    expect(m.del).toHaveBeenCalledTimes(3);
    expect(result.removed).toBe(2);
  });

  it("quien deja la organización pierde sus copias", async () => {
    m.copies.mockResolvedValue([copy("ex")]);
    await syncMemberCopies("org");
    expect(m.remove).toHaveBeenCalledWith("ex", "cal-ex", "ev-ex");
    expect(m.del).toHaveBeenCalledWith({ where: { id: "c-ex" } });
  });

  it("los miembros sin Google conectado no se tocan", async () => {
    m.members.mockResolvedValue([person("ana", false)]);
    await syncMemberCopies("org");
    expect(m.save).not.toHaveBeenCalled();
    expect(m.has).not.toHaveBeenCalled();
  });

  it("si a una persona le falla Google, las demás igual reciben la suya y a ella se la espera", async () => {
    m.save.mockImplementation(async (userId: string) => {
      if (userId === "ivan") throw new Error("invalid_grant");
    });
    const result = await syncMemberCopies("org");
    expect(result.saved).toBe(1);
    withMeetings([meeting()]);
    m.save.mockClear();
    await syncMemberCopies("org");
    expect(m.save.mock.calls.map((c) => c[0])).not.toContain("ivan");
  });

  it("si nada salió bien, el trabajo falla para reintentarse", async () => {
    m.members.mockResolvedValue([person("ana")]);
    m.save.mockRejectedValue(new Error("500"));
    await expect(syncMemberCopies("org")).rejects.toThrow("500");
  });

  it("una organización suspendida no se toca, y sin Google configurado no hay nada pendiente", async () => {
    m.orgFind.mockResolvedValue({ suspended: true, timezone: "America/Lima" });
    expect(await syncMemberCopies("org")).toEqual({ saved: 0, removed: 0 });
    m.enabled.mockReturnValue(false);
    expect(await findOrgsNeedingCopies()).toEqual([]);
    expect(m.queryRaw).not.toHaveBeenCalled();
  });
});
