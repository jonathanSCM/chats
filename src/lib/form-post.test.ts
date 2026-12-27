import { afterEach, describe, expect, it, vi } from "vitest";
import { postForm } from "./form-post";

const respond = (body: string, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("postForm", () => {
  it("devuelve lo que responde el servidor", async () => {
    respond(JSON.stringify({ error: null, opportunityId: "o1" }));
    expect(await postForm("/x", { title: "A" })).toEqual({ error: null, opportunityId: "o1" });
  });

  it("muestra el error de validación del servidor", async () => {
    respond(JSON.stringify({ error: "Correo inválido" }), 422);
    expect((await postForm("/x", {})).error).toBe("Correo inválido");
  });

  it("deja de esperar al cumplirse el tiempo máximo", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new Error("abort")))),
    );
    const pending = postForm("/x", {}, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await pending).error).toMatch(/tardó demasiado/);
  });

  it("ni una caída de red, ni una página de error, ni una sesión vencida lanzan", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect((await postForm("/x", {})).error).toMatch(/conectar/);
    respond("<html>502</html>", 502);
    expect((await postForm("/x", {})).error).toMatch(/No se pudo guardar/);
    respond(JSON.stringify({ error: null }), 500);
    expect((await postForm("/x", {})).error).toMatch(/No se pudo guardar/);
    respond(JSON.stringify({ error: "No autenticado" }), 401);
    expect((await postForm("/x", {})).error).toMatch(/sesión/);
  });
});
