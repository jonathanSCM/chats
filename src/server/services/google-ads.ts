/**
 * Google Ads API por REST (solo lectura). Cada organización conecta su cuenta desde Organización > Integraciones.
 * No se usa token de desarrollador: desde septiembre de 2026 el nivel de acceso lo tiene el proyecto de Google Cloud
 * dueño del cliente OAuth. El permiso `adwords` permite también escribir, pero aquí solo se consulta.
 */
const API_BASE = "https://googleads.googleapis.com/v26"; // v26 se retira en noviembre de 2027
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_ADS_SCOPE = "https://www.googleapis.com/auth/adwords";
const TIMEOUT_MS = 30_000;
/** Tope de páginas de 10.000 filas por consulta: de sobra para campañas por día. */
const MAX_PAGES = 20;

export class GoogleAdsError extends Error {
  constructor(
    message: string,
    /** La autorización ya no sirve: hay que volver a conectar. */
    public revoked = false,
  ) {
    super(message);
    this.name = "GoogleAdsError";
  }
}

export interface GoogleAdsAccount {
  id: string;
  name: string;
  currency: string | null;
  timeZone: string | null;
  /** Cuenta desde la que se llega a esta (la propia o su administradora). */
  loginCustomerId: string;
}

export interface CampaignDay {
  campaignId: string;
  campaignName: string;
  date: string; // YYYY-MM-DD en la zona horaria de la cuenta
  cost: number;
  clicks: number;
  impressions: number;
  conversions: number;
}

export function isGoogleAdsConfigured(): boolean {
  return Boolean(process.env.GOOGLE_ADS_CLIENT_ID && process.env.GOOGLE_ADS_CLIENT_SECRET && process.env.NEXTAUTH_URL);
}

function credentials() {
  if (!isGoogleAdsConfigured()) {
    throw new GoogleAdsError("Google Ads no está configurado en el servidor (GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET).");
  }
  return {
    clientId: process.env.GOOGLE_ADS_CLIENT_ID!,
    clientSecret: process.env.GOOGLE_ADS_CLIENT_SECRET!,
    redirectUri: `${process.env.NEXTAUTH_URL!.replace(/\/$/, "")}/api/oauth/google-ads/callback`,
  };
}

export function buildGoogleAdsAuthUrl(state: string): string {
  const { clientId, redirectUri } = credentials();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_ADS_SCOPE,
    access_type: "offline",
    prompt: "consent select_account", // siempre devuelve refresh_token y deja elegir con qué correo entrar
    state,
  });
  return `${AUTH_URL}?${params}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  scope?: string;
  error?: string;
}

async function tokenRequest(fields: Record<string, string>): Promise<TokenResponse> {
  const { clientId, clientSecret } = credentials();
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, client_id: clientId, client_secret: clientSecret }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok) {
    if (json.error === "invalid_grant") throw new GoogleAdsError("La autorización de Google venció o fue retirada.", true);
    throw new GoogleAdsError(`Google rechazó la autorización (${json.error ?? res.status}).`);
  }
  return json;
}

export async function exchangeGoogleAdsCode(code: string): Promise<{ refreshToken: string; accessToken: string }> {
  const { redirectUri } = credentials();
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
  if (!t.scope?.split(/\s+/).includes(GOOGLE_ADS_SCOPE)) {
    throw new GoogleAdsError("Falta el permiso de Google Ads: vuelve a conectar y marca la casilla.");
  }
  if (!t.refresh_token || !t.access_token) throw new GoogleAdsError("Google no devolvió la autorización completa. Intenta de nuevo.");
  return { refreshToken: t.refresh_token, accessToken: t.access_token };
}

export async function googleAdsAccessToken(refreshToken: string): Promise<string> {
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
  if (!t.access_token) throw new GoogleAdsError("Google no devolvió un token de acceso.");
  return t.access_token;
}

/** Traduce los errores de la API que el dueño de la cuenta puede resolver. */
export function describeApiError(status: number, body: unknown): string {
  const text = JSON.stringify(body ?? {});
  if (text.includes("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION")) {
    return "El proyecto de Google Cloud todavía no tiene acceso a cuentas reales: solicita el nivel «Explorer» en la página de Google Ads API de la consola de Google Cloud.";
  }
  if (text.includes("SERVICE_DISABLED")) return "Falta habilitar la Google Ads API en el proyecto de Google Cloud.";
  if (text.includes("USER_PERMISSION_DENIED")) return "Ese correo no tiene permiso sobre la cuenta publicitaria.";
  if (text.includes("NOT_ADS_USER")) return "Ese correo no tiene ninguna cuenta de Google Ads.";
  if (text.includes("CUSTOMER_NOT_ENABLED")) return "La cuenta publicitaria no está activa.";
  const root = (Array.isArray(body) ? body[0] : body) as { error?: { message?: string } } | undefined;
  return `Google Ads respondió ${status}${root?.error?.message ? `: ${root.error.message}` : ""}.`;
}

async function api<T>(path: string, accessToken: string, options: { loginCustomerId?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${API_BASE}/${path}`, {
    method: options.body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(options.loginCustomerId ? { "login-customer-id": options.loginCustomerId } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) throw new GoogleAdsError(describeApiError(res.status, json), res.status === 401);
  return json as T;
}

