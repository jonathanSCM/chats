import { redirect } from "next/navigation";
import Link from "next/link";
import { auth } from "@/server/auth";
import { prisma } from "@/server/db/client";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { getOrgServices } from "@/server/services/services-catalog";
import { getOrgMemberUserIds } from "@/server/services/organization-membership";
import { MarketingClient } from "./_components/marketing-client";
import { isMarketingEnabled } from "@/lib/features";
import { getT } from "@/lib/i18n/server";
import { getGoogleAdsDashboardAccount } from "@/server/services/google-ads-dashboard";
import { GoogleAdsClient } from "./_components/google-ads-client";
import { normalizeMetaAdAccountId } from "@/lib/meta-ad-account";

const PLATFORMS = [
  { key: "meta", label: "Meta Ads" },
  { key: "google", label: "Google Ads" },
] as const;

export default async function MarketingPage({ searchParams }: { searchParams: Promise<{ plataforma?: string }> }) {
  const { plataforma } = await searchParams;
  const session = await auth();
  if (!session?.user.organizationId) redirect("/login");

  const organizationId = session.user.organizationId;
  // Meta depende de su interruptor general; Google, de que la organización tenga su cuenta conectada (solo admin).
  const isAdmin = session.user.role === "OWNER" || session.user.role === "SUPERADMIN";
  const google = isAdmin ? await getGoogleAdsDashboardAccount(organizationId) : null;
  const meta = isMarketingEnabled();
  if (!meta && !google) redirect("/dashboard");
  const platform = google && (!meta || plataforma === "google") ? "google" : "meta";

  const tabs = meta && google && (
    <nav className="mb-6 flex gap-4 border-b border-border text-sm">
      {PLATFORMS.map((p) => (
        <Link
          key={p.key}
          href={`/dashboard/marketing?plataforma=${p.key}`}
          className={`-mb-px border-b-2 pb-2 ${platform === p.key ? "border-accent font-medium text-accent" : "border-transparent text-ink-muted hover:text-ink"}`}
        >
          {p.label}
        </Link>
      ))}
    </nav>
  );

  return (
    <>
      {tabs}
      {platform === "google" && google ? (
        <GoogleAdsMarketing organizationId={organizationId} customerId={google.customerId} accountName={google.customerName ?? "Google Ads"} />
      ) : (
        <MetaMarketing organizationId={organizationId} isOwner={session.user.role === "OWNER"} />
      )}
    </>
  );
}

async function filterOptions(organizationId: string) {
  const [members, services, citiesRaw] = await Promise.all([
    getOrgMemberUserIds(organizationId).then((ids) =>
      prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true }, orderBy: { name: "asc" } }),
    ),
    getOrgServices(organizationId),
    prisma.contact.findMany({
      where: { organizationId, city: { not: null } },
      select: { city: true },
      distinct: ["city"],
    }),
  ]);
  return {
    members: members.map((m) => ({ id: m.id, name: m.name || m.email })),
    services: services.map((s) => s.label),
    cities: citiesRaw.map((c) => c.city!).filter(Boolean),
  };
}

async function GoogleAdsMarketing({ organizationId, customerId, accountName }: { organizationId: string; customerId: string; accountName: string }) {
  const [options, campaigns] = await Promise.all([
    filterOptions(organizationId),
    prisma.googleAdsCampaignDay.findMany({
      where: { organizationId, customerId },
      select: { campaignId: true, campaignName: true },
      distinct: ["campaignId"],
      orderBy: { date: "desc" },
    }),
  ]);
  return (
    <GoogleAdsClient
      accountName={accountName}
      campaigns={campaigns.map((c) => ({ id: c.campaignId, name: c.campaignName }))}
      {...options}
    />
  );
}

async function MetaMarketing({ organizationId, isOwner }: { organizationId: string; isOwner: boolean }) {
  const t = await getT();
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { metaAdAccountId: true },
  });

  if (!org.metaAdAccountId) {
    return (
      <div className="max-w-lg animate-fade-up">
        <h1 className="mb-1 text-2xl font-bold">Marketing</h1>
        <p className="mb-8 text-sm text-ink-muted">{t("Embudo comercial conectado al gasto de Meta Ads.")}</p>
        <Card>
          <CardTitle className="mb-1">{t("Todavía no hay cuenta publicitaria conectada")}</CardTitle>
          <CardDescription className="mb-4">
            {t("Conecta tu cuenta publicitaria con Facebook en Organización → Integraciones para que empiece a sincronizarse el gasto: después se actualiza sola cada ~20 horas.")}
          </CardDescription>
          {isOwner && (
            <Link href="/dashboard/organization" className="text-sm text-accent hover:underline">
              {t("Ir a Organización →")}
            </Link>
          )}
        </Card>
      </div>
    );
  }

  const [options, sourcesRaw, adRows] = await Promise.all([
    filterOptions(organizationId),
    prisma.contact.findMany({
      where: { organizationId, source: { not: null } },
      select: { source: true },
      distinct: ["source"],
    }),
    prisma.adSpendSnapshot.findMany({
      where: { organizationId, adAccountId: normalizeMetaAdAccountId(org.metaAdAccountId) ?? "" },
      select: { campaignId: true, campaignName: true, adsetId: true, adsetName: true, adId: true, adName: true },
      distinct: ["adId"],
    }),
  ]);

  const campaigns = [...new Map(adRows.map((r) => [r.campaignId, r.campaignName])).entries()];
  const adsets = [...new Map(adRows.map((r) => [r.adsetId, r.adsetName])).entries()];
  const ads = [...new Map(adRows.map((r) => [r.adId, r.adName])).entries()];

  return (
    <MarketingClient
      {...options}
      sources={sourcesRaw.map((c) => c.source!).filter(Boolean)}
      campaigns={campaigns.map(([id, name]) => ({ id, name }))}
      adsets={adsets.map(([id, name]) => ({ id, name }))}
      ads={ads.map(([id, name]) => ({ id, name }))}
    />
  );
}
