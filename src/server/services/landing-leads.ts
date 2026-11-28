import { prisma } from "@/server/db/client";
import { Prisma } from "@/generated/prisma/client";
import { extractLandingRef, originPlatform } from "@/lib/landing-origin";
import { phoneDigits, type LandingPayload } from "@/lib/landing-payload";
import { defaultEntryStage, getOrgStages } from "@/server/services/pipeline";
import { autoAssignLead } from "@/server/services/lead-assignment";

/**
 * Leads que llegan desde una landing. La página envía el origen publicitario con un código `Ref` y ese mismo código
 * viaja en el mensaje de WhatsApp; aquí se guardan y se unen ambas cosas.
 *  - Formulario: crea el contacto y su tarjeta en Seguimiento, escriba o no por WhatsApp.
 *  - Botón de WhatsApp: solo guarda la visita; no crea nada hasta que llegue el mensaje.
 *  - Unión con el chat: por `Ref` y, si lo borraron, por el teléfono del formulario.
 */

/** Cuánto tiempo después del formulario un mensaje del mismo teléfono todavía se atribuye a esa visita. */
export const PHONE_MATCH_MS = 30 * 24 * 60 * 60 * 1000;
/** El envío de la landing puede llegar después que el WhatsApp: se mira este rato hacia atrás. */
const LATE_ARRIVAL_MS = 24 * 60 * 60 * 1000;

export async function ingestLandingLead(
  site: { id: string; organizationId: string },
  payload: LandingPayload,
  now = new Date(),
): Promise<void> {
  const a = payload.attribution ?? {};
  const isForm = payload.type === "form";
  // Sin la casilla de tratamiento de datos no se guarda nada personal.
  const dataConsent = isForm && payload.consent?.dataProcessing === true;
  const lead = dataConsent ? payload.lead : undefined;
  const phone = phoneDigits(lead?.phone);

  // Solo lo que trae valor: un envío posterior del mismo Ref no borra lo anterior.
  const data = Object.fromEntries(
    Object.entries({
      landing: payload.landing,
      gclid: a.gclid,
      gbraid: a.gbraid,
      wbraid: a.wbraid,
      fbclid: a.fbclid,
      utmSource: a.utm_source,
      utmMedium: a.utm_medium,
      utmCampaign: a.utm_campaign,
      utmContent: a.utm_content,
      utmTerm: a.utm_term,
      campaignId: a.gads_campaignid,
      adgroupId: a.gads_adgroupid,
      matchType: a.gads_matchtype,
      landingUrl: a.landing_url,
      referrer: a.referrer,
      name: lead?.name,
      company: lead?.company,
      activity: lead?.activity,
      phone,
      email: lead?.email,
      need: lead?.need,
      adsConsent: payload.consent?.ads,
      ...(isForm ? { formAt: now } : { clickAt: now }),
      ...(dataConsent ? { dataConsent: true } : {}),
    }).filter(([, v]) => v !== null && v !== undefined),
  ) as Partial<Prisma.LandingVisitUncheckedCreateInput>;

  const upsert = () =>
    prisma.landingVisit.upsert({
      where: { organizationId_ref: { organizationId: site.organizationId, ref: payload.ref } },
      create: { ...data, organizationId: site.organizationId, siteId: site.id, ref: payload.ref },
      update: data,
    });
  // Dos envíos simultáneos del mismo Ref (botón y formulario): el segundo intento ya encuentra la fila.
  const visit = await upsert().catch((error) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return upsert();
    throw error;
  });

  await prisma.landingSite.update({ where: { id: site.id }, data: { lastReceivedAt: now } });

  if (isForm && dataConsent && phone) await ensureLeadFromForm(visit.id);

  // Si el WhatsApp llegó antes que este envío, se une ahora.
  if (!visit.conversationId) {
    const message = await prisma.message.findFirst({
      where: {
        role: "CUSTOMER",
        createdAt: { gte: new Date(now.getTime() - LATE_ARRIVAL_MS) },
        content: { contains: payload.ref, mode: "insensitive" },
        conversation: { bot: { organizationId: site.organizationId } },
      },
      select: { conversationId: true, content: true },
      orderBy: { createdAt: "desc" },
    });
    if (message) await linkLandingVisit(message.conversationId, message.content, now);
  }
}

