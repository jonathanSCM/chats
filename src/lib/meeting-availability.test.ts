import { describe, expect, it } from "vitest";
import { dateKeyIn, isValidTimeZone, parseBlockedDates, parseWeeklyRanges } from "./meeting-availability";

describe("franjas semanales", () => {
  it("acepta varias por día, pegadas, y las ordena", () => {
    const res = parseWeeklyRanges([
      { day: 2, start: "15:00", end: "18:00" },
      { day: 1, start: "12:00", end: "13:00" },
      { day: 1, start: "09:00", end: "12:00" },
    ]);
    expect(res).toEqual({
      ok: true,
      value: [
        { day: 1, start: "09:00", end: "12:00" },
        { day: 1, start: "12:00", end: "13:00" },
        { day: 2, start: "15:00", end: "18:00" },
      ],
    });
  });

  it("rechaza cruces, fin antes del inicio, horas o días inválidos", () => {
    const bad = [
      [{ day: 1, start: "09:00", end: "12:00" }, { day: 1, start: "11:59", end: "13:00" }],
      [{ day: 1, start: "12:00", end: "12:00" }],
      [{ day: 1, start: "9:00", end: "12:00" }],
      [{ day: 7, start: "09:00", end: "12:00" }],
      [{ day: 1, start: "", end: "" }],
      [null],
    ];
    for (const input of bad) expect(parseWeeklyRanges(input).ok).toBe(false);
    expect(parseWeeklyRanges("x").ok).toBe(false);
  });

  it("el mismo horario en días distintos no es un cruce", () => {
    expect(parseWeeklyRanges([{ day: 1, start: "09:00", end: "12:00" }, { day: 2, start: "09:00", end: "12:00" }]).ok).toBe(true);
  });
});

describe("fechas bloqueadas", () => {
  it("quita repetidas y pasadas, y ordena", () => {
    expect(parseBlockedDates(["2026-12-25", "2026-12-08", "2026-12-25", "2026-01-01"], "2026-11-27")).toEqual({ ok: true, value: ["2026-12-08", "2026-12-25"] });
  });
  it("rechaza fechas que no existen", () => {
    expect(parseBlockedDates(["2027-02-30"], "2026-11-27").ok).toBe(false);
    expect(parseBlockedDates(["25/12/2026"], "2026-11-27").ok).toBe(false);
  });
});

describe("zonas horarias", () => {
  it("valida y calcula «hoy» en la zona de la persona", () => {
    expect(isValidTimeZone("America/Lima")).toBe(true);
    expect(isValidTimeZone("America/Nada")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    const at = new Date("2026-11-28T04:30:00Z"); // 23:30 en Lima, 00:30 en La Paz
    expect(dateKeyIn("America/Lima", at)).toBe("2026-11-27");
    expect(dateKeyIn("America/La_Paz", at)).toBe("2026-11-28");
  });
});
