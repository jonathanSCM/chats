import { NextResponse } from "next/server";
import { auth } from "@/server/auth";
import { prisma } from "@/server/db/client";

export const GOOGLE_ADS_STATE_COOKIE = "google_ads_state";

/** El dueño de una organización con Landings y Google Ads habilitado; null para cualquier otro. */
export async function googleAdsOwner() {
  const session = await auth();
  const organizationId = session?.user?.organizationId;
  if (!organizationId || session.user.role !== "OWNER") return null;
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { landingsEnabled: true } });
  return org?.landingsEnabled ? { organizationId, userId: session.user.id } : null;
}

// NEXTAUTH_URL como base: detrás del proxy de Coolify, la URL de la petición puede ser la interna del contenedor.
export function redirectToSettings(result: string): NextResponse {
  const base = process.env.NEXTAUTH_URL || "http://localhost:3000";
  const url = new URL("/dashboard/organization", base);
  url.searchParams.set("seccion", "integraciones");
  url.searchParams.set("googleAds", result);
  const res = NextResponse.redirect(url);
  res.cookies.set(GOOGLE_ADS_STATE_COOKIE, "", { path: "/api/oauth/google-ads", maxAge: 0 });
  return res;
}
