"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db/client";
import { requireSession } from "@/server/auth/guards";
import { audit } from "@/server/services/audit";
import { normalizeOrigin } from "@/lib/landing-payload";
import type { ActionState } from "@/server/actions/types";

const PATH = "/dashboard/organization";
const MAX_SITES = 20;
const DENIED = "Solo un administrador puede gestionar las landings, y la organización debe tenerlas habilitadas.";

/** Solo el Admin (OWNER) de una organización con la función habilitada administra sus landings. */
async function owner() {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) return null;
  const org = await prisma.organization.findUnique({
    where: { id: session.user.organizationId },
    select: { landingsEnabled: true },
  });
  if (!org?.landingsEnabled) return null;
  return { organizationId: session.user.organizationId, userId: session.user.id };
}

function parseOrigins(raw: string): { origins: string[] } | { error: string } {
  const lines = raw.split(/[\s,;]+/).filter(Boolean);
  if (lines.length === 0) return { error: "Escribe al menos un dominio." };
  if (lines.length > 10) return { error: "Máximo 10 dominios por página." };
  const origins: string[] = [];
  for (const line of lines) {
    const origin = normalizeOrigin(line);
    if (!origin) return { error: `«${line}» no es un dominio válido (debe ser https).` };
    origins.push(origin);
  }
  return { origins: [...new Set(origins)] };
}

/** Crea una landing, o cambia los dominios de una existente (campo `siteId`). */
export async function saveLandingSiteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const me = await owner();
  if (!me) return { error: DENIED };
  const siteId = String(formData.get("siteId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (name.length < 2 || name.length > 80) return { error: "Ponle un nombre de 2 a 80 caracteres." };
  const parsed = parseOrigins(String(formData.get("origins") ?? ""));
  if ("error" in parsed) return { error: parsed.error };

  const data = { name, allowedOrigins: parsed.origins };
  let id = siteId;
  if (siteId) {
    const changed = await prisma.landingSite.updateMany({ where: { id: siteId, organizationId: me.organizationId }, data });
    if (changed.count === 0) return { error: "Landing no encontrada." };
  } else {
    if ((await prisma.landingSite.count({ where: { organizationId: me.organizationId } })) >= MAX_SITES) {
      return { error: `Máximo ${MAX_SITES} landings.` };
    }
    const created = await prisma.landingSite.create({
      data: { ...data, organizationId: me.organizationId, siteKey: `lp_${randomBytes(18).toString("base64url")}` },
      select: { id: true },
    });
    id = created.id;
  }
  await audit({ entityType: "LandingSite", entityId: id, action: siteId ? "update" : "create", userId: me.userId, organizationId: me.organizationId, after: data });
  revalidatePath(PATH);
  return { error: null, message: siteId ? "Cambios guardados." : "Landing creada. Copia su clave y pásasela a quien administra la página." };
}

/** Pausa o reactiva la recepción. No se borra: se conserva el origen de los leads que ya llegaron. */
export async function setLandingSiteActiveAction(siteId: string, active: boolean): Promise<ActionState> {
  const me = await owner();
  if (!me) return { error: DENIED };
  const changed = await prisma.landingSite.updateMany({ where: { id: siteId, organizationId: me.organizationId }, data: { active } });
  if (changed.count === 0) return { error: "Landing no encontrada." };
  await audit({ entityType: "LandingSite", entityId: siteId, action: "update", userId: me.userId, organizationId: me.organizationId, after: { active } });
  revalidatePath(PATH);
  return { error: null };
}
