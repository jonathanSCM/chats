"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, Thead, Th, Td, Tr } from "@/components/ui/table";
import { Input, Select } from "@/components/ui/input";
import { useLocale, useT } from "@/lib/i18n/client";
import { LegacyHistory } from "./legacy-history";

interface FunnelStep {
  stage: { id: string; label: string; color: string | null };
  count: number;
  conversionFromPrev: number | null;
}

interface Metrics {
  spend: number;
  conversaciones: number;
  oportunidades: number;
  leadsCalificados: number;
  propuestas: number;
  reuniones: number;
  conversacionesMeta: number | null;
  costoPorReunion: number | null;
  costoPorVenta: number | null;
  costoPorConversacionMeta: number | null;
  ganadas: number;
  costoPorConversacion: number | null;
  costoPorOportunidad: number | null;
  costoPorLeadCalificado: number | null;
  tasaCalificacion: number | null;
  costoPorPropuesta: number | null;
  CAC: number | null;
  valorDelPipeline: number;
  ingresoGanado: number;
  ROAS: number | null;
}

interface BreakdownRow {
  adId: string;
  adName: string;
  adsetId: string;
  adsetName: string;
  campaignId: string;
  campaignName: string;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number | null;
  leads: number;
  ganados: number;
  CAC: number | null;
  ROAS: number | null;
}

interface MarketingData {
  currency: string | null;
  otherCurrencyOpportunities: number;
  funnel: FunnelStep[];
  metrics: Metrics;
  breakdown: BreakdownRow[];
  assets: Array<{ kind: string; externalId: string; name: string; effectiveStatus: string | null; campaignId: string | null; adsetId: string | null }>;
  actionResults: Record<string, number>;
}

const SOURCE_LABEL: Record<string, string> = {
  whatsapp: "WhatsApp",
  Manual: "Manual",
};

function makeFormatters(currency: string | null, locale: string) {
  const code = currency ?? "USD";
  return {
    money: new Intl.NumberFormat(locale, { style: "currency", currency: code, maximumFractionDigits: 0 }),
    moneyPrecise: new Intl.NumberFormat(locale, { style: "currency", currency: code, maximumFractionDigits: 2 }),
  };
}

function pct(v: number | null): string {
  return v === null ? "—" : `${Math.round(v * 100)}%`;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card className="py-3">
      <CardDescription className="mb-1 text-xs">{label}</CardDescription>
      <CardTitle className=" text-xl">{value}</CardTitle>
    </Card>
  );
}

