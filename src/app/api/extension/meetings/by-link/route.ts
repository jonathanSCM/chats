import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/server/db/client";
import { findScheduledMeetingsForLink } from "@/server/services/extension-meeting";

/**
 * En qué organizaciones de la persona está agendada esta sala de Meet. El panel de la extensión lo usa para dejar elegida la
 * organización correcta antes de grabar (así la grabación cae en la reunión agendada y no en otra organización).
 */
const ALLOWED_ORIGIN = "https://meet.google.com";

function withCors(res: NextResponse): NextResponse {
  res.headers.set("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  res.headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  return res;
}

export function OPTIONS(): NextResponse {
  return withCors(new NextResponse(null, { status: 204 }));
}

export async function GET(req: NextRequest) {
  const token = req.headers.get("authorization")?.replace("Bearer ", "").trim();
  if (!token) return withCors(new NextResponse("Unauthorized", { status: 401 }));

  const user = await prisma.user.findUnique({
    where: { meetExtensionToken: token },
    select: { id: true, organizationId: true },
  });
  if (!user?.organizationId) return withCors(new NextResponse("Unauthorized", { status: 401 }));

  const meetingUrl = req.nextUrl.searchParams.get("meetingUrl") ?? "";
  const matches = await findScheduledMeetingsForLink({ id: user.id, organizationId: user.organizationId }, meetingUrl);
  return withCors(NextResponse.json({ matches }));
}
