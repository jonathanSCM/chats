import { NextResponse } from "next/server";
import { exchangeAuthorizationCode } from "@/server/mcp/oauth";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Cache-Control": "no-store" };

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST, OPTIONS" } });
}

/** Canje del código por un token de acceso (con PKCE). */
export async function POST(req: Request) {
  const form = new URLSearchParams(await req.text());
  if (form.get("grant_type") !== "authorization_code") {
    return NextResponse.json({ error: "unsupported_grant_type" }, { status: 400, headers: cors });
  }
  const token = await exchangeAuthorizationCode({
    code: form.get("code") ?? "",
    clientId: form.get("client_id") ?? "",
    redirectUri: form.get("redirect_uri") ?? "",
    codeVerifier: form.get("code_verifier") ?? "",
  });
  if (!token) return NextResponse.json({ error: "invalid_grant" }, { status: 400, headers: cors });
  return NextResponse.json(
    { access_token: token.accessToken, token_type: "Bearer", expires_in: token.expiresIn },
    { headers: cors },
  );
}
