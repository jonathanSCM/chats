import { beforeEach, describe, expect, it, vi } from "vitest";

/** Calendario de destino: dónde se crean, editan y cancelan las reuniones de cada persona, y qué calendario se sincroniza. */
const m = vi.hoisted(() => ({
  account: vi.fn(),
  update: vi.fn(),
  user: vi.fn(),
  list: vi.fn(),
  insert: vi.fn(),
  patch: vi.fn(),
  remove: vi.fn(),
  events: vi.fn(),
  watch: vi.fn(),
  stop: vi.fn(),
}));

vi.mock("@/server/db/client", () => ({
  prisma: { googleCalendarAccount: { findUnique: m.account, update: m.update }, user: { findUnique: m.user } },
}));
vi.mock("googleapis", () => ({
  google: {
    auth: { OAuth2: class { setCredentials() {} on() {} } },
    calendar: () => ({
      calendarList: { list: m.list },
      events: { insert: m.insert, patch: m.patch, delete: m.remove, list: m.events, watch: m.watch },
      channels: { stop: m.stop },
    }),
  },
}));

import {
  cancelUserMeetEvent,
  createUserMeetEvent,
  listWritableCalendars,
  missingCalendarScopes,
  setDestinationCalendar,
  updateUserMeetEvent,
} from "./google-calendar-user";

const G = "https://www.googleapis.com/auth/";
const account = (destinationCalendarId: string | null) => ({
  id: "acc",
  userId: "u1",
  refreshToken: "r",
  accessToken: "a",
  tokenExpiresAt: new Date(),
  destinationCalendarId,
  watchChannelId: "ch",
  watchResourceId: "res",
});
const when = new Date("2026-12-01T15:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GOOGLE_CALENDAR_CLIENT_ID = "id";
  process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "secret";
  process.env.NEXTAUTH_URL = "https://crm.test";
  m.account.mockResolvedValue(account("proshop@group"));
  m.user.mockResolvedValue({ organization: { timezone: "America/Lima" } });
  m.update.mockResolvedValue({});
  m.insert.mockResolvedValue({ data: { id: "ev1", hangoutLink: "https://meet.google.com/x" } });
  m.patch.mockResolvedValue({});
  m.remove.mockResolvedValue({});
  m.stop.mockResolvedValue({});
  m.watch.mockResolvedValue({ data: { resourceId: "res2", expiration: String(Date.now() + 1000) } });
  m.events.mockResolvedValue({ data: { items: [], nextSyncToken: "sync" } });
  m.list
    .mockResolvedValueOnce({ data: { items: [{ id: "yo@x.com", summary: "yo@x.com", primary: true }], nextPageToken: "2" } })
    .mockResolvedValueOnce({ data: { items: [{ id: "proshop@group", summary: "ProShop" }, { id: "otro@group", summary: "Equipo", summaryOverride: "Mi equipo" }] } });
});

describe("permisos concedidos", () => {
  it("los tres acotados o el completo bastan; si falta uno se dice cuál", () => {
    expect(missingCalendarScopes(`${G}calendar ${G}userinfo.email`)).toEqual([]);
    expect(missingCalendarScopes(`${G}calendar.events ${G}calendar.freebusy ${G}calendar.calendarlist.readonly`)).toEqual([]);
    expect(missingCalendarScopes(`${G}calendar.events ${G}userinfo.email`)).toEqual([`${G}calendar.calendarlist.readonly`, `${G}calendar.freebusy`]);
    expect(missingCalendarScopes(undefined)).toEqual([]);
  });
});

describe("lista y elección del calendario", () => {
  it("lista solo donde puede escribir, de todas las páginas, con el principal bajo su identificador real", async () => {
    expect(await listWritableCalendars("u1")).toEqual([
      { id: "yo@x.com", name: "Mi calendario principal (yo@x.com)" },
      { id: "otro@group", name: "Mi equipo" },
      { id: "proshop@group", name: "ProShop" },
    ]);
    expect(m.list.mock.calls[0][0]).toMatchObject({ minAccessRole: "writer" });
  });

  it("guarda el elegido y mueve la sincronización a ese calendario", async () => {
    await expect(setDestinationCalendar("u1", "proshop@group")).resolves.toEqual({ id: "proshop@group", name: "ProShop" });
    expect(m.stop).toHaveBeenCalled();
    expect(m.update.mock.calls[0][0].data).toMatchObject({ destinationCalendarId: "proshop@group", destinationCalendarName: "ProShop", syncToken: null });
    expect(m.watch.mock.calls[0][0].calendarId).toBe("proshop@group");
    expect(m.events.mock.calls[0][0].calendarId).toBe("proshop@group");
  });

  it("rechaza un calendario donde no puede escribir, sin tocar nada", async () => {
    await expect(setDestinationCalendar("u1", "ajeno@group")).rejects.toThrow(/no está disponible/);
    expect(m.update).not.toHaveBeenCalled();
    expect(m.stop).not.toHaveBeenCalled();
  });
});

describe("reuniones", () => {
  const create = () => createUserMeetEvent({ userId: "u1", summary: "Demo", scheduledAt: when, durationMinutes: 30 });

  it("se crean en el calendario de destino y devuelven en cuál quedaron", async () => {
    await expect(create()).resolves.toMatchObject({ eventId: "ev1", calendarId: "proshop@group" });
    expect(m.insert.mock.calls[0][0].calendarId).toBe("proshop@group");
  });

  it("sin destino elegido siguen yendo al principal, como antes", async () => {
    m.account.mockResolvedValue(account(null));
    await expect(create()).resolves.toMatchObject({ calendarId: "primary" });
  });

  it("editar y cancelar usan el calendario donde quedó el evento, no el destino actual", async () => {
    await updateUserMeetEvent({ userId: "u1", eventId: "ev1", calendarId: "viejo@group", scheduledAt: when, durationMinutes: 30 });
    await cancelUserMeetEvent({ userId: "u1", eventId: "ev1", calendarId: "viejo@group" });
    expect(m.patch.mock.calls[0][0].calendarId).toBe("viejo@group");
    expect(m.remove.mock.calls[0][0].calendarId).toBe("viejo@group");
  });

  it("las reuniones de antes (sin calendario guardado) se cancelan en el principal", async () => {
    await cancelUserMeetEvent({ userId: "u1", eventId: "ev0", calendarId: null });
    expect(m.remove.mock.calls[0][0].calendarId).toBe("primary");
  });
});
