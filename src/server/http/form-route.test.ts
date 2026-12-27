import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/server/auth", () => ({ auth: m.auth }));

import { handleFormPost } from "./form-route";

const save = vi.fn();
const request = (body: string, type = "application/json") =>
  new Request("http://localhost/api/x", { method: "POST", body, headers: { "Content-Type": type } });

beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockResolvedValue({ user: { id: "u1", organizationId: "org" } });
  save.mockResolvedValue({ error: null, message: "ok" });
});

describe("handleFormPost", () => {
  it("pasa solo los campos recibidos a la función de guardado", async () => {
    const res = await handleFormPost(request(JSON.stringify({ fullName: "Ana", city: "" })), save);
    expect(res.status).toBe(200);
    const form = save.mock.calls[0][0] as FormData;
    expect(Object.fromEntries(form)).toEqual({ fullName: "Ana", city: "" });
  });

  it("un error de validación llega con su mensaje", async () => {
    save.mockResolvedValue({ error: "Correo inválido" });
    const res = await handleFormPost(request("{}"), save);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "Correo inválido" });
  });

  it("sin sesión, sin JSON o con datos raros no guarda nada", async () => {
    expect((await handleFormPost(request("fullName=Ana", "application/x-www-form-urlencoded"), save)).status).toBe(415);
    expect((await handleFormPost(request('{"a":"b"}', "text/plain"), save)).status).toBe(415);
    expect((await handleFormPost(request("no es json"), save)).status).toBe(400);
    expect((await handleFormPost(request('{"fullName":{"x":1}}'), save)).status).toBe(400);
    m.auth.mockResolvedValue(null);
    expect((await handleFormPost(request("{}"), save)).status).toBe(401);
    expect(save).not.toHaveBeenCalled();
  });
});