/** Contacto y tarjeta en Seguimiento para un formulario enviado. No pisa datos que ya existan. */
async function ensureLeadFromForm(visitId: string): Promise<void> {
  const visit = await prisma.landingVisit.findUnique({ where: { id: visitId } });
  if (!visit?.phone) return;
  const { organizationId, phone } = visit;

  let companyId: string | null = null;
  if (visit.company) {
    const found = await prisma.company.findFirst({
      where: { organizationId, name: { equals: visit.company, mode: "insensitive" } },
      select: { id: true },
    });
    companyId = found?.id ?? (await prisma.company.create({ data: { organizationId, name: visit.company }, select: { id: true } })).id;
  }

  const source = originPlatform(visit);
  const existing = await prisma.contact.findUnique({
    where: { organizationId_phone: { organizationId, phone } },
    select: { id: true, fullName: true, email: true, companyId: true, source: true },
  });
  let contactId: string;
  if (existing) {
    contactId = existing.id;
    // El formulario es público: solo completa lo que estaba vacío.
    const fill = {
      ...(!existing.fullName && visit.name ? { fullName: visit.name } : {}),
      ...(!existing.email && visit.email ? { email: visit.email } : {}),
      ...(!existing.companyId && companyId ? { companyId } : {}),
      ...(!existing.source ? { source } : {}),
    };
    if (Object.keys(fill).length > 0) await prisma.contact.update({ where: { id: contactId }, data: fill });
  } else {
    contactId = (
      await prisma.contact.upsert({
        where: { organizationId_phone: { organizationId, phone } },
        create: { organizationId, phone, fullName: visit.name, email: visit.email, companyId, source },
        update: {},
        select: { id: true },
      })
    ).id;
  }
  await prisma.landingVisit.update({
    where: { id: visit.id },
    // Si ya estaba unida a un chat, ese contacto manda.
    data: { ...(visit.conversationId ? {} : { contactId }), ...(existing ? {} : { createdContact: true }) },
  });
  if (visit.conversationId) return;

  const open = await prisma.opportunity.findFirst({
    where: { contactId, archivedAt: null, stage: { role: null } },
    select: { id: true },
  });
  if (open) return;
  const stage = defaultEntryStage(await getOrgStages(organizationId));
  if (!stage) return;
  await prisma.opportunity.create({
    data: {
      organizationId,
      contactId,
      stageId: stage.id,
      title: visit.company || visit.name || phone,
      needSummary: [visit.activity ? `Actividad: ${visit.activity}` : null, visit.need].filter(Boolean).join("\n") || null,
      assignedToId: null,
    },
  });
}

/**
 * Une un mensaje de cliente con su visita a la landing. Se llama con cada mensaje entrante; nunca lanza: es un extra y
 * no puede tumbar el guardado de un mensaje.
 */
export async function linkLandingVisit(conversationId: string, text: string | null | undefined, now = new Date()): Promise<void> {
  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { contactId: true, customerPhone: true, bot: { select: { organizationId: true } } },
    });
    if (!conversation?.contactId) return;
    const organizationId = conversation.bot.organizationId;
    const ref = extractLandingRef(text);

    let visit = ref
      ? await prisma.landingVisit.findUnique({ where: { organizationId_ref: { organizationId, ref } } })
      : null;
    // Un mensaje reenviado por otra persona no se lleva una visita que ya es de otro chat.
    if (visit?.conversationId && visit.conversationId !== conversationId) visit = null;
    let matchedBy = "ref";

    if (!visit) {
      const phone = phoneDigits(conversation.customerPhone);
      if (!phone) return;
      visit = await prisma.landingVisit.findFirst({
        where: { organizationId, phone, conversationId: null, formAt: { gte: new Date(now.getTime() - PHONE_MATCH_MS) } },
        orderBy: { formAt: "desc" },
      });
      matchedBy = "phone";
    }
    if (!visit || visit.conversationId === conversationId) return;

    const contactId = conversation.contactId;
    // `conversationId: null` en el filtro: si otro mensaje la tomó a la vez, no se pisa.
    const taken = await prisma.landingVisit.updateMany({
      where: { id: visit.id, conversationId: null },
      data: { conversationId, contactId, matchedAt: now, matchedBy },
    });
    if (taken.count === 0) return;

    // Llenó el formulario con un número y escribe desde otro: la tarjeta pasa al contacto que está conversando.
    if (visit.createdContact && visit.contactId && visit.contactId !== contactId) {
      const [chats, cards] = await Promise.all([
        prisma.conversation.count({ where: { contactId: visit.contactId } }),
        prisma.opportunity.count({ where: { contactId } }),
      ]);
      if (chats === 0 && cards === 0) {
        await prisma.opportunity.updateMany({ where: { contactId: visit.contactId, organizationId }, data: { contactId } });
      }
    }

    const contact = await prisma.contact.findUnique({
      where: { id: contactId },
      select: { source: true, createdAt: true, fullName: true, email: true },
    });
    if (contact) {
      // "whatsapp" es el origen automático de un chat nuevo; un contacto de antes conserva el suyo.
      const isNew = contact.createdAt.getTime() >= visit.createdAt.getTime() - LATE_ARRIVAL_MS;
      const fill = {
        ...(!contact.source || (contact.source === "whatsapp" && isNew) ? { source: originPlatform(visit) } : {}),
        ...(!contact.email && visit.email ? { email: visit.email } : {}),
        ...(!contact.fullName && visit.name ? { fullName: visit.name } : {}),
      };
      if (Object.keys(fill).length > 0) await prisma.contact.update({ where: { id: contactId }, data: fill });
    }

    // La tarjeta creada por el formulario no tenía chat: ahora puede repartirse como cualquier lead.
    const unassigned = await prisma.opportunity.findFirst({
      where: { contactId, archivedAt: null, assignedToId: null, stage: { role: null } },
      select: { id: true },
    });
    if (unassigned) await autoAssignLead({ conversationId, opportunityId: unassigned.id });
  } catch (error) {
    console.error("[landing] No se pudo unir el mensaje con su visita:", error);
  }
}
