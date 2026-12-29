import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/server/auth";
import { resolveChat } from "@/server/services/open-chat";

/** "Ir al chat" de una oportunidad: dónde está el chat de este contacto, o por qué no se puede abrir. */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.organizationId || !session.user.id) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }
  const contactId = req.nextUrl.searchParams.get("contact");
  if (!contactId) return NextResponse.json({ error: "Falta el contacto" }, { status: 400 });

  const result = await resolveChat(
    {
      organizationId: session.user.organizationId,
      userId: session.user.id,
      isAdmin: session.user.role === "OWNER" || session.user.role === "SUPERADMIN",
    },
    contactId,
  );
  if (!result) return NextResponse.json({ error: "No encontramos a este cliente." }, { status: 404 });
  return NextResponse.json(result);
}
