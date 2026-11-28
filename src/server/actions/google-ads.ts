"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db/client";
import { requireSession } from "@/server/auth/guards";
import { audit } from "@/server/services/audit";
import { refreshGoogleAdsAccounts, selectGoogleAdsAccount, syncGoogleAds } from "@/server/services/google-ads-connection";
import type { ActionState } from "@/server/actions/types";

const PATH = "/dashboard/organization";
const DENIED = "Solo un administrador puede gestionar Google Ads, y la organización debe tener la función habilitada.";

/** Solo el Admin (OWNER) de una organización con la función habilitada. */
async function owner() {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) return null;
  const org = await prisma.organization.findUnique({
    where: { id: session.user.organizationId },
    select: { landingsEnabled: true },
  });
  return org?.landingsEnabled ? { organizationId: session.user.organizationId, userId: session.user.id } : null;
}

async function log(me: { organizationId: string; userId: string }, action: string, after?: Record<string, string>) {
  await audit({
    entityType: "GoogleAds",
    entityId: me.organizationId,
    action,
    userId: me.userId,
    organizationId: me.organizationId,
    after,
  });
}

async function sync(organizationId: string): Promise<ActionState> {
  const result = await syncGoogleAds(organizationId);
  revalidatePath(PATH);
  if (result.status === "ok") return { error: null, message: `Listo: ${result.rows} filas de gasto por campaña y día.` };
  if (result.status === "revoked") return { error: "La conexión venció. Vuelve a conectar Google Ads." };
  if (result.status === "error") return { error: result.message };
  return { error: "Primero conecta y elige una cuenta publicitaria." };
}

export async function selectGoogleAdsAccountAction(customerId: string): Promise<ActionState> {
  const me = await owner();
  if (!me) return { error: DENIED };
  if (!(await selectGoogleAdsAccount(me.organizationId, customerId))) return { error: "Esa cuenta no está entre las autorizadas." };
  await log(me, "google_ads_account_selected", { customerId });
  return sync(me.organizationId);
}

/** Vuelve a pedir la lista de cuentas (por ejemplo, después de aprobar el acceso en Google Cloud). */
export async function refreshGoogleAdsAccountsAction(): Promise<ActionState> {
  const me = await owner();
  if (!me) return { error: DENIED };
  const result = await refreshGoogleAdsAccounts(me.organizationId);
  if (result.error) {
    revalidatePath(PATH);
    return { error: result.error };
  }
  if (result.selected) return sync(me.organizationId);
  revalidatePath(PATH);
  return { error: null, message: "Elige la cuenta publicitaria." };
}

export async function syncGoogleAdsNowAction(): Promise<ActionState> {
  const me = await owner();
  if (!me) return { error: DENIED };
  const connection = await prisma.googleAdsConnection.findUnique({
    where: { organizationId: me.organizationId },
    select: { lastSyncedAt: true },
  });
  // Evita gastar el cupo diario de la API con clics repetidos.
  if (connection?.lastSyncedAt && Date.now() - connection.lastSyncedAt.getTime() < 30_000) {
    return { error: "Se acaba de sincronizar. Espera unos segundos." };
  }
  return sync(me.organizationId);
}

/** Borra la autorización guardada; el gasto ya traído se conserva. */
export async function disconnectGoogleAdsAction(): Promise<ActionState> {
  const me = await owner();
  if (!me) return { error: DENIED };
  await prisma.googleAdsConnection.deleteMany({ where: { organizationId: me.organizationId } });
  await log(me, "google_ads_disconnected");
  revalidatePath(PATH);
  return { error: null };
}
