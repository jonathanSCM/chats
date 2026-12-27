import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/server/auth";
import type { ActionState } from "@/server/actions/types";

const fieldsSchema = z.record(z.string(), z.string());

/**
 * Atiende un formulario por fetch reutilizando la misma función que su Server Action, con sus
 * mismas validaciones y permisos (ver lib/form-post.ts para el porqué). Exige JSON a propósito:
 * otro sitio no puede mandarlo con la sesión del usuario sin que el navegador lo frene (CORS).
 */
export async function handleFormPost(
  req: Request,
  save: (formData: FormData) => Promise<ActionState>,
): Promise<NextResponse> {
  const session = await auth();
  if (!session?.user?.organizationId) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 415 });
  }

  const parsed = fieldsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });

  const formData = new FormData();
  for (const [name, value] of Object.entries(parsed.data)) formData.set(name, value);

  const result = await save(formData);
  return NextResponse.json(result, { status: result.error ? 422 : 200 });
}
