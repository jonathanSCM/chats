import { NextResponse } from "next/server";
import { appBaseUrl } from "@/server/mcp/oauth";

/** Metadatos del recurso MCP: dónde se pide el acceso (RFC 9728). */
export function GET() {
  const base = appBaseUrl();
  return NextResponse.json(
    { resource: `${base}/api/mcp`, authorization_servers: [base], bearer_methods_supported: ["header"], scopes_supported: ["crm"] },
    { headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" } },
  );
}
