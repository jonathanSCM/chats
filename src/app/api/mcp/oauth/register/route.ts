import { NextResponse } from "next/server";
import { registerMcpClient } from "@/server/mcp/oauth";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Cache-Control": "no-store" };

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST, OPTIONS" } });
}

/** Registro dinámico de clientes (RFC 7591): el cliente MCP se da de alta solo, sin secreto. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { client_name?: unknown; redirect_uris?: unknown } | null;
  if (!body || typeof body.client_name !== "string" || !Array.isArray(body.redirect_uris) || !body.redirect_uris.every((u) => typeof u === "string")) {
    return NextResponse.json({ error: "invalid_client_metadata" }, { status: 400, headers: cors });
  }
  const result = await registerMcpClient({ name: body.client_name, redirectUris: body.redirect_uris as string[] });
  if (result.error || !result.client) {
    return NextResponse.json({ error: "invalid_redirect_uri", error_description: result.error }, { status: 400, headers: cors });
  }
  return NextResponse.json(
    {
      client_id: result.client.id,
      client_name: result.client.name,
      redirect_uris: result.client.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    },
    { status: 201, headers: cors },
  );
}
