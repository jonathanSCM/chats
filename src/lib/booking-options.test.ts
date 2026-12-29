import { describe, expect, it } from "vitest";
import { alternateDayParts, optionsPage, parseDaySelection } from "./booking-options";

describe("optionsPage", () => {
  it("muestra de a 2 y al terminar vuelve al principio", () => {
    const days = ["a", "b", "c", "d", "e"];
    expect(optionsPage(days)).toEqual({ shown: ["a", "b"], next: 2 });
    expect(optionsPage(days, 2)).toEqual({ shown: ["c", "d"], next: 4 });
    expect(optionsPage(days, 4)).toEqual({ shown: ["e"], next: 0 });
  });

  it("con 2 o menos no ofrece ver más", () => {
    expect(optionsPage(["a", "b"])).toEqual({ shown: ["a", "b"], next: null });
  });

  it("un número que ya no existe o inválido empieza de cero", () => {
    expect(optionsPage(["a", "b", "c"], 9).shown).toEqual(["a", "b"]);
    expect(optionsPage(["a", "b", "c"], -1).shown).toEqual(["a", "b"]);
  });
});

it("parseDaySelection distingue un día, más horarios y otros días", () => {
  expect(parseDaySelection("2027-11-29")).toEqual({ dateKey: "2027-11-29", offset: 0 });
  expect(parseDaySelection("2027-11-29@2")).toEqual({ dateKey: "2027-11-29", offset: 2 });
  expect(parseDaySelection("otros@4")).toEqual({ dateKey: null, offset: 4 });
});

it("alternateDayParts intercala mañana y tarde en la zona indicada, sin perder ninguno", () => {
  const at = (hourUtc: number) => new Date(Date.UTC(2027, 10, 29, hourUtc));
  // Lima es UTC-5: 9, 10, 11 | 15
  expect(alternateDayParts([at(14), at(15), at(16), at(20)], "America/Lima")).toEqual([at(14), at(20), at(15), at(16)]);
});
