import { prisma } from "@/server/db/client";
import { dateInZone } from "@/lib/google-ads-report";

/**
 * Cuánto vale 1 US$ en la moneda de la cuenta publicitaria, para comparar las ventas del CRM con el gasto.
 * Servicios gratuitos sin clave; no se les envía ningún dato de la organización.
 */
const TIMEOUT_MS = 15_000;
/** Desde esta hora (en la zona de la cuenta) se pide el cambio del día. */
export const RATE_HOUR = 8;

export interface UsdRate {
  rate: number;
  source: "bcb" | "exchangerate-api";
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`${new URL(url).host} respondió ${res.status}`);
  return res.json();
}

const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

export async function fetchUsdRate(currency: string): Promise<UsdRate> {
  // Bolivianos: el oficial del Banco Central (vía DolarApi); si no responde, el servicio general.
  if (currency === "BOB") {
    try {
      const data = (await getJson("https://bo.dolarapi.com/v1/dolares/oficial")) as { venta?: unknown };
      if (positive(data.venta)) return { rate: data.venta, source: "bcb" };
    } catch (error) {
      console.warn("[tipo de cambio] DolarApi no respondió:", error instanceof Error ? error.message : error);
    }
  }
  const data = (await getJson("https://open.er-api.com/v6/latest/USD")) as { result?: string; rates?: Record<string, unknown> };
  const rate = data.rates?.[currency];
  if (data.result !== "success" || !positive(rate)) throw new Error(`No hay tipo de cambio para ${currency}`);
  return { rate, source: "exchangerate-api" };
}

/** Falta el cambio, o es de un día anterior y ya pasó la hora de actualizarlo. */
export function isRateDue(rateAt: Date | null, timeZone: string | null, now: Date): boolean {
  if (!rateAt) return true;
  if (dateInZone(rateAt, timeZone) >= dateInZone(now, timeZone)) return false;
  let hour = now.getUTCHours();
  try {
    hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: timeZone ?? "UTC", hour: "2-digit", hourCycle: "h23" }).format(now));
  } catch {
    // zona desconocida: se usa UTC
  }
  return hour >= RATE_HOUR;
}

/** Guarda el cambio del día. Si falla, se conserva el anterior y se lanza el error. */
export async function refreshUsdRate(organizationId: string, now: Date = new Date()): Promise<UsdRate | null> {
  const connection = await prisma.googleAdsConnection.findUnique({ where: { organizationId }, select: { currency: true } });
  const currency = connection?.currency;
  if (!currency || currency === "USD") return null;
  const result = await fetchUsdRate(currency);
  // Solo si la cuenta sigue en la misma moneda.
  await prisma.googleAdsConnection.updateMany({
    where: { organizationId, currency },
    data: { autoRate: result.rate, autoRateSource: result.source, autoRateAt: now },
  });
  return result;
}