async function search<Row>(customerId: string, query: string, accessToken: string, loginCustomerId: string): Promise<Row[]> {
  const rows: Row[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await api<{ results?: Row[]; nextPageToken?: string }>(`customers/${customerId}/googleAds:search`, accessToken, {
      loginCustomerId,
      body: { query, ...(pageToken ? { pageToken } : {}) },
    });
    rows.push(...(data.results ?? []));
    pageToken = data.nextPageToken;
    if (!pageToken) return rows;
  }
  throw new GoogleAdsError("La cuenta devolvió demasiados datos.");
}

interface CustomerClientRow {
  customerClient?: { id?: string; descriptiveName?: string; currencyCode?: string; timeZone?: string; manager?: boolean };
}

/** Cuentas publicitarias (no administradoras) a las que llega el usuario, directas o a través de una administradora. */
export async function listGoogleAdsAccounts(accessToken: string): Promise<GoogleAdsAccount[]> {
  const { resourceNames = [] } = await api<{ resourceNames?: string[] }>("customers:listAccessibleCustomers", accessToken);
  const roots = resourceNames.map((r) => r.replace("customers/", "")).filter((id) => /^\d+$/.test(id));
  const accounts = new Map<string, GoogleAdsAccount>();
  let failure: unknown = null;

  for (const root of roots.slice(0, 50)) {
    try {
      const rows = await search<CustomerClientRow>(
        root,
        "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.manager FROM customer_client WHERE customer_client.status = 'ENABLED'",
        accessToken,
        root,
      );
      for (const { customerClient: c } of rows) {
        if (!c?.id || c.manager) continue;
        // El acceso directo gana sobre el que pasa por una administradora.
        if (accounts.has(c.id) && root !== c.id) continue;
        accounts.set(c.id, {
          id: c.id,
          name: c.descriptiveName || formatCustomerId(c.id),
          currency: c.currencyCode ?? null,
          timeZone: c.timeZone ?? null,
          loginCustomerId: root,
        });
      }
    } catch (error) {
      failure = error; // una cuenta cancelada no debe impedir ver las demás
    }
  }
  if (accounts.size === 0 && failure) throw failure;
  return [...accounts.values()].sort((a, b) => a.name.localeCompare(b.name));
}

interface CampaignRow {
  campaign?: { id?: string; name?: string };
  metrics?: { costMicros?: string; clicks?: string; impressions?: string; conversions?: number };
  segments?: { date?: string };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function dateRange(since: string, until: string): string {
  if (!ISO_DATE.test(since) || !ISO_DATE.test(until)) throw new GoogleAdsError("Rango de fechas inválido.");
  return `segments.date >= '${since}' AND segments.date <= '${until}'`;
}

const figures = (m: CampaignRow["metrics"]) => ({
  cost: Number(m?.costMicros ?? 0) / 1_000_000,
  clicks: Number(m?.clicks ?? 0),
  impressions: Number(m?.impressions ?? 0),
  conversions: Number(m?.conversions ?? 0),
});

export async function fetchCampaignDays(
  accessToken: string,
  account: { customerId: string; loginCustomerId: string },
  since: string,
  until: string,
): Promise<CampaignDay[]> {
  const rows = await search<CampaignRow>(
    account.customerId,
    `SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.conversions FROM campaign WHERE ${dateRange(since, until)}`,
    accessToken,
    account.loginCustomerId,
  );
  return rows.flatMap((r) => {
    if (!r.campaign?.id || !r.segments?.date) return [];
    return [
      {
        campaignId: r.campaign.id,
        campaignName: r.campaign.name ?? r.campaign.id,
        date: r.segments.date,
        ...figures(r.metrics),
      },
    ];
  });
}

export interface KeywordDay {
  campaignId: string;
  adGroupId: string;
  criterionId: string;
  keyword: string;
  matchType: string | null;
  date: string;
  cost: number;
  clicks: number;
  impressions: number;
  conversions: number;
}

type KeywordRow = Pick<CampaignRow, "campaign" | "metrics" | "segments"> & {
  adGroup?: { id?: string };
  adGroupCriterion?: { criterionId?: string; keyword?: { text?: string; matchType?: string } };
};

/** Cifras por palabra clave y día (solo las que se mostraron). Las campañas de máximo rendimiento no tienen. */
export async function fetchKeywordDays(
  accessToken: string,
  account: { customerId: string; loginCustomerId: string },
  since: string,
  until: string,
): Promise<KeywordDay[]> {
  const rows = await search<KeywordRow>(
    account.customerId,
    `SELECT campaign.id, ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, segments.date, metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.conversions FROM keyword_view WHERE ${dateRange(since, until)} AND metrics.impressions > 0`,
    accessToken,
    account.loginCustomerId,
  );
  return rows.flatMap((r) => {
    const criterion = r.adGroupCriterion;
    if (!r.campaign?.id || !r.adGroup?.id || !criterion?.criterionId || !criterion.keyword?.text || !r.segments?.date) return [];
    return [
      {
        campaignId: r.campaign.id,
        adGroupId: r.adGroup.id,
        criterionId: criterion.criterionId,
        keyword: criterion.keyword.text,
        matchType: criterion.keyword.matchType ?? null,
        date: r.segments.date,
        ...figures(r.metrics),
      },
    ];
  });
}

/** 1234567890 → 123-456-7890, como lo muestra Google Ads. */
export function formatCustomerId(id: string): string {
  return /^\d{10}$/.test(id) ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : id;
}
