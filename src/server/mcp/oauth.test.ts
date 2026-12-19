import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  codeFind: vi.fn(), codeCreate: vi.fn(), codeUpdateMany: vi.fn(),
  tokenCreate: vi.fn(), tokenFind: vi.fn(), membershipFind: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: {
  mcpOAuthCode: { findUnique: db.codeFind, create: db.codeCreate, updateMany: db.codeUpdateMany },
  mcpOAuthToken: { create: db.tokenCreate, findUnique: db.tokenFind },
  organizationMembership: { findMany: db.membershipFind },
} }));

import { authenticateMcpToken, exchangeAuthorizationCode, isAllowedRedirectUri, verifyPkce } from "./oauth";
import { pickOrganization } from "./context";

const sha = (v: string) => createHash("sha256").update(v).digest("base64url");
const verifier = "v".repeat(50);
const challenge = sha(verifier);

beforeEach(() => vi.resetAllMocks());

describe("OAuth de clientes MCP", () => {
  it("acepta https y localhost, y rechaza el resto", () => {
    expect(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:6274/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://ejemplo.com/cb")).toBe(false);
    expect(isAllowedRedirectUri("https://ejemplo.com/cb#fragmento")).toBe(false);
    expect(isAllowedRedirectUri("no es una url")).toBe(false);
  });

  it("verifica PKCE S256 y rechaza un verificador incorrecto", () => {
    expect(verifyPkce(verifier, challenge)).toBe(true);
    expect(verifyPkce("x".repeat(50), challenge)).toBe(false);
    expect(verifyPkce("corto", challenge)).toBe(false);
  });

  it("canjea el código una sola vez", async () => {
    db.codeFind.mockResolvedValue({ id: "h", clientId: "c1", userId: "u1", organizationIds: ["org1"], redirectUri: "https://x.test/cb",
      codeChallenge: challenge, expiresAt: new Date(Date.now() + 60_000), usedAt: null });
    db.codeUpdateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const args = { code: "codigo", clientId: "c1", redirectUri: "https://x.test/cb", codeVerifier: verifier };
    const first = await exchangeAuthorizationCode(args);
    expect(first?.accessToken).toBeTruthy();
    expect(db.tokenCreate.mock.calls[0][0].data.id).toBe(sha(first!.accessToken)); // se guarda el hash, no el token
    expect(await exchangeAuthorizationCode(args)).toBeNull();
  });

  it("no canjea si el cliente o la dirección de retorno no coinciden", async () => {
    db.codeFind.mockResolvedValue({ id: "h", clientId: "c1", userId: "u1", organizationIds: ["org1"], redirectUri: "https://x.test/cb",
      codeChallenge: challenge, expiresAt: new Date(Date.now() + 60_000), usedAt: null });
    expect(await exchangeAuthorizationCode({ code: "c", clientId: "otro", redirectUri: "https://x.test/cb", codeVerifier: verifier })).toBeNull();
    expect(await exchangeAuthorizationCode({ code: "c", clientId: "c1", redirectUri: "https://otro.test/cb", codeVerifier: verifier })).toBeNull();
  });

  it("un token deja de servir si la persona ya no es dueña de la organización", async () => {
    db.tokenFind.mockResolvedValue({ userId: "u1", organizationIds: ["org1", "org2"], expiresAt: new Date(Date.now() + 60_000), revokedAt: null });
    db.membershipFind.mockResolvedValue([{ organizationId: "org1" }]);
    expect(await authenticateMcpToken("Bearer token-x")).toEqual({ userId: "u1", organizationIds: ["org1"] });
    db.membershipFind.mockResolvedValue([]);
    expect(await authenticateMcpToken("Bearer token-x")).toBeNull();
  });

  it("rechaza tokens vencidos o revocados", async () => {
    db.tokenFind.mockResolvedValue({ userId: "u1", organizationIds: ["org1"], expiresAt: new Date(Date.now() - 1), revokedAt: null });
    expect(await authenticateMcpToken("Bearer t")).toBeNull();
    db.tokenFind.mockResolvedValue({ userId: "u1", organizationIds: ["org1"], expiresAt: new Date(Date.now() + 60_000), revokedAt: new Date() });
    expect(await authenticateMcpToken("Bearer t")).toBeNull();
  });
});

describe("elección de organización en cada herramienta", () => {
  it("usa la única autorizada si no se pide otra", () => {
    expect(pickOrganization(["org1"], undefined)).toEqual({ ok: true, organizationId: "org1" });
  });
  it("exige elegir cuando hay varias", () => {
    expect(pickOrganization(["org1", "org2"], undefined).ok).toBe(false);
  });
  it("nunca devuelve una organización no autorizada", () => {
    expect(pickOrganization(["org1"], "org-ajena").ok).toBe(false);
    expect(pickOrganization(["org1", "org2"], "org2")).toEqual({ ok: true, organizationId: "org2" });
  });
});
