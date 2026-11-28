import { decrypt, encrypt } from "@/lib/crypto";
import { prisma } from "@/server/db/client";
import {
  fetchCampaignDays,
  GoogleAdsError,
  googleAdsAccessToken,
  listGoogleAdsAccounts,
  type GoogleAdsAccount,
} from "@/server/services/google-ads";

/** La primera vez se trae este histórico; después se repasan los últimos días (Google ajusta cifras recientes). */
const FIRST_SYNC_DAYS = 90;
const RESYNC_DAYS = 30;
const DAY_MS = 86_400_000;

export type SyncResult =
  | { status: "ok"; rows: number }
  | { status: "skipped" } // sin conexión, sin cuenta elegida, función apagada o pendiente de reconectar
  | { status: "revoked" }
  | { status: "error"; message: string };

/** Fecha YYYY-MM-DD en la zona horaria de la cuenta publicitaria. */
export function dateInZone(date: Date, timeZone: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone ?? "UTC" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

const accountData = (a: GoogleAdsAccount | null) => ({
  customerId: a?.id ?? null,
  customerName: a?.name ?? null,
  loginCustomerId: a?.loginCustomerId ?? null,
  currency: a?.currency ?? null,
  timeZone: a?.timeZone ?? null,
});

export function parseAccounts(value: unknown): GoogleAdsAccount[] {
  return Array.isArray(value) ? (value as GoogleAdsAccount[]).filter((a) => typeof a?.id === "string") : [];
}

/**
 * Consulta las cuentas del usuario conectado y deja elegida la que corresponde: la que ya estaba (si sigue
 * disponible) o la única que haya. Con varias, la elige el dueño. Un fallo queda anotado para mostrarlo.
 */
export async function refreshGoogleAdsAccounts(organizationId: string): Promise<{ error: string | null; selected: boolean }> {
  const connection = await prisma.googleAdsConnection.findUnique({ where: { organizationId } });
  if (!connection?.refreshToken) return { error: "Primero conecta tu cuenta de Google.", selected: false };
  try {
    const accounts = await listGoogleAdsAccounts(await googleAdsAccessToken(decrypt(connection.refreshToken)));
    const chosen = accounts.find((a) => a.id === connection.customerId) ?? (accounts.length === 1 ? accounts[0] : null);
    const error = accounts.length === 0 ? "Ese correo no tiene ninguna cuenta publicitaria activa." : null;
    await prisma.googleAdsConnection.update({
      where: { organizationId },
      data: {
        accounts: accounts.map((a) => ({ ...a })),
        ...accountData(chosen),
        ...(chosen?.id === connection.customerId ? {} : { lastSyncedAt: null }),
        lastError: error,
      },
    });
    return { error, selected: Boolean(chosen) };
  } catch (error) {
    return { error: await recordFailure(organizationId, error), selected: false };
  }
}

/** Guarda la autorización recién concedida y busca sus cuentas. */
export async function saveGoogleAdsAuthorization(organizationId: string, userId: string, refreshToken: string) {
  const data = { refreshToken: encrypt(refreshToken), connectedById: userId, needsReconnect: false, lastError: null };
  await prisma.googleAdsConnection.upsert({
    where: { organizationId },
    create: { organizationId, ...data },
    update: data,
  });
  return refreshGoogleAdsAccounts(organizationId);
}

export async function selectGoogleAdsAccount(organizationId: string, customerId: string): Promise<boolean> {
  const connection = await prisma.googleAdsConnection.findUnique({ where: { organizationId }, select: { accounts: true } });
  const account = parseAccounts(connection?.accounts).find((a) => a.id === customerId);
  if (!account) return false;
  await prisma.googleAdsConnection.update({
    where: { organizationId },
    data: { ...accountData(account), lastSyncedAt: null, lastError: null },
  });
  return true;
}

async function recordFailure(organizationId: string, error: unknown): Promise<string> {
  const revoked = error instanceof GoogleAdsError && error.revoked;
  const message = error instanceof GoogleAdsError ? error.message : "No se pudo consultar Google Ads. Intenta de nuevo en un rato.";
  if (!(error instanceof GoogleAdsError)) console.error("[google-ads]", error);
  await prisma.googleAdsConnection.updateMany({
    where: { organizationId },
    data: { lastError: message, ...(revoked ? { needsReconnect: true, refreshToken: null } : {}) },
  });
  return message;
}

/** Trae gasto, clics e impresiones por campaña y día. Reemplaza el tramo consultado. */
export async function syncGoogleAds(organizationId: string, now: Date = new Date()): Promise<SyncResult> {
  const connection = await prisma.googleAdsConnection.findUnique({
    where: { organizationId },
    include: { organization: { select: { landingsEnabled: true } } },
  });
  const { refreshToken, customerId, loginCustomerId } = connection ?? {};
  if (!connection?.organization.landingsEnabled || !refreshToken || !customerId || !loginCustomerId) return { status: "skipped" };

  const days = connection.lastSyncedAt ? RESYNC_DAYS : FIRST_SYNC_DAYS;
  const since = dateInZone(new Date(now.getTime() - (days - 1) * DAY_MS), connection.timeZone);
  const until = dateInZone(now, connection.timeZone);

  try {
    const accessToken = await googleAdsAccessToken(decrypt(refreshToken));
    const rows = await fetchCampaignDays(accessToken, { customerId, loginCustomerId }, since, until);
    await prisma.$transaction([
      prisma.googleAdsCampaignDay.deleteMany({
        where: { organizationId, customerId, date: { gte: new Date(since), lte: new Date(until) } },
      }),
      prisma.googleAdsCampaignDay.createMany({
        data: rows.map((r) => ({ ...r, organizationId, customerId, date: new Date(r.date) })),
        skipDuplicates: true,
      }),
      prisma.googleAdsConnection.update({ where: { organizationId }, data: { lastSyncedAt: now, lastError: null } }),
    ]);
    return { status: "ok", rows: rows.length };
  } catch (error) {
    const message = await recordFailure(organizationId, error);
    return error instanceof GoogleAdsError && error.revoked ? { status: "revoked" } : { status: "error", message };
  }
}
