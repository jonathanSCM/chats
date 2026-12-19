import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyManualMetaAccount } from "./meta-ads";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const base = { adAccountId: "1478812223213391", accessToken: "token-de-prueba", businessId: "1369240384738014", expectedCurrency: "PEN" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("verificación de la configuración manual de Meta", () => {
  it("acepta una cuenta del portafolio, activa y en la moneda esperada", async () => {
    fetchMock.mockResolvedValue(json({ name: "grafi", currency: "PEN", account_status: 1, business: { id: "1369240384738014" } }));
    expect(await verifyManualMetaAccount(base)).toEqual({ ok: true, name: "grafi", currency: "PEN", businessId: "1369240384738014" });
  });

  it("envía el token en el encabezado y no en la URL", async () => {
    fetchMock.mockResolvedValue(json({ currency: "PEN", account_status: 1, business: { id: "1369240384738014" } }));
    await verifyManualMetaAccount(base);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).not.toContain("token-de-prueba");
    expect(init.headers.Authorization).toBe("Bearer token-de-prueba");
  });

  it("rechaza una cuenta que no pertenece al portafolio indicado", async () => {
    fetchMock.mockResolvedValue(json({ currency: "PEN", account_status: 1, business: { id: "999" } }));
    const r = await verifyManualMetaAccount(base);
    expect(r).toEqual({ ok: false, error: "La cuenta publicitaria no pertenece al portafolio indicado." });
  });

  it("rechaza una moneda distinta de la esperada", async () => {
    fetchMock.mockResolvedValue(json({ currency: "USD", account_status: 1, business: { id: "1369240384738014" } }));
    const r = await verifyManualMetaAccount(base);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("USD");
  });

  it("rechaza una cuenta que no está activa", async () => {
    fetchMock.mockResolvedValue(json({ currency: "PEN", account_status: 2, business: { id: "1369240384738014" } }));
    expect(await verifyManualMetaAccount(base)).toEqual({ ok: false, error: "La cuenta publicitaria no está activa en Meta." });
  });

  it("rechaza un token que Meta no acepta, sin revelarlo", async () => {
    fetchMock.mockResolvedValue(json({ error: { message: "Invalid OAuth access token", code: 190 } }, 400));
    const r = await verifyManualMetaAccount(base);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toContain("token-de-prueba");
  });

  it("informa si no se puede consultar Meta", async () => {
    fetchMock.mockRejectedValue(new Error("red caída"));
    expect(await verifyManualMetaAccount(base)).toEqual({ ok: false, error: "No se pudo consultar Meta. Intenta de nuevo en un rato." });
  });
});
