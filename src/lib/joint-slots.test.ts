import { describe, expect, it } from "vitest";
import { availabilityWindows, intersectIntervals, jointSlots, mergeIntervals, type PersonAvailability, type SlotRules } from "./joint-slots";

// Lunes 30/11/2026. Lima es UTC-5; La Paz, UTC-4.
const NOW = new Date("2026-11-27T12:00:00Z");
const RULES: SlotRules = { durationMinutes: 30, bufferMinutes: 15, leadHours: 24, horizonDays: 4 };
const person = (over: Partial<PersonAvailability> = {}): PersonAvailability => ({
  timezone: "America/Lima",
  weekly: [{ day: 1, start: "09:00", end: "12:00" }],
  blockedDates: [],
  busy: [],
  ...over,
});
const mariana = () => person();
const ivan = (over: Partial<PersonAvailability> = {}) => person({ timezone: "America/La_Paz", weekly: [{ day: 1, start: "09:00", end: "12:00" }], ...over });
/** Horas de Lima de los resultados. */
const lima = (dates: Date[]) =>
  dates.map((d) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/Lima", hour: "2-digit", minute: "2-digit" }).format(d));
const busy = (from: string, to: string) => ({ start: Date.parse(`2026-11-30T${from}:00-05:00`), end: Date.parse(`2026-11-30T${to}:00-05:00`) });

describe("intervalos", () => {
  it("une los que se tocan e intersecta", () => {
    expect(mergeIntervals([{ start: 5, end: 7 }, { start: 1, end: 3 }, { start: 3, end: 4 }, { start: 6, end: 6 }])).toEqual([
      { start: 1, end: 4 },
      { start: 5, end: 7 },
    ]);
    expect(intersectIntervals([{ start: 0, end: 10 }, { start: 20, end: 30 }], [{ start: 5, end: 25 }])).toEqual([
      { start: 5, end: 10 },
      { start: 20, end: 25 },
    ]);
  });
});

describe("horarios en común", () => {
  it("cruza las franjas en distintas zonas: 9–12 de Lima con 9–12 de La Paz solo coinciden 9–11 de Lima", () => {
    expect(lima(jointSlots([mariana(), ivan()], RULES, NOW))).toEqual(["09:00", "09:45", "10:30"]);
  });

  it("resta lo ocupado de CUALQUIERA, dejando el tiempo libre antes y después", () => {
    // Ocupado 9:40–9:50: 9:00 termina 9:30 (menos de 15 min antes) y 9:45 se pisa.
    expect(lima(jointSlots([mariana(), ivan({ busy: [busy("09:40", "09:50")] })], RULES, NOW))).toEqual(["10:30"]);
    // Terminar exactamente 15 min antes de otra cosa sí vale.
    expect(lima(jointSlots([person({ busy: [busy("09:45", "10:15")] }), ivan()], RULES, NOW))).toEqual(["09:00", "10:30"]);
    // Sin tiempo libre, lo pegado también vale.
    expect(lima(jointSlots([person({ busy: [busy("09:30", "10:00")] }), ivan()], { ...RULES, bufferMinutes: 0 }, NOW))).toEqual(["09:00", "10:00", "10:30"]);
  });

  it("la reunión tiene que caber entera en la ventana común", () => {
    expect(jointSlots([mariana(), ivan({ weekly: [{ day: 1, start: "10:00", end: "10:20" }] })], RULES, NOW)).toEqual([]);
  });

  it("respeta la anticipación mínima sin mover la grilla", () => {
    const now = new Date("2026-11-29T14:30:00Z"); // 24 h después = lunes 9:30 en Lima
    expect(lima(jointSlots([mariana(), ivan()], RULES, now))).toEqual(["09:45", "10:30"]);
  });

  it("respeta el horizonte", () => {
    expect(jointSlots([mariana(), ivan()], { ...RULES, horizonDays: 2 }, NOW)).toEqual([]);
    expect(jointSlots([mariana(), ivan()], { ...RULES, horizonDays: 11 }, NOW)).toHaveLength(6); // dos lunes
  });

  it("una fecha bloqueada de cualquiera quita ese día, en SU zona", () => {
    expect(jointSlots([mariana(), ivan({ blockedDates: ["2026-11-30"] })], RULES, NOW)).toEqual([]);
  });

  it("sin franjas de uno no hay horarios, y sin personas tampoco", () => {
    expect(jointSlots([mariana(), ivan({ weekly: [] })], RULES, NOW)).toEqual([]);
    expect(jointSlots([], RULES, NOW)).toEqual([]);
  });

  it("una franja nocturna puede caer en otro día para la otra persona", () => {
    const tarde = person({ weekly: [{ day: 1, start: "23:00", end: "23:59" }] });
    const bolivia = ivan({ weekly: [{ day: 2, start: "00:00", end: "01:00" }] });
    expect(lima(jointSlots([tarde, bolivia], RULES, NOW))).toEqual(["23:00"]);
  });

  it("sigue la hora local al cambiar el horario de verano", () => {
    const santiago = { timezone: "America/Santiago", weekly: [{ day: 1, start: "09:00", end: "10:00" }], blockedDates: [] };
    const hours = (from: string) =>
      availabilityWindows(santiago, new Date(from), new Date(Date.parse(from) + 3 * 86_400_000)).map((w) => new Date(w.start).getUTCHours());
    expect(hours("2027-03-27T00:00:00Z")).toContain(12); // verano (UTC-3)
    expect(hours("2027-04-10T00:00:00Z")).toContain(13); // invierno (UTC-4)
  });
});
