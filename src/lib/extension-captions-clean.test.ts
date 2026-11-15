import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captionsByClass, createMeet, type Block, type Meet } from "./extension-harness";

/** Limpieza de lo que se guarda: sin textos de la pantalla de Meet y sin versiones repetidas del mismo subtítulo. */
let meet: Meet;
beforeEach(() => {
  vi.useFakeTimers();
  meet = createMeet();
});
afterEach(() => {
  meet.close();
  vi.useRealTimers();
});

async function record() {
  await meet.message({ type: "START_RECORDING", organizationId: null, title: null, recordingId: "r1" });
  await vi.advanceTimersByTimeAsync(3000);
}
const lastLines = () => {
  const live = meet.messages.filter((m) => m.type === "LIVE_STATE").at(-1) as unknown as { state: { last: string[] } };
  return live.state.last;
};

describe("subtítulos limpios", () => {
  it("no guarda el botón «Ir al final» de Meet (arrow_downward) como si fuera conversación", async () => {
    await record();
    meet.setCaptions('<div role="region" aria-label="Subtítulos" tabindex="0">arrow_downward\nIr al final</div>');
    await vi.advanceTimersByTimeAsync(5000);
    expect(lastLines().join("\n")).not.toMatch(/arrow_downward|Ir al final/i);
    meet.setCaptions('<div role="region" aria-label="Subtítulos" tabindex="0">arrow_downward Ir al final Ivan: hola, gracias por venir a la demo de hoy</div>');
    await vi.advanceTimersByTimeAsync(5000);
    const text = lastLines().join("\n");
    expect(text).toContain("hola, gracias por venir a la demo de hoy");
    expect(text).not.toMatch(/arrow_downward|Ir al final/i);
  });

  it("una frase que Meet va afinando queda UNA sola vez, con la versión más completa", async () => {
    await record();
    const short: Block = { name: "Carlos", text: "creo que ahí estaba amoxicilina, no, el producto muxicilina creo que le" };
    const long: Block = { name: "Carlos", text: "Creo que ahí estaba amoxicilina, no, el producto muxicilina creo que le había" };
    const other: Block = { name: "Ivan", text: "ya, perfecto, entonces seguimos con la demostración" };
    meet.setCaptions(captionsByClass([short, other]));
    await vi.advanceTimersByTimeAsync(3000);
    meet.setCaptions(captionsByClass([long, other]));
    await vi.advanceTimersByTimeAsync(3000);
    const carlos = lastLines().filter((l) => l.startsWith("Carlos:"));
    expect(carlos).toHaveLength(1);
    expect(carlos[0]).toContain("le había");
  });

  it("dos frases distintas de la misma persona se conservan las dos", async () => {
    await record();
    const a: Block = { name: "Carlos", text: "primero quiero ver los precios del plan básico" };
    const b: Block = { name: "Carlos", text: "después revisamos la integración con whatsapp y el calendario" };
    const x: Block = { name: "Ivan", text: "de acuerdo, anotado lo que dices" };
    meet.setCaptions(captionsByClass([a, b, x]));
    await vi.advanceTimersByTimeAsync(3000);
    expect(lastLines().filter((l) => l.startsWith("Carlos:"))).toHaveLength(2);
  });
});
