import { describe, expect, it } from "vitest";
import { buildCopy, copyEventId, copyWindowStart, type CopyMeeting } from "./member-copies";

const meeting: CopyMeeting = {
  id: "m1",
  title: "Reunión de diagnóstico — Alarcón",
  contactName: "Alarcón",
  scheduledAt: new Date("2026-12-15T19:00:00Z"),
  durationMinutes: 30,
  meetingUrl: "https://meet.google.com/abc-defg-hij",
  location: null,
  opportunityId: "opp1",
  organizerName: "Mariana",
};
const opts = { timeZone: "America/La_Paz", appUrl: "https://chats.proshop.lat/", busy: false };

describe("la copia en el calendario de cada persona", () => {
  it("lleva título, horario en la zona de la organización, quién organiza, el enlace y la ficha", () => {
    const e = buildCopy(meeting, opts);
    expect(e.summary).toBe("Reunión de diagnóstico — Alarcón");
    expect(e.start).toEqual({ dateTime: "2026-12-15T19:00:00.000Z", timeZone: "America/La_Paz" });
    expect(e.end.dateTime).toBe("2026-12-15T19:30:00.000Z");
    expect(e.description).toContain("Organiza: Mariana");
    expect(e.description).toContain("https://meet.google.com/abc-defg-hij");
    expect(e.description).toContain("https://chats.proshop.lat/dashboard/seguimiento?open=opp1");
  });

  it("sin título usa el nombre del contacto y sin nombre queda genérico (nunca el teléfono)", () => {
    expect(buildCopy({ ...meeting, title: null }, opts).summary).toBe("Reunión con Alarcón");
    expect(buildCopy({ ...meeting, title: null, contactName: null }, opts).summary).toBe("Reunión");
  });

  it("solo bloquea el horario a quien atiende al cliente", () => {
    expect(buildCopy(meeting, opts).transparency).toBe("transparent");
    expect(buildCopy(meeting, { ...opts, busy: true }).transparency).toBe("opaque");
  });

  it("el hash cambia solo cuando cambia algo que se ve", () => {
    const base = buildCopy(meeting, opts).hash;
    expect(buildCopy({ ...meeting }, opts).hash).toBe(base);
    expect(buildCopy({ ...meeting, scheduledAt: new Date("2026-12-15T20:00:00Z") }, opts).hash).not.toBe(base);
    expect(buildCopy(meeting, { ...opts, busy: true }).hash).not.toBe(base);
  });

  it("el id es fijo por reunión y persona, válido para Google, y la ventana empieza ayer", () => {
    expect(copyEventId("m1", "ana")).toBe(copyEventId("m1", "ana"));
    expect(copyEventId("m1", "ana")).not.toBe(copyEventId("m1", "beto"));
    expect(copyEventId("m1", "ana")).toMatch(/^[0-9a-f]{40}$/);
    expect(copyWindowStart(new Date("2026-12-15T12:00:00Z")).toISOString()).toBe("2026-12-14T12:00:00.000Z");
  });
});
