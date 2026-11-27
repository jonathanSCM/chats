import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  org: vi.fn(),
  connected: vi.fn(),
  userUpdate: vi.fn(),
  userCancel: vi.fn(),
  orgUpdate: vi.fn(),
  orgCancel: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: { organization: { findUnique: m.org } } }));
vi.mock("@/server/services/google-calendar", () => ({ updateMeetEvent: m.orgUpdate, cancelMeetEvent: m.orgCancel }));
vi.mock("@/server/services/google-calendar-user", () => ({
  hasGoogleCalendarConnected: m.connected,
  updateUserMeetEvent: m.userUpdate,
  cancelUserMeetEvent: m.userCancel,
}));

import { cancelCalendarEvent, rescheduleCalendarEvent } from "./meeting-calendar";

const personal = { organizationId: "org", googleEventId: "ev", googleCalendarOwnerId: "mariana", googleCalendarId: "proshop" };
const shared = { organizationId: "org", googleEventId: "ev", googleCalendarOwnerId: null, googleCalendarId: null };
const change = { scheduledAt: new Date("2026-12-01T15:00:00Z"), durationMinutes: 30 };

beforeEach(() => {
  vi.clearAllMocks();
  m.connected.mockResolvedValue(true);
  m.org.mockResolvedValue({ googleCalendarId: "cal-org" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("cambios del CRM hacia Google", () => {
  it("una cita en el calendario de una persona se cambia y cancela ALLÍ (no en el compartido)", async () => {
    expect(await rescheduleCalendarEvent(personal, change)).toEqual({ error: null });
    expect(await cancelCalendarEvent(personal)).toEqual({ error: null });
    expect(m.userUpdate).toHaveBeenCalledWith(expect.objectContaining({ userId: "mariana", calendarId: "proshop", eventId: "ev" }));
    expect(m.userCancel).toHaveBeenCalledWith({ userId: "mariana", eventId: "ev", calendarId: "proshop" });
    expect(m.orgUpdate).not.toHaveBeenCalled();
    expect(m.orgCancel).not.toHaveBeenCalled();
  });

  it("las del calendario compartido siguen como antes", async () => {
    await rescheduleCalendarEvent(shared, change);
    await cancelCalendarEvent(shared);
    expect(m.orgUpdate).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "cal-org" }));
    expect(m.orgCancel).toHaveBeenCalledWith({ calendarId: "cal-org", eventId: "ev" });
  });

  it("si no se puede llegar a Google se informa, para no dar por hecho el cambio", async () => {
    m.connected.mockResolvedValue(false);
    expect((await cancelCalendarEvent(personal)).error).toMatch(/no está conectada/);
    m.connected.mockResolvedValue(true);
    m.userUpdate.mockRejectedValue(new Error("500"));
    expect((await rescheduleCalendarEvent(personal, change)).error).toMatch(/no se cambió/);
  });

  it("sin evento no hace nada", async () => {
    expect(await cancelCalendarEvent({ ...personal, googleEventId: null })).toEqual({ error: null });
    expect(m.userCancel).not.toHaveBeenCalled();
  });
});
