import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { processJobs, enqueue } from "@/server/jobs";
import { renewExpiringGoogleCalendarWatches } from "@/server/services/google-calendar-user";
import { prisma } from "@/server/db/client";
import { emitSettledMeetingTranscripts } from "@/server/integrations/domain-events";
import { sweepLeadSla } from "@/server/services/lead-assignment";
import { findOrgsNeedingCopies } from "@/server/services/member-copies";
import { isMarketingEnabled } from "@/lib/features";
import { isGoogleAdsConfigured } from "@/server/services/google-ads";
import { isRateDue } from "@/server/services/exchange-rate";

// El gasto de HOY cambia durante el día: se refresca varias veces (cada ~5 h), no una.
const META_ADS_SYNC_INTERVAL_HOURS = 5;
const META_ADS_SYNC_BUCKET_HOURS = 6;
const MEETING_SUMMARY_BATCH = 5;
const GOOGLE_ADS_SYNC_HOURS = 6;
const MEETING_SETTLE_MINUTES = 10;

/**
 * Encola el resumen de IA de las reuniones que ya terminaron de recibir su
 * transcripción y todavía no tienen resumen. También sirve de relleno de
 * las anteriores. Las ya resumidas se actualizan a mano desde la pantalla.
 * Pocas por tick para no pegar un pico de gasto de IA.
 */
async function enqueueMeetingSummaries(): Promise<void> {
  // Solo el interruptor general: cada organización decide con SU clave si puede resumir (ver generateMeetingSummary).
  if (process.env.AI_ENABLED === "false") return;

  const settledBefore = new Date(Date.now() - MEETING_SETTLE_MINUTES * 60_000);
  const candidates = await prisma.meeting.findMany({
    where: {
      updatedAt: { lt: settledBefore },
      scheduledAt: { lt: settledBefore },
      OR: [{ transcript: { not: null } }, { audioTranscript: { not: null } }],
      aiSummaryAt: null,
    },
    select: { id: true },
    orderBy: { updatedAt: "desc" },
    take: MEETING_SUMMARY_BATCH,
  });

  const day = new Date().toISOString().slice(0, 10);
  for (const m of candidates) {
    await enqueue({
      type: "meeting_summary",
      payload: { meetingId: m.id },
      uniqueKey: `meeting-summary-${m.id}-${day}`,
    });
  }
}

/**
 * Encola el sync de gasto de Meta Ads para cada organización que tenga
 * cuenta publicitaria configurada y no se haya sincronizado en las últimas
 * ~20h (o nunca) -- mismo patrón que renewExpiringGoogleCalendarWatches
 * más abajo. uniqueKey evita encolar dos veces si el tick anterior todavía
 * no terminó de procesar el job.
 */
async function syncMetaAdsIfDue(): Promise<void> {
  const cutoff = new Date(Date.now() - META_ADS_SYNC_INTERVAL_HOURS * 60 * 60 * 1000);

  const orgs = await prisma.organization.findMany({
    where: {
      metaAdAccountId: { not: null },
      metaAdsAccessToken: { not: null },
      OR: [{ metaAdsLastSyncedAt: null }, { metaAdsLastSyncedAt: { lt: cutoff } }],
    },
    select: { id: true },
  });

  for (const org of orgs) {
    await enqueue({
      type: "meta_ads_sync",
      payload: { organizationId: org.id },
      // Con fecha en la clave: una clave fija chocaba para siempre con un job
      // viejo ya terminado o fallido y el sync nunca volvía a encolarse.
      uniqueKey: `meta-ads-sync-${org.id}-${new Date().toISOString().slice(0, 10)}-${Math.floor(new Date().getUTCHours() / META_ADS_SYNC_BUCKET_HOURS)}`,
    });
  }
}

/** Gasto de Google Ads de cada organización con cuenta elegida: una vez por tramo de 6 horas (también si falló antes). */
async function syncGoogleAdsIfDue(): Promise<void> {
  const connections = await prisma.googleAdsConnection.findMany({
    where: { refreshToken: { not: null }, customerId: { not: null }, organization: { landingsEnabled: true } },
    select: { organizationId: true },
  });
  const day = new Date().toISOString().slice(0, 10);
  const slot = Math.floor(new Date().getUTCHours() / GOOGLE_ADS_SYNC_HOURS);
  for (const { organizationId } of connections) {
    await enqueue({ type: "google_ads_sync", payload: { organizationId }, uniqueKey: `google-ads-sync-${organizationId}-${day}-${slot}` });
  }
}

