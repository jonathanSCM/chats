"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { requireSession } from "@/server/auth/guards";
import { signOut } from "@/server/auth";
import { decrypt, encrypt } from "@/lib/crypto";
import { getAdAccountInfo, listAdAccounts, verifyManualMetaAccount } from "@/server/services/meta-ads";
import { audit } from "@/server/services/audit";
import { runMetaAdsSync } from "@/server/jobs/handlers/meta-ads-sync";
import { getPlatformSettings } from "@/server/services/platform-settings";
import { getOrCreateOrgCalendar, shareCalendar, unshareCalendar, isGoogleMeetEnabled } from "@/server/services/google-calendar";
import type { ActionState } from "./types";

const renameSchema = z.object({ name: z.string().min(2, "Requerido").max(120) });

export async function renameOrganizationAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }

  const parsed = renameSchema.safeParse({ name: formData.get("name") });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  await prisma.organization.update({
    where: { id: session.user.organizationId },
    data: { name: parsed.data.name },
  });

  revalidatePath("/dashboard/organization");
  return { error: null, message: "Nombre actualizado." };
}

// Mismos límites que ai/follow-up.ts (clampMessageLimit) — se repiten acá
// nada más para poder dar un mensaje de error claro antes de guardar; el
// clamp real que protege el gasto vive en follow-up.ts, no acá.
const AI_MESSAGE_LIMIT_MIN = 5;
const AI_MESSAGE_LIMIT_MAX = 100;

const aiSettingsSchema = z.object({
  aiMessageLimit: z.coerce
    .number()
    .int()
    .min(AI_MESSAGE_LIMIT_MIN, `Mínimo ${AI_MESSAGE_LIMIT_MIN}`)
    .max(AI_MESSAGE_LIMIT_MAX, `Máximo ${AI_MESSAGE_LIMIT_MAX}`),
});

