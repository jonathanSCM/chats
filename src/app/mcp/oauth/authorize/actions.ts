"use server";

import { redirect } from "next/navigation";
import { auth } from "@/server/auth";
import { audit } from "@/server/services/audit";
import { findMcpClient, isAllowedRedirectUri, issueAuthorizationCode, ownerOrganizations } from "@/server/mcp/oauth";

/** Aprueba o rechaza el acceso de un cliente MCP a las organizaciones marcadas. Solo dueños; nunca se confía en el navegador. */
export async function decideMcpAccessAction(formData: FormData) {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");

  const clientId = String(formData.get("client_id") ?? "");
  const redirectUri = String(formData.get("redirect_uri") ?? "");
  const challenge = String(formData.get("code_challenge") ?? "");
  const state = String(formData.get("state") ?? "");
  const client = await findMcpClient(clientId);
  if (!client || !client.redirectUris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) redirect("/mcp/oauth/authorize?error=solicitud");
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || state.length > 500) redirect("/mcp/oauth/authorize?error=solicitud");

  const back = (params: Record<string, string>) => {
    const url = new URL(redirectUri);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    if (state) url.searchParams.set("state", state);
    return url.toString();
  };

  if (formData.get("decision") !== "allow") redirect(back({ error: "access_denied" }));

  const eligible = new Set((await ownerOrganizations(session.user.id)).map((o) => o.id));
  const chosen = [...new Set(formData.getAll("org").map(String))].filter((id) => eligible.has(id));
  if (chosen.length === 0) redirect(`/mcp/oauth/authorize?${new URLSearchParams([...formData.entries()].map(([k, v]) => [k, String(v)]).filter(([k]) => k !== "org" && k !== "decision")).toString()}&error=sin_organizaciones`);

  const permiteAcciones = formData.get("acciones") === "1";
  const code = await issueAuthorizationCode({ clientId, userId: session.user.id, organizationIds: chosen, redirectUri, codeChallenge: challenge, permiteAcciones });
  for (const organizationId of chosen) {
    await audit({
      entityType: "McpOAuth",
      entityId: clientId,
      action: "mcp_access_granted",
      userId: session.user.id,
      organizationId,
      after: { client: client.name },
    });
  }
  redirect(back({ code }));
}