/** Tipo de cambio del día para las cuentas de Google Ads que no están en dólares. */
async function syncExchangeRatesIfDue(): Promise<void> {
  const connections = await prisma.googleAdsConnection.findMany({
    where: { currency: { not: null }, organization: { landingsEnabled: true } },
    select: { organizationId: true, currency: true, timeZone: true, autoRateAt: true },
  });
  const now = new Date();
  for (const c of connections) {
    if (c.currency === "USD" || !isRateDue(c.autoRateAt, c.timeZone, now)) continue;
    await enqueue({
      type: "exchange_rate_sync",
      payload: { organizationId: c.organizationId },
      uniqueKey: `exchange-rate-${c.organizationId}-${c.currency}-${now.toISOString().slice(0, 10)}`,
    });
  }
}

/** Una revisión por hora de cada número con reuniones conjuntas (se procesa en el siguiente tick). */
async function enqueueJointAvailabilityChecks(): Promise<void> {
  const teams = await prisma.meetingTeam.findMany({ where: { enabled: true }, select: { botId: true } });
  const hour = new Date().toISOString().slice(0, 13);
  for (const { botId } of teams) {
    await enqueue({ type: "joint_availability_check", payload: { botId }, uniqueKey: `joint-check-${botId}-${hour}` });
  }
}

/** Copias de las reuniones en el calendario de cada miembro: solo se encola lo que tiene algo pendiente. */
async function enqueueMemberCopies(): Promise<void> {
  const minute = new Date().toISOString().slice(0, 16);
  for (const organizationId of await findOrgsNeedingCopies()) {
    await enqueue({ type: "member_copies_sync", payload: { organizationId }, uniqueKey: `member-copies-${organizationId}-${minute}` });
  }
}

/**
 * Latido de la cola. Lo invoca una Scheduled Task de Coolify cada minuto:
 *
 *   curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://tu-dominio/api/cron/tick
 *
 * En la práctica el webhook ya dispara el procesamiento al instante; este
 * endpoint es la red de seguridad para reintentos y trabajos diferidos
 * (debounce del análisis, recordatorios, reportes).
 */
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("[cron] CRON_SECRET no está configurada — rechazando.");
    return new NextResponse("Not configured", { status: 503 });
  }

  const provided = req.headers.get("authorization")?.replace("Bearer ", "") ?? "";
  const expectedBuf = Buffer.from(secret);
  const providedBuf = Buffer.from(provided);
  const authorized =
    expectedBuf.length === providedBuf.length && timingSafeEqual(expectedBuf, providedBuf);

  if (!authorized) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // Avisos al integrador antes de procesar la cola: así salen en este mismo tick.
  await emitSettledMeetingTranscripts().catch((error) => {
    console.error("[cron] Error emitiendo transcripciones de reuniones:", error);
  });

  const result = await processJobs();

  // Asignación automática: reintenta lo que quedó sin dueño y vigila el tiempo de respuesta.
  await sweepLeadSla().catch((error) => {
    console.error("[cron] Error en el barrido de asignación de leads:", error);
  });

  // Barato la mayoría de los ticks (sin cuentas por vencer, es un SELECT
  // vacío) -- no vale la pena un job aparte solo para esto.
  await renewExpiringGoogleCalendarWatches().catch((error) => {
    console.error("[cron] Error renovando suscripciones de Google Calendar:", error);
  });

  await enqueueMeetingSummaries().catch((error) => {
    console.error("[cron] Error encolando resúmenes de reuniones:", error);
  });

  await enqueueJointAvailabilityChecks().catch((error) => {
    console.error("[cron] Error encolando la revisión de reuniones conjuntas:", error);
  });

  await enqueueMemberCopies().catch((error) => {
    console.error("[cron] Error encolando las copias de reuniones para el equipo:", error);
  });

  await syncExchangeRatesIfDue().catch((error) => {
    console.error("[cron] Error encolando el tipo de cambio:", error);
  });

  if (isGoogleAdsConfigured()) {
    await syncGoogleAdsIfDue().catch((error) => {
      console.error("[cron] Error encolando el sync de Google Ads:", error);
    });
  }

  if (isMarketingEnabled()) {
    await syncMetaAdsIfDue().catch((error) => {
      console.error("[cron] Error encolando el sync de Meta Ads:", error);
    });
  }

  return NextResponse.json(result);
}

// Algunos programadores solo saben hacer GET.
export const GET = POST;
