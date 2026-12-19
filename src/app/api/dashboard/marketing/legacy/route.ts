import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/server/auth";
import { prisma } from "@/server/db/client";
import { isMarketingEnabled } from "@/lib/features";

/** Historial sin cuenta confirmada, separado de las métricas de la cuenta activa. */
export async function GET(req: NextRequest) {
  if (!isMarketingEnabled()) return NextResponse.json({ error: "No disponible" }, { status: 404 });
  const session = await auth();
  if (!session?.user?.organizationId) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  const organizationId = session.user.organizationId;
  const params = req.nextUrl.searchParams;
  const from = params.get("from");
  const to = params.get("to");
  if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) ||
    (from && !Number.isFinite(Date.parse(from))) || (to && !Number.isFinite(Date.parse(to)))) {
    return NextResponse.json({ error: "Fechas inválidas" }, { status: 400 });
  }
  const cursor = params.get("cursor");
  const date = from || to ? { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined } : undefined;
  const [rows, attributionCount] = await Promise.all([prisma.adSpendSnapshot.findMany({
    where: { organizationId, adAccountId: null, ...(date ? { date } : {}) },
    orderBy: [{ date: "desc" }, { id: "desc" }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: 51,
    select: { id: true, date: true, adId: true, adName: true, campaignName: true, spend: true, impressions: true, clicks: true },
  }), prisma.metaAttributionTouch.count({
    where: { organizationId, adAccountId: null, ...(from || to ? {
      capturedAt: { gte: from ? new Date(from) : undefined, lte: to ? new Date(`${to}T23:59:59.999Z`) : undefined },
    } : {}) },
  })]);
  const page = rows.slice(0, 50);
  return NextResponse.json({
    rows: page.map((r) => ({ ...r, date: r.date.toISOString().slice(0, 10), spend: Number(r.spend) })),
    attributionCount,
    nextCursor: rows.length > 50 ? page[page.length - 1].id : null,
  });
}
