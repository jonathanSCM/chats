import type { NextRequest } from "next/server";
import { audit } from "@/server/services/audit";
import { exchangeGoogleAdsCode } from "@/server/services/google-ads";
import { saveGoogleAdsAuthorization } from "@/server/services/google-ads-connection";
import { enqueue, runJobsSoon } from "@/server/jobs";
import { googleAdsOwner, GOOGLE_ADS_STATE_COOKIE, redirectToSettings } from "../shared";

export async function GET(req: NextRequest) {
  const me = await googleAdsOwner();
  if (!me) return redirectToSettings("no_autorizado");

  const params = req.nextUrl.searchParams;
  const state = params.get("state");
  // También exige que la organización activa sea la misma con la que se empezó.
  if (!state || state !== req.cookies.get(GOOGLE_ADS_STATE_COOKIE)?.value || !state.startsWith(`${me.organizationId}.`)) {
    return redirectToSettings("vencido");
  }
  if (params.get("error")) return redirectToSettings("cancelado");
  const code = params.get("code");
  if (!code) return redirectToSettings("cancelado");

  let tokens;
  try {
    tokens = await exchangeGoogleAdsCode(code);
  } catch (error) {
    console.error("[google-ads] Falló el intercambio del código:", error instanceof Error ? error.message : error);
    return redirectToSettings("rechazado");
  }

  const result = await saveGoogleAdsAuthorization(me.organizationId, me.userId, tokens.refreshToken);
  await audit({
    entityType: "GoogleAds",
    entityId: me.organizationId,
    action: "google_ads_connected",
    userId: me.userId,
    organizationId: me.organizationId,
  });
  if (result.selected) {
    await enqueue({
      type: "google_ads_sync",
      payload: { organizationId: me.organizationId },
      uniqueKey: `google-ads-first-${me.organizationId}-${Date.now()}`,
    });
    runJobsSoon();
  }
  // El detalle de un fallo al listar cuentas queda guardado en la conexión y se muestra en el panel.
  return redirectToSettings("conectado");
}