export async function updateAiSettingsAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }

  const parsed = aiSettingsSchema.safeParse({
    aiMessageLimit: formData.get("aiMessageLimit"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  await prisma.organization.update({
    where: { id: session.user.organizationId },
    data: { aiMessageLimit: parsed.data.aiMessageLimit },
  });

  revalidatePath("/dashboard/organization");
  return { error: null, message: "Configuración de IA actualizada." };
}

// Mismo criterio de límites razonables que aiSettingsSchema de arriba: da un
// mensaje de error claro antes de guardar, no un 500 silencioso.
const bookingSettingsSchema = z
  .object({
    timezone: z.string().min(1, "Requerido").max(60),
    bookingDays: z
      .array(z.coerce.number().int().min(0).max(6))
      .min(1, "Elegí al menos un día"),
    bookingStartHour: z.coerce.number().int().min(0).max(23),
    bookingEndHour: z.coerce.number().int().min(1).max(24),
    bookingDurationMinutes: z.coerce.number().int().min(10).max(240),
    bookingLeadHours: z.coerce.number().int().min(0).max(168),
  })
  .refine((d) => d.bookingEndHour > d.bookingStartHour, {
    message: "La hora de fin debe ser posterior a la de inicio",
    path: ["bookingEndHour"],
  });

/**
 * Horario habilitado para que el bot de calificación ofrezca reuniones (ver
 * server/services/availability.ts) — antes era una variable de entorno fija
 * para todas las organizaciones, ahora es esto.
 */
export async function updateBookingSettingsAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }

  const parsed = bookingSettingsSchema.safeParse({
    timezone: formData.get("timezone"),
    bookingDays: formData.getAll("bookingDays"),
    bookingStartHour: formData.get("bookingStartHour"),
    bookingEndHour: formData.get("bookingEndHour"),
    bookingDurationMinutes: formData.get("bookingDurationMinutes"),
    bookingLeadHours: formData.get("bookingLeadHours"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  await prisma.organization.update({
    where: { id: session.user.organizationId },
    data: parsed.data,
  });

  revalidatePath("/dashboard/organization");
  return { error: null, message: "Horario de citas actualizado." };
}

// ─── Asignación automática de leads (F14) ───────────────────────────────

const autoAssignSchema = z.object({
  autoAssignSlaMinutes: z.coerce.number().int().min(1, "Mínimo 1 minuto").max(240, "Máximo 240 minutos"),
  // Vacío = sin tope.
  autoAssignMaxOpen: z.preprocess(
    (v) => (v === "" || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(1, "El tope debe ser al menos 1").max(500).nullable(),
  ),
});

export async function updateAutoAssignSettingsAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }
  const organizationId = session.user.organizationId;

  const parsed = autoAssignSchema.safeParse({
    autoAssignSlaMinutes: formData.get("autoAssignSlaMinutes"),
    autoAssignMaxOpen: formData.get("autoAssignMaxOpen"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }
  const enabled = formData.get("autoAssignEnabled") === "on";

  const before = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { autoAssignEnabled: true, autoAssignMaxOpen: true, autoAssignSlaMinutes: true },
  });

  if (enabled) {
    const sellers = await prisma.organizationMembership.count({
      where: { organizationId, availableForLeads: true, user: { role: { notIn: ["SYSTEM", "SUPERADMIN"] } } },
    });
    if (sellers === 0) {
      return { error: "Marca al menos a un integrante como disponible para recibir leads antes de activarlo." };
    }
  }

  const data = { autoAssignEnabled: enabled, ...parsed.data };
  await prisma.organization.update({ where: { id: organizationId }, data });
  await audit({
    entityType: "Organization",
    entityId: organizationId,
    action: "auto_assign_settings_updated",
    userId: session.user.id,
    organizationId,
    before,
    after: data,
  });

  revalidatePath("/dashboard/organization");
  return {
    error: null,
    message: enabled ? "Asignación automática activada." : "Asignación automática desactivada.",
  };
}

/** Enciende o apaga el seguimiento automático: tarjeta en Seguimiento + análisis de la IA para cada chat nuevo. */
export async function updateAutoTrackLeadsAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }
  const organizationId = session.user.organizationId;
  const enabled = formData.get("autoTrackLeads") === "on";

  const before = await prisma.organization.findUnique({ where: { id: organizationId }, select: { autoTrackLeads: true } });
  await prisma.organization.update({ where: { id: organizationId }, data: { autoTrackLeads: enabled } });
  await audit({
    entityType: "Organization",
    entityId: organizationId,
    action: "auto_track_leads_updated",
    userId: session.user.id,
    organizationId,
    before,
    after: { autoTrackLeads: enabled },
  });

  revalidatePath("/dashboard/organization");
  return { error: null, message: enabled ? "Seguimiento automático activado." : "Seguimiento automático desactivado." };
}

/** Marca si un integrante entra o no al reparto de leads. */
export async function setMemberAvailabilityAction(userId: string, available: boolean): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }
  const organizationId = session.user.organizationId;

  const updated = await prisma.organizationMembership.updateMany({
    where: { organizationId, userId },
    data: { availableForLeads: available },
  });
  if (updated.count === 0) return { error: "Esa persona no está en tu equipo" };

  await audit({
    entityType: "OrganizationMembership",
    entityId: userId,
    action: available ? "lead_availability_on" : "lead_availability_off",
    userId: session.user.id,
    organizationId,
  });

  revalidatePath("/dashboard/organization");
  return { error: null };
}

/**
 * Elige cuál de las cuentas publicitarias autorizadas en "Conectar con
 * Facebook" usa esta organización. Se vuelve a listar con el token guardado
 * para no confiar en el ID que manda el navegador.
 */
