import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { buildGoogleAdsAuthUrl, isGoogleAdsConfigured } from "@/server/services/google-ads";
import { googleAdsOwner, GOOGLE_ADS_STATE_COOKIE, redirectToSettings } from "../shared";

/** Botón «Conectar Google Ads» (Organización > Integraciones): lleva al consentimiento de Google. */
export async function GET() {
  const me = await googleAdsOwner();
  if (!me) return redirectToSettings("no_autorizado");
  if (!isGoogleAdsConfigured()) return redirectToSettings("sin_configurar");

  // `state` aleatorio guardado en una cookie: la vuelta solo se acepta en el navegador que empezó la conexión.
  const nonce = randomBytes(24).toString("base64url");
  const res = NextResponse.redirect(buildGoogleAdsAuthUrl(`${me.organizationId}.${nonce}`));
  res.cookies.set(GOOGLE_ADS_STATE_COOKIE, `${me.organizationId}.${nonce}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NEXTAUTH_URL?.startsWith("https://") ?? false,
    path: "/api/oauth/google-ads",
    maxAge: 600,
  });
  return res;
}
