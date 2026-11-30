import { decrypt, encrypt } from "@/lib/crypto";
import { prisma } from "@/server/db/client";
import {
  fetchCampaignDays,
  fetchKeywordDays,
  GoogleAdsError,
  googleAdsAccessToken,
  listGoogleAdsAccounts,
  type GoogleAdsAccount,
} from "@/server/services/google-ads";
import { dateInZone } from "@/lib/google-ads-report";

export { dateInZone };

/** La primera vez se trae este histórico; después se repasan los últimos días (Google ajusta cifras recientes). */
const FIRST_SYNC_DAYS = 90;
const RESYNC_DAYS = 30;
const DAY_MS = 86_400_000;

export type SyncResult =
  | { status: "ok"; rows: number }
  | { status: "skipped" } // sin conexión, sin cuenta elegida, función apagada o pendiente de reconectar
  | { status: "revoked" }
  | { status: "error"; message: string };

const accountData = (a: GoogleAdsAccount | null) => ({
  customerId: a?.id ?? null,
  customerName: a?.name ?? null,
  loginCustomerId: a?.loginCustomerId ?? null,
  currency: a?.currency ?? null,
  timeZone: a?.timeZone ?? null,
});

/** Los tipos de cambio eran para la moneda anterior. */
const NO_RATES = { usdRate: null, autoRate: null, autoRateSource: null, autoRateAt: null };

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
        ...(chosen?.id === connection.customerId ? {} : { lastSyncedAt: null, keywordsSyncedAt: null }),
        // El tipo de cambio era para la moneda anterior.
        ...(chosen && connection.currency && chosen.currency !== connection.currency ? NO_RATES : {}),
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
  const connection = await prisma.googleAdsConnection.findUnique({
    where: { organizationId },
    select: { accounts: true, currency: true },
  });
  const account = parseAccounts(connection?.accounts).find((a) => a.id === customerId);
  if (!account) return false;
  await prisma.googleAdsConnection.update({
    where: { organizationId },
    data: {
      ...accountData(account),
      ...(account.currency !== connection?.currency ? NO_RATES : {}),
      lastSyncedAt: null,
      keywordsSyncedAt: null,
      lastError: null,
    },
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

/** Trae gasto, clics e impresiones por campaña y día, y por palabra clave. Reemplaza el tramo consultado. */
export async function syncGoogleAds(organizationId: string, now: Date = new Date()): Promise<SyncResult> {
  const connection = await prisma.googleAdsConnection.findUnique({
    where: { organizationId },
    include: { organization: { select: { landingsEnabled: true } } },
  });
  const { refreshToken, customerId, loginCustomerId } = connection ?? {};
  if (!connection?.organization.landingsEnabled || !refreshToken || !customerId || !loginCustomerId) return { status: "skipped" };

  const account = { customerId, loginCustomerId };
  const until = dateInZone(now, connection.timeZone);
  const sinceFor = (syncedBefore: Date | null) =>
    dateInZone(new Date(now.getTime() - ((syncedBefore ? RESYNC_DAYS : FIRST_SYNC_DAYS) - 1) * DAY_MS), connection.timeZone);
  const replaced = (since: string) => ({ organizationId, customerId, date: { gte: new Date(since), lte: new Date(until) } });
  const stored = <T extends { date: string }>(rows: T[]) => rows.map((r) => ({ ...r, organizationId, customerId, date: new Date(r.date) }));

  try {
    const accessToken = await googleAdsAccessToken(decrypt(refreshToken));
    const since = sinceFor(connection.lastSyncedAt);
    const rows = await fetchCampaignDays(accessToken, account, since, until);
    await prisma.$transaction([
      prisma.googleAdsCampaignDay.deleteMany({ where: replaced(since) }),
      prisma.googleAdsCampaignDay.createMany({ data: stored(rows), skipDuplicates: true }),
      prisma.googleAdsConnection.update({ where: { organizationId }, data: { lastSyncedAt: now, lastError: null } }),
    ]);

    // Aparte: si fallan las palabras clave, las campañas ya quedaron guardadas.
    const keywordsSince = sinceFor(connection.keywordsSyncedAt);
    const keywords = await fetchKeywordDays(accessToken, account, keywordsSince, until);
    await prisma.$transaction([
      prisma.googleAdsKeywordDay.deleteMany({ where: replaced(keywordsSince) }),
      prisma.googleAdsKeywordDay.createMany({ data: stored(keywords), skipDuplicates: true }),
      prisma.googleAdsConnection.update({ where: { organizationId }, data: { keywordsSyncedAt: now } }),
    ]);
    return { status: "ok", rows: rows.length + keywords.length };
  } catch (error) {
    const message = await recordFailure(organizationId, error);
    return error instanceof GoogleAdsError && error.revoked ? { status: "revoked" } : { status: "error", message };
  }
}
