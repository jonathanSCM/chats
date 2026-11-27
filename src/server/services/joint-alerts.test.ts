import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ claim: vi.fn(), bot: vi.fn(), members: vi.fn(), mail: vi.fn(), push: vi.fn() }));

vi.mock("@/server/db/client", () => ({
  prisma: { meetingTeam: { updateMany: m.claim }, bot: { findUnique: m.bot }, organizationMembership: { findMany: m.members } },
}));
vi.mock("@/server/services/mailer", () => ({ sendMail: m.mail }));
vi.mock("@/server/services/push", () => ({ sendPushToUser: m.push }));
vi.mock("@/server/services/google-calendar-user", () => ({ getUserBusy: vi.fn(), isRevokedGrantError: () => false, CalendarBusyError: class {} }));

import { alertJointTeam } from "./joint-alerts";

const team = { ownerUserId: "mariana", memberUserIds: ["ivan"], durationMinutes: 30, minSlots: 3, horizonDays: 14, ownerTimezone: "America/Lima" };
const ok = (n: number) => ({ status: "ok" as const, team, warnings: [], slots: Array.from({ length: n }, () => new Date()) });
const NOW = new Date("2026-11-27T12:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  m.claim.mockResolvedValue({ count: 1 });
  m.bot.mockResolvedValue({ name: "Perú", organizationId: "org" });
  m.members.mockResolvedValue([{ userId: "mariana", user: { email: "m@x.com" } }, { userId: "ivan", user: { email: "i@x.com" } }]);
  m.mail.mockResolvedValue(undefined);
  m.push.mockResolvedValue(undefined);
});

describe("avisos al equipo de reunión", () => {
  it("calendario desconectado: avisa a los dos, diciendo de quién es", async () => {
    await alertJointTeam("bot", { status: "unavailable", team, problems: [{ userId: "ivan", name: "Iván", reason: "calendar_disconnected" }] }, NOW);
    expect(m.mail.mock.calls.map((c) => c[0].to)).toEqual(["m@x.com", "i@x.com"]);
    expect(m.mail.mock.calls[0][0].text).toContain("Iván: su Google Calendar se desconectó");
    expect(m.push).toHaveBeenCalledTimes(2);
  });

  it("menos horarios que el mínimo avisa; con suficientes o desactivado no", async () => {
    await alertJointTeam("bot", ok(2), NOW);
    expect(m.mail.mock.calls[0][0].text).toContain("próximos 14 días quedan 2 horarios");
    vi.clearAllMocks();
    await alertJointTeam("bot", ok(3), NOW);
    await alertJointTeam("bot", { status: "disabled" }, NOW);
    expect(m.claim).not.toHaveBeenCalled();
    expect(m.mail).not.toHaveBeenCalled();
  });

  it("el mismo aviso no se repite antes de 24 h", async () => {
    m.claim.mockResolvedValue({ count: 0 });
    await alertJointTeam("bot", ok(0), NOW);
    expect(m.mail).not.toHaveBeenCalled();
    expect(m.claim.mock.calls[0][0].where.OR).toContainEqual({ alertSentAt: { lt: new Date("2026-11-26T12:00:00Z") } });
  });

  it("un correo que falla no impide avisar a los demás ni rompe a quien llama", async () => {
    m.mail.mockRejectedValueOnce(new Error("resend"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(alertJointTeam("bot", ok(1), NOW)).resolves.toBeUndefined();
    expect(m.mail).toHaveBeenCalledTimes(2);
  });
});
