import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/server/db/client";

/** Acceso de clientes MCP por OAuth 2.1 (código + PKCE). Códigos y tokens se guardan solo como hash. */
export const ACCESS_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 5 * 60 * 1000;

export function appBaseUrl(): string {
  return (process.env.NEXTAUTH_URL || "http://localhost:3000").replace(/\/$/, "");
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("base64url");
const random = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** Solo https, o http en localhost para pruebas locales. Sin fragmentos. */
export function isAllowedRedirectUri(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (url.hash) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

export async function registerMcpClient(input: { name: string; redirectUris: string[] }) {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 100) return { error: "Nombre de cliente inválido." } as const;
  if (input.redirectUris.length < 1 || input.redirectUris.length > 5) return { error: "Indica de 1 a 5 direcciones de retorno." } as const;
  if (!input.redirectUris.every(isAllowedRedirectUri)) return { error: "Las direcciones de retorno deben ser https (o localhost)." } as const;
  const client = await prisma.mcpOAuthClient.create({
    data: { id: `mcp_${random(18)}`, name, redirectUris: [...new Set(input.redirectUris)] },
    select: { id: true, name: true, redirectUris: true },
  });
  return { error: null, client } as const;
}

export async function findMcpClient(clientId: string) {
  return prisma.mcpOAuthClient.findUnique({ where: { id: clientId }, select: { id: true, name: true, redirectUris: true } });
}

/** Compara en tiempo constante el desafío PKCE (S256). */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(sha256(verifier));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function issueAuthorizationCode(input: {
  clientId: string;
  userId: string;
  organizationIds: string[];
  redirectUri: string;
  codeChallenge: string;
  permiteAcciones: boolean;
}): Promise<string> {
  const code = random(32);
  await prisma.mcpOAuthCode.create({
    data: {
      id: sha256(code),
      clientId: input.clientId,
      userId: input.userId,
      organizationIds: input.organizationIds,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      permiteAcciones: input.permiteAcciones,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    },
  });
  return code;
}

/** Canjea un código una sola vez. Devuelve el token de acceso o null si el código no sirve. */
export async function exchangeAuthorizationCode(input: {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<{ accessToken: string; expiresIn: number } | null> {
  const row = await prisma.mcpOAuthCode.findUnique({ where: { id: sha256(input.code) } });
  if (!row || row.usedAt || row.expiresAt <= new Date()) return null;
  if (row.clientId !== input.clientId || row.redirectUri !== input.redirectUri) return null;
  if (!verifyPkce(input.codeVerifier, row.codeChallenge)) return null;

  // Reclamo atómico: dos canjes simultáneos no pueden usar el mismo código.
  const claimed = await prisma.mcpOAuthCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count !== 1) return null;

  const accessToken = random(32);
  const expiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_MS);
  await prisma.mcpOAuthToken.create({
    data: { id: sha256(accessToken), clientId: row.clientId, userId: row.userId, organizationIds: row.organizationIds, expiresAt, permiteAcciones: row.permiteAcciones },
  });
  return { accessToken, expiresIn: Math.floor(ACCESS_TOKEN_TTL_MS / 1000) };
}

/**
 * Identifica la conexión MCP de un token. Vuelve a comprobar que la persona siga siendo dueña de cada organización:
 * si la quitaron de una, esa organización deja de estar disponible sin esperar a que venza el token.
 */
export async function authenticateMcpToken(authorization: string | null): Promise<{ userId: string; clientId: string; organizationIds: string[]; permiteAcciones: boolean } | null> {
  const match = /^Bearer\s+(\S+)$/i.exec(authorization ?? "");
  if (!match) return null;
  const row = await prisma.mcpOAuthToken.findUnique({ where: { id: sha256(match[1]) } });
  if (!row || row.revokedAt || row.expiresAt <= new Date()) return null;
  const stillOwner = await prisma.organizationMembership.findMany({
    where: { userId: row.userId, organizationId: { in: row.organizationIds }, role: "OWNER", organization: { suspended: false } },
    select: { organizationId: true },
  });
  const organizationIds = stillOwner.map((m) => m.organizationId);
  if (organizationIds.length === 0) return null;
  return { userId: row.userId, clientId: row.clientId, organizationIds, permiteAcciones: row.permiteAcciones };
}

/** Organizaciones de las que la persona es dueña y que pueden autorizarse (no suspendidas). */
export async function ownerOrganizations(userId: string): Promise<{ id: string; name: string }[]> {
  const rows = await prisma.organizationMembership.findMany({
    where: { userId, role: "OWNER", organization: { suspended: false } },
    select: { organization: { select: { id: true, name: true } } },
    orderBy: { organization: { name: "asc" } },
  });
  return rows.map((r) => r.organization);
}
