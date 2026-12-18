import { beforeEach, describe, expect, it, vi } from "vitest";

/** Horarios en común: cada persona con su conexión, todos sus calendarios, y nada de horarios si falta alguien. */
const m = vi.hoisted(() => ({ team: vi.fn(), members: vi.fn(), accounts: vi.fn(), availability: vi.fn(), list: vi.fn(), freebusy: vi.fn(), meetings: vi.fn() }));

vi.mock("@/server/db/client", () => ({
  prisma: {
    meetingTeam: { findUnique: m.team },
    organizationMembership: { findMany: m.members },
    googleCalendarAccount: { findMany: m.accounts, findUnique: ({ where }: { where: { userId: string } }) => ({ id: where.userId, userId: where.userId, refreshToken: where.userId, accessToken: "a", tokenExpiresAt: new Date() }), update: vi.fn() },
    userAvailability: { findMany: m.availability },
    meeting: { findMany: m.meetings },
  },
}));
vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: class {
        who = "";
        setCredentials(c: { refresh_token: string }) { this.who = c.refresh_token; }
        on() {}
      },
    },
    calendar: ({ auth }: { auth: { who: string } }) => ({
      calendarList: { list: (args: unknown) => m.list(auth.who, args) },
      freebusy: { query: (args: unknown) => m.freebusy(auth.who, args) },
    }),
  },
}));

import { getJointAvailability } from "./joint-availability";

const NOW = new Date("2026-11-27T12:00:00Z");
const weekly = [{ day: 1, start: "09:00", end: "11:00" }];
type Query = { requestBody: { items: { id: string }[] } };
const answer = (args: Query, busy: Record<string, { start: string; end: string }[]> = {}) => ({
  data: { calendars: Object.fromEntries(args.requestBody.items.map(({ id }) => [id, { busy: busy[id] ?? [] }])) },
});

beforeEach(() => {
  vi.clearAllMocks();
  m.meetings.mockResolvedValue([]);
  process.env.GOOGLE_CALENDAR_CLIENT_ID = "id";
  process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "secret";
  m.team.mockResolvedValue({
    enabled: true, ownerUserId: "mariana", memberUserIds: ["ivan"], durationMinutes: 30, bufferMinutes: 15, leadHours: 24, horizonDays: 4, minSlots: 3,
    bot: { organizationId: "org" },
  });
  m.members.mockResolvedValue([{ userId: "mariana", user: { name: "Mariana" } }, { userId: "ivan", user: { name: "Iván" } }]);
  m.accounts.mockResolvedValue([{ userId: "mariana", destinationCalendarId: "proshop" }, { userId: "ivan", destinationCalendarId: null }]);
  m.availability.mockResolvedValue(["mariana", "ivan"].map((userId) => ({ userId, timezone: "America/Lima", weekly, blockedDates: [] })));
  m.list.mockImplementation(async (who: string) => ({ data: { items: [{ id: `${who}-primary`, primary: true }, { id: `${who}-otro`, summary: "Otro" }] } }));
  m.freebusy.mockImplementation(async (_who: string, args: Query) => answer(args));
});

