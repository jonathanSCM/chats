import { NextResponse } from "next/server";
import { integrationRoute } from "@/server/integrations/route";
import { serveCrmMcp } from "@/server/mcp/http";
import { appBaseUrl, authenticateMcpToken } from "@/server/mcp/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
};

/** Acceso anterior con clave de integración (Jefe de Operaciones): sigue igual, una sola organización. */
const withIntegrationKey = integrationRoute("read", async (ctx, req) => {
  const response = await serveCrmMcp([ctx.organizationId], req);
  const body = await response.arrayBuffer();
  return new NextResponse(body.byteLength ? body : null, { status: response.status, headers: response.headers });
});

function unauthorized(): NextResponse {
  const res = new NextResponse(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: { "Content-Type": "application/json", ...cors },
  });
  // Indica al cliente MCP dónde pedir acceso por OAuth.
  res.headers.set("WWW-Authenticate", `Bearer resource_metadata="${appBaseUrl()}/.well-known/oauth-protected-resource"`);
  return res;
}

/** Acceso por OAuth (clientes MCP) o por clave de integración. */
export async function POST(req: Request) {
  const grant = await authenticateMcpToken(req.headers.get("authorization"));
  if (grant) {
    const response = await serveCrmMcp(grant.organizationIds, req, { userId: grant.userId, clientId: grant.clientId, acciones: grant.permiteAcciones });
    const body = await response.arrayBuffer();
    return new NextResponse(body.byteLength ? body : null, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...cors } });
  }
  const res = await withIntegrationKey(req, { params: Promise.resolve({}) });
  if (res.status === 401) return unauthorized();
  return res;
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST, OPTIONS" } });
}

export function GET() {
  return new NextResponse(null, { status: 405, headers: cors });
}
