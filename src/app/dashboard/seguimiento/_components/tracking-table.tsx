"use client";

import { DUE_COLOR, leadScoreColor } from "@/lib/status-colors";
import { TranscriptUpload } from "./transcript-upload";
import { SaleConfirmation } from "./sale-confirmation";
import { useActionState, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import {
  Plus,
  X,
  Copy,
  Check,
  Trash2,
  Sparkles,
  Loader2,
  Video,
  Archive,
  ArchiveRestore,
  GripVertical,
  ArrowUp,
  ArrowDown,
  LayoutGrid,
  Table2,
  AlertTriangle,
  Eye,
  TrendingUp,
  Bell,
  PhoneOff,
  FileDown,
  MessageCircle,
  Pencil,
  Ban,
  Search,
  SlidersHorizontal,
  MessageSquareText,
} from "lucide-react";
import {
  createOpportunityAction,
  updateOpportunityFieldAction,
  deleteOpportunityAction,
  analyzeOpportunityAction,
  archiveOpportunityAction,
  unarchiveOpportunityAction,
  reorderOpportunitiesAction,
  createMeetingAction,
  updateMeetingNotesAction,
  deleteMeetingAction,
  stopMeetingBotAction,
  generateMeetingSummaryPdfAction,
  updateMeetingAction,
  updateMeetingContextAction,
  renameMeetingAction,
  cancelMeetingAction,
} from "@/server/actions/crm";
import { MeetingAttachments, type MeetingAttachmentInfo } from "@/components/meeting-attachments";
import { MeetingWhen } from "@/components/org-time";
import { PdfViewerModal } from "@/components/pdf-viewer-modal";
import { MeetingAiSummary } from "@/components/meeting-ai-summary";
import { EditableTitle } from "@/components/editable-title";
import { SidePanel, PanelSection } from "@/components/side-panel";
import { panelAccent, PILL_BUTTON, hasMeetingEnded } from "@/lib/meeting-panel-ui";
import { Button } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import {
  PRIORITY_COLOR,
  hasCompleteNextAction,
  missingForStage,
  ALL_LOSS_REASONS,
  LOSS_REASON_LABEL,
  type Priority,
  type LossReason,
} from "@/lib/pipeline";
import type { PipelineStage } from "@/server/services/pipeline";
import { vendorColor } from "@/lib/vendor-color";
import { scheduledAtToUtcHidden, utcIsoToLocalInputValue } from "@/lib/datetime-local";
import { BOT_STATUS_CONFIG } from "@/lib/meeting-bot-status";
import { KanbanBoard } from "./kanban-board";
import { AnalysisView } from "./analysis-view";
import { ContactCardForm, type ContactCard } from "./contact-card-form";
import { LandingOriginCard } from "@/components/landing-origin-card";
import type { LandingOrigin } from "@/lib/landing-report";
import { deriveAlerts, urgencyRank, type DerivedAlert } from "@/lib/opportunity-alerts";


export interface Row {
  id: string;
  registeredAt: string;
  client: string;
  phone: string;
  city: string;
  leadSource: string;
  origin: LandingOrigin | null;
  contact: ContactCard;
  service: string;
  need: string;
  stage: PipelineStage;
  estimatedValue: number | null;
  saleConfirmationEnabled?: boolean;
  saleConfirmedAt?: string | null;
  saleChannel?: string | null;
  saleValue?: number | null;
  saleCurrency?: string | null;
  expectedCloseDate: string | null;
  updatedAt: string;
  lastUpdate: string;
  priority: Priority | null;
  nextContactAt: string | null;
  nextAction: string;
  nextActionAt: string | null;
  probability: number | null;
  aiRecommendation: string;
  aiSuggestedMessage: string;
  aiMemory: string;
  leadScore: number | null;
  leadScoreBreakdown: Record<string, number> | null;
  leadScoreCoverage: number | null;
  aiPainPoint: string;
  aiMissingInfo: string;
  aiNextQuestion: string;
  aiAlerts: string;
  authorityLevel: string;
  proposalSentAt: string | null;
  lastMeetingAt: string | null;
  meetings: {
    id: string;
    title: string | null;
    scheduledAt: string;
    durationMinutes: number;
    status: string;
    botStatus: string | null;
    botFailureReason: string | null;
    botJoinedAt: string | null;
    botLeftAt: string | null;
    botEnabled: boolean;
    notes: string;
    /** Contexto interno escrito por una persona; no se envía al cliente. */
    context: string;
    hasTranscript: boolean;
    aiSummary: string;
    aiSummaryData: unknown;
    aiSummaryAt: string | null;
    meetingUrl: string | null;
    recordedByName: string | null;
    attachments: MeetingAttachmentInfo[];
  }[];
  archived: boolean;
  sortOrder: number;
  assignedTo: { id: string; name: string; color: string | null } | null;
  lostReason: string;
  lostReasonCategory: LossReason | null;
}

const LEAD_SCORE_BREAKDOWN_LABEL: Record<string, [string, number]> = {
  empresa_en_marcha: ["Empresa en marcha", 20],
  dolor_concreto: ["Dolor concreto", 20],
  impacto: ["Impacto", 15],
  decisor: ["Decisor", 15],
  capacidad_inversion: ["Capacidad de inversión", 15],
  encaje_proshop: ["Encaje", 10],
  urgencia: ["Urgencia", 5],
};

function leadScoreLabel(score: number): string {
  if (score >= 80) return "Oportunidad alta";
  if (score >= 60) return "Lead calificado";
  if (score >= 40) return "En exploración";
  return "Baja prioridad";
}

interface Member {
  id: string;
  name: string;
  color: string | null;
}

interface Props {
  rows: Row[];
  /** Etapas del pipeline de la organización, ordenadas — reemplaza el viejo ALL_STAGES fijo. */
  stages: PipelineStage[];
  /** Opciones de servicio de la organización — reemplaza la vieja SERVICES fija. */
  services: string[];
  contacts: { id: string; label: string }[];
  members: Member[];
  currentUserId: string;
  isAdmin: boolean;
  /** Solo true si el usuario actual conectó su propio Google Calendar en Mi Perfil -- el calendario compartido de la organización está fuera de servicio (token vencido). */
  canCreateGoogleMeet: boolean;
  viewingArchived: boolean;
  /** `?estado=todos` — muestra también Perdido y En pausa (ocultos por defecto; Ganado se ve siempre). */
  viewingAllStages: boolean;
  /** Si viene de `?open=<id>` (ej. desde el botón del inbox), abre ese cliente ni bien carga. */
  openId?: string;
  /** Reunión cuyo detalle se abre sola dentro de la ficha abierta por `openId`. */
  openMeetingId?: string;
  /** Click-through desde el Dashboard: preseleccionan filtros al cargar (id de PipelineStage). */
  initialStage?: string;
  initialQuickFilter?: string;
  initialAssignee?: string;
  initialSource?: string;
  initialService?: string;
  summary: {
    activeCount: number;
    overdueCount: number;
    highPriorityCount: number;
    noNextActionCount: number;
  };
  ai: { spent: number; budget: number | null; enabled: boolean; source: "platform" | "own" | "custom" };
}

type QuickFilter = "hoy" | "vencidos" | "semana" | "alta" | "sin_accion" | "atencion" | null;

/** 🔴 vencido / 🟠 hoy / 🔵 mañana / fecha corta — para que el vencimiento salte a la vista. */
function dueBadge(iso: string | null): { text: string; color: string } | null {
  if (!iso) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const date = new Date(iso.slice(0, 10) + "T00:00:00");
  const diffDays = Math.round((date.getTime() - today.getTime()) / 86_400_000);

  if (diffDays < 0) {
    return { text: `Vencido hace ${-diffDays} día${-diffDays === 1 ? "" : "s"}`, color: DUE_COLOR.overdue };
  }
  if (diffDays === 0) return { text: "Hoy", color: DUE_COLOR.today };
  if (diffDays === 1) return { text: "Mañana", color: DUE_COLOR.tomorrow };
  return { text: dateShort(iso), color: "var(--color-ink-faint)" };
}

type SortField =
  | "registeredAt"
  | "client"
  | "stage"
  | "leadScore"
  | "priority"
  | "nextContactAt"
  | "probability";

const PRIORITY_RANK: Record<string, number> = { ALTA: 3, MEDIA: 2, BAJA: 1 };

function sortValue(row: Row, field: SortField): number | string {
  switch (field) {
    case "registeredAt":
      return row.registeredAt;
    case "client":
      return row.client.toLowerCase();
    case "stage":
      return row.stage.order;
    case "leadScore":
      return row.leadScore ?? -1;
    case "priority":
      return row.priority ? PRIORITY_RANK[row.priority] : -1;
    case "nextContactAt":
      return row.nextContactAt ?? "";
    case "probability":
      return row.probability ?? -1;
  }
}

/** El admin puede todo; un vendedor solo lo que tiene asignado (o nadie lo tiene). */
function canEdit(row: Row, currentUserId: string, isAdmin: boolean): boolean {
  return isAdmin || row.assignedTo?.id === currentUserId;
}

/** Versión corta para la tabla, donde cada píxel de ancho cuenta. */
function dateShort(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("es", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
  });
}

function dateInputValue(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "";
}

const LEAD_SOURCE_LABEL: Record<string, string> = {
  whatsapp: "WhatsApp",
  Manual: "Manual",
};