export async function selectMetaAdAccountAction(adAccountId: string): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }

  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: session.user.organizationId },
    select: { metaAdsAccessToken: true, metaAdAccountId: true },
  });
  if (!org.metaAdsAccessToken) return { error: "Primero conectá con Facebook." };

  const settings = await getPlatformSettings();
  if (!settings.whatsappAppId || !settings.whatsappAppSecret) {
    return { error: "Falta configurar la app de Meta en /admin/settings." };
  }

  let accounts;
  try {
    accounts = await listAdAccounts(decrypt(org.metaAdsAccessToken), {
      appId: settings.whatsappAppId,
      appSecret: settings.whatsappAppSecret,
    });
  } catch {
    return { error: "No se pudo consultar Meta. Probá reconectar." };
  }
  const chosen = accounts.find((a) => a.id === adAccountId);
  if (!chosen) return { error: "Esa cuenta no está entre las autorizadas." };

  const info = await getAdAccountInfo(chosen.id, decrypt(org.metaAdsAccessToken));
  await prisma.organization.update({
    where: { id: session.user.organizationId },
    data: {
      metaAdAccountId: chosen.id,
      ...(org.metaAdAccountId !== chosen.id ? { metaConversionDatasetId: null, metaConversionWabaId: null, metaConversionDestinationRequired: true } : {}),
      metaAdAccountName: chosen.name,
      metaAdCurrency: info?.currency ?? null,
      metaAdsLastSyncedAt: null,
    },
  });

  await audit({
    entityType: "MetaAds",
    entityId: session.user.organizationId,
    action: "meta_ads_account_selected",
    userId: session.user.id,
    organizationId: session.user.organizationId,
    after: { adAccountId: chosen.id },
  });

  revalidatePath("/dashboard/organization");
  return { error: null, message: "Cuenta publicitaria actualizada." };
}

/**
 * "Sincronizar ahora": corre la misma consulta del cron, a pedido del dueño.
 * Pasa por Meta de verdad (Marketing API) y devuelve cuántas filas trajo.
 */
export async function saveMetaConversionDestinationAction(datasetId: string, wabaId: string): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }
  const dataset = datasetId.trim();
  const waba = wabaId.trim();
  if ((dataset || waba) && (!/^\d+$/.test(dataset) || !/^\d+$/.test(waba))) {
    return { error: "Indica ambos identificadores numéricos o deja ambos vacíos." };
  }
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: session.user.organizationId }, select: { metaAdAccountId: true },
  });
  if (dataset && !org.metaAdAccountId) return { error: "Primero conecta la cuenta publicitaria." };
  await prisma.organization.update({
    where: { id: session.user.organizationId },
    data: { metaConversionDatasetId: dataset || null, metaConversionWabaId: waba || null, metaConversionDestinationRequired: true },
  });
  revalidatePath("/dashboard/organization");
  return { error: null, message: "Destino de conversiones actualizado." };
}

/**
 * Configuración manual de Meta (solo si el superadmin la habilitó para esta organización): el dueño pega la cuenta,
 * el portafolio, la página, el dataset, el WABA y un token de sistema. Antes de guardar, Meta confirma que el token
 * puede leer la cuenta, que pertenece al portafolio y que la moneda coincide. El token se guarda cifrado.
 */