describe("getJointAvailability", () => {
  it("descuenta las reuniones del CRM aunque aún no estén en Google", async () => {
    m.meetings.mockResolvedValue([{ scheduledAt: new Date("2026-11-30T14:00:00Z"), durationMinutes: 30 }]);
    const res = await getJointAvailability("bot", NOW);
    expect(res.status === "ok" && res.slots.map((s) => s.toISOString())).toEqual(["2026-11-30T14:45:00.000Z", "2026-11-30T15:30:00.000Z"]);
  });
  it("consulta todos los calendarios de cada persona con su conexión y resta lo ocupado", async () => {
    m.freebusy.mockImplementation(async (_who: string, args: Query) =>
      answer(args, { "ivan-otro": [{ start: "2026-11-30T14:00:00Z", end: "2026-11-30T14:30:00Z" }] }),
    );
    const res = await getJointAvailability("bot", NOW);
    expect(res.status).toBe("ok");
    expect(res.status === "ok" && res.slots.map((s) => s.toISOString())).toEqual(["2026-11-30T14:45:00.000Z", "2026-11-30T15:30:00.000Z"]);
    expect(m.freebusy.mock.calls.map(([who, args]) => [who, (args as Query).requestBody.items.map((i) => i.id)])).toEqual([
      ["mariana", ["mariana-primary", "mariana-otro"]],
      ["ivan", ["ivan-primary", "ivan-otro"]],
    ]);
  });

  it("con una sola persona (quien organiza) revisa todos SUS calendarios y no ofrece lo que tiene ocupado", async () => {
    m.team.mockResolvedValue({
      enabled: true, ownerUserId: "mariana", memberUserIds: [], durationMinutes: 30, bufferMinutes: 15, leadHours: 24, horizonDays: 4, minSlots: 3,
      bot: { organizationId: "org" },
    });
    m.freebusy.mockImplementation(async (_who: string, args: Query) =>
      answer(args, { "mariana-otro": [{ start: "2026-11-30T14:00:00Z", end: "2026-11-30T14:30:00Z" }] }),
    );
    const res = await getJointAvailability("bot", NOW);
    expect(res.status === "ok" && res.slots.map((s) => s.toISOString())).toEqual(["2026-11-30T14:45:00.000Z", "2026-11-30T15:30:00.000Z"]);
    expect(m.freebusy).toHaveBeenCalledTimes(1);
  });

  it("más de 50 calendarios se consultan en tandas", async () => {
    m.list.mockImplementation(async (who: string) => ({ data: { items: Array.from({ length: 51 }, (_, i) => ({ id: `${who}-${i}` })) } }));
    await getJointAvailability("bot", NOW);
    expect(m.freebusy).toHaveBeenCalledTimes(4);
  });

  it("desactivado no consulta nada", async () => {
    m.team.mockResolvedValue({ enabled: false });
    expect(await getJointAvailability("bot", NOW)).toEqual({ status: "disabled" });
    expect(m.list).not.toHaveBeenCalled();
  });

  const problems = async () => {
    const res = await getJointAvailability("bot", NOW);
    expect(res).not.toHaveProperty("slots");
    return res.status === "unavailable" ? res.problems.map((p) => `${p.userId}:${p.reason}`) : [];
  };

  it("sin conexión, sin destino de quien organiza o sin franjas: no hay horarios y se dice quién", async () => {
    m.accounts.mockResolvedValue([{ userId: "mariana", destinationCalendarId: null }]);
    expect(await problems()).toEqual(["mariana:no_destination", "ivan:calendar_not_connected"]);
  });

  it("alguien que salió de la organización o no definió franjas bloquea los horarios", async () => {
    m.members.mockResolvedValue([{ userId: "mariana", user: { name: "Mariana" } }]);
    m.availability.mockResolvedValue([]);
    expect(await problems()).toEqual(["mariana:no_availability", "ivan:not_member"]);
  });

  it("conexión revocada: se marca como desconectado", async () => {
    m.list.mockImplementation(async (who: string) => {
      if (who === "ivan") throw new Error("invalid_grant");
      return { data: { items: [{ id: "x" }] } };
    });
    expect(await problems()).toEqual(["ivan:calendar_disconnected"]);
  });

  it("un calendario ajeno de solo lectura que falla se omite con aviso; no bloquea", async () => {
    m.list.mockImplementation(async (who: string) => ({
      data: { items: [{ id: `${who}-primary`, primary: true, accessRole: "owner" }, { id: `${who}-feriados`, summary: "Feriados", accessRole: "reader" }] },
    }));
    m.freebusy.mockImplementation(async (who: string, args: Query) =>
      who === "ivan" ? { data: { calendars: { "ivan-primary": { busy: [] }, "ivan-feriados": { errors: [{ reason: "notFound" }] } } } } : answer(args),
    );
    const res = await getJointAvailability("bot", NOW);
    expect(res.status === "ok" && res.slots.length).toBe(3);
    expect(res.status === "ok" && res.warnings).toEqual([{ userId: "ivan", name: "Iván", calendar: "Feriados" }]);
  });

  it("si falla el principal sí se bloquea, aunque venga como solo lectura", async () => {
    m.list.mockResolvedValue({ data: { items: [{ id: "p", primary: true, accessRole: "reader", summary: "Principal" }] } });
    m.freebusy.mockResolvedValue({ data: { calendars: { p: { errors: [{ reason: "internalError" }] } } } });
    expect(await problems()).toEqual(["mariana:calendar_error", "ivan:calendar_error"]);
  });

  it("un calendario propio que no responde impide ofrecer horarios (no se ofrece a ciegas)", async () => {
    m.freebusy.mockImplementation(async (who: string, args: Query) =>
      who === "ivan" ? { data: { calendars: { "ivan-primary": { busy: [] }, "ivan-otro": { errors: [{ reason: "notFound" }] } } } } : answer(args),
    );
    const res = await getJointAvailability("bot", NOW);
    expect(res.status === "unavailable" && res.problems[0]).toMatchObject({ reason: "calendar_error", detail: expect.stringContaining("Otro") });
  });
});
