import { prisma } from "@/server/db/client";
import { canonicalPhone } from "@/lib/phone";

/**
 * Contacto de un lead cargado a mano. El teléfono es la llave que usa el webhook de WhatsApp, que lo manda solo con
 * dígitos: guardarlo como se escribió ("+51 999…") dejaba al cliente separado de su chat.
 */
export async function findOrCreateLeadContact(params: {
  organizationId: string;
  phone: string;
  name?: string | null;
  source: string;
}): Promise<{ id: string }> {
  const { organizationId, source } = params;
  const phone = canonicalPhone(params.phone) || params.phone.trim();
  // Los cargados antes pueden estar guardados con otro formato: se usa ese contacto en vez de duplicarlo.
  const matches = await prisma.contact.findMany({
    where: { organizationId, phone: { in: [...new Set([phone, `+${phone}`, params.phone.trim()])] } },
    select: { id: true, phone: true },
  });
  const existing = matches.find((c) => c.phone === phone) ?? matches[0];
  if (existing) return { id: existing.id };
  return prisma.contact.upsert({
    where: { organizationId_phone: { organizationId, phone } },
    create: { organizationId, phone, fullName: params.name?.trim() || null, source },
    update: {},
    select: { id: true },
  });
}
