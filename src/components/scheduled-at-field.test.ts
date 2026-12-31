// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { utcIsoToLocalInputValue } from "@/lib/datetime-local";
import { ScheduledAtField } from "./scheduled-at-field";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ISO = "2027-01-28T14:00:25.000Z";

function mount() {
  const form = document.createElement("form");
  const root = createRoot(form);
  const render = (iso = ISO) => act(() => root.render(createElement(ScheduledAtField, { iso })));
  const pick = (value: string) =>
    act(() => {
      const input = form.querySelector<HTMLInputElement>("input[type=datetime-local]")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  render();
  return { render, pick, sent: () => new FormData(form).get("scheduledAt") };
}

it("la fecha elegida no se pierde cuando la pantalla se actualiza sola", () => {
  const f = mount();
  f.pick("2027-01-29T17:30");
  f.render();
  f.render("2027-01-28T14:00:25.000Z");
  expect(f.sent()).toBe(new Date("2027-01-29T17:30").toISOString());
});

it("sin tocar la fecha se manda la original, aunque se haya cambiado y vuelto atrás", () => {
  const f = mount();
  expect(f.sent()).toBe(ISO);
  f.pick("2027-01-29T17:30");
  f.pick(utcIsoToLocalInputValue(ISO));
  expect(f.sent()).toBe(ISO);
});