export function MarketingClient({
  members,
  sources,
  services,
  cities,
  campaigns,
  adsets,
  ads,
}: {
  members: { id: string; name: string }[];
  sources: string[];
  services: string[];
  cities: string[];
  campaigns: { id: string; name: string }[];
  adsets: { id: string; name: string }[];
  ads: { id: string; name: string }[];
}) {
  const t = useT();
  const locale = useLocale();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [source, setSource] = useState("");
  const [service, setService] = useState("");
  const [city, setCity] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [adsetId, setAdsetId] = useState("");
  const [adId, setAdId] = useState("");
  const [assetKind, setAssetKind] = useState("campaign");
  const [assetPage, setAssetPage] = useState(0);
  const [resultType, setResultType] = useState("");
  const [data, setData] = useState<MarketingData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (vendorId) params.set("vendorId", vendorId);
    if (source) params.set("source", source);
    if (service) params.set("service", service);
    if (city) params.set("city", city);
    if (campaignId) params.set("campaignId", campaignId);
    if (adsetId) params.set("adsetId", adsetId);
    if (adId) params.set("adId", adId);
    fetch(`/api/dashboard/marketing?${params}`)
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        if (json.error) setError(json.error);
        else setData(json);
      })
      .catch(() => {
        if (!cancelled) setError("No se pudieron cargar las métricas.");
      });
    return () => {
      cancelled = true;
    };
  }, [from, to, vendorId, source, service, city, campaignId, adsetId, adId]);

  const { money, moneyPrecise } = makeFormatters(data?.currency ?? null, locale);
  const m = (v: number | null) => (v === null ? "—" : moneyPrecise.format(v));
  const resultTypes = Object.keys(data?.actionResults ?? {}).sort();
  const selectedResultType = resultTypes.includes(resultType) ? resultType : resultTypes[0] ?? "";
  const selectedResultCount = data?.actionResults[selectedResultType] ?? 0;

  const anyFilter = from || to || vendorId || source || service || city || campaignId || adsetId || adId;

  return (
    <div className="animate-fade-up space-y-6">
      <div>
        <h1 className="mb-1 text-2xl font-bold">Marketing</h1>
        <p className="text-sm text-ink-muted">{t("Embudo comercial conectado al gasto de Meta Ads.")}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} title={t("Desde")} className="w-full py-1.5 text-sm sm:w-36" />
        <span className="text-xs text-ink-faint">–</span>
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} title={t("Hasta")} className="w-full py-1.5 text-sm sm:w-36" />
        <Select value={vendorId} onChange={(e) => setVendorId(e.target.value)} className="w-full py-1.5 text-sm sm:w-40">
          <option value="">{t("Todo vendedor")}</option>
          {members.map((mem) => (
            <option key={mem.id} value={mem.id}>
              {mem.name}
            </option>
          ))}
        </Select>
        <Select value={source} onChange={(e) => setSource(e.target.value)} className="w-full py-1.5 text-sm sm:w-36">
          <option value="">{t("Toda fuente")}</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {SOURCE_LABEL[s] ?? s}
            </option>
          ))}
        </Select>
        <Select value={service} onChange={(e) => setService(e.target.value)} className="w-full py-1.5 text-sm sm:w-36">
          <option value="">{t("Todo servicio")}</option>
          {services.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Select value={city} onChange={(e) => setCity(e.target.value)} className="w-full py-1.5 text-sm sm:w-36">
          <option value="">{t("Toda ciudad")}</option>
          {cities.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Select value={campaignId} onChange={(e) => setCampaignId(e.target.value)} className="w-full py-1.5 text-sm sm:w-44">
          <option value="">{t("Toda campaña")}</option>
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select value={adsetId} onChange={(e) => setAdsetId(e.target.value)} className="w-full py-1.5 text-sm sm:w-44">
          <option value="">{t("Todo conjunto")}</option>
          {adsets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
        <Select value={adId} onChange={(e) => setAdId(e.target.value)} className="w-full py-1.5 text-sm sm:w-44">
          <option value="">{t("Todo anuncio")}</option>
          {ads.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
        {anyFilter && (
          <button
            type="button"
            onClick={() => {
              setFrom("");
              setTo("");
              setVendorId("");
              setSource("");
              setService("");
              setCity("");
              setCampaignId("");
              setAdsetId("");
              setAdId("");
            }}
            className="cursor-pointer whitespace-nowrap text-xs text-ink-faint hover:text-accent"
          >
            {t("Quitar filtros")}
          </button>
        )}
      </div>

      {error && <p className="text-sm text-danger">{t(error)}</p>}
      <LegacyHistory key={`${from}:${to}`} from={from} to={to} />
      {!data && !error && (
        <p className="flex items-center justify-center gap-2 py-10 text-sm text-ink-muted">
          <Loader2 size={14} className="animate-spin" /> {t("Calculando…")}
        </p>
      )}

      {data && (
        <>
          {data.otherCurrencyOpportunities > 0 && (
            <p className="text-xs text-warning">
              {t("{count} oportunidad(es) con valor en otra moneda no entran en ingreso, pipeline, CAC ni ROAS (la cuenta publicitaria está en {currency}).", { count: data.otherCurrencyOpportunities, currency: data.currency ?? "" })}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t("Gasto")} value={money.format(data.metrics.spend)} />
            <Stat label="CAC" value={m(data.metrics.CAC)} />
            <Stat label="ROAS" value={data.metrics.ROAS === null ? "—" : `${data.metrics.ROAS.toFixed(2)}x`} />
            <Stat label={t("Ingreso ganado")} value={money.format(data.metrics.ingresoGanado)} />
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t("Reuniones agendadas")} value={String(data.metrics.reuniones)} />
            <Stat label={t("Costo / reunión")} value={m(data.metrics.costoPorReunion)} />
            <Stat label={t("Costo / venta")} value={m(data.metrics.costoPorVenta)} />
            <Stat label={t("Costo / conversación Meta")} value={m(data.metrics.costoPorConversacionMeta)} />
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t("Costo / conversación")} value={m(data.metrics.costoPorConversacion)} />
            <Stat label={t("Costo / oportunidad")} value={m(data.metrics.costoPorOportunidad)} />
            <Stat label={t("Costo / lead calificado")} value={m(data.metrics.costoPorLeadCalificado)} />
            <Stat label={t("Costo / propuesta")} value={m(data.metrics.costoPorPropuesta)} />
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t("Tasa de calificación")} value={pct(data.metrics.tasaCalificacion)} />
            <Stat label={t("Valor del pipeline")} value={money.format(data.metrics.valorDelPipeline)} />
            <Stat label={t("Oportunidades")} value={String(data.metrics.oportunidades)} />
            <Stat label={t("Ganadas")} value={String(data.metrics.ganadas)} />
          </div>

          <Card>
            <CardTitle className="mb-3 text-sm">{t("Embudo")}</CardTitle>
            <div className="space-y-2">
              {data.funnel.map((f, i) => {
                const first = data.funnel[0]?.count || 1;
                return (
                  <div key={f.stage.id} className="flex items-center gap-2 rounded px-1 py-0.5 text-xs">
                    <span className="w-36 shrink-0 truncate text-ink-muted">{f.stage.label}</span>
                    <div className="h-4 flex-1 overflow-hidden rounded bg-surface-2">
                      <div
                        className="h-full rounded bg-accent"
                        style={{
                          width: `${Math.max(4, (f.count / first) * 100)}%`,
                          backgroundColor: f.stage.color ?? undefined,
                        }}
                      />
                    </div>
                    <span className="w-10 shrink-0 text-right text-ink-muted">{f.count}</span>
                    <span className="w-12 shrink-0 text-right text-ink-faint">
                      {i === 0 ? "—" : pct(f.conversionFromPrev)}
                    </span>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card>
            <CardTitle className="mb-1 text-sm">{t("Resultados informados por Meta")}</CardTitle>
            <CardDescription className="mb-3">{t("Selecciona el tipo de acción para calcular su costo en el período.")}</CardDescription>
            <Select value={selectedResultType} onChange={(e) => setResultType(e.target.value)} className="mb-3 max-w-lg">
              {resultTypes.length === 0 && <option value="">—</option>}
              {resultTypes.map((type) => <option key={type} value={type}>{type}</option>)}
            </Select>
            <div className="grid grid-cols-2 gap-3">
              <Stat label={t("Resultados")} value={selectedResultType ? selectedResultCount.toLocaleString(locale) : "—"} />
              <Stat label={t("Costo por resultado")} value={m(selectedResultCount > 0 ? data.metrics.spend / selectedResultCount : null)} />
            </div>
          </Card>

          <Card>
            <CardTitle className="mb-1 text-sm">{t("Estado de activos de Meta")}</CardTitle>
            <CardDescription className="mb-3">{t("Último estado sincronizado de toda la cuenta.")}</CardDescription>
            <Select value={assetKind} onChange={(e) => { setAssetKind(e.target.value); setAssetPage(0); }} className="mb-3 max-w-sm">
              <option value="campaign">{t("Campañas")}</option>
              <option value="adset">{t("Conjuntos")}</option>
              <option value="ad">{t("Anuncios")}</option>
            </Select>
            {(() => {
              const rows = data.assets.filter((a) => a.kind === assetKind);
              return <>
                <Table><Thead><tr><Th>{t("Nombre")}</Th><Th>ID</Th><Th>{t("Estado")}</Th></tr></Thead>
                  <tbody>{rows.slice(assetPage * 50, (assetPage + 1) * 50).map((a) =>
                    <Tr key={a.externalId}><Td>{a.name}</Td><Td>{a.externalId}</Td><Td>{a.effectiveStatus ?? "—"}</Td></Tr>
                  )}</tbody>
                </Table>
                <div className="mt-3 flex items-center gap-3 text-xs">
                  <button disabled={assetPage === 0} onClick={() => setAssetPage((p) => p - 1)} className="text-accent disabled:opacity-40">{t("Anterior")}</button>
                  <span>{rows.length ? assetPage + 1 : 0} / {Math.ceil(rows.length / 50)}</span>
                  <button disabled={(assetPage + 1) * 50 >= rows.length} onClick={() => setAssetPage((p) => p + 1)} className="text-accent disabled:opacity-40">{t("Siguiente")}</button>
                </div>
              </>;
            })()}
          </Card>

          <Card>
            <CardTitle className="mb-1 text-sm">{t("Desglose por anuncio")}</CardTitle>
            <CardDescription className="mb-3">{t("Ordenado por gasto.")}</CardDescription>
            {data.breakdown.length === 0 ? (
              <p className="text-sm text-ink-faint">
                {t("Sin datos todavía — el sync corre solo cada ~20h, puede tardar en aparecer la primera vez.")}
              </p>
            ) : (
              <Table>
                <Thead>
                  <tr>
                    <Th>{t("Anuncio")}</Th>
                    <Th>{t("Conjunto")}</Th>
                    <Th>{t("Campaña")}</Th>
                    <Th>{t("Gasto")}</Th>
                    <Th>{t("Impresiones")}</Th>
                    <Th>{t("Clics")}</Th>
                    <Th>CTR</Th>
                    <Th>Leads</Th>
                    <Th>{t("Ganados")}</Th>
                    <Th>CAC</Th>
                    <Th>ROAS</Th>
                  </tr>
                </Thead>
                <tbody>
                  {data.breakdown.map((r) => (
                    <Tr key={r.adId}>
                      <Td className="max-w-48 truncate" title={r.adName}>
                        {r.adName || "—"}
                      </Td>
                      <Td className="max-w-40 truncate" title={r.adsetName}>
                        {r.adsetName || "—"}
                      </Td>
                      <Td className="max-w-40 truncate" title={r.campaignName}>
                        {r.campaignName || "—"}
                      </Td>
                      <Td className="">{money.format(r.spend)}</Td>
                      <Td className="">{r.impressions.toLocaleString(locale)}</Td>
                      <Td className="">{r.clicks.toLocaleString(locale)}</Td>
                      <Td className="">{r.ctr === null ? "—" : `${(r.ctr * 100).toFixed(2)}%`}</Td>
                      <Td className="">{r.leads}</Td>
                      <Td className="">{r.ganados}</Td>
                      <Td className="">{m(r.CAC)}</Td>
                      <Td className="">{r.ROAS === null ? "—" : `${r.ROAS.toFixed(2)}x`}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