export async function saveMetaManualSetupAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }
  const organizationId = session.user.organizationId;
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { metaManualSetupEnabled: true },
  });
  if (!org.metaManualSetupEnabled) return { error: "La configuración manual no está habilitada para esta organización." };

  const field = (name: string) => String(formData.get(name) ?? "").trim();
  const adAccountId = field("adAccountId").replace(/^act_/i, "");
  const businessId = field("businessId");
  const pageId = field("pageId");
  const datasetId = field("datasetId");
  const wabaId = field("wabaId");
  const currency = field("currency").toUpperCase() || null;
  const token = field("token");

  if (!/^\d{6,20}$/.test(adAccountId)) return { error: "El ID de la cuenta publicitaria debe ser numérico." };
  if (businessId && !/^\d{6,20}$/.test(businessId)) return { error: "El ID del portafolio debe ser numérico." };
  if (pageId && !/^\d{6,20}$/.test(pageId)) return { error: "El ID de la página debe ser numérico." };
  if ((datasetId || wabaId) && (!/^\d+$/.test(datasetId) || !/^\d+$/.test(wabaId))) {
    return { error: "Indica el dataset y el WABA, ambos numéricos, o deja ambos vacíos." };
  }
  if (!token) return { error: "Pega el token de sistema." };
  if (token.length > 1000) return { error: "El token es demasiado largo." };

  const check = await verifyManualMetaAccount({ adAccountId, accessToken: token, businessId: businessId || null, expectedCurrency: currency });
  if (!check.ok) return { error: check.error };

  const data = {
    metaAdAccountId: `act_${adAccountId}`,
    metaAdAccountName: check.name,
    metaAdCurrency: check.currency,
    metaBusinessId: check.businessId,
    metaPageId: pageId || null,
    metaAdsAccessToken: encrypt(token),
    // Los tokens de sistema no vencen como los de inicio de sesión: no se renuevan ni se marcan como caducados.
    metaAdsTokenExpiresAt: null,
    metaAdsConnectedAt: new Date(),
    metaAdsLastSyncedAt: null,
    metaConversionDatasetId: datasetId || null,
    metaConversionWabaId: wabaId || null,
    metaConversionDestinationRequired: true,
  };
  await prisma.organization.update({ where: { id: organizationId }, data });
  // La auditoría no guarda el token: solo qué cuenta y qué portafolio quedaron configurados.
  await audit({
    entityType: "MetaAds",
    entityId: organizationId,
    action: "meta_manual_setup",
    userId: session.user.id,
    organizationId,
    after: { adAccountId: data.metaAdAccountId, businessId: check.businessId, pageId: pageId || null, datasetId: datasetId || null, wabaId: wabaId || null },
  });
  revalidatePath("/dashboard/organization");
  return { error: null, message: "Configuración de Meta guardada y verificada. Pulsa «Sincronizar ahora» para traer los datos." };
}

export async function syncMetaAdsNowAction(): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }
  const organizationId = session.user.organizationId;

  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { metaAdsLastSyncedAt: true },
  });
  // Evita martillar la API de Meta con clics repetidos.
  if (org.metaAdsLastSyncedAt && Date.now() - org.metaAdsLastSyncedAt.getTime() < 30_000) {
    return { error: "Se acaba de sincronizar. Esperá unos segundos." };
  }

  let result;
  try {
    result = await runMetaAdsSync({ organizationId });
  } catch {
    return { error: "Meta no respondió bien. Probá de nuevo en un rato." };
  }
  if (result.status === "revoked") return { error: "La conexión venció. Volvé a conectar con Facebook." };
  if (result.status === "skipped") return { error: "Conectá primero tu cuenta publicitaria." };

  await audit({
    entityType: "MetaAds",
    entityId: organizationId,
    action: "meta_ads_synced_manually",
    userId: session.user.id,
    organizationId,
    after: { rows: result.rows },
  });

  revalidatePath("/dashboard/organization");
  return { error: null, message: `Listo: Meta devolvió ${result.rows} filas de gasto por anuncio y día.` };
}

/** Borra el token y la cuenta; el histórico de AdSpendSnapshot ya guardado se conserva. */
export async function disconnectMetaAdsAction(): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }

  await prisma.organization.update({
    where: { id: session.user.organizationId },
    data: {
      metaAdsAccessToken: null,
      metaAdsTokenExpiresAt: null,
      metaAdsConnectedAt: null,
      metaAdAccountId: null,
      metaConversionDatasetId: null,
      metaConversionWabaId: null,
      metaConversionDestinationRequired: true,
      metaAdAccountName: null,
      metaAdCurrency: null,
    },
  });
  await audit({
    entityType: "MetaAds",
    entityId: session.user.organizationId,
    action: "meta_ads_disconnected",
    userId: session.user.id,
    organizationId: session.user.organizationId,
  });

  revalidatePath("/dashboard/organization");
  return { error: null };
}

