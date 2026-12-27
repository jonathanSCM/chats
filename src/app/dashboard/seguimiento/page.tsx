import { redirect } from "next/navigation";
import { auth } from "@/server/auth";
import { prisma } from "@/server/db/client";
import { hasCompleteNextAction, type Priority, type LossReason } from "@/lib/pipeline";
import { getOrgStages } from "@/server/services/pipeline";
import { getOrgServices } from "@/server/services/services-catalog";
import { getOrgMemberUserIds } from "@/server/services/organization-membership";
import { getAiSpendToday } from "@/server/actions/crm";
import { hasGoogleCalendarConnected } from "@/server/services/google-calendar-user";
import { TrackingTable } from "./_components/tracking-table";
import { LANDING_VISIT_SELECT, landingOrigin } from "@/lib/landing-report";

export default async function SeguimientoPage({
  searchParams,
}: {
  searchParams: Promise<{
    archived?: string;
    open?: string;
    /** Con `open`: abre además el detalle de esta reunión dentro de la ficha. */
    reunion?: string;
    estado?: string;
    stage?: string;
    quick?: string;
    vendedor?: string;
    fuente?: string;
    servicio?: string;
  }>;
}) {
  const session = await auth();
  if (!session?.user.organizationId) redirect("/dashboard");

  const {
    archived,
    open: openId,
    reunion: openMeetingId,
    estado,
    stage: initialStage,
    quick: initialQuickFilter,
    vendedor: initialAssignee,
    fuente: initialSource,
    servicio: initialService,
  } = await searchParams;
  const viewingArchived = archived === "1";
  // Independiente de "archivado": oculta por defecto lo Perdido y En pausa
  // (siguen existiendo, solo no compiten visualmente con lo activo). Lo
  // Ganado se muestra siempre.
  const viewingAllStages = estado === "todos";

  const organizationId = session.user.organizationId;
  const saleConfirmationEnabled = (await prisma.organization.findUnique({ where: { id: organizationId },
    select: { metaConversionDestinationRequired: true } }))?.metaConversionDestinationRequired ?? false;
  const isAdmin = session.user.role === "OWNER" || session.user.role === "SUPERADMIN";

  const stages = await getOrgStages(organizationId);
  const services = (await getOrgServices(organizationId)).map((s) => s.label);
  // Ocultas por defecto: las etapas de perdido y en pausa (nutrir). Ganado no se oculta.
  const hiddenStageIds = stages.filter((s) => s.role === "LOST" || s.role === "NURTURE").map((s) => s.id);

  // Todo el equipo ve la misma cartera — lo que carga el admin lo puede
  // tomar cualquier vendedor. La edición queda restringida en el servidor
  // (canEditOpportunity) a quien la tiene asignada, o al admin.
  const [opportunities, contacts, members, ai] = await Promise.all([
    prisma.opportunity.findMany({
      where: {
        organizationId,
        archivedAt: viewingArchived ? { not: null } : null,
        ...(viewingArchived || viewingAllStages
          ? {}
          : { stageId: { notIn: hiddenStageIds } }),
      },
      include: {
        stage: true,
        contact: {
          select: {
            id: true,
            fullName: true,
            phone: true,
            email: true,
            jobTitle: true,
            taxId: true,
            city: true,
            country: true,
            source: true,
            company: { select: { name: true } },
            landingVisits: { select: LANDING_VISIT_SELECT, orderBy: { createdAt: "asc" } },
            _count: { select: { conversations: true } },
          },
        },
        assignedTo: { select: { id: true, name: true, email: true, color: true } },
        meetings: {
          select: {
            id: true,
            title: true,
            scheduledAt: true,
            durationMinutes: true,
            status: true,
            botStatus: true,
            botFailureReason: true,
            botJoinedAt: true,
            botLeftAt: true,
            botEnabled: true,
            notes: true,
            context: true,
            aiSummary: true,
            aiSummaryData: true,
            aiSummaryAt: true,
            meetingUrl: true,
            recordedBy: { select: { id: true, name: true } },
            attachments: {
              select: { id: true, url: true, fileName: true, mimeType: true, fileSize: true },
              orderBy: { createdAt: "asc" },
            },
          },
          orderBy: { scheduledAt: "desc" },
        },
      },
      orderBy: viewingArchived ? { updatedAt: "desc" } : { sortOrder: "asc" },
    }),
    prisma.contact.findMany({
      where: { organizationId },
      select: { id: true, fullName: true, phone: true },
      orderBy: { lastContactAt: "desc" },
      take: 300,
    }),
    getOrgMemberUserIds(organizationId).then((ids) =>
      prisma.user.findMany({
        // SYSTEM son cuentas técnicas sin dueño humano -- no deben poder
        // aparecer como "responsable" asignable de una oportunidad.
        where: { id: { in: ids }, role: { not: "SYSTEM" } },
        select: { id: true, name: true, email: true, color: true },
        orderBy: { createdAt: "asc" },
      }),
    ),
    getAiSpendToday(organizationId),
  ]);
  const canCreateGoogleMeet = await hasGoogleCalendarConnected(session.user.id);

  // La tabla solo necesita saber SI hay transcripción. Mandar el texto de todas las reuniones al
  // navegador volvía enorme la respuesta de la página (y de cada acción que la revalida), y los
  // botones se quedaban "cargando".
  const meetingIds = opportunities.flatMap((o) => o.meetings.map((m) => m.id));
  const withTranscript = new Set(
    meetingIds.length === 0
      ? []
      : (
          await prisma.meeting.findMany({
            where: {
              id: { in: meetingIds },
              OR: [
                { AND: [{ transcript: { not: null } }, { transcript: { not: "" } }] },
                { AND: [{ audioTranscript: { not: null } }, { audioTranscript: { not: "" } }] },
              ],
            },
            select: { id: true },
          })
        ).map((m) => m.id),
  );

  const rows = opportunities.map((o) => ({
    id: o.id,
    registeredAt: o.createdAt.toISOString(),
    client: o.contact.fullName ?? "",
    phone: o.contact.phone,
    city: o.contact.city ?? "",
    leadSource: o.contact.source ?? "",
    origin: landingOrigin(o.contact.landingVisits),
    contact: {
      id: o.contact.id,
      fullName: o.contact.fullName ?? "",
      phone: o.contact.phone,
      email: o.contact.email ?? "",
      company: o.contact.company?.name ?? "",
      jobTitle: o.contact.jobTitle ?? "",
      taxId: o.contact.taxId ?? "",
      city: o.contact.city ?? "",
      country: o.contact.country ?? "",
      source: o.contact.source ?? "",
      hasConversation: o.contact._count.conversations > 0,
    },
    service: o.serviceInterest ?? "",
    need: o.needSummary ?? o.title,
    stage: o.stage,
    estimatedValue: o.estimatedValue ? Number(o.estimatedValue) : null,
    saleConfirmationEnabled,
    saleConfirmedAt: o.saleConfirmedAt?.toISOString() ?? null,
    saleChannel: o.saleChannel,
    saleValue: o.saleValue ? Number(o.saleValue) : null,
    saleCurrency: o.saleCurrency,
    expectedCloseDate: o.expectedCloseDate?.toISOString() ?? null,
    updatedAt: o.updatedAt.toISOString(),
    lastUpdate: o.lastUpdate ?? "",
    priority: (o.priority as Priority | null) ?? null,
    nextContactAt: o.nextContactAt?.toISOString() ?? null,
    nextAction: o.nextAction ?? "",
    nextActionAt: o.nextActionAt?.toISOString() ?? null,
    probability: o.probability,
    aiRecommendation: o.aiRecommendation ?? "",
    aiSuggestedMessage: o.aiSuggestedMessage ?? "",
    aiMemory: o.aiMemory ?? "",
    leadScore: o.leadScore,
    leadScoreBreakdown: (o.leadScoreBreakdown as Record<string, number> | null) ?? null,
    leadScoreCoverage: o.leadScoreCoverage,
    aiPainPoint: o.aiPainPoint ?? "",
    aiMissingInfo: o.aiMissingInfo ?? "",
    aiNextQuestion: o.aiNextQuestion ?? "",
    aiAlerts: o.aiAlerts ?? "",
    authorityLevel: o.authorityLevel ?? "",
    proposalSentAt: o.proposalSentAt?.toISOString() ?? null,
    // Última reunión realizada (meetings viene ordenado por fecha desc).
    lastMeetingAt: o.meetings.find((m) => m.status === "DONE")?.scheduledAt.toISOString() ?? null,
    lostReason: o.lostReason ?? "",
    lostReasonCategory: (o.lostReasonCategory as LossReason | null) ?? null,
    archived: o.archivedAt !== null,
    sortOrder: o.sortOrder,
    meetings: o.meetings.map((m) => ({
      id: m.id,
      title: m.title,
      scheduledAt: m.scheduledAt.toISOString(),
      durationMinutes: m.durationMinutes,
      status: m.status,
      botStatus: m.botStatus,
      botFailureReason: m.botFailureReason,
      botJoinedAt: m.botJoinedAt?.toISOString() ?? null,
      botLeftAt: m.botLeftAt?.toISOString() ?? null,
      botEnabled: m.botEnabled,
      notes: m.notes ?? "",
      context: m.context ?? "",
      hasTranscript: withTranscript.has(m.id),
      aiSummary: m.aiSummary ?? "",
      aiSummaryData: m.aiSummaryData ?? null,
      aiSummaryAt: m.aiSummaryAt?.toISOString() ?? null,
      meetingUrl: m.meetingUrl,
      recordedByName: m.recordedBy?.name ?? null,
      attachments: m.attachments.map((a) => ({
        id: a.id,
        url: a.url,
        fileName: a.fileName,
        mimeType: a.mimeType,
        fileSize: a.fileSize,
      })),
    })),
    assignedTo: o.assignedTo
      ? { id: o.assignedTo.id, name: o.assignedTo.name || o.assignedTo.email, color: o.assignedTo.color }
      : null,
  }));

  // Los cuatro indicadores que el equipo lleva arriba de la planilla — ahora
  // orientados a la acción pendiente, no a la cotización.
  const open = rows.filter((r) => r.stage.role === null);
  const todayStr = new Date().toISOString().slice(0, 10);
  const overdue = open.filter((r) => r.nextActionAt && r.nextActionAt.slice(0, 10) < todayStr);
  const withoutNextAction = open.filter((r) => !hasCompleteNextAction(r));

  return (
    <div className="animate-fade-up">
      <h1 className="mb-1 text-2xl font-bold">Seguimiento comercial</h1>
      <p className="mb-6 text-sm text-ink-muted">
        Oportunidades activas con acciones pendientes para avanzar en el proceso comercial.
      </p>

      <TrackingTable
        rows={rows}
        stages={stages}
        services={services}
        contacts={contacts.map((c) => ({ id: c.id, label: c.fullName || c.phone }))}
        members={members.map((m) => ({ id: m.id, name: m.name || m.email, color: m.color }))}
        currentUserId={session.user.id}
        isAdmin={isAdmin}
        canCreateGoogleMeet={canCreateGoogleMeet}
        viewingArchived={viewingArchived}
        viewingAllStages={viewingAllStages}
        openId={openId}
        openMeetingId={openMeetingId}
        initialStage={initialStage}
        initialQuickFilter={initialQuickFilter}
        initialAssignee={initialAssignee}
        initialSource={initialSource}
        initialService={initialService}
        ai={ai}
        summary={{
          activeCount: open.length,
          overdueCount: overdue.length,
          highPriorityCount: open.filter((r) => r.priority === "ALTA").length,
          noNextActionCount: withoutNextAction.length,
        }}
      />
    </div>
  );
}