const money = new Intl.NumberFormat("es", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export function TrackingTable({
  rows,
  stages,
  services,
  contacts,
  members,
  currentUserId,
  isAdmin,
  canCreateGoogleMeet,
  viewingArchived,
  viewingAllStages,
  openId,
  openMeetingId,
  initialStage,
  initialQuickFilter,
  initialAssignee,
  initialSource,
  initialService,
  summary,
  ai,
}: Props) {
  const [creating, setCreating] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [boardView, setBoardView] = useState<"table" | "kanban" | "analisis">("table");

  // La tabla se arrastra con el botón IZQUIERDO del mouse; reordenar filas a
  // mano es con el DERECHO (ver TableRow más abajo) -- separar los dos por
  // botón, en vez de por elemento, es lo que evita que choquen entre sí.
  // Igual se deja afuera del pan los controles que abren/editan con un
  // clic (ordenar columna, editar campo, ir al chat).
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const panRef = useRef<{ startX: number; startScrollLeft: number } | null>(null);
  const [isPanningTable, setIsPanningTable] = useState(false);

  function handleTablePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, a, select, input, textarea")) return;
    const el = tableScrollRef.current;
    if (!el) return;
    panRef.current = { startX: e.clientX, startScrollLeft: el.scrollLeft };
    setIsPanningTable(true);
  }

  function handleTablePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const pan = panRef.current;
    const el = tableScrollRef.current;
    if (!pan || !el) return;
    el.scrollLeft = pan.startScrollLeft - (e.clientX - pan.startX);
  }

  function endTablePan() {
    panRef.current = null;
    setIsPanningTable(false);
  }
  const [detail, setDetail] = useState<Row | null>(null);
  // `detail` es una foto fija tomada al abrir la ficha — si el servidor
  // revalida `rows` mientras está abierta (ej. al guardar una reunión), hay
  // que refrescarla con los datos nuevos o la ficha se queda mostrando lo
  // viejo aunque el guardado haya funcionado.
  if (detail) {
    const fresh = rows.find((r) => r.id === detail.id);
    if (fresh && fresh !== detail) setDetail(fresh);
  }
  const [openedFromLink, setOpenedFromLink] = useState(false);
  if (openId && !openedFromLink) {
    const match = rows.find((r) => r.id === openId);
    if (match) {
      setOpenedFromLink(true);
      setDetail(match);
    }
  }
  const [query, setQuery] = useState("");
  const [stageFilter, setStageFilter] = useState<string>(initialStage ?? "");
  const [priorityFilter, setPriorityFilter] = useState<Priority | "">("");
  // Filtra por "Fecha de próxima acción" (nextActionAt) — pedido explícito
  // del scope: es el campo que de verdad usa el equipo para planear el
  // día, más que la fecha de registro.
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState(initialAssignee ?? "");
  const [serviceFilter, setServiceFilter] = useState(initialService ?? "");
  const [sourceFilter, setSourceFilter] = useState(initialSource ?? "");
  // Chips rápidos sobre la fecha de próxima acción — mismo campo
  // (nextActionAt) que el rango de arriba, solo que como atajos de un
  // clic para los rangos más comunes. Click-through desde el Dashboard
  // manda la key como string por la URL — se valida contra las keys
  // reales antes de usarla como estado inicial.
  const VALID_QUICK_FILTERS: QuickFilter[] = ["hoy", "vencidos", "semana", "alta", "sin_accion", "atencion"];
  const [quickFilter, setQuickFilter] = useState<QuickFilter>(
    VALID_QUICK_FILTERS.includes(initialQuickFilter as QuickFilter)
      ? (initialQuickFilter as QuickFilter)
      : null,
  );
  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  // "Ordenar por: Más urgente" (scope §8): orden compuesto fijo, no una
  // columna — vencidas primero, después hoy, después alta prioridad,
  // después mayor calidad, y por último la fecha más cercana. Pisa el
  // orden por columna mientras está activo.
  const [urgentSort, setUrgentSort] = useState(false);

  // Orden manual (arrastrar y soltar): copia local para poder mover filas
  // al instante, sin esperar la vuelta del servidor. Se resincroniza cuando
  // cambian las filas de verdad (otro cambio, u otra persona reordenó).
  const [orderedRows, setOrderedRows] = useState(rows);
  const [syncedRows, setSyncedRows] = useState(rows);
  if (rows !== syncedRows) {
    setSyncedRows(rows);
    setOrderedRows(rows);
  }
  const dragIdRef = useRef<string | null>(null);

  const closeCreate = useCallback(() => setCreating(false), []);
  const closeDetail = useCallback(() => setDetail(null), []);

  function toggleSort(field: SortField) {
    setUrgentSort(false);
    if (sortField === field) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir("asc");
    }
  }

  function clearSort() {
    setSortField(null);
    setUrgentSort(false);
  }

  function handleDrop(targetId: string) {
    const draggedId = dragIdRef.current;
    dragIdRef.current = null;
    if (!draggedId || draggedId === targetId) return;

    const next = orderedRows.slice();
    const from = next.findIndex((r) => r.id === draggedId);
    const to = next.findIndex((r) => r.id === targetId);
    if (from === -1 || to === -1) return;
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);

    setOrderedRows(next);
    reorderOpportunitiesAction(next.map((r) => r.id));
  }

  const hasActiveFilter =
    Boolean(stageFilter) ||
    Boolean(priorityFilter) ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    Boolean(assigneeFilter) ||
    Boolean(serviceFilter) ||
    Boolean(sourceFilter) ||
    Boolean(quickFilter);
  const canDrag = !sortField && !urgentSort && !query.trim() && !hasActiveFilter && !viewingArchived;

  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const weekAheadStr = new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);

  // Alertas derivadas sin gastar presupuesto de IA (§14 del scope): un
  // solo lugar por oportunidad en vez de tener que mirar sueltos los
  // indicadores de vencido/sin próxima acción/etc.
  const alerts = useMemo(
    () => new Map(rows.map((r) => [r.id, deriveAlerts(r, todayStr)])),
    [rows, todayStr],
  );
  const leadSources = useMemo(
    () => [...new Set(rows.map((r) => r.leadSource).filter(Boolean))].sort(),
    [rows],
  );

  const filtered = orderedRows
    .filter((r) => {
      if (stageFilter && r.stage.id !== stageFilter) return false;
      if (priorityFilter && r.priority !== priorityFilter) return false;
      if (assigneeFilter && r.assignedTo?.id !== assigneeFilter) return false;
      if (serviceFilter && r.service !== serviceFilter) return false;
      if (sourceFilter && r.leadSource !== sourceFilter) return false;
      if (dateFrom || dateTo) {
        // Filtra por "Fecha de próxima acción" (nextActionAt) — el scope
        // pide explícitamente que este rango se entienda como eso, no
        // como "Próximo contacto" (nextContactAt, columna aparte que
        // sugiere la IA y queda intacta).
        if (!r.nextActionAt) return false;
        const d = r.nextActionAt.slice(0, 10);
        if (dateFrom && d < dateFrom) return false;
        if (dateTo && d > dateTo) return false;
      }
      if (quickFilter) {
        const d = r.nextActionAt?.slice(0, 10) ?? null;
        // "alta"/"vencidos"/"sin_accion" reflejan los KPIs de la cabecera,
        // que el servidor calcula solo sobre etapas abiertas — si acá no se
        // filtra igual, con "Ver perdidos/pausados" activo el chip
        // muestra más filas de las que decía la tarjeta.
        if (quickFilter === "alta" && (r.stage.role !== null || r.priority !== "ALTA")) return false;
        if (quickFilter === "sin_accion" && (r.stage.role !== null || hasCompleteNextAction(r)))
          return false;
        if (quickFilter === "hoy" && d !== todayStr) return false;
        if (quickFilter === "vencidos" && !(r.stage.role === null && d && d < todayStr)) return false;
        if (quickFilter === "semana" && !(d && d >= todayStr && d <= weekAheadStr)) return false;
        if (quickFilter === "atencion" && !alerts.get(r.id)?.reasons.length) return false;
      }
      if (!query.trim()) return true;
      const q = query.toLowerCase();
      return (
        r.client.toLowerCase().includes(q) ||
        r.phone.includes(q) ||
        r.city.toLowerCase().includes(q) ||
        r.service.toLowerCase().includes(q) ||
        r.need.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (urgentSort) {
        const ra = urgencyRank(a, todayStr);
        const rb = urgencyRank(b, todayStr);
        for (let i = 0; i < ra.length; i++) {
          if (ra[i] !== rb[i]) return ra[i] - rb[i];
        }
        return 0;
      }
      if (!sortField) return 0;
      const va = sortValue(a, sortField);
      const vb = sortValue(b, sortField);
      const cmp = va < vb ? -1 : va > vb ? 1 : 0;
      return sortDir === "asc" ? cmp : -cmp;
    });

  const quickFilterChips: { key: NonNullable<QuickFilter>; label: string }[] = [
    { key: "hoy", label: "Hoy" },
    { key: "vencidos", label: "Vencidos" },
    { key: "semana", label: "Esta semana" },
    { key: "alta", label: "Alta prioridad" },
    { key: "sin_accion", label: "Sin próxima acción" },
    { key: "atencion", label: "⚠ Requiere atención" },
  ];

  return (
    <div className="space-y-4">
      {/* Los cuatro indicadores de la cabecera — clicables, funcionan como filtro rápido */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Oportunidades activas"
          value={summary.activeCount.toString()}
          active={quickFilter === null && !hasActiveFilter}
          onClick={() => setQuickFilter(null)}
        />
        <Stat
          label="Acciones vencidas"
          value={summary.overdueCount.toString()}
          active={quickFilter === "vencidos"}
          onClick={() => setQuickFilter((f) => (f === "vencidos" ? null : "vencidos"))}
        />
        <Stat
          label="Prioridad alta"
          value={summary.highPriorityCount.toString()}
          active={quickFilter === "alta"}
          onClick={() => setQuickFilter((f) => (f === "alta" ? null : "alta"))}
        />
        <Stat
          label="Sin próxima acción"
          value={summary.noNextActionCount.toString()}
          active={quickFilter === "sin_accion"}
          onClick={() => setQuickFilter((f) => (f === "sin_accion" ? null : "sin_accion"))}
        />
      </div>

      <div className="space-y-3 rounded-xl border border-border bg-surface p-3 shadow-sm">
        {/* Nivel principal: búsqueda, filtros rápidos, vista y nueva oportunidad */}
        <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
          <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar cliente, teléfono, ciudad…"
          className="w-full pl-9 text-sm"
        />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
        {quickFilterChips.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setQuickFilter((f) => (f === c.key ? null : c.key))}
            className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
              quickFilter === c.key
                ? "border-accent/40 bg-accent/10 text-accent"
                : "border-border bg-surface text-ink-muted hover:bg-surface-2 hover:text-ink"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
        <div className="ml-auto flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-border bg-surface-2 p-0.5">
            <button
              type="button"
              onClick={() => setBoardView("table")}
              title="Vista de tabla"
              className={`flex h-8 w-9 items-center justify-center rounded-md text-xs font-medium transition-colors duration-[180ms] ${
                boardView === "table" ? "bg-surface text-accent shadow-sm" : "text-ink-muted hover:text-ink"
              }`}
            >
              <Table2 size={16} />
            </button>
            <button
              type="button"
              onClick={() => setBoardView("kanban")}
              title="Vista de tablero"
              className={`flex h-8 w-9 items-center justify-center rounded-md text-xs font-medium transition-colors duration-[180ms] ${
                boardView === "kanban" ? "bg-surface text-accent shadow-sm" : "text-ink-muted hover:text-ink"
              }`}
            >
              <LayoutGrid size={16} />
            </button>
            <button
              type="button"
              onClick={() => setBoardView("analisis")}
              title="Vista de análisis"
              className={`flex h-8 w-9 items-center justify-center rounded-md text-xs font-medium transition-colors duration-[180ms] ${
                boardView === "analisis" ? "bg-surface text-accent shadow-sm" : "text-ink-muted hover:text-ink"
              }`}
            >
              <TrendingUp size={16} />
            </button>
          </div>
          <a
            href="/api/seguimiento/export"
            title="Descargar los leads activos en un Excel"
            className="flex h-10 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-surface px-3 text-sm font-medium text-ink hover:bg-surface-2"
          >
            <FileDown size={16} /> Exportar a Excel
          </a>
          {!viewingArchived && (
            <Button type="button" onClick={() => setCreating(true)}>
              <Plus size={16} /> Nueva oportunidad
            </Button>
          )}
        </div>
          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            className="flex h-10 cursor-pointer items-center gap-1.5 rounded-lg border border-border-strong px-3 text-sm font-medium text-ink hover:bg-surface-2 lg:hidden"
          >
            <SlidersHorizontal size={16} /> Filtros
          </button>
        </div>
        {/* Nivel secundario: en pantallas chicas se agrupa detrás del botón "Filtros" (mismos valores y comportamiento) */}
        <div className={`${filtersOpen ? "flex" : "hidden lg:flex"} flex-wrap items-center gap-2 border-t border-border pt-3`}>
        <Select
          value={stageFilter}
          onChange={(e) => setStageFilter(e.target.value)}
          className="w-full text-sm sm:w-48"
        >
          <option value="">Todos los estados</option>
          {stages.map((s) => (
            <option key={s.id} value={s.id} title={s.criteria}>
              {s.label}
            </option>
          ))}
        </Select>
        <Select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value as Priority | "")}
          className="w-full text-sm sm:w-36"
        >
          <option value="">Toda prioridad</option>
          <option value="ALTA">ALTA</option>
          <option value="MEDIA">MEDIA</option>
          <option value="BAJA">BAJA</option>
        </Select>
        <Select
          value={assigneeFilter}
          onChange={(e) => setAssigneeFilter(e.target.value)}
          className="w-full text-sm sm:w-40"
        >
          <option value="">Todo vendedor</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
        <Select
          value={serviceFilter}
          onChange={(e) => setServiceFilter(e.target.value)}
          className="w-full text-sm sm:w-36"
        >
          <option value="">Todo servicio</option>
          {services.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        {leadSources.length > 0 && (
          <Select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="w-full text-sm sm:w-36"
          >
            <option value="">Toda fuente</option>
            {leadSources.map((s) => (
              <option key={s} value={s}>
                {LEAD_SOURCE_LABEL[s] ?? s}
              </option>
            ))}
          </Select>
        )}
        <div className="flex items-center gap-1.5">
          <span className="whitespace-nowrap text-xs text-ink-faint">Fecha de próxima acción:</span>
          <Input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            title="Fecha de próxima acción desde"
            className="w-full text-sm sm:w-36"
          />
          <span className="text-xs text-ink-faint">–</span>
          <Input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            title="Fecha de próxima acción hasta"
            className="w-full text-sm sm:w-36"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <span className="whitespace-nowrap text-xs text-ink-faint">Ordenar por:</span>
          <Select
            value={urgentSort ? "urgente" : "manual"}
            onChange={(e) => {
              const urgente = e.target.value === "urgente";
              setUrgentSort(urgente);
              if (urgente) setSortField(null);
            }}
            title="Vencidas primero, luego hoy, alta prioridad, mayor calidad y fecha más cercana"
            className="w-full text-sm sm:w-36"
          >
            <option value="manual">Manual</option>
            <option value="urgente">Más urgente</option>
          </Select>
        </div>
        {hasActiveFilter && (
          <button
            type="button"
            onClick={() => {
              setStageFilter("");
              setPriorityFilter("");
              setDateFrom("");
              setDateTo("");
              setAssigneeFilter("");
              setServiceFilter("");
              setSourceFilter("");
              setQuickFilter(null);
            }}
            className="cursor-pointer whitespace-nowrap text-xs text-ink-faint hover:text-accent"
          >
            Quitar filtros
          </button>
        )}
        {(sortField || urgentSort) && (
          <button
            type="button"
            onClick={clearSort}
            className="cursor-pointer whitespace-nowrap text-xs text-ink-faint hover:text-accent"
          >
            Quitar orden {urgentSort ? "por urgencia" : "por columna"}
          </button>
        )}
        {/* Dos toggles independientes y de naturaleza distinta: "archivados"
            cambia la fuente de datos (otra query), "estado=todos" solo suma
            etapas a la vista activa. Se agrupan con borde + etiqueta para
            que no parezcan la misma opción. */}
        <div className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-1.5">
          <span className="text-xs text-ink-faint">Vista:</span>
          <Link
            href={viewingArchived ? "/dashboard/seguimiento" : "/dashboard/seguimiento?archived=1"}
            className="flex items-center gap-1 whitespace-nowrap text-xs text-ink-muted hover:text-accent"
          >
            {viewingArchived ? (
              <>
                <ArchiveRestore size={13} /> Ver activos
              </>
            ) : (
              <>
                <Archive size={13} /> Ver archivados
              </>
            )}
          </Link>
          {!viewingArchived && (
            <>
              <span className="text-border">·</span>
              <Link
                href={viewingAllStages ? "/dashboard/seguimiento" : "/dashboard/seguimiento?estado=todos"}
                title="Perdido y En pausa/Nutrir quedan ocultos por defecto para no competir con lo activo; Ganado se ve siempre"
                className="flex items-center gap-1 whitespace-nowrap text-xs text-ink-muted hover:text-accent"
              >
                <Eye size={13} /> {viewingAllStages ? "Ocultar perdidos/pausados" : "Ver perdidos/pausados"}
              </Link>
            </>
          )}
        </div>
        </div>
      </div>

      {boardView === "table" && !viewingArchived && !sortField && (
        <p className="text-xs text-ink-faint">
          {canDrag
            ? "Arrastra una fila desde el ícono ⠿ para reordenarla a mano."
            : "Quita la búsqueda y los filtros para poder reordenar filas a mano."}
        </p>
      )}

      {creating && (
        <Card>
          <CreateForm contacts={contacts} services={services} onDone={closeCreate} />
        </Card>
      )}

      {rows.length === 0 && !creating && (
        <Card className="text-sm text-ink-muted">
          {viewingArchived
            ? "No hay clientes archivados."
            : "Todavía no hay clientes en seguimiento. Agrega uno desde un contacto que ya escribió por WhatsApp."}
        </Card>
      )}

      {rows.length > 0 && boardView === "kanban" && (
        <KanbanBoard rows={filtered} stages={stages} currentUserId={currentUserId} isAdmin={isAdmin} onOpen={setDetail} />
      )}

      {boardView === "analisis" && <AnalysisView isAdmin={isAdmin} />}

      {rows.length > 0 && boardView === "table" && (
        <>
        <div
          ref={tableScrollRef}
          onPointerDown={handleTablePointerDown}
          onPointerMove={handleTablePointerMove}
          onPointerUp={endTablePan}
          onPointerLeave={endTablePan}
          className={`-mx-4 overflow-x-auto md:-mx-8 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
            isPanningTable ? "cursor-grabbing select-none" : "cursor-grab"
          }`}
        >
          <div className="min-w-max px-4 md:px-8">
            <table className="tracking-grid w-full border-separate border-spacing-0 text-[13px]">
              <thead>
                <tr>
                  {canDrag && <Th />}
                  <SortableTh field="registeredAt" sortField={sortField} sortDir={sortDir} onSort={toggleSort}>
                    Fecha registro
                  </SortableTh>
                  <SortableTh field="client" sortField={sortField} sortDir={sortDir} onSort={toggleSort} frozen>
                    Cliente
                  </SortableTh>
                  <Th>Teléfono</Th>
                  <Th>Ciudad</Th>
                  <Th>Servicio</Th>
                  <Th>Necesidad / contexto</Th>
                  <SortableTh field="stage" sortField={sortField} sortDir={sortDir} onSort={toggleSort}>
                    Estado
                  </SortableTh>
                  <Th>Valor</Th>
                  <Th>Próxima acción</Th>
                  <Th>Última actualización</Th>
                  {/* De aquí en adelante lo llena el asesor IA */}
                  <SortableTh
                    field="leadScore"
                    sortField={sortField}
                    sortDir={sortDir}
                    onSort={toggleSort}
                    ai
                    title="Qué tan buen prospecto es según necesidad, encaje, autoridad, capacidad y urgencia."
                  >
                    Calidad del lead
                  </SortableTh>
                  <SortableTh field="priority" sortField={sortField} sortDir={sortDir} onSort={toggleSort} ai>
                    Prioridad
                  </SortableTh>
                  <SortableTh
                    field="nextContactAt"
                    sortField={sortField}
                    sortDir={sortDir}
                    onSort={toggleSort}
                    ai
                  >
                    Próximo contacto
                  </SortableTh>
                  <SortableTh
                    field="probability"
                    sortField={sortField}
                    sortDir={sortDir}
                    onSort={toggleSort}
                    ai
                    title="Qué tan cerca está actualmente de convertirse en una venta."
                  >
                    Prob. de cierre
                  </SortableTh>
                  <Th ai>Recomendación para cerrar</Th>
                  <Th ai>Mensaje sugerido</Th>
                  <Th ai>Analizar</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => (
                  <TableRow
                    key={row.id}
                    row={row}
                    stages={stages}
                    services={services}
                    alert={alerts.get(row.id) ?? { reasons: [], severity: null, highlights: [] }}
                    aiEnabled={ai.enabled}
                    editable={canEdit(row, currentUserId, isAdmin)}
                    onOpen={() => setDetail(row)}
                    draggable={canDrag}
                    onDragStart={() => {
                      dragIdRef.current = row.id;
                    }}
                    onDropRow={handleDrop}
                  />
                ))}
              </tbody>
            </table>

            {filtered.length === 0 && (
              <div className="py-6 text-center text-sm text-ink-faint">
                <p>Ningún cliente coincide con el filtro.</p>
                {(dateFrom || dateTo) && quickFilter && (
                  <p className="mt-1 text-xs">
                    El rango de fechas de arriba y el chip &quot;
                    {quickFilterChips.find((c) => c.key === quickFilter)?.label}&quot; filtran los dos
                    por fecha de próxima acción y se combinan entre sí — puede que se estén
                    contradiciendo.
                  </p>
                )}
              </div>
            )}

            <p className="mt-4 flex flex-wrap items-center gap-1.5 text-xs text-ink-faint">
              <Sparkles size={11} />
              Las últimas cinco columnas las propone el asesor IA; el vendedor decide.
              {ai.enabled ? (
                <span className="">
                  · Gasto de hoy: {ai.spent.toFixed(3)}
                  {ai.budget !== null ? ` / ${ai.budget.toFixed(2)}` : ""} US$
                  {ai.source === "own" ? " (con tu clave de OpenAI)" : ai.source === "custom" ? " (plan con límite mensual)" : ""}
                </span>
              ) : (
                <span className="text-warning">· Asesor IA sin configurar (falta la clave de OpenAI)</span>
              )}
            </p>
          </div>
        </div>
        </>
      )}

      {detail && (
        <DetailPanel
          row={detail}
          currentUserId={currentUserId}
          isAdmin={isAdmin}
          members={members}
          editable={canEdit(detail, currentUserId, isAdmin)}
          canCreateGoogleMeet={canCreateGoogleMeet}
          initialMeetingId={detail.id === openId ? openMeetingId : undefined}
          onClose={closeDetail}
        />
      )}
    </div>
  );
}

