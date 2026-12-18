import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ session: vi.fn(), bot: vi.fn(), count: vi.fn(), team: vi.fn(), availability: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/auth/guards", () => ({ requireSession: m.session }));
vi.mock("@/server/db/client", () => ({
  prisma: {
    bot: { findUnique: m.bot },
    organizationMembership: { count: m.count },
    meetingTeam: { upsert: m.team },
    userAvailability: { upsert: m.availability },
  },
}));

import { saveMeetingTeamAction, saveMyAvailabilityAction } from "./meeting-availability";

const team = {
  botId: "bot-pe",
  enabled: true,
  ownerUserId: "mariana",
  memberUserIds: ["ivan", "ivan", "mariana"],
  durationMinutes: 30,
  bufferMinutes: 15,
  leadHours: 24,
  horizonDays: 14,
  minSlots: 3,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.session.mockResolvedValue({ user: { id: "mariana", role: "OWNER", organizationId: "org1" } });
  m.bot.mockResolvedValue({ organizationId: "org1" });
  m.count.mockResolvedValue(2);
});

describe("equipo de reunión", () => {
  it("guarda sin repetidos y sin contar dos veces a quien organiza", async () => {
    expect((await saveMeetingTeamAction(team)).error).toBeNull();
    expect(m.team.mock.calls[0][0].create).toMatchObject({ botId: "bot-pe", ownerUserId: "mariana", memberUserIds: ["ivan"] });
  });

  it("solo el dueño, solo números y personas de su organización", async () => {
    m.session.mockResolvedValueOnce({ user: { id: "x", role: "MEMBER", organizationId: "org1" } });
    expect((await saveMeetingTeamAction(team)).error).toMatch(/dueño/);
    m.bot.mockResolvedValueOnce({ organizationId: "otra" });
    expect((await saveMeetingTeamAction(team)).error).toMatch(/no encontrado/);
    m.count.mockResolvedValueOnce(1);
    expect((await saveMeetingTeamAction(team)).error).toMatch(/ya no pertenece/);
    expect(m.team).not.toHaveBeenCalled();
  });

  it("se puede activar solo con quien organiza (se revisa únicamente su agenda)", async () => {
    m.count.mockResolvedValue(1);
    expect((await saveMeetingTeamAction({ ...team, memberUserIds: [] })).error).toBeNull();
    expect(m.team.mock.calls[0][0].create).toMatchObject({ ownerUserId: "mariana", memberUserIds: [] });
  });

  it("los parámetros tienen límites", async () => {
    expect((await saveMeetingTeamAction({ ...team, durationMinutes: 5 })).error).toMatch(/duración mínima/);
    expect((await saveMeetingTeamAction({ ...team, horizonDays: Number.NaN })).error).toBeTruthy();
    expect(m.team).not.toHaveBeenCalled();
  });
});

describe("mi disponibilidad", () => {
  it("se guarda siempre para quien tiene la sesión", async () => {
    const res = await saveMyAvailabilityAction({ timezone: "America/Lima", weekly: [{ day: 1, start: "09:00", end: "12:00" }], blockedDates: [] });
    expect(res.error).toBeNull();
    expect(m.availability.mock.calls[0][0].where).toEqual({ userId: "mariana" });
  });

  it("no guarda datos inválidos", async () => {
    expect((await saveMyAvailabilityAction({ timezone: "Marte/Base", weekly: [], blockedDates: [] })).error).toMatch(/zona horaria/);
    expect((await saveMyAvailabilityAction({ timezone: "America/Lima", weekly: [{ day: 1, start: "12:00", end: "09:00" }], blockedDates: [] })).error).toBeTruthy();
    expect(m.availability).not.toHaveBeenCalled();
  });
});