const shareCalendarSchema = z.object({ email: z.email("Correo inválido") });

/**
 * Comparte el calendario de Google de la organización (solo lectura) con un
 * correo — quien lo reciba ve ahí TODAS las reuniones que se agenden con
 * Google Meet desde esta organización, no solo una puntual. Crea el
 * calendario si todavía no existía (primera vez que se comparte o se agenda
 * una reunión con Meet).
 */
export async function shareOrgCalendarAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }
  if (!isGoogleMeetEnabled()) {
    return { error: "Google Meet no está configurado en el servidor." };
  }

  const parsed = shareCalendarSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: session.user.organizationId },
    select: { name: true, googleCalendarShares: true },
  });
  if (org.googleCalendarShares.includes(parsed.data.email)) {
    return { error: "Ese correo ya tiene acceso." };
  }

  try {
    const calendarId = await getOrCreateOrgCalendar(session.user.organizationId, org.name);
    await shareCalendar(calendarId, parsed.data.email);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "No se pudo compartir el calendario." };
  }

  await prisma.organization.update({
    where: { id: session.user.organizationId },
    data: { googleCalendarShares: { push: parsed.data.email } },
  });

  revalidatePath("/dashboard/organization");
  return { error: null, message: "Calendario compartido." };
}

export async function unshareOrgCalendarAction(email: string): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }

  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: session.user.organizationId },
    select: { googleCalendarId: true, googleCalendarShares: true },
  });

  if (org.googleCalendarId) {
    await unshareCalendar(org.googleCalendarId, email).catch(() => {});
  }

  await prisma.organization.update({
    where: { id: session.user.organizationId },
    data: { googleCalendarShares: org.googleCalendarShares.filter((e) => e !== email) },
  });

  revalidatePath("/dashboard/organization");
  return { error: null };
}

/**
 * Borra la organización entera: bots, conexiones de WhatsApp, contactos,
 * oportunidades, conversaciones, mensajes, base de conocimiento y las
 * membresías del equipo (cascada por las relaciones del schema). Desde que
 * un usuario puede pertenecer a varias organizaciones, esto ya NO borra a
 * los usuarios -- solo su membresía en esta -- para no destruir cuentas que
 * también pertenecen a otra organización. Es irreversible -- por eso exige
 * escribir el nombre exacto de la organización, no un simple "sí/no". Los
 * registros de auditoría quedan (no tienen relación con clave foránea a
 * propósito), como rastro de que existió y se borró.
 */
export async function deleteOrganizationAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "OWNER" || !session.user.organizationId) {
    return { error: "Solo el dueño de la organización puede eliminarla" };
  }

  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: session.user.organizationId },
    select: { id: true, name: true },
  });

  const childCount = await prisma.organization.count({ where: { parentId: org.id } });
  if (childCount > 0) {
    return { error: "Esta organización tiene suborganizaciones. Elimínalas primero (entra a cada una y bórrala)." };
  }

  const confirmation = String(formData.get("confirmName") ?? "");
  if (confirmation !== org.name) {
    return { error: `Escribe exactamente "${org.name}" para confirmar` };
  }

  // Quién más tenía esta organización como activa -- después de borrarla
  // (SetNull en cascada) les queda organizationId null aunque tengan otra
  // membresía; se los pasa a otra que les quede, para no dejarlos varados
  // con el panel roto teniendo a dónde ir.
  const affectedUserIds = (
    await prisma.user.findMany({ where: { organizationId: org.id }, select: { id: true } })
  ).map((u) => u.id);

  await prisma.organization.delete({ where: { id: org.id } });

  for (const userId of affectedUserIds) {
    const another = await prisma.organizationMembership.findFirst({ where: { userId } });
    if (another) {
      await prisma.user.update({
        where: { id: userId },
        data: { organizationId: another.organizationId, role: another.role },
      });
    }
  }

  await signOut({ redirectTo: "/login" });
  return { error: null };
}