function Th({ children, ai }: { children?: React.ReactNode; ai?: boolean }) {
  return (
    <th
      className={`sticky top-0 z-20 h-11 whitespace-nowrap border-b border-border bg-surface-2 px-3 text-left text-xs font-semibold ${
        ai ? "text-accent" : "text-ink-muted"
      }`}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  className = "",
  title,
}: {
  children?: React.ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <td title={title} className={`border-b border-border px-3 py-3 align-top ${className}`}>
      {children}
    </td>
  );
}

function SortableTh({
  field,
  sortField,
  sortDir,
  onSort,
  ai,
  frozen,
  title,
  children,
}: {
  field: SortField;
  sortField: SortField | null;
  sortDir: "asc" | "desc";
  onSort: (field: SortField) => void;
  ai?: boolean;
  /** Congela esta columna al hacer scroll horizontal — debe coincidir con
   * la celda del cuerpo que usa `sticky left-0` para la misma columna. */
  frozen?: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  const active = sortField === field;
  return (
    <th
      title={title}
      className={`sticky top-0 h-11 whitespace-nowrap border-b border-border bg-surface-2 px-1 text-left text-xs font-semibold ${
        frozen ? "left-0 z-30 w-44 min-w-44 max-w-44 shadow-[2px_0_6px_-4px_rgba(15,23,42,0.35)]" : "z-20"
      } ${ai ? "text-accent" : "text-ink-muted"}`}
    >
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`flex cursor-pointer items-center gap-1 rounded px-2 py-1.5 hover:bg-surface-2 ${
          active ? "text-ink" : ""
        }`}
      >
        {children}
        {active &&
          (sortDir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
      </button>
    </th>
  );
}

/** Texto + fecha de la próxima acción, con el aviso si falta alguno de los
 * dos — reusado en la tabla, el Kanban y la ficha. */
function NextActionCell({
  row,
  locked,
  onSave,
}: {
  row: Row;
  locked: boolean;
  onSave: (field: string, value: string) => void;
}) {
  const badge = dueBadge(row.nextActionAt);
  const missing = !hasCompleteNextAction(row);
  // Este campo se autoguarda en el blur sin ningún otro indicador visible
  // — a diferencia de "Necesidad"/"Última actualización" (EditableText, que
  // exige un clic explícito en "Guardar"), acá es fácil no notar que sí se
  // guardó. Un "Guardado ✓" momentáneo cierra esa brecha sin cambiar el
  // patrón de autoguardado, que tiene sentido para un campo de tabla.
  const [justSaved, setJustSaved] = useState<"action" | "date" | null>(null);
  function handleBlur(field: "nextAction" | "nextActionAt", key: "action" | "date", value: string) {
    onSave(field, value);
    setJustSaved(key);
    setTimeout(() => setJustSaved((s) => (s === key ? null : s)), 1500);
  }
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
        <Input
          defaultValue={row.nextAction}
          disabled={locked}
          placeholder="Ej. Llamar para calificar"
          onBlur={(e) => handleBlur("nextAction", "action", e.target.value)}
          className="w-full py-1 text-xs"
        />
        {justSaved === "action" && <span className="shrink-0 text-xs text-accent">Guardado ✓</span>}
      </div>
      <div className="flex items-center gap-1">
        <Input
          type="date"
          defaultValue={dateInputValue(row.nextActionAt)}
          disabled={locked}
          onBlur={(e) => handleBlur("nextActionAt", "date", e.target.value)}
          className="w-full py-1 text-xs"
        />
        {justSaved === "date" && <span className="shrink-0 text-xs text-accent">Guardado ✓</span>}
      </div>
      {missing ? (
        <p className="flex items-center gap-1 text-xs text-warning">
          <AlertTriangle size={10} />{" "}
          {row.nextAction && row.nextActionAt ? "Sin responsable asignado" : "Sin próxima acción"}
        </p>
      ) : (
        badge && (
          <p className="text-xs font-medium" style={{ color: badge.color }}>
            {badge.text}
          </p>
        )
      )}
    </div>
  );
}

function TableRow({
  row,
  stages,
  services,
  alert,
  aiEnabled,
  editable,
  onOpen,
  draggable,
  onDragStart,
  onDropRow,
}: {
  row: Row;
  stages: PipelineStage[];
  services: string[];
  alert: DerivedAlert;
  aiEnabled: boolean;
  editable: boolean;
  onOpen: () => void;
  draggable: boolean;
  onDragStart: () => void;
  onDropRow: (targetId: string) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const locked = !editable || isPending;

  function save(field: string, value: string) {
    startTransition(async () => {
      setError(null);
      const result = await updateOpportunityFieldAction(row.id, field, value);
      if (result.error) setError(result.error);
    });
  }

  function handleStageChange(nextStageId: string) {
    const nextStage = stages.find((s) => s.id === nextStageId);
    const missing = missingForStage(nextStage?.requiresProposalFields ?? false, row);
    if (
      missing.length > 0 &&
      !window.confirm(`Todavía falta ${missing.join(", ")}. ¿Deseas avanzar igualmente?`)
    ) {
      return;
    }
    save("stage", nextStageId);
  }

  // Reordenar es con clic DERECHO (pedido así a propósito — el izquierdo lo
  // usa el desplazamiento lateral de toda la tabla, ver tableScrollRef más
  // arriba). El drag nativo de HTML solo funciona con el botón izquierdo,
  // así que en vez de eso se captura el puntero desde el mousedown derecho y
  // se ubica la fila de destino a mano con elementFromPoint al soltar.
  function handleRowPointerDown(e: React.PointerEvent<HTMLTableRowElement>) {
    if (!draggable || e.button !== 2) return;
    e.preventDefault();
    onDragStart();
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleRowPointerUp(e: React.PointerEvent<HTMLTableRowElement>) {
    if (!draggable || e.button !== 2) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    const target = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>("tr[data-row-id]");
    if (target?.dataset.rowId) onDropRow(target.dataset.rowId);
  }

  return (
    <>
    <tr
      data-row-id={row.id}
      onPointerDown={handleRowPointerDown}
      onPointerUp={handleRowPointerUp}
      onContextMenu={draggable ? (e) => e.preventDefault() : undefined}
      className={`group transition-colors duration-[180ms] hover:bg-surface-2/70 ${isPending ? "opacity-60" : ""} ${
        draggable ? "cursor-default" : ""
      }`}
    >
      {draggable && (
        <Td className="w-6 px-1 text-ink-faint" title="Clic derecho + arrastrar para reordenar">
          <GripVertical size={14} />
        </Td>
      )}
      <Td className="whitespace-nowrap text-[13px] text-ink-muted">
        {dateShort(row.registeredAt)}
      </Td>

      <Td className="sticky left-0 z-10 w-44 min-w-44 max-w-44 overflow-hidden bg-surface shadow-[2px_0_6px_-4px_rgba(15,23,42,0.35)] group-hover:bg-surface-2">
        <button
          type="button"
          onClick={onOpen}
          className="flex w-full min-w-0 items-center gap-1 text-left font-medium text-ink hover:text-accent"
        >
          <span className="truncate">{row.client || "—"}</span>
          {alert.reasons.length > 0 && (
            <span title={alert.reasons.join(" · ")} className="shrink-0">
              <Bell size={11} className={alert.severity === "alta" ? "text-danger" : "text-warning"} />
            </span>
          )}
        </button>
        {row.assignedTo ? (
          <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-ink-faint">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: vendorColor(row.assignedTo.id, row.assignedTo.color) }}
            />
            <span className="truncate">{row.assignedTo.name}</span>
          </span>
        ) : (
          <span className="mt-1 block text-xs italic text-ink-faint">Sin asignar</span>
        )}
      </Td>

      <Td className="whitespace-nowrap text-[13px] text-ink-muted">
        <span className="inline-flex items-center gap-1.5">
          {row.phone}
          <Link
            href={`/dashboard/inbox?phone=${encodeURIComponent(row.phone)}`}
            title="Ir al chat"
            className="text-ink-faint hover:text-accent"
          >
            <MessageCircle size={12} />
          </Link>
        </span>
      </Td>
      <Td className="whitespace-nowrap text-sm text-ink-muted">{row.city || "—"}</Td>

      <Td>
        <Select
          value={row.service}
          disabled={locked}
          onChange={(e) => save("serviceInterest", e.target.value)}
          className="w-28 py-1.5 text-sm"
        >
          <option value="">—</option>
          {services.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
          {row.service && !services.includes(row.service) && <option value={row.service}>{row.service}</option>}
        </Select>
      </Td>

      <Td className="max-w-[14rem]">
        <p className="line-clamp-3 w-56 text-sm leading-relaxed text-ink">{row.need || "—"}</p>
      </Td>

      <Td>
        <Select
          value={row.stage.id}
          disabled={locked}
          onChange={(e) => handleStageChange(e.target.value)}
          title={row.stage.criteria}
          className="w-40 py-1.5 text-xs font-semibold"
          style={{ color: row.stage.color }}
        >
          {stages.map((s) => (
            <option key={s.id} value={s.id} title={s.criteria}>
              {s.label}
            </option>
          ))}
        </Select>
      </Td>

      <Td>
        <Input
          type="number"
          min="0"
          defaultValue={row.estimatedValue ?? ""}
          disabled={locked}
          placeholder="USD"
          onBlur={(e) => {
            if (!e.target.value) return;
            save("estimatedValue", String(Math.max(0, Number(e.target.value))));
          }}
          className="w-24 py-1.5 text-sm"
        />
      </Td>

      <Td className="max-w-[11rem]">
        <NextActionCell row={row} locked={locked} onSave={save} />
      </Td>

      <Td className="max-w-[14rem]">
        <p className="line-clamp-3 w-56 text-sm leading-relaxed text-ink-muted">{row.lastUpdate || "—"}</p>
      </Td>

      {/* ── Columnas del asesor IA ── */}
      <Td>
        {row.leadScore !== null ? (
          <div
            title={leadScoreLabel(row.leadScore)}
            className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold"
            style={{ color: leadScoreColor(row.leadScore) }}
          >
            <span
              className="inline-block h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: leadScoreColor(row.leadScore) }}
            />
            {row.leadScore}/100
          </div>
        ) : (
          <span className="text-xs text-ink-faint">—</span>
        )}
      </Td>

      <Td>
        <Select
          value={row.priority ?? ""}
          disabled={locked}
          onChange={(e) => save("priority", e.target.value)}
          className="w-24 py-1.5 text-sm font-semibold"
          style={{ color: row.priority ? PRIORITY_COLOR[row.priority] : undefined }}
        >
          <option value="">—</option>
          <option value="ALTA">ALTA</option>
          <option value="MEDIA">MEDIA</option>
          <option value="BAJA">BAJA</option>
        </Select>
      </Td>

      <Td>
        <Input
          type="date"
          defaultValue={dateInputValue(row.nextContactAt)}
          disabled={locked}
          onBlur={(e) => save("nextContactAt", e.target.value)}
          className="w-32 py-1.5 text-sm"
        />
      </Td>

      <Td>
        <div className="flex items-center gap-1">
          <Input
            type="number"
            min="0"
            max="100"
            defaultValue={row.probability ?? ""}
            disabled={locked}
            onBlur={(e) => {
              if (!e.target.value) return;
              const clamped = Math.min(100, Math.max(0, Number(e.target.value)));
              e.target.value = String(clamped);
              save("probability", String(clamped));
            }}
            className="w-16 py-1.5 text-sm"
          />
          <span className="text-xs text-ink-faint">%</span>
        </div>
      </Td>

      <Td className="max-w-[14rem] bg-accent/[0.04]" title={row.aiRecommendation || undefined}>
        <p className="line-clamp-2 w-56 text-[13px] leading-snug text-ink">{row.aiRecommendation || "—"}</p>
      </Td>

      <Td className="max-w-[14rem] bg-accent/[0.04]">
        {row.aiSuggestedMessage ? (
          <CopyableMessage text={row.aiSuggestedMessage} />
        ) : (
          <span className="text-xs text-ink-faint">—</span>
        )}
      </Td>

      <Td>
        <AnalyzeButton
          opportunityId={row.id}
          disabled={!aiEnabled || !editable}
          title={!editable ? "Solo quien tiene asignado este cliente puede analizarlo" : undefined}
        />
      </Td>

      <Td>
        <button
          type="button"
          onClick={onOpen}
          className="cursor-pointer whitespace-nowrap text-xs text-ink-muted hover:text-accent"
        >
          Ver
        </button>
      </Td>
    </tr>
    {error && (
      <tr>
        <td colSpan={17} className="border-b border-border px-3 pb-2 text-xs text-danger">
          {error}
        </td>
      </tr>
    )}
    </>
  );
}

function AnalyzeButton({
  opportunityId,
  disabled,
  title,
}: {
  opportunityId: string;
  disabled: boolean;
  title?: string;
}) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="whitespace-nowrap">
      <button
        type="button"
        disabled={disabled || isPending}
        title={title ?? (disabled ? "Falta configurar la clave de OpenAI" : "Pedir análisis al asesor IA")}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await analyzeOpportunityAction(opportunityId);
            if (result.error) setError(result.error);
          })
        }
        className="flex h-9 cursor-pointer items-center gap-1 rounded-lg border border-accent/40 px-3 text-xs font-medium text-accent transition-colors duration-[180ms] hover:bg-accent/10 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {isPending ? (
          <>
            <Loader2 size={12} className="animate-spin" /> Analizando…
          </>
        ) : (
          <Sparkles size={13} />
        )}
      </button>
      {error && <p className="mt-1 max-w-[11rem] text-xs text-danger">{error}</p>}
    </div>
  );
}

