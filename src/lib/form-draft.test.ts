import { describe, expect, it } from "vitest";
import { mergeDraft } from "./form-draft";

describe("mergeDraft", () => {
  const base = { fullName: "Ana", city: "Lima" };

  it("conserva lo escrito sin guardar cuando la ficha se recarga", () => {
    expect(mergeDraft({ fullName: "Ana Pérez", city: "Lima" }, base, base)).toEqual({ fullName: "Ana Pérez", city: "Lima" });
  });

  it("trae del servidor los campos que nadie tocó", () => {
    expect(mergeDraft({ fullName: "Ana Pérez", city: "Lima" }, base, { fullName: "Ana", city: "Cusco" })).toEqual({
      fullName: "Ana Pérez",
      city: "Cusco",
    });
  });

  it("un campo borrado a propósito tampoco se vuelve a llenar", () => {
    expect(mergeDraft({ fullName: "", city: "Lima" }, base, base).fullName).toBe("");
  });
});
