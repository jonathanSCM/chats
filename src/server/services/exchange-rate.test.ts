import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ findUnique: vi.fn(), updateMany: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { googleAdsConnection: m } }));

import { fetchUsdRate, isRateDue, refreshUsdRate } from "./exchange-rate";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const general = () => json({ result: "success", rates: { BOB: 11.82, PEN: 3.46 } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("tipo de cambio", () => {
  it("para bolivianos usa el oficial de Bolivia", async () => {
    fetchMock.mockResolvedValue(json({ venta: 11.9 }));
    expect(await fetchUsdRate("BOB")).toEqual({ rate: 11.9, source: "bcb" });
    expect(fetchMock.mock.calls[0][0]).toContain("bo.dolarapi.com");
  });

  it("si el oficial falla o llega mal, usa el servicio general", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(json({}, 500)).mockResolvedValueOnce(general());
    expect(await fetchUsdRate("BOB")).toEqual({ rate: 11.82, source: "exchangerate-api" });
    fetchMock.mockResolvedValueOnce(json({ venta: 0 })).mockResolvedValueOnce(general());
    expect((await fetchUsdRate("BOB")).source).toBe("exchangerate-api");
  });

  it("no inventa un cambio para una moneda que no existe", async () => {
    fetchMock.mockResolvedValue(general());
    await expect(fetchUsdRate("XXX")).rejects.toThrow(/XXX/);
  });

  it("guarda el cambio de la moneda de la cuenta y no consulta si está en dólares", async () => {
    m.findUnique.mockResolvedValue({ currency: "PEN" });
    fetchMock.mockResolvedValue(general());
    const now = new Date("2026-11-29T13:00:00Z");
    await refreshUsdRate("org1", now);
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { organizationId: "org1", currency: "PEN" },
      data: { autoRate: 3.46, autoRateSource: "exchangerate-api", autoRateAt: now },
    });
    fetchMock.mockClear();
    m.findUnique.mockResolvedValue({ currency: "USD" });
    expect(await refreshUsdRate("org1", now)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("toca una vez al día, desde las 8 de la mañana de la cuenta", () => {
    const zone = "America/La_Paz"; // UTC-4
    const yesterday = new Date("2026-11-28T14:00:00Z");
    expect(isRateDue(null, zone, yesterday)).toBe(true);
    expect(isRateDue(yesterday, zone, new Date("2026-11-29T11:59:00Z"))).toBe(false); // 07:59
    expect(isRateDue(yesterday, zone, new Date("2026-11-29T12:00:00Z"))).toBe(true); // 08:00
    expect(isRateDue(new Date("2026-11-29T12:01:00Z"), zone, new Date("2026-11-29T23:00:00Z"))).toBe(false);
  });
});
