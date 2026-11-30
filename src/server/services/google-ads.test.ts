import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  db: {
    googleAdsConnection: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    googleAdsCampaignDay: { deleteMany: vi.fn(), createMany: vi.fn() },
    googleAdsKeywordDay: { deleteMany: vi.fn(), createMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock("@/server/db/client", () => ({ prisma: m.db }));
vi.mock("@/lib/crypto", () => ({ encrypt: (v: string) => `enc:${v}`, decrypt: (v: string) => v.replace("enc:", "") }));

import {
  buildGoogleAdsAuthUrl,
  describeApiError,
  exchangeGoogleAdsCode,
  fetchCampaignDays,
  GOOGLE_ADS_SCOPE,
  listGoogleAdsAccounts,
} from "./google-ads";
import { dateInZone, refreshGoogleAdsAccounts, syncGoogleAds } from "./google-ads-connection";
import { buildGoogleAdsReport, reportStart, toAccountCurrency } from "@/lib/google-ads-report";
import type { LandingVisitRow } from "@/lib/landing-report";
import { buildGoogleAdsDashboard, normalizeKeyword, type DashboardInput, type DashboardOpportunity } from "@/lib/google-ads-dashboard";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Responde según la dirección pedida; cada prueba cambia solo lo que le importa. */
function google(handlers: { token?: () => Response; accessible?: () => Response; search?: (customerId: string, body: { query: string; pageToken?: string }) => Response }) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    if (url.includes("oauth2.googleapis.com/token")) return handlers.token?.() ?? json({ access_token: "acceso" });
    if (url.endsWith("customers:listAccessibleCustomers")) return handlers.accessible!();
    const id = /customers\/(\d+)\/googleAds:search$/.exec(url)![1];
    return handlers.search!(id, JSON.parse(String(init.body)));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("GOOGLE_ADS_CLIENT_ID", "id");
  vi.stubEnv("GOOGLE_ADS_CLIENT_SECRET", "secreto");
  vi.stubEnv("NEXTAUTH_URL", "https://crm.test/");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("autorización", () => {
  it("pide solo el permiso de Google Ads, con acceso sin conexión y la dirección de vuelta registrada", () => {
    const url = new URL(buildGoogleAdsAuthUrl("org1.abc"));
    expect(url.searchParams.get("redirect_uri")).toBe("https://crm.test/api/oauth/google-ads/callback");
    expect(url.searchParams.get("scope")).toBe(GOOGLE_ADS_SCOPE);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("state")).toBe("org1.abc");
    expect(url.toString()).not.toContain("secreto");
  });

  it("rechaza la conexión si no se marcó el permiso", async () => {
    google({ token: () => json({ access_token: "a", refresh_token: "r", scope: "openid" }) });
    await expect(exchangeGoogleAdsCode("codigo")).rejects.toThrow(/permiso de Google Ads/);
  });
});

describe("cuentas y campañas", () => {
  it("lista las cuentas publicitarias, también las que cuelgan de una administradora, y omite las que fallan", async () => {
    google({
      accessible: () => json({ resourceNames: ["customers/1000000000", "customers/2000000000", "customers/9000000000"] }),
      search: (id) => {
        if (id === "9000000000") return json({ error: { details: [{ errors: [{ errorCode: { authorizationError: "CUSTOMER_NOT_ENABLED" } }] }] } }, 403);
        if (id === "2000000000") return json({ results: [{ customerClient: { id: "2000000000", descriptiveName: "Directa", currencyCode: "PEN", timeZone: "America/Lima" } }] });
        return json({
          results: [
            { customerClient: { id: "1000000000", descriptiveName: "Administradora", manager: true } },
            { customerClient: { id: "2000000000", descriptiveName: "Directa" } },
            { customerClient: { id: "3000000000", descriptiveName: "Hija" } },
          ],
        });
      },
    });
    const accounts = await listGoogleAdsAccounts("acceso");
    expect(accounts.map((a) => [a.id, a.loginCustomerId])).toEqual([
      ["2000000000", "2000000000"], // el acceso directo gana
      ["3000000000", "1000000000"], // a través de la administradora
    ]);
  });

  it("explica que falta el nivel de acceso en Google Cloud", async () => {
    google({
      accessible: () => json({ resourceNames: ["customers/1000000000"] }),
      search: () => json([{ error: { details: [{ errors: [{ errorCode: { authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" } }] }] } }], 403),
    });
    await expect(listGoogleAdsAccounts("acceso")).rejects.toThrow(/Explorer/);
    expect(describeApiError(500, null)).toBe("Google Ads respondió 500.");
  });

  it("lee todas las páginas, convierte micros y manda la cuenta administradora", async () => {
    google({
      search: (_id, body) =>
        body.pageToken
          ? json({ results: [{ campaign: { id: "2", name: "B" }, segments: { date: "2026-11-02" }, metrics: {} }] })
          : json({
              nextPageToken: "p2",
              results: [{ campaign: { id: "1", name: "A" }, segments: { date: "2026-11-01" }, metrics: { costMicros: "12500000", clicks: "8", impressions: "100", conversions: 1.5 } }],
            }),
    });
    const rows = await fetchCampaignDays("acceso", { customerId: "3000000000", loginCustomerId: "1000000000" }, "2026-11-01", "2026-11-02");
    expect(rows).toEqual([
      { campaignId: "1", campaignName: "A", date: "2026-11-01", cost: 12.5, clicks: 8, impressions: 100, conversions: 1.5 },
      { campaignId: "2", campaignName: "B", date: "2026-11-02", cost: 0, clicks: 0, impressions: 0, conversions: 0 },
    ]);
    expect(fetchMock.mock.calls[0][1].headers["login-customer-id"]).toBe("1000000000");
    await expect(fetchCampaignDays("acceso", { customerId: "1", loginCustomerId: "1" }, "2026-11-01' OR 1=1", "2026-11-02")).rejects.toThrow();
  });
});

describe("sincronización", () => {
  const connection = {
    organizationId: "org1",
    refreshToken: "enc:refresco",
    customerId: "3000000000",
    loginCustomerId: "1000000000",
    timeZone: "America/Lima",
    lastSyncedAt: null,
    organization: { landingsEnabled: true },
  };
  const now = new Date("2026-11-28T03:00:00Z"); // todavía 27 en Lima

  const keywordRow = {
    campaign: { id: "1" },
    adGroup: { id: "7" },
    adGroupCriterion: { criterionId: "9", keyword: { text: "software a medida", matchType: "PHRASE" } },
    segments: { date: "2026-11-27" },
    metrics: { costMicros: "2000000", clicks: "3", impressions: "40" },
  };
  const campaignRow = { campaign: { id: "1", name: "A" }, segments: { date: "2026-11-27" }, metrics: { costMicros: "1000000" } };

  it("la primera vez trae 90 días de campañas y palabras clave, y reemplaza ese tramo", async () => {
    // Las campañas ya se habían sincronizado antes de que existieran las palabras clave.
    m.db.googleAdsConnection.findUnique.mockResolvedValue({ ...connection, lastSyncedAt: new Date("2026-11-26T00:00:00Z"), keywordsSyncedAt: null });
    const queries: string[] = [];
    google({
      search: (_id, body) => {
        queries.push(body.query);
        return json({ results: [body.query.includes("keyword_view") ? keywordRow : campaignRow] });
      },
    });
    expect(await syncGoogleAds("org1", now)).toEqual({ status: "ok", rows: 2 });
    expect(queries[0]).toContain("segments.date >= '2026-10-29' AND segments.date <= '2026-11-27'");
    expect(queries[1]).toContain("segments.date >= '2026-08-30' AND segments.date <= '2026-11-27'");
    expect(m.db.googleAdsCampaignDay.createMany.mock.calls[0][0].data[0]).toMatchObject({ organizationId: "org1", customerId: "3000000000", cost: 1 });
    expect(m.db.googleAdsKeywordDay.createMany.mock.calls[0][0].data[0]).toMatchObject({ keyword: "software a medida", criterionId: "9", cost: 2 });
  });

  it("si fallan las palabras clave, las campañas quedan guardadas y se anota el error", async () => {
    m.db.googleAdsConnection.findUnique.mockResolvedValue(connection);
    google({ search: (_id, body) => (body.query.includes("keyword_view") ? json({}, 500) : json({ results: [campaignRow] })) });
    expect(await syncGoogleAds("org1", now)).toMatchObject({ status: "error" });
    expect(m.db.googleAdsCampaignDay.createMany).toHaveBeenCalled();
    expect(m.db.googleAdsKeywordDay.createMany).not.toHaveBeenCalled();
    expect(m.db.googleAdsConnection.updateMany.mock.calls[0][0].data.lastError).toContain("500");
  });

  it("no consulta nada si la función está apagada o no hay cuenta elegida", async () => {
    m.db.googleAdsConnection.findUnique.mockResolvedValue({ ...connection, organization: { landingsEnabled: false } });
    expect(await syncGoogleAds("org1", now)).toEqual({ status: "skipped" });
    m.db.googleAdsConnection.findUnique.mockResolvedValue({ ...connection, customerId: null });
    expect(await syncGoogleAds("org1", now)).toEqual({ status: "skipped" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("si Google retira la autorización, borra el token y pide reconectar", async () => {
    m.db.googleAdsConnection.findUnique.mockResolvedValue(connection);
    google({ token: () => json({ error: "invalid_grant" }, 400) });
    expect(await syncGoogleAds("org1", now)).toEqual({ status: "revoked" });
    expect(m.db.googleAdsConnection.updateMany.mock.calls[0][0].data).toMatchObject({ needsReconnect: true, refreshToken: null });
  });

  it("con una sola cuenta la deja elegida; con varias espera a que elija el dueño", async () => {
    m.db.googleAdsConnection.findUnique.mockResolvedValue({ refreshToken: "enc:r", customerId: null });
    const accounts = (ids: string[]) =>
      google({
        accessible: () => json({ resourceNames: ids.map((i) => `customers/${i}`) }),
        search: (id) => json({ results: [{ customerClient: { id, descriptiveName: id } }] }),
      });
    accounts(["2000000000"]);
    expect(await refreshGoogleAdsAccounts("org1")).toEqual({ error: null, selected: true });
    expect(m.db.googleAdsConnection.update.mock.calls[0][0].data.customerId).toBe("2000000000");
    accounts(["2000000000", "3000000000"]);
    expect(await refreshGoogleAdsAccounts("org1")).toEqual({ error: null, selected: false });
    expect(m.db.googleAdsConnection.update.mock.calls[1][0].data.customerId).toBeNull();
  });

  it("usa la fecha de la zona horaria de la cuenta", () => {
    expect(dateInZone(now, "America/Lima")).toBe("2026-11-27");
    expect(dateInZone(now, "zona/inexistente")).toBe("2026-11-28");
  });
});

describe("reporte de gasto", () => {
  const day = (d: string) => new Date(`${d}T00:00:00Z`);
  const visit = (over: Partial<LandingVisitRow>): LandingVisitRow => ({
    contactId: "c1",
    conversationId: "conv",
    createdAt: day("2026-11-20"),
    formAt: null,
    gclid: "x",
    gbraid: null,
    wbraid: null,
    fbclid: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmTerm: null,
    campaignId: "1",
    ...over,
  });
  const spend = (date: string, cost: number, name = "Software", campaignId = "1") => ({
    campaignId,
    campaignName: name,
    date: day(date),
    cost,
    clicks: 10,
    impressions: 100,
  });

  it("cruza gasto y resultados por campaña dentro del mismo periodo", () => {
    const report = buildGoogleAdsReport(
      [spend("2026-11-01", 999), spend("2026-11-20", 30, "Nombre viejo"), spend("2026-11-21", 70)],
      [
        visit({}),
        visit({ contactId: "c2" }),
        visit({ contactId: "c3", campaignId: null }),
        visit({ contactId: "c4", createdAt: day("2026-11-01") }), // anterior al periodo
        visit({ contactId: "c5", gclid: null }), // no vino de Google Ads
        visit({ contactId: "c6", conversationId: null }), // pulsó el botón y no escribió
      ],
      [{ contactId: "c1", quoted: false, won: true, value: 500 }],
      "2026-11-15",
      "PEN",
    );
    expect(report.rows).toEqual([
      { campaignId: "1", campaign: "Software", cost: 100, clicks: 20, impressions: 200, leads: 2, quoted: 1, won: 1, wonValue: 500, costPerLead: 50, costPerSale: 100 },
    ]);
    expect(report.withoutCampaign).toBe(1);
  });

  it("no compara con gasto anterior a la primera visita recibida", () => {
    const now = day("2026-11-28");
    expect(reportStart(day("2026-11-20"), now)).toBe("2026-11-20");
    expect(reportStart(day("2026-01-01"), now)).toBe("2026-08-31");
    expect(reportStart(null, now)).toBe("2026-08-31");
  });
});

describe("panel de marketing", () => {
  const day = (d: string) => new Date(`${d}T15:00:00Z`);
  const visit = (contactId: string, over: Partial<LandingVisitRow> = {}): LandingVisitRow => ({
    contactId,
    conversationId: "conv",
    createdAt: day("2026-11-20"),
    formAt: null,
    gclid: "x",
    gbraid: null,
    wbraid: null,
    fbclid: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: "prueba",
    utmTerm: "Software a medida",
    campaignId: "1",
    ...over,
  });
  const opportunity = (contactId: string, over: Partial<DashboardOpportunity> = {}): DashboardOpportunity => ({
    id: `o-${contactId}`,
    contactId,
    stageId: "s1",
    open: true,
    quoted: false,
    won: false,
    value: 0,
    sameCurrency: true,
    assignedToId: "ana",
    service: null,
    ...over,
  });
  const input = (over: Partial<DashboardInput> = {}): DashboardInput => ({
    spend: [{ campaignId: "1", campaignName: "Software", date: new Date("2026-11-20"), cost: 100, clicks: 20, impressions: 1000 }],
    keywords: [
      { campaignId: "1", keyword: "software a medida", matchType: "PHRASE", cost: 40, clicks: 8, impressions: 300 },
      { campaignId: "1", keyword: "erp gratis", matchType: "BROAD", cost: 60, clicks: 12, impressions: 700 },
    ],
    visits: [visit("c1"), visit("c2")],
    opportunities: [
      opportunity("c1", { stageId: "ganado", open: false, won: true, value: 900, closedAt: day("2026-11-25") }),
      opportunity("c2", { assignedToId: "beto", value: 300 }),
    ],
    cityByContact: new Map([["c1", "Lima"]]),
    stages: [
      { id: "s1", label: "Por calificar", color: "#000" },
      { id: "ganado", label: "Ganado", color: "#0f0" },
    ],
    reached: new Map(),
    since: "2026-11-01",
    until: "2026-11-28",
    currency: "PEN",
    timeZone: "America/Lima",
    filters: {},
    ...over,
  });

  it("calcula costos, retorno, embudo y palabras clave", () => {
    const d = buildGoogleAdsDashboard(input());
    expect(d.metrics).toMatchObject({ cost: 100, leads: 2, won: 1, wonValue: 900, costPerClick: 5, costPerLead: 50, costPerSale: 100, roas: 9, openValue: 300 });
    expect(d.funnel.map((f) => f.count)).toEqual([1000, 20, 2, 2, 1]);
    expect(d.keywords.map((k) => [k.keyword, k.cost, k.leads, k.won])).toEqual([
      ["erp gratis", 60, 0, 0],
      ["software a medida", 40, 2, 1],
    ]);
    expect(normalizeKeyword('+Software "a medida"')).toBe("software a medida");
  });

  it("no atribuye al anuncio ventas cerradas antes de la visita ni suma otras monedas", () => {
    const d = buildGoogleAdsDashboard(
      input({
        opportunities: [
          opportunity("c1", { stageId: "ganado", open: false, won: true, value: 900, closedAt: day("2026-01-10") }),
          opportunity("c2", { stageId: "ganado", open: false, won: true, value: 500, sameCurrency: false, closedAt: day("2026-11-26") }),
        ],
      }),
    );
    expect(d.metrics).toMatchObject({ won: 1, wonValue: 0 });
    expect(d.otherCurrency).toBe(1);
  });

  it("convierte las ventas en dólares solo si hay tipo de cambio", () => {
    expect(toAccountCurrency(100, "USD", "BOB", 6.96)).toEqual({ value: 696, sameCurrency: true });
    expect(toAccountCurrency(100, "USD", "BOB", null)).toEqual({ value: 100, sameCurrency: false });
    expect(toAccountCurrency(100, "BOB", "BOB", 6.96)).toEqual({ value: 100, sameCurrency: true });
    expect(toAccountCurrency(100, "PEN", "BOB", 6.96)).toEqual({ value: 100, sameCurrency: false });
  });

  it("filtra por vendedor, ciudad, campaña y fechas", () => {
    expect(buildGoogleAdsDashboard(input({ filters: { vendorId: "beto" } })).metrics).toMatchObject({ leads: 1, won: 0, cost: 100 });
    expect(buildGoogleAdsDashboard(input({ filters: { city: "Lima" } })).metrics.leads).toBe(1);
    expect(buildGoogleAdsDashboard(input({ filters: { campaignId: "2" } })).metrics).toMatchObject({ leads: 0, cost: 0 });
    expect(buildGoogleAdsDashboard(input({ since: "2026-11-21" })).metrics).toMatchObject({ leads: 0, cost: 0 });
  });
});

