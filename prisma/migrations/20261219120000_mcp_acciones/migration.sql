-- Acciones del MCP (reprogramar, cancelar) con permiso aparte y confirmación. Solo agrega columnas y una tabla nueva.
ALTER TABLE "mcp_oauth_codes" ADD COLUMN "permiteAcciones" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "mcp_oauth_tokens" ADD COLUMN "permiteAcciones" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "mcp_acciones_pendientes" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "resumen" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pendiente',
    "resultado" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mcp_acciones_pendientes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "mcp_acciones_pendientes_userId_idx" ON "mcp_acciones_pendientes"("userId");