function CopyableMessage({ text, full }: { text: string; full?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Detalle: mensaje completo y botón "Copiar" (referencia de la guía §6.3).
  if (full) {
    return (
      <div>
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-muted">{text}</p>
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={copy}
            className="flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-border-strong bg-surface px-3.5 text-[13px] font-medium text-ink hover:bg-surface-2"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copiado" : "Copiar"}
          </button>
        </div>
      </div>
    );
  }

  // Tabla: compacto (2 líneas); el texto completo está en el detalle.
  return (
    <div className="flex items-start gap-1.5" title={text}>
      <p className="line-clamp-2 w-48 text-[13px] leading-snug text-ink">{text}</p>
      <button type="button" onClick={copy} title="Copiar mensaje" className="shrink-0 cursor-pointer text-ink-faint hover:text-accent">
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  );
}

function Stat({
  label,
  value,
  onClick,
  active,
}: {
  label: string;
  value: string;
  onClick?: () => void;
  active?: boolean;
}) {
  const content = (
    <>
      <CardDescription className="mb-1.5 text-xs font-medium">{label}</CardDescription>
      <p className="text-[28px] font-bold leading-none text-ink">{value}</p>
    </>
  );

  if (!onClick) {
    return <Card className="p-4">{content}</Card>;
  }

  return (
    <button type="button" onClick={onClick} className="w-full cursor-pointer text-left">
      <Card className={`p-4 transition-colors duration-[180ms] ${active ? "border-accent bg-accent/5" : "hover:border-border-strong"}`}>
        {content}
      </Card>
    </button>
  );
}

function CreateForm({
  contacts,
  services,
  onDone,
}: {
  contacts: { id: string; label: string }[];
  services: string[];
  onDone: () => void;
}) {
  const [state, formAction, isPending] = useActionState(createOpportunityAction, { error: null });
  const saved = Boolean(state.message) && !isPending;
  const [isNewContact, setIsNewContact] = useState(contacts.length === 0);

  useEffect(() => {
    if (saved) onDone();
  }, [saved, onDone]);

  return (
    <form action={formAction} className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="font-display text-sm font-semibold text-ink">Nueva oportunidad</p>
        <button type="button" onClick={onDone} className="cursor-pointer text-ink-faint hover:text-ink">
          <X size={16} />
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <div className="flex items-center justify-between">
            <Label htmlFor={isNewContact ? "newContactPhone" : "contactId"}>Contacto</Label>
            {contacts.length > 0 && (
              <button
                type="button"
                onClick={() => setIsNewContact((v) => !v)}
                className="cursor-pointer text-xs text-accent hover:underline"
              >
                {isNewContact ? "Elegir uno existente" : "Es un lead nuevo (no está en contactos)"}
              </button>
            )}
          </div>
          {isNewContact ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <Input id="newContactPhone" name="newContactPhone" placeholder="Teléfono (ej. 59178795415)" required />
              <Input id="newContactName" name="newContactName" placeholder="Nombre (opcional)" />
            </div>
          ) : (
            <Select id="contactId" name="contactId" required>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="serviceInterest">Servicio</Label>
          <Select id="serviceInterest" name="serviceInterest">
            {services.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="title">Necesidad / contexto</Label>
        <Input id="title" name="title" placeholder="Ej. Agente IA de ventas para su tienda" required />
      </div>

      {/* Opcional, pero evita el paso extra de tener que abrir la ficha de
          nuevo apenas se crea para cargar lo que el pipeline pide como
          obligatorio — ver el aviso "Sin próxima acción" en la tabla. */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="nextAction">Próxima acción (opcional)</Label>
          <Input id="nextAction" name="nextAction" placeholder="Ej. Llamar para calificar" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="nextActionAt">Fecha</Label>
          <Input id="nextActionAt" name="nextActionAt" type="date" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="estimatedValue">Valor estimado (USD, opcional)</Label>
          <Input id="estimatedValue" name="estimatedValue" type="number" min="0" placeholder="USD" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="expectedCloseDate">Fecha esperada de cierre (opcional)</Label>
          <Input id="expectedCloseDate" name="expectedCloseDate" type="date" />
        </div>
      </div>

      {state.error && <p className="text-sm text-danger">{state.error}</p>}

      <div className="flex gap-2">
        <Button type="submit" disabled={isPending}>
          {isPending ? "Agregando…" : "Agregar"}
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

const noSubscribe = () => () => {};

function DetailPanel({
  row,
  currentUserId,
  isAdmin,
  members,
  editable,
  canCreateGoogleMeet,
  initialMeetingId,
  onClose,
}: {
  row: Row;
  initialMeetingId?: string;
  currentUserId: string;
  isAdmin: boolean;
  members: Member[];
  editable: boolean;
  canCreateGoogleMeet: boolean;
  onClose: () => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingContact, setEditingContact] = useState(false);
  // En el servidor no hay <body> donde montar el panel (se abre ya renderizado con ?open=): solo en el navegador.
  const inBrowser = useSyncExternalStore(noSubscribe, () => true, () => false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState<"action" | "date" | null>(null);
  const locked = !editable || isPending;
  const alert = deriveAlerts(row, new Date().toISOString().slice(0, 10));

  function save(field: string, value: string) {
    startTransition(async () => {
      setError(null);
      const result = await updateOpportunityFieldAction(row.id, field, value);
      if (result.error) setError(result.error);
    });
  }

  // Se monta en el <body>: si queda dentro del árbol de la página, cualquier
  // ancestro con transform (por ejemplo la animación de entrada) lo atrapa y
  // el panel se recorta al alto del contenido en vez de cubrir la pantalla.
  if (!inBrowser) return null;

  return createPortal(
    <div data-portal className="fixed inset-0 z-[100] flex justify-end">
      <button
        type="button"
        aria-label="Cerrar"
        onClick={onClose}
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
      />
      <aside className="relative flex w-full max-w-lg flex-col overflow-y-auto border-l border-border bg-surface p-5">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold text-ink">
              {row.client || row.phone}
            </h2>
            <p className=" text-[13px] text-ink-faint">
              {row.phone}
              {row.contact.company && ` · ${row.contact.company}`}
              {row.city && ` · ${row.city}`}
            </p>
            <Link
              href={`/dashboard/inbox?phone=${encodeURIComponent(row.phone)}`}
              className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-ink-muted hover:border-accent-dim hover:text-accent"
            >
              <MessageCircle size={11} /> Ir al chat
            </Link>
            {editable && (
              <button
                type="button"
                onClick={() => setEditingContact((v) => !v)}
                aria-expanded={editingContact}
                className="ml-1.5 mt-1.5 inline-flex cursor-pointer items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-ink-muted hover:border-accent-dim hover:text-accent"
              >
                <Pencil size={11} /> Ficha del cliente
              </button>
            )}
          </div>
          <button type="button" onClick={onClose} className="cursor-pointer text-ink-faint hover:text-ink">
            <X size={18} />
          </button>
        </div>

        {editingContact && <ContactCardForm key={row.contact.id} contact={row.contact} onClose={() => setEditingContact(false)} />}

        <div className="space-y-4">
          {row.origin && <LandingOriginCard origin={row.origin} />}

          {!editable && (
            <p className="rounded-md border border-border bg-surface-2/60 px-3 py-2 text-xs text-ink-faint">
              Este cliente está asignado a otro vendedor — puedes verlo, pero no editarlo.
            </p>
          )}

          {error && (
            <p className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              {error}
            </p>
          )}

          <Field label="Necesidad / contexto">
            {editable ? (
              <EditableText
                value={row.need}
                disabled={locked}
                onSave={(v) => save("needSummary", v)}
                placeholder="Qué necesita y en qué contexto"
              />
            ) : (
              <p className="text-sm leading-relaxed text-ink">{row.need || "—"}</p>
            )}
          </Field>

          <Field label="Decisor">
            {editable ? (
              <>
                <EditableText
                  value={row.authorityLevel}
                  disabled={locked}
                  onSave={(v) => save("authorityLevel", v)}
                  placeholder="Quién toma la decisión y qué se confirmó"
                />
                <p className="text-xs text-ink-faint">Verifica si el contacto decide o participa en la decisión. Los registros anteriores pueden contener solo su cargo.</p>
              </>
            ) : (
              <p className="text-sm text-ink">{row.authorityLevel || "—"}</p>
            )}
          </Field>

          <Field label="Última actualización">
            {editable ? (
              <EditableText
                value={row.lastUpdate}
                disabled={locked}
                onSave={(v) => save("lastUpdate", v)}
                placeholder="Qué pasó en el último contacto"
              />
            ) : (
              <p className="text-sm leading-relaxed text-ink-muted">{row.lastUpdate || "—"}</p>
            )}
          </Field>

          <Field label="Próxima acción">
            {editable ? (
              <div className="space-y-1">
                <div className="flex gap-2">
                  <Input
                    defaultValue={row.nextAction}
                    disabled={locked}
                    placeholder="Ej. Llamar para calificar"
                    onBlur={(e) => {
                      save("nextAction", e.target.value);
                      setJustSaved("action");
                      setTimeout(() => setJustSaved((s) => (s === "action" ? null : s)), 1500);
                    }}
                    className="flex-1 py-1.5 text-sm"
                  />
                  <Input
                    type="date"
                    defaultValue={dateInputValue(row.nextActionAt)}
                    disabled={locked}
                    onBlur={(e) => {
                      save("nextActionAt", e.target.value);
                      setJustSaved("date");
                      setTimeout(() => setJustSaved((s) => (s === "date" ? null : s)), 1500);
                    }}
                    className="w-36 py-1.5 text-sm"
                  />
                </div>
                {justSaved && <p className="text-xs text-accent">Guardado ✓</p>}
              </div>
            ) : (
              <p className="text-sm leading-relaxed text-ink-muted">
                {row.nextAction || "—"}
                {row.nextActionAt && ` · ${dateShort(row.nextActionAt)}`}
              </p>
            )}
            {!hasCompleteNextAction(row) && (
              <p className="flex items-center gap-1 text-xs text-warning">
                <AlertTriangle size={11} />{" "}
                {row.nextAction && row.nextActionAt ? "Sin responsable asignado" : "Sin próxima acción"}
              </p>
            )}
          </Field>

          {alert.highlights.length > 0 && (
            <Field label="Oportunidad">
              <ul className="space-y-1">
                {alert.highlights.map((h) => (
                  <li key={h} className="flex items-start gap-1.5 text-xs leading-relaxed text-accent">
                    <Bell size={11} className="mt-0.5 shrink-0" /> {h}
                  </li>
                ))}
              </ul>
            </Field>
          )}

          {alert.reasons.length > 0 && (
            <Field label="Alertas del sistema">
              <ul className="space-y-1">
                {alert.reasons.map((reason) => (
                  <li
                    key={reason}
                    className={`flex items-start gap-1.5 text-xs leading-relaxed ${
                      alert.severity === "alta" ? "text-danger" : "text-warning"
                    }`}
                  >
                    <Bell size={11} className="mt-0.5 shrink-0" /> {reason}
                  </li>
                ))}
              </ul>
            </Field>
          )}

          <Field label="Valor estimado / fecha esperada de cierre">
            {editable ? (
              <div className="flex gap-2">
                <Input
                  type="number"
                  min="0"
                  defaultValue={row.estimatedValue ?? ""}
                  disabled={locked}
                  placeholder="USD"
                  onBlur={(e) => {
                    if (!e.target.value) return;
                    save("estimatedValue", String(Math.max(0, Number(e.target.value))));
                  }}
                  className="flex-1 py-1.5 text-sm"
                />
                <Input
                  type="date"
                  defaultValue={dateInputValue(row.expectedCloseDate)}
                  disabled={locked}
                  onBlur={(e) => save("expectedCloseDate", e.target.value)}
                  className="w-36 py-1.5 text-sm"
                />
              </div>
            ) : (
              <p className="text-sm leading-relaxed text-ink-muted">
                {row.estimatedValue !== null ? money.format(row.estimatedValue) : "—"}
                {row.expectedCloseDate && ` · ${dateShort(row.expectedCloseDate)}`}
              </p>
            )}
          </Field>

          {row.saleConfirmationEnabled && row.stage.role === "WON" && editable && (
            <SaleConfirmation opportunityId={row.id} confirmedAt={row.saleConfirmedAt ?? null}
              channel={row.saleChannel ?? null} amount={row.saleValue ?? null} currency={row.saleCurrency ?? null} disabled={locked} />
          )}

          {row.stage.role === "LOST" && editable && (
            <Field label="Motivo de la pérdida">
              <div className="space-y-1.5">
                <Select
                  value={row.lostReasonCategory ?? ""}
                  disabled={locked}
                  onChange={(e) => save("lostReasonCategory", e.target.value)}
                  className="w-full py-1.5 text-sm"
                >
                  <option value="">Elegir motivo…</option>
                  {ALL_LOSS_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {LOSS_REASON_LABEL[r]}
                    </option>
                  ))}
                </Select>
                <EditableText
                  value={row.lostReason}
                  disabled={locked}
                  onSave={(v) => save("lostReason", v)}
                  placeholder="Detalle (opcional): precio, tiempos, se fue con otro proveedor…"
                />
              </div>
            </Field>
          )}

          <MeetingsSection
            opportunityId={row.id}
            meetings={row.meetings}
            editable={editable}
            disabled={locked}
            canCreateGoogleMeet={canCreateGoogleMeet}
            initialMeetingId={initialMeetingId}
          />

          <div className="rounded-lg border border-accent-dim/40 bg-accent/5 p-3">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-accent">
              <Sparkles size={11} /> Asesor IA
            </p>

            {row.leadScore !== null && (
              <div className="mb-3 rounded-md border border-border bg-surface p-3">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <p
                      className="text-[30px] font-bold leading-none"
                      style={{ color: leadScoreColor(row.leadScore) }}
                    >
                      {row.leadScore}
                      <span className="text-sm font-normal text-ink-faint">/100</span>
                    </p>
                    <p className="text-xs text-ink-muted">Calidad del lead — {leadScoreLabel(row.leadScore)}</p>
                  </div>
                  {row.leadScoreCoverage !== null && (
                    <p className="text-xs text-ink-faint">
                      Cobertura de información: <span className="text-ink">{row.leadScoreCoverage}%</span>
                    </p>
                  )}
                </div>

                {row.leadScoreBreakdown && (
                  <div className="mb-2 grid grid-cols-2 gap-x-3 gap-y-1">
                    {Object.entries(row.leadScoreBreakdown).map(([key, value]) => {
                      const meta = LEAD_SCORE_BREAKDOWN_LABEL[key];
                      if (!meta) return null;
                      const [label, max] = meta;
                      return (
                        <p key={key} className="flex justify-between text-xs text-ink-muted">
                          <span>{label}</span>
                          <span className=" text-ink">
                            {value}/{max}
                          </span>
                        </p>
                      );
                    })}
                  </div>
                )}

                {row.aiPainPoint && (
                  <p className="mb-1.5 text-sm leading-relaxed text-ink">
                    <span className="font-medium">Dolor principal:</span> {row.aiPainPoint}
                  </p>
                )}
                {row.aiMissingInfo && (
                  <p className="mb-1.5 whitespace-pre-wrap text-xs leading-relaxed text-ink-muted">
                    <span className="font-medium text-ink">Falta saber:</span>
                    {"\n"}
                    {row.aiMissingInfo}
                  </p>
                )}
                {row.aiNextQuestion && (
                  <p className="mb-1.5 text-xs leading-relaxed text-ink-muted">
                    <span className="font-medium text-ink">Siguiente pregunta:</span> {row.aiNextQuestion}
                  </p>
                )}
                {row.aiAlerts && row.aiAlerts !== "Sin alertas relevantes." && (
                  <p className="text-xs leading-relaxed text-warning">⚠ {row.aiAlerts}</p>
                )}
              </div>
            )}

            <div className="rounded-lg border border-border bg-surface">
              <div className="p-4">
                <p className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-ink">
                  <Sparkles size={16} className="text-[#8b5cf6]" /> Siguiente mejor acción
                </p>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-muted">
                  {row.aiRecommendation || "Todavía sin análisis."}
                </p>
              </div>
              <div className="border-t border-border p-4">
                <p className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-ink">
                  <MessageSquareText size={16} className="text-ink-muted" /> Mensaje sugerido
                </p>
                {row.aiSuggestedMessage ? (
                  <CopyableMessage text={row.aiSuggestedMessage} full />
                ) : (
                  <p className="text-sm text-ink-faint">Todavía sin análisis.</p>
                )}
              </div>
            </div>

            {row.aiMemory && (
              <div className="mt-3">
                <Field label="Lo que sabemos de este cliente">
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-muted">
                    {row.aiMemory}
                  </p>
                </Field>
              </div>
            )}
          </div>

          <AssignmentControl
            row={row}
            currentUserId={currentUserId}
            isAdmin={isAdmin}
            members={members}
            disabled={isPending}
            onAssign={(value) => save("assignedToId", value)}
          />

          {editable && (
            <div className="flex flex-wrap items-center gap-4 border-t border-border pt-4">
              <button
                type="button"
                disabled={isPending}
                onClick={() =>
                  startTransition(async () => {
                    if (row.archived) {
                      await unarchiveOpportunityAction(row.id);
                    } else {
                      await archiveOpportunityAction(row.id);
                      onClose();
                    }
                  })
                }
                className="flex cursor-pointer items-center gap-1.5 text-xs text-ink-faint hover:text-accent"
              >
                {row.archived ? (
                  <>
                    <ArchiveRestore size={13} /> Desarchivar
                  </>
                ) : (
                  <>
                    <Archive size={13} /> Archivar
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={isPending}
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true);
                    setTimeout(() => setConfirmDelete(false), 3000);
                    return;
                  }
                  startTransition(async () => {
                    await deleteOpportunityAction(row.id);
                    onClose();
                  });
                }}
                className="flex cursor-pointer items-center gap-1.5 text-xs text-ink-faint hover:text-danger"
              >
                <Trash2 size={13} />
                {confirmDelete ? "¿Seguro? Toca de nuevo" : "Quitar del seguimiento"}
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function AssignmentControl({
  row,
  currentUserId,
  isAdmin,
  members,
  disabled,
  onAssign,
}: {
  row: Row;
  currentUserId: string;
  isAdmin: boolean;
  members: Member[];
  disabled: boolean;
  onAssign: (value: string) => void;
}) {
  if (isAdmin) {
    return (
      <Field label="Asignado a">
        <Select
          value={row.assignedTo?.id ?? ""}
          disabled={disabled}
          onChange={(e) => onAssign(e.target.value)}
          className="w-full py-1.5 text-sm"
        >
          <option value="">Sin asignar</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
      </Field>
    );
  }

  if (!row.assignedTo) {
    return (
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => onAssign(currentUserId)}>
        Tomar este cliente
      </Button>
    );
  }

  if (row.assignedTo.id === currentUserId) {
    return (
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-xs text-ink-muted">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: vendorColor(row.assignedTo.id, row.assignedTo.color) }} />
          Tú
        </p>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onAssign("")}
          className="cursor-pointer text-xs text-ink-faint hover:text-ink"
        >
          Soltarlo (vuelve a quedar libre)
        </button>
      </div>
    );
  }

  return (
    <p className="flex items-center gap-1.5 text-xs text-ink-muted">
      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: vendorColor(row.assignedTo.id, row.assignedTo.color) }} />
      {row.assignedTo.name}
    </p>
  );
}

function MeetingsSection({
  opportunityId,
  meetings,
  editable,
  disabled,
  canCreateGoogleMeet,
  initialMeetingId,
}: {
  initialMeetingId?: string;
  opportunityId: string;
  meetings: Row["meetings"];
  editable: boolean;
  disabled: boolean;
  canCreateGoogleMeet: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [uploadingTranscript, setUploadingTranscript] = useState(false);
  const [withGoogleMeet, setWithGoogleMeet] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [state, formAction] = useActionState(createMeetingAction, { error: null });
  const [handledMessage, setHandledMessage] = useState<string | undefined>(undefined);
  if (state.message && state.message !== handledMessage) {
    setHandledMessage(state.message);
    setAdding(false);
  }
  // Borrar una reunión se lleva sus adjuntos con ella — igual de
  // irreversible que borrar la oportunidad, mismo patrón de confirmación.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  function handleDeleteMeeting(id: string) {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      setTimeout(() => setConfirmDeleteId((c) => (c === id ? null : c)), 3000);
      return;
    }
    setConfirmDeleteId(null);
    startTransition(async () => {
      await deleteMeetingAction(id);
    });
  }

  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [stopError, setStopError] = useState<{ id: string; message: string } | null>(null);
  function handleStopBot(id: string) {
    setStoppingId(id);
    setStopError(null);
    startTransition(async () => {
      const result = await stopMeetingBotAction(id);
      setStoppingId(null);
      if (result.error) setStopError({ id, message: result.error });
    });
  }

  // "Generar resumen (PDF)" tiene su propio estado (pendiente + error por
  // reunión) — mismo patrón que "Detener bot".
  const [actionPendingId, setActionPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null);
  function handleGenerateSummary(id: string) {
    setActionPendingId(id);
    setActionError(null);
    startTransition(async () => {
      const result = await generateMeetingSummaryPdfAction(id);
      setActionPendingId(null);
      if (result.error) setActionError({ id, message: result.error });
    });
  }

  const [viewingPdf, setViewingPdf] = useState<{ url: string; title: string } | null>(null);

  const [editingMeetingId, setEditingMeetingId] = useState<string | null>(null);
  const [editMeetingPending, setEditMeetingPending] = useState(false);
  const [editMeetingError, setEditMeetingError] = useState<{ id: string; message: string } | null>(null);
  function handleEditMeetingSubmit(id: string, e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    setEditMeetingPending(true);
    setEditMeetingError(null);
    startTransition(async () => {
      const result = await updateMeetingAction(id, formData);
      setEditMeetingPending(false);
      if (result.error) setEditMeetingError({ id, message: result.error });
      else setEditingMeetingId(null);
    });
  }

  const [cancelingMeetingId, setCancelingMeetingId] = useState<string | null>(null);
  function handleCancelMeeting(id: string) {
    if (cancelingMeetingId !== id) {
      setCancelingMeetingId(id);
      setTimeout(() => setCancelingMeetingId((c) => (c === id ? null : c)), 3000);
      return;
    }
    setCancelingMeetingId(null);
    startTransition(async () => {
      const result = await cancelMeetingAction(id);
      if (result.error) window.alert(result.error);
    });
  }

  function handleRenameMeeting(id: string, title: string) {
    startTransition(async () => {
      await renameMeetingAction(id, title);
    });
  }

  const [detailMeetingId, setDetailMeetingId] = useState<string | null>(
    initialMeetingId && meetings.some((m) => m.id === initialMeetingId) ? initialMeetingId : null,
  );

  return (
    <div className="rounded-lg border border-border bg-surface-2/40 p-3">
      <div className="mb-2 flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-muted">
          <Video size={11} /> Reuniones
        </p>
        {editable && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={disabled}
              onClick={() => setUploadingTranscript((v) => !v)}
              className="cursor-pointer text-xs text-accent hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {uploadingTranscript ? "Cancelar" : "+ Subir transcripción"}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => setAdding((v) => !v)}
              className="cursor-pointer text-xs text-accent hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {adding ? "Cancelar" : "+ Registrar reunión"}
            </button>
          </div>
        )}
      </div>

      {uploadingTranscript && (
        <TranscriptUpload opportunityId={opportunityId} onDone={() => setUploadingTranscript(false)} />
      )}

      {adding && (
        <form action={formAction} className="mb-3 space-y-2 rounded-md border border-border p-2.5">
          <input type="hidden" name="opportunityId" value={opportunityId} />
          <input type="hidden" name="scheduledAt" />
          <Input
            type="text"
            name="title"
            placeholder="Título de la reunión (lo ve el cliente). Vacío = «Reunión con …»"
            className="py-1.5 text-xs"
          />
          <div className="flex gap-2">
            <Input
              type="datetime-local"
              required
              className="py-1.5 text-xs"
              onChange={scheduledAtToUtcHidden}
            />
            <Input
              type="number"
              name="durationMinutes"
              placeholder="min"
              min={1}
              className="w-20 py-1.5 text-xs"
            />
          </div>
          {canCreateGoogleMeet && (
            <label className="flex items-center gap-1.5 text-xs text-ink-muted">
              <input
                type="checkbox"
                name="withGoogleMeet"
                className="h-3.5 w-3.5"
                checked={withGoogleMeet}
                onChange={(e) => setWithGoogleMeet(e.target.checked)}
              />
              Crear con Google Meet (en tu calendario, genera el link automáticamente)
            </label>
          )}
          <label className="flex items-center gap-1.5 text-xs text-ink-muted">
            <input type="checkbox" name="botEnabled" className="h-3.5 w-3.5" />
            Que el asistente se una a esta reunión (graba y transcribe; opcional)
          </label>
          {canCreateGoogleMeet && withGoogleMeet && (
            <Input
              type="text"
              name="guestEmails"
              placeholder="Invitados (correos separados por coma) — Calendar les manda la invitación"
              className="py-1.5 text-xs"
            />
          )}
          <Input
            type="text"
            name="meetingUrl"
            placeholder="Pegá el link de la reunión (Meet, Zoom, etc.)"
            className="py-1.5 text-xs"
          />
          <textarea
            name="context"
            rows={3}
            maxLength={5000}
            placeholder="Contexto de la reunión (interno, no lo ve el cliente): para qué es, qué quieres ver o aclarar…"
            className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-xs leading-relaxed text-ink outline-none focus:border-accent-dim"
          />
          <textarea
            name="notes"
            rows={5}
            placeholder="Pega acá la transcripción o el resumen de la reunión…"
            className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-xs leading-relaxed text-ink outline-none focus:border-accent-dim"
          />
          {state.error && <p className="text-xs text-danger">{state.error}</p>}
          <Button type="submit" size="sm" className="text-xs">
            Guardar reunión
          </Button>
        </form>
      )}

      {meetings.length === 0 ? (
        <p className="text-xs text-ink-faint">Todavía no hay reuniones registradas.</p>
      ) : (
        <ul className="space-y-2">
          {meetings.map((m) => {
            const botConfig = m.botStatus ? BOT_STATUS_CONFIG[m.botStatus] : null;
            const BotIcon = botConfig?.icon;
            const live = m.botStatus === "JOINING" || m.botStatus === "WAITING_ADMISSION" || m.botStatus === "RECORDING";
            return (
              <li
                key={m.id}
                onClick={() => setDetailMeetingId(m.id)}
                style={{ borderLeftColor: panelAccent(m.botStatus), borderLeftWidth: 3 }}
                className="flex cursor-pointer items-start justify-between gap-2 rounded-md border border-border p-2.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <EditableTitle
                    value={m.title ?? ""}
                    onSave={(v) => handleRenameMeeting(m.id, v)}
                    disabled={disabled || !editable}
                    placeholder="Reunión sin nombre"
                    className="text-sm font-medium text-ink"
                  />
                  {m.recordedByName && (
                    <p className="text-xs text-ink-faint">grabada por {m.recordedByName}</p>
                  )}
                  <p className="flex items-center gap-1.5 text-xs text-ink-muted">
                    <MeetingWhen iso={m.scheduledAt} />{" "}
                    · {m.status}
                  </p>
                  {m.context && <p className="line-clamp-1 text-xs italic text-ink-faint">{m.context}</p>}
                </div>

                <div className="flex shrink-0 flex-col items-end gap-1" onClick={(e) => e.stopPropagation()}>
                  {botConfig && BotIcon && (
                    <span
                      data-active={live}
                      className={`corner-brackets flex items-center gap-1 rounded-full px-1.5 py-0.5 text-xs ${botConfig.className}`}
                    >
                      {live && <span className="animate-pulse-dot h-1.5 w-1.5 rounded-full bg-current" />}
                      <BotIcon size={9} className={m.botStatus === "JOINING" || m.botStatus === "TRANSCRIBING" ? "animate-spin" : ""} />
                      {botConfig.label}
                    </span>
                  )}
                  {botConfig?.canStop && (
                    <button
                      type="button"
                      disabled={isPending || stoppingId === m.id}
                      onClick={() => handleStopBot(m.id)}
                      title="Sacar al bot de la reunión ahora"
                      className={`${PILL_BUTTON} border-danger/30 px-2 py-0.5 text-xs text-danger hover:border-danger hover:bg-danger/10`}
                    >
                      <PhoneOff size={9} /> {stoppingId === m.id ? "Deteniendo…" : "Detener bot"}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {detailMeetingId && (() => {
        const m = meetings.find((x) => x.id === detailMeetingId);
        if (!m) return null;
        const botConfig = m.botStatus ? BOT_STATUS_CONFIG[m.botStatus] : null;
        const BotIcon = botConfig?.icon;
        const pdfAttachment = m.attachments.find((a) => a.mimeType === "application/pdf");
        return (
          <SidePanel
            stacked
            onClose={() => setDetailMeetingId(null)}
            accent={panelAccent(m.botStatus)}
            header={
              <>
                <EditableTitle
                  value={m.title ?? ""}
                  onSave={(v) => handleRenameMeeting(m.id, v)}
                  disabled={disabled || !editable}
                  placeholder="Reunión sin nombre"
                  className="text-2xl font-bold text-ink"
                />
                <p className="mt-1.5 text-[13px] text-ink-faint">
                  <MeetingWhen iso={m.scheduledAt} year />{" "}
                  · {m.durationMinutes} min
                  {m.recordedByName && ` · grabada por ${m.recordedByName}`}
                </p>
              </>
            }
          >
            <PanelSection label="Estado">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-surface-2 px-2.5 py-1 text-xs text-ink-muted">
                  {m.status}
                </span>
                {botConfig && BotIcon && (
                  <span
                    data-active={m.botStatus === "JOINING" || m.botStatus === "WAITING_ADMISSION" || m.botStatus === "RECORDING" || m.botStatus === "TRANSCRIBING"}
                    className={`corner-brackets flex items-center gap-1 rounded-full px-2.5 py-1 text-xs ${botConfig.className}`}
                  >
                    <BotIcon size={10} className={m.botStatus === "JOINING" || m.botStatus === "TRANSCRIBING" ? "animate-spin" : ""} />
                    {botConfig.label}
                  </span>
                )}
              </div>
            {m.botStatus === "WAITING_ADMISSION" && (
              <p className="mt-2 rounded-lg bg-warning-dim px-3 py-2 text-xs text-ink">
                El asistente está en la sala de espera de Meet. Quien organiza la reunión tiene que aceptarlo desde la ventana de Meet.
              </p>
            )}
            {m.botStatus === "FAILED" && m.botFailureReason && (
              <p className="mt-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{m.botFailureReason}</p>
            )}
            </PanelSection>

            <PanelSection label="Resumen de IA" delay={30}>
              <MeetingAiSummary
                meetingId={m.id}
                data={m.aiSummaryData}
                text={m.aiSummary}
                summarizedAt={m.aiSummaryAt}
                hasTranscript={m.hasTranscript}
                canApply
              />
            </PanelSection>

            <PanelSection label="Acciones" delay={40}>
              <div className="flex flex-wrap gap-2">
                {botConfig?.canStop && (
                  <button
                    type="button"
                    disabled={isPending || stoppingId === m.id}
                    onClick={() => handleStopBot(m.id)}
                    title="Sacar al bot de la reunión ahora"
                    className={`${PILL_BUTTON} border-danger/30 text-danger hover:border-danger hover:bg-danger/10`}
                  >
                    <PhoneOff size={11} /> {stoppingId === m.id ? "Deteniendo…" : "Detener bot"}
                  </button>
                )}
                {m.hasTranscript && !pdfAttachment && (
                  <button
                    type="button"
                    disabled={isPending || actionPendingId === m.id}
                    onClick={() => handleGenerateSummary(m.id)}
                    title="Generar un resumen ejecutivo en PDF a partir de la transcripción"
                    className={`${PILL_BUTTON} border-accent-dim/40 bg-accent-dim/10 text-accent hover:bg-accent-dim/20`}
                  >
                    <FileDown size={11} /> {actionPendingId === m.id ? "Generando…" : "Generar resumen (PDF)"}
                  </button>
                )}
                {pdfAttachment && (
                  <button
                    type="button"
                    onClick={() => setViewingPdf({ url: pdfAttachment.url, title: `Resumen — ${m.status}` })}
                    title="Ver el resumen en PDF"
                    className={`${PILL_BUTTON} border-accent-dim/40 bg-accent-dim/10 text-accent hover:bg-accent-dim/20`}
                  >
                    <FileDown size={11} /> Ver PDF
                  </button>
                )}
                {m.meetingUrl && (
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(m.meetingUrl!)}
                    title="Copiar link de la reunión"
                    className={`${PILL_BUTTON} border-border text-ink-muted hover:border-accent-dim hover:text-accent`}
                  >
                    <Copy size={11} /> Link
                  </button>
                )}
              </div>
              {stopError?.id === m.id && <p className="text-xs text-danger">{stopError.message}</p>}
              {actionError?.id === m.id && <p className="text-xs text-danger">{actionError.message}</p>}
            </PanelSection>

            {editable && !hasMeetingEnded(m) && (
              <PanelSection label="Cuándo / link / bot" delay={80}>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingMeetingId(editingMeetingId === m.id ? null : m.id)}
                    title="Editar fecha, duración o si el bot se une"
                    className={`${PILL_BUTTON} ${
                      editingMeetingId === m.id
                        ? "border-accent-dim bg-accent-dim/10 text-accent"
                        : "border-border text-ink-muted hover:border-accent-dim hover:text-accent"
                    }`}
                  >
                    <Pencil size={11} /> Editar
                  </button>
                  <button
                    type="button"
                    disabled={disabled || isPending}
                    onClick={() => handleCancelMeeting(m.id)}
                    title={cancelingMeetingId === m.id ? "¿Seguro? Toca de nuevo" : "Cancelar reunión"}
                    className={`${PILL_BUTTON} ${
                      cancelingMeetingId === m.id
                        ? "border-danger bg-danger/10 text-danger"
                        : "border-border text-ink-muted hover:border-danger hover:text-danger"
                    }`}
                  >
                    <Ban size={11} /> {cancelingMeetingId === m.id ? "¿Seguro?" : "Cancelar"}
                  </button>
                </div>

                {editingMeetingId === m.id && (
                  <form
                    onSubmit={(e) => handleEditMeetingSubmit(m.id, e)}
                    className="animate-fade-up space-y-2 rounded-lg border border-border bg-surface-2/60 p-3"
                  >
                    <input type="hidden" name="scheduledAt" defaultValue={m.scheduledAt} />
                    <input type="hidden" name="title" value={m.title ?? ""} />
                    <div className="flex flex-wrap gap-2">
                      <Input
                        type="datetime-local"
                        required
                        defaultValue={utcIsoToLocalInputValue(m.scheduledAt)}
                        onChange={scheduledAtToUtcHidden}
                        className="py-1.5 text-xs"
                      />
                      <Input
                        type="number"
                        name="durationMinutes"
                        min={1}
                        defaultValue={m.durationMinutes}
                        className="w-20 py-1.5 text-xs"
                      />
                    </div>
                    <Input
                      type="text"
                      name="meetingUrl"
                      placeholder="Link de la reunión"
                      defaultValue={m.meetingUrl ?? ""}
                      className="py-1.5 text-xs"
                    />
                    <label className="flex items-center gap-1.5 text-xs text-ink-muted">
                      <input type="checkbox" name="botEnabled" className="h-3.5 w-3.5" defaultChecked={m.botEnabled} />
                      Que el asistente se una a esta reunión (opcional)
                    </label>
                    {editMeetingError?.id === m.id && <p className="text-xs text-danger">{editMeetingError.message}</p>}
                    <div className="flex gap-2">
                      <Button type="submit" size="sm" className="text-xs" disabled={editMeetingPending}>
                        {editMeetingPending ? "Guardando…" : "Guardar cambios"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="text-xs"
                        onClick={() => setEditingMeetingId(null)}
                      >
                        Cancelar edición
                      </Button>
                    </div>
                  </form>
                )}
              </PanelSection>
            )}

            {m.botJoinedAt && (
              <PanelSection label="Grabación" delay={120}>
                <p className=" text-xs text-ink-muted">
                  {new Date(m.botJoinedAt).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })}
                  {" → "}
                  {m.botLeftAt
                    ? new Date(m.botLeftAt).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })
                    : "ahora"}
                  {m.botLeftAt &&
                    ` (${Math.round((new Date(m.botLeftAt).getTime() - new Date(m.botJoinedAt).getTime()) / 60_000)} min)`}
                </p>
              </PanelSection>
            )}

            <PanelSection label="Contexto de la reunión" delay={140}>
              <p className="mb-1.5 text-xs text-ink-faint">Interno: lo escribes tú y no lo ve el cliente.</p>
              {editable ? (
                <EditableText
                  value={m.context}
                  disabled={disabled}
                  placeholder="Para qué es esta reunión, qué quieres ver o aclarar…"
                  onSave={(v) => startTransition(async () => { await updateMeetingContextAction(m.id, v); })}
                />
              ) : m.context ? (
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">{m.context}</p>
              ) : (
                <p className="text-xs text-ink-faint">Sin contexto.</p>
              )}
            </PanelSection>

            <PanelSection label="Notas" delay={160}>
              {editable ? (
                <EditableText
                  value={m.notes}
                  disabled={disabled}
                  placeholder="Notas de la reunión (a mano)"
                  onSave={(v) => startTransition(async () => { await updateMeetingNotesAction(m.id, v); })}
                />
              ) : (
                m.notes && (
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">{m.notes}</p>
                )
              )}
            </PanelSection>

            <PanelSection label="Adjuntos" delay={200}>
              <MeetingAttachments
                meetingId={m.id}
                attachments={m.attachments}
                editable={editable}
                disabled={disabled}
              />
            </PanelSection>

            {editable && (
              <button
                type="button"
                disabled={disabled || isPending}
                onClick={() => handleDeleteMeeting(m.id)}
                className={`flex cursor-pointer items-center gap-1.5 border-t border-border pt-3 text-xs transition-colors disabled:cursor-not-allowed ${
                  confirmDeleteId === m.id ? "text-danger" : "text-ink-faint hover:text-danger"
                }`}
                title={confirmDeleteId === m.id ? "¿Seguro? Toca de nuevo" : "Borrar reunión"}
              >
                <Trash2 size={12} /> {confirmDeleteId === m.id ? "¿Seguro? Toca de nuevo" : "Borrar reunión"}
              </button>
            )}
          </SidePanel>
        );
      })()}

      {viewingPdf && (
        <PdfViewerModal url={viewingPdf.url} title={viewingPdf.title} onClose={() => setViewingPdf(null)} />
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

function EditableText({
  value,
  onSave,
  disabled,
  placeholder,
}: {
  value: string;
  onSave: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  const dirty = draft !== value;

  return (
    <div className="space-y-1.5">
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={4}
        disabled={disabled}
        placeholder={placeholder}
        className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-sm leading-relaxed text-ink outline-none focus:border-accent-dim"
      />
      {dirty && (
        <Button
          type="button"
          variant="secondary"
          disabled={disabled}
          onClick={() => onSave(draft)}
          className="py-1.5 text-xs"
        >
          Guardar
        </Button>
      )}
    </div>
  );
}
