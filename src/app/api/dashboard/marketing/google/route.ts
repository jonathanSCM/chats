import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/server/auth";
import { prisma } from "@/server/db/client";
import { getOrgStages, openStages, wonStage } from "@/server/services/pipeline";
import { getGoogleAdsDashboardAccount } from "@/server/services/google-ads-dashboard";
import { buildGoogleAdsDashboard } from "@/lib/google-ads-dashboard";
import { dateInZone, reportStart, toAccountCurrency } from "@/lib/google-ads-report";
import { LANDING_VISIT_SELECT } from "@/lib/landing-report";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Panel de Marketing de Google Ads: gasto de la cuenta conectada frente a los leads y ventas de las landings. */
export async function GET(req: NextRequest) {
  const session = await auth();
  const organizationId = session?.user?.organizationId;
  if (!organizationId) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  // El gasto publicitario solo lo ven los administradores.
  if (session.user.role !== "OWNER" && session.user.role !== "SUPERADMIN") {
    return NextResponse.json({ error: "No disponible" }, { status: 403 });
  }
  const account = await getGoogleAdsDashboardAccount(organizationId);
  if (!account) return NextResponse.json({ error: "No disponible" }, { status: 404 });

  const params = req.nextUrl.searchParams;
  const date = (name: string) => {
    const value = params.get(name);
    return value && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;
  };
  const firstVisit = await prisma.landingVisit.findFirst({
    where: { organizationId },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  });
  const now = new Date();
  const since = date("from") ?? reportStart(firstVisit?.createdAt ?? null, now);
  const until = date("to") ?? dateInZone(now, account.timeZone);
  const range = { organizationId, customerId: account.customerId, date: { gte: new Date(since), lte: new Date(until) } };

  const [spend, keywords, visits, stages] = await Promise.all([
    prisma.googleAdsCampaignDay.findMany({
      where: range,
      select: { campaignId: true, campaignName: true, date: true, cost: true, clicks: true, impressions: true },
    }),
    prisma.googleAdsKeywordDay.groupBy({
      by: ["campaignId", "keyword", "matchType"],
      where: range,
      _sum: { cost: true, clicks: true, impressions: true },
    }),
    prisma.landingVisit.findMany({ where: { organizationId, contactId: { not: null } }, select: LANDING_VISIT_SELECT }),
    getOrgStages(organizationId),
  ]);

  const contactIds = [...new Set(visits.map((v) => v.contactId!))];
  const [opportunities, contacts] = await Promise.all([
    prisma.opportunity.findMany({
      where: { organizationId, contactId: { in: contactIds } },
      select: {
        id: true,
        contactId: true,
        stageId: true,
        assignedToId: true,
        serviceInterest: true,
        currency: true,
        estimatedValue: true,
        proposalSentAt: true,
        wonAt: true,
        lostAt: true,
        stage: { select: { role: true, requiresProposalFields: true } },
      },
    }),
    prisma.contact.findMany({ where: { organizationId, id: { in: contactIds } }, select: { id: true, city: true } }),
  ]);
  const changes = opportunities.length
    ? await prisma.auditLog.findMany({
        where: { organizationId, entityType: "Opportunity", action: "stage_change", entityId: { in: opportunities.map((o) => o.id) } },
        select: { entityId: true, after: true },
      })
    : [];
  const reached = new Map<string, Set<string>>();
  for (const change of changes) {
    const stageId = (change.after as { stageId?: unknown } | null)?.stageId;
    if (typeof stageId === "string") reached.set(change.entityId, (reached.get(change.entityId) ?? new Set()).add(stageId));
  }
  const won = wonStage(stages);
  // El que fijó el dueño; si no, el del día.
  const ownRate = account.usdRate ? Number(account.usdRate) : null;
  const usdRate = ownRate ?? (account.autoRate ? Number(account.autoRate) : null);

  const dashboard = buildGoogleAdsDashboard({
    spend: spend.map((s) => ({ ...s, cost: Number(s.cost) })),
    keywords: keywords.map((k) => ({
      campaignId: k.campaignId,
      keyword: k.keyword,
      matchType: k.matchType,
      cost: Number(k._sum.cost ?? 0),
      clicks: k._sum.clicks ?? 0,
      impressions: k._sum.impressions ?? 0,
    })),
    visits,
    opportunities: opportunities.map((o) => ({
      id: o.id,
      contactId: o.contactId,
      stageId: o.stageId,
      open: o.stage.role === null,
      quoted: Boolean(o.proposalSentAt) || o.stage.requiresProposalFields,
      won: o.stage.role === "WON",
      ...toAccountCurrency(o.estimatedValue ? Number(o.estimatedValue) : 0, o.currency, account.currency, usdRate),
      closedAt: o.wonAt ?? o.lostAt,
      assignedToId: o.assignedToId,
      service: o.serviceInterest,
    })),
    cityByContact: new Map(contacts.map((c) => [c.id, c.city])),
    stages: [...openStages(stages), ...(won ? [won] : [])],
    reached,
    since,
    until,
    currency: account.currency,
    timeZone: account.timeZone,
    filters: {
      campaignId: params.get("campaignId"),
      vendorId: params.get("vendorId"),
      service: params.get("service"),
      city: params.get("city"),
    },
  });

  return NextResponse.json({
    ...dashboard,
    // Solo tiene sentido cuando la cuenta no está en dólares.
    usdRate: account.currency === "USD" ? null : usdRate,
    usdRateAutomatic: ownRate === null,
    usdRateAt: ownRate === null ? (account.autoRateAt?.toISOString() ?? null) : null,
    firstVisit: firstVisit ? dateInZone(firstVisit.createdAt, account.timeZone) : null,
    lastSyncedAt: account.lastSyncedAt?.toISOString() ?? null,
    syncError: account.lastError,
  });
}
