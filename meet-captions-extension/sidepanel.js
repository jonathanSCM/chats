// Panel del asistente (lateral y ventana separada). Aquí está TODO: iniciar sesión, elegir organización y nombre, grabar,
// ver los subtítulos en vivo, pausar, detener y enviar, vincular la reunión a un cliente y los ajustes. Se abre con el ícono
// de la extensión. Lee el estado en vivo que guarda background.js (chrome.storage.session); los ajustes van en storage.local.
const MEETING_URL_RE = /^https:\/\/meet\.google\.com\/(?:meet\/)?([a-z]{3}-[a-z]{4}-[a-z]{3})/i;
const CRM_BASE = "https://chats.proshop.lat";
const params = new URLSearchParams(location.search);
const detached = params.get("detached") === "1";
let tabId = params.get("tab") ? Number(params.get("tab")) : null;
let meetingUrl = null;
let lastState = null;
let invokedCache = false; // ¿se hizo clic en el ícono en esta pestaña? (entonces la captura automática funciona)
let audioMethod = "auto"; // «auto» (tabCapture) o «picker» (selector de pestañas de Chrome); se lee al abrir y al cambiarlo

const $ = (id) => document.getElementById(id);
const dot = $("dot");
const subtitle = $("subtitle");
const dest = $("dest");
const consentBox = $("consentBox");
const consentCheck = $("consentCheck");
const consentAccept = $("consentAccept");
const consentLine = $("consentLine");
const consentReset = $("consentReset");
const chips = $("chips");
const notices = $("notices");
const captions = $("captions");
const stopBtn = $("stopBtn");
const pauseBtn = $("pauseBtn");
const accountBox = $("accountBox");
const loginBtn = $("loginBtn");
const logoutBtn = $("logoutBtn");
const accountLine = $("accountLine");
const recordBox = $("recordBox");
const micSetup = $("micSetup");
const micSetupText = $("micSetupText");
const micSetupBtn = $("micSetupBtn");
const titleInput = $("titleInput");
const orgField = $("orgField");
const orgSelect = $("orgSelect");
const orgOnly = $("orgOnly");
const recordBtn = $("recordBtn");
const joinBtn = $("joinBtn");

// Interruptor del asistente de reuniones (superadmin en el CRM). Si el CRM dice que está apagado, se oculta el botón
// «Unir al asistente». Si el CRM no dice nada (versión anterior), el botón se queda como estaba.
let botOn = true;
let botFlagAt = 0;
async function refreshBotFlag() {
  if (Date.now() - botFlagAt < 60_000) return;
  botFlagAt = Date.now();
  const { token } = await chrome.storage.local.get(["token"]);
  if (!token) return;
  try {
    const res = await fetch(`${await apiBase()}/api/extension/me`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (res.ok) {
      const me = await res.json();
      if (typeof me.meetingBotEnabled === "boolean") botOn = me.meetingBotEnabled;
    }
  } catch {
    // Sin red: se queda con el último valor.
  }
  joinBtn.style.display = botOn ? "" : "none";
}
const recordStatus = $("recordStatus");
const reloadMeetBtn = $("reloadMeetBtn");
const orgHint = $("orgHint");
const doneBox = $("doneBox");
const doneSummary = $("doneSummary");
const crmLink = $("crmLink");
const hideToggle = $("hideToggle");
const autoOpenToggle = $("autoOpenToggle");
const recordMicToggle = $("recordMicToggle");
const recordAudioToggle = $("recordAudioToggle");
const audioSettings = $("audioSettings");
const langSelect = $("langSelect");
const audioMethodSelect = $("audioMethodSelect");
const micSelect = $("micSelect");
const micHint = $("micHint");
const gearBtn = $("gearBtn");
const backBtn = $("backBtn");
$("ver").textContent = "ProShop CRM · extensión v" + chrome.runtime.getManifest().version;
crmLink.href = `${CRM_BASE}/dashboard/reuniones`;

// ───────── Consentimiento (aviso dentro de la extensión, antes de pedir nada) ─────────
// Se muestra la primera vez y cada vez que cambie su texto (sube CONSENT_VERSION). Hasta aceptarlo no se pide el micrófono, ni la
// sesión, ni se puede grabar.
const CONSENT_VERSION = 1;
async function getConsent() {
  const { consent } = await chrome.storage.local.get(["consent"]);
  return consent && consent.version >= CONSENT_VERSION ? consent : null;
}
consentCheck.addEventListener("change", () => (consentAccept.disabled = !consentCheck.checked));
consentAccept.addEventListener("click", async () => {
  await chrome.storage.local.set({ consent: { version: CONSENT_VERSION, at: Date.now() } });
  consentCheck.checked = false;
  consentAccept.disabled = true;
});
consentReset.addEventListener("click", async () => {
  if (lastState && lastState.recording) return; // no se puede quitar el aviso en medio de una grabación
  await chrome.storage.local.remove(["consent"]);
});

// ───────── Utilidades ─────────
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clock = (ms) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return (h ? `${h}:${String(m).padStart(2, "0")}` : String(m)) + `:${String(s).padStart(2, "0")}`;
};

function chip(text, kind) {
  const el = document.createElement("span");
  el.className = "chip" + (kind ? " " + kind : "");
  el.textContent = text;
  return el;
}
function notice(text, kind, buttonLabel, onClick) {
  const el = document.createElement("div");
  el.className = "notice " + kind;
  el.textContent = text;
  if (buttonLabel) {
    const button = document.createElement("button");
    button.textContent = buttonLabel;
    button.addEventListener("click", onClick);
    el.append(document.createElement("br"), button);
  }
  return el;
}
function friendlyAudioError(message) {
  if (/invoked|activeTab|not been invoked/i.test(message)) {
    return "Chrome no dejó capturar el audio de esta pestaña. Haz clic en el ícono de la extensión (barra de Chrome) para abrir el panel desde ahí, y vuelve a pulsar «Grabar».";
  }
  return message;
}
async function apiBase() {
  const { apiBase: stored } = await chrome.storage.local.get(["apiBase"]);
  return (stored || CRM_BASE).replace(/\/$/, "");
}

// ───────── Micrófono: el permiso se pide desde aquí (página visible) ─────────
// El panel NUNCA pide el micrófono por su cuenta (el aviso de Chrome sobre un panel lateral se descarta al perder el foco y se
// repetía). Se pide una sola vez, solo cuando la persona pulsa «Activar micrófono», en una pestaña normal de la extensión.
// Quien graba (página invisible) se entera solo cuando el permiso queda concedido.
async function micPermissionState() {
  try {
    return (await navigator.permissions.query({ name: "microphone" })).state; // "granted" | "prompt" | "denied"; no pide nada
  } catch {
    return "prompt";
  }
}
async function openMicTab() {
  const url = chrome.runtime.getURL("permissions.html");
  const [existing] = await chrome.tabs.query({ url });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    if (existing.windowId != null) await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}
// Aviso suave (no bloquea nada) cuando el micrófono todavía no está activado, antes de grabar.
async function renderMicSetup() {
  const state = await micPermissionState();
  const audioOn = (await chrome.storage.local.get(["recordAudio"])).recordAudio !== false;
  micSetup.style.display = state === "granted" || !audioOn ? "none" : "flex";
  micSetupText.textContent = state === "denied" ? "El micrófono está bloqueado: tu voz no se grabará." : "Activa el micrófono una vez para que se grabe también tu voz.";
}
micSetupBtn.addEventListener("click", () => void openMicTab());
(async () => {
  try {
    const status = await navigator.permissions.query({ name: "microphone" });
    status.onchange = () => {
      void renderMicSetup();
      void loadSettings(); // con permiso se ven los nombres de los micrófonos
    };
  } catch {
    /* sin API de permisos */
  }
})();

// ───────── A qué organización va la reunión ─────────
async function renderDest(state, future) {
  const s = await chrome.storage.local.get(["orgList", "activeOrganizationId", "token"]);
  let list = s.orgList;
  let active = s.activeOrganizationId;
  if (!list && s.token) {
    try {
      const res = await fetch(`${await apiBase()}/api/extension/me`, { headers: { Authorization: `Bearer ${s.token}` } });
      if (res.ok) {
        const me = await res.json();
        list = (me.organizations || []).map((o) => ({ id: o.id, name: o.name }));
        active = me.activeOrganizationId;
        await chrome.storage.local.set({ orgList: list, activeOrganizationId: active });
      }
    } catch {
      /* sin conexión: no se muestra el nombre */
    }
  }
  const id = (state && state.organizationId) || active;
  const org = list && list.find((o) => o.id === id);
  const title = state && (state.meetingLabel || state.title) ? " · " + (state.meetingLabel || state.title) : "";
  dest.textContent = org ? `${future ? "Se enviará a" : "Se envía a"}: ${org.name}${title}` : title ? "Reunión" + title : "";
}

// ───────── Cuenta ─────────
function renderAccount(auth) {
  accountBox.style.display = auth.token ? "none" : "grid";
  accountLine.textContent = auth.token ? "Conectado" + (auth.userName ? " como " + auth.userName : "") : "Sin conectar";
  logoutBtn.style.display = auth.token ? "inline" : "none";
}

loginBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: `${CRM_BASE}/dashboard/extension-authorize` });
});
logoutBtn.addEventListener("click", async () => {
  await chrome.storage.local.remove(["token", "userName", "orgList", "activeOrganizationId"]);
  orgSelect.dataset.loaded = "";
  void render();
});

// ───────── Organización y nombre (antes de grabar) ─────────
async function loadOrgs(token) {
  if (orgSelect.dataset.loaded === token) return;
  try {
    const s = await chrome.storage.local.get(["orgId"]);
    const res = await fetch(`${await apiBase()}/api/extension/me`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return;
    const me = await res.json();
    const orgs = me.organizations || [];
    await chrome.storage.local.set({ orgList: orgs.map((o) => ({ id: o.id, name: o.name })), activeOrganizationId: me.activeOrganizationId });
    orgSelect.replaceChildren(
      ...orgs.map((o) => {
        const option = document.createElement("option");
        option.value = o.id;
        option.textContent = o.name;
        return option;
      }),
    );
    const selected = orgs.some((o) => o.id === s.orgId) ? s.orgId : me.activeOrganizationId;
    orgSelect.value = selected;
    await chrome.storage.local.set({ orgId: selected });
    orgField.style.display = orgs.length > 1 ? "grid" : "none";
    orgOnly.style.display = orgs.length === 1 ? "block" : "none";
    if (orgs.length === 1) orgOnly.textContent = `Organización: ${orgs[0].name}`;
    orgSelect.dataset.loaded = token;
  } catch {
    /* sin conexión: se usa la organización recordada / la activa del CRM */
  }
}
orgSelect.addEventListener("change", () => {
  chrome.storage.local.set({ orgId: orgSelect.value });
  setChosen(null); // las reuniones son de cada organización
  paintOrgHint();
});

async function showRecordBox(token, { fresh } = {}) {
  recordBox.style.display = "grid";
  void renderMicSetup();
  const key = meetingUrl + (fresh ? "|" + fresh : "");
  if (recordBox.dataset.key !== key) {
    // Reunión distinta (o una grabación nueva): se recupera lo escrito para ESA reunión y se vuelve a habilitar el botón.
    recordBox.dataset.key = key;
    setChosen(null);
    const draftKey = `titleDraft:${meetingUrl}`;
    titleInput.value = fresh ? "" : (await chrome.storage.local.get([draftKey]))[draftKey] || "";
    if (fresh) chrome.storage.local.remove(draftKey);
    recordBtn.disabled = false;
    recordBtn.textContent = fresh ? "Grabar otra reunión" : "Grabar esta reunión";
    recordStatus.textContent = "";
  }
  await loadOrgs(token);
  void suggestOrg(token);
}
titleInput.addEventListener("input", () => meetingUrl && chrome.storage.local.set({ [`titleDraft:${meetingUrl}`]: titleInput.value }));
const currentTitle = () => titleInput.value.replace(/\s+/g, " ").trim() || null;
const currentOrg = () => (orgField.style.display === "none" ? null : orgSelect.value);

// Grabar: subtítulos (pestaña de Meet) + audio (coordinador). Cada vez es una grabación nueva con su propio id: la del cliente
// y la del equipo en la misma sala quedan como reuniones separadas. Si el audio no arranca, los subtítulos siguen igual.
// ───────── Organización de la sala (dónde está agendada esta reunión) ─────────
// Quien pertenece a varias organizaciones puede dejar elegida una que no es la de la reunión, y la grabación cae en otra
// organización en vez de unirse a la reunión agendada. Al entrar a una sala se le pregunta al CRM dónde está agendada y se deja
// elegida esa; si la persona después cambia a otra, se le avisa.
let roomMatches = []; // [{ organizationId, organizationName, meetingId, title }]
let roomMatchesFor = null;
function paintOrgHint() {
  const org = currentOrg();
  if (!roomMatches.length || !org) {
    orgHint.style.display = "none";
    return;
  }
  const here = roomMatches.find((m) => m.organizationId === org);
  if (here) {
    orgHint.textContent = `Esta sala está agendada aquí: «${here.title}».`;
  } else {
    const other = roomMatches[0];
    orgHint.textContent = `Ojo: esta sala está agendada en «${other.organizationName}» («${other.title}»), no en la organización elegida. La grabación no se uniría a esa reunión.`;
  }
  orgHint.style.display = "block";
}
async function suggestOrg(token) {
  if (!meetingUrl || roomMatchesFor === meetingUrl) {
    paintOrgHint();
    return;
  }
  const forUrl = meetingUrl;
  try {
    const url = new URL(`${await apiBase()}/api/extension/meetings/by-link`);
    url.searchParams.set("meetingUrl", forUrl);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return;
    const data = await res.json();
    if (forUrl !== meetingUrl) return; // cambió de sala mientras se consultaba
    roomMatchesFor = forUrl;
    roomMatches = data.matches || [];
    const current = currentOrg();
    if (roomMatches.length && current && !roomMatches.some((m) => m.organizationId === current)) {
      const target = roomMatches[0].organizationId;
      if ([...orgSelect.options].some((o) => o.value === target)) {
        orgSelect.value = target;
        await chrome.storage.local.set({ orgId: target });
        setChosen(null);
      }
    }
  } catch {
    /* sin conexión: queda la organización que estaba elegida */
  }
  paintOrgHint();
}

// ───────── Reunión del CRM (elegir a cuál pertenece lo que se graba) ─────────
let chosenMeeting = null; // { id, title, client, scheduledAt }
let mvScope = "upcoming";
let mvSkip = 0;
let mvSeq = 0;
let mvTimer = null;
const mvList = $("mvList");
const mvSearch = $("mvSearch");

function paintChosen() {
  const btn = $("meetPickBtn");
  btn.classList.toggle("chosen", Boolean(chosenMeeting));
  $("meetPickLabel").textContent = chosenMeeting ? chosenMeeting.title + (chosenMeeting.client ? " · " + chosenMeeting.client : "") : "Detectar sola (recomendado)";
  $("titleField").style.display = chosenMeeting ? "none" : "grid";
  $("meetPickHint").textContent = chosenMeeting
    ? "Esta grabación se guarda dentro de esa reunión del CRM, con su propia fecha y hora."
    : "Elige una reunión agendada si lo que vas a grabar pertenece a ella.";
}
function setChosen(meeting) {
  chosenMeeting = meeting;
  paintChosen();
}
function showMeetings(on) {
  document.body.classList.toggle("meet-open", on);
  if (on) {
    void loadMeetings(true);
    mvSearch.focus();
  }
}
$("meetPickBtn").addEventListener("click", () => showMeetings(true));
$("mvBack").addEventListener("click", () => showMeetings(false));
$("mvClear").addEventListener("click", () => {
  setChosen(null);
  showMeetings(false);
});
for (const [id, scope] of [["mvUpcoming", "upcoming"], ["mvAll", "all"]]) {
  $(id).addEventListener("click", () => {
    mvScope = scope;
    $("mvUpcoming").setAttribute("aria-pressed", String(scope === "upcoming"));
    $("mvAll").setAttribute("aria-pressed", String(scope === "all"));
    void loadMeetings(true);
  });
}
mvSearch.addEventListener("input", () => {
  clearTimeout(mvTimer);
  mvTimer = setTimeout(() => void loadMeetings(true), 300);
});

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
function dayLabel(iso) {
  const d = new Date(iso);
  const diff = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400000);
  if (diff === 0) return "Hoy";
  if (diff === 1) return "Mañana";
  if (diff === -1) return "Ayer";
  const text = d.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
  return text.charAt(0).toUpperCase() + text.slice(1);
}
const STATUS_TEXT = { SCHEDULED: "Agendada", CONFIRMED: "Confirmada", DONE: "Realizada", NO_SHOW: "No se presentó" };
const meetCode = () => (meetingUrl || "").split("/").pop();

function mvMessage(text) {
  const p = document.createElement("p");
  p.className = "mv-msg";
  p.textContent = text;
  return p;
}

function mvCard(m) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "mv-card";
  const t = document.createElement("span");
  t.className = "t";
  t.textContent = new Date(m.scheduledAt).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  const body = document.createElement("span");
  const n = document.createElement("div");
  n.className = "n";
  n.textContent = m.title;
  body.append(n);
  if (m.client) {
    const c = document.createElement("div");
    c.className = "c";
    c.textContent = m.client;
    body.append(c);
  }
  const tags = document.createElement("div");
  tags.className = "mv-tags";
  const tag = (text, cls) => {
    const s = document.createElement("span");
    s.className = "mv-tag" + (cls ? " " + cls : "");
    s.textContent = text;
    tags.append(s);
  };
  if (m.meetingUrl && meetCode() && m.meetingUrl.toLowerCase().includes(meetCode())) tag("Esta sala de Meet", "here");
  if (STATUS_TEXT[m.status]) tag(STATUS_TEXT[m.status]);
  if (m.hasTranscript) tag("Ya tiene grabaciones", "warn");
  if (tags.childElementCount) body.append(tags);
  b.append(t, body);
  b.addEventListener("click", () => {
    setChosen({ id: m.id, title: m.title, client: m.client, scheduledAt: m.scheduledAt });
    showMeetings(false);
  });
  return b;
}

async function loadMeetings(reset) {
  const seq = ++mvSeq;
  if (reset) {
    mvSkip = 0;
    mvList.replaceChildren(mvMessage("Buscando reuniones…"));
  }
  try {
    const { token } = await chrome.storage.local.get(["token"]);
    if (!token) throw new Error("Inicia sesión para ver tus reuniones.");
    const url = new URL(`${await apiBase()}/api/extension/meetings/list`);
    url.searchParams.set("scope", mvScope);
    url.searchParams.set("skip", String(mvSkip));
    const q = mvSearch.value.trim();
    if (q) url.searchParams.set("q", q);
    const org = currentOrg();
    if (org) url.searchParams.set("organizationId", org);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(res.status === 401 ? "La sesión del CRM venció: vuelve a iniciar sesión." : `El CRM respondió ${res.status}.`);
    const data = await res.json();
    if (seq !== mvSeq) return; // llegó una búsqueda más nueva
    if (reset) mvList.replaceChildren();
    mvList.querySelector(".mv-more")?.remove();
    const items = data.meetings || [];
    if (reset && items.length === 0) {
      mvList.append(mvMessage(q ? "No hay reuniones con ese nombre." : mvScope === "upcoming" ? "No hay reuniones de hoy en adelante. Prueba «Todas»." : "Todavía no hay reuniones."));
    }
    let lastDay = reset ? "" : mvList.dataset.lastDay || "";
    for (const m of items) {
      const day = dayLabel(m.scheduledAt);
      if (day !== lastDay) {
        const h = document.createElement("h3");
        h.className = "mv-day";
        h.textContent = day;
        mvList.append(h);
        lastDay = day;
      }
      mvList.append(mvCard(m));
    }
    mvList.dataset.lastDay = lastDay;
    mvSkip += items.length;
    if (data.hasMore) {
      const more = document.createElement("button");
      more.className = "mv-more";
      more.textContent = "Ver más";
      more.addEventListener("click", () => {
        more.disabled = true;
        void loadMeetings(false);
      });
      mvList.append(more);
    }
  } catch (error) {
    if (seq !== mvSeq) return;
    const msg = error && error.name === "TimeoutError" ? "El CRM no respondió. Revisa tu conexión." : error && error.message ? error.message : "No se pudieron cargar las reuniones.";
    mvList.replaceChildren(mvMessage(msg));
    const retry = document.createElement("button");
    retry.textContent = "Reintentar";
    retry.addEventListener("click", () => void loadMeetings(true));
    mvList.append(retry);
  }
}

// Muestra el motivo de un fallo al empezar, con el botón para recargar Meet cuando es la solución.
function startFailed(text, offerReload) {
  recordStatus.textContent = text;
  recordBtn.disabled = false;
  reloadMeetBtn.style.display = offerReload ? "block" : "none";
}
reloadMeetBtn.addEventListener("click", async () => {
  if (tabId == null) return;
  reloadMeetBtn.disabled = true;
  recordStatus.textContent = "Recargando Meet… vuelve a entrar a la reunión y pulsa «Grabar».";
  await chrome.tabs.reload(tabId).catch(() => {});
  setTimeout(() => {
    reloadMeetBtn.disabled = false;
    reloadMeetBtn.style.display = "none";
  }, 4000);
});

recordBtn.addEventListener("click", async () => {
  if (tabId == null || !meetingUrl) return;
  recordBtn.disabled = true; // un solo clic: no se puede pulsar dos veces mientras arranca
  reloadMeetBtn.style.display = "none";
  recordStatus.textContent = "Iniciando…";
  const organizationId = currentOrg();
  const title = currentTitle();
  const recordingId = crypto.randomUUID();
  const meetingId = chosenMeeting ? chosenMeeting.id : null;
  const meetingLabel = chosenMeeting ? chosenMeeting.title : null;
  const audioOff = (await chrome.storage.local.get(["recordAudio"])).recordAudio === false;
  let answered = false;
  chrome.tabs
    .sendMessage(tabId, { type: "START_RECORDING", organizationId, title, recordingId, audioOff, meetingId, meetingLabel })
    .then((response) => {
      answered = true;
      if (response && response.ok === false) startFailed(response.error || "No se pudo empezar a grabar.", false);
    })
    .catch(() => {
      answered = true;
      // La pestaña de Meet se abrió antes de instalar o actualizar la extensión: hay que recargarla una vez.
      startFailed("No se pudo conectar con la pestaña de Meet. Recárgala (botón de abajo) y vuelve a entrar a la reunión.", true);
    });
  if (!audioOff) startAudio({ organizationId, title, recordingId, meetingId });
  setChosen(null); // la elección vale para esta grabación; la siguiente empieza de nuevo
  // Vigilante: si en 12 s no hay grabación en marcha, se dice qué hacer en vez de quedarse mudo.
  setTimeout(async () => {
    const key = "live:" + tabId;
    const state = (await chrome.storage.session.get(key))[key];
    if (state && state.recording && state.recordingId === recordingId) return;
    if (reloadMeetBtn.style.display === "block") return; // ya se explicó
    startFailed(answered ? "No arrancó la grabación. Inténtalo de nuevo; si sigue igual, recarga la pestaña de Meet." : "La pestaña de Meet no responde. Recárgala y vuelve a intentarlo.", true);
  }, 12000);
});

// ───────── Audio de la reunión: dos formas de capturar la pestaña ─────────
// Automático: Chrome da la captura de la pestaña si la extensión se abrió con su ícono (permiso activeTab). Si Chrome no la da
// (se abrió con el botón de la pantalla de Meet, o el permiso no se mantuvo), queda el plan B: el selector de pestañas de Chrome,
// que no depende de ese permiso. El permiso de «captura de pantalla» es OPCIONAL: solo se pide si se usa el selector.
function startAudio({ organizationId, title, recordingId, meetingId }) {
  // Sin el clic en el ícono Chrome no deja la captura automática: se va directo al selector de pestañas (este clic todavía vale).
  if (audioMethod === "picker" || !invokedCache) return pickAudio({ organizationId, title, recordingId, meetingId });
  return chrome.runtime
    .sendMessage({ type: "START_AUDIO_CAPTURE", tabId, meetingUrl, organizationId, title, recordingId, meetingId })
    .then((response) => {
      if (response && response.ok === false) recordStatus.textContent = "Audio: " + friendlyAudioError(String(response.error || "no se pudo activar"));
    })
    .catch(() => {});
}

// Debe llamarse directo desde un clic (el permiso opcional lo exige).
function pickAudio({ organizationId, title, recordingId, meetingId }) {
  recordStatus.textContent = "Elige la pestaña de Meet y marca «Compartir audio de la pestaña»…";
  return chrome.permissions
    .request({ permissions: ["desktopCapture"] })
    .then((granted) => {
      if (!granted) {
        recordStatus.textContent = "Sin ese permiso no se puede usar el selector: se graban solo los subtítulos.";
        return;
      }
      chrome.desktopCapture.chooseDesktopMedia(["tab", "audio"], (streamId, options) => {
        if (!streamId) {
          recordStatus.textContent = "No elegiste ninguna pestaña: se graban solo los subtítulos.";
          return;
        }
        if (options && options.canRequestAudioTrack === false) {
          recordStatus.textContent = "Marca «Compartir audio de la pestaña» en el selector de Chrome.";
          return;
        }
        chrome.runtime
          .sendMessage({ type: "START_AUDIO_CAPTURE", tabId, meetingUrl: (lastState && lastState.meetingUrl) || meetingUrl, organizationId, title, recordingId, meetingId, streamId })
          .then((response) => {
            recordStatus.textContent = response && response.ok === false ? "Audio: " + String(response.error || "no se pudo activar") : "";
          })
          .catch(() => {});
      });
    })
    .catch(() => {
      recordStatus.textContent = "No se pudo abrir el selector de pestañas.";
    });
}

joinBtn.addEventListener("click", async () => {
  if (!meetingUrl) return;
  joinBtn.disabled = true;
  recordStatus.textContent = "Avisando al asistente…";
  try {
    const { token } = await chrome.storage.local.get(["token"]);
    const res = await fetch(`${await apiBase()}/api/extension/join-bot`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ meetingUrl, organizationId: currentOrg() || undefined, title: currentTitle() || undefined }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "No se pudo avisar al asistente.");
    recordStatus.textContent = "Asistente avisado: va a pedir unirse en un momento; admítelo desde Meet.";
  } catch (error) {
    recordStatus.textContent = error && error.message ? error.message : "No se pudo conectar con el CRM.";
    joinBtn.disabled = false;
  }
});

function showDoneBox(state) {
  doneBox.style.display = "grid";
  const audio = state.audio || {};
  const parts = [];
  if (state.startedAt && state.endedAt) parts.push(`Duración ${clock(state.endedAt - state.startedAt)}`);
  parts.push(`${state.lines || 0} líneas de subtítulos`);
  if (audio.part) parts.push(`${audio.uploaded || 0} de ${audio.part} parte(s) de audio subidas`);
  doneSummary.textContent = parts.join(" · ") + (state.title ? ` · ${state.title}` : "");
}

// ───────── Pantalla ─────────
async function resolveTab() {
  if (tabId != null) {
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      return null;
    }
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

// Pegado al final: sigue los subtítulos nuevos salvo que la persona suba a leer algo anterior (y vuelve a seguirlos al bajar).
let stickBottom = true;
captions.addEventListener("scroll", () => {
  stickBottom = captions.scrollHeight - captions.scrollTop - captions.clientHeight < 40;
});
function renderCaptions(lines) {
  const prevTop = captions.scrollTop;
  captions.replaceChildren();
  if (!lines || lines.length === 0) {
    stickBottom = true;
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = "Los subtítulos aparecen aquí cuando alguien hable.";
    captions.append(p);
    return;
  }
  for (const line of lines) {
    const p = document.createElement("p");
    const i = line.indexOf(": ");
    if (i > 0 && i < 40) {
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = line.slice(0, i) + ":";
      p.append(who, document.createTextNode(line.slice(i + 2)));
    } else {
      p.textContent = line;
    }
    captions.append(p);
  }
  const follow = stickBottom;
  captions.scrollTop = follow ? captions.scrollHeight : prevTop;
  if (follow) requestAnimationFrame(() => (captions.scrollTop = captions.scrollHeight));
}

// Cronómetro de la grabación en curso (se actualiza solo cada segundo, sin redibujar todo).
let clockTimer = null;
function paintHeaderStatus() {
  const s = lastState;
  if (!s || !s.recording || !s.startedAt) return;
  subtitle.textContent = "";
  const label = document.createTextNode(s.paused ? "Grabación en pausa · " : "Grabando · ");
  const time = document.createElement("span");
  time.id = "clock";
  time.textContent = clock(Date.now() - s.startedAt);
  subtitle.append(label, time);
}

function hideAllBoxes() {
  recordBox.style.display = "none";
  doneBox.style.display = "none";
  consentBox.style.display = "none";
}

// Los cambios llegan a ráfagas (cada línea de subtítulo, cada aviso del diagnóstico): dibujar una vez por ráfaga y nunca dos a la
// vez evita que el panel se ponga lento, parpadee o muestre avisos repetidos.
let renderRunning = null;
let renderAgain = false;
function render() {
  if (renderRunning) {
    renderAgain = true;
    return renderRunning;
  }
  renderRunning = (async () => {
    try {
      await renderNow();
    } catch (error) {
      console.error("[proshop-captions] render", error);
    } finally {
      renderRunning = null;
      if (renderAgain) {
        renderAgain = false;
        setTimeout(() => void render(), 150);
      }
    }
  })();
  return renderRunning;
}

async function renderNow() {
  const tab = await resolveTab();
  const auth = await chrome.storage.local.get(["token", "userName"]);
  const consent = await getConsent();
  hideAllBoxes();
  chips.replaceChildren();
  notices.replaceChildren();
  stopBtn.disabled = true;
  pauseBtn.disabled = true;
  pauseBtn.textContent = "Pausar";
  consentLine.textContent = consent ? `Aviso de consentimiento aceptado el ${new Date(consent.at).toLocaleDateString("es")}` : "";
  consentReset.style.display = consent ? "inline" : "none";

  // Sin aceptar el aviso no se muestra nada más: ni sesión, ni micrófono, ni grabar.
  if (!consent) {
    accountBox.style.display = "none";
    consentBox.style.display = "grid";
    dot.className = "dot";
    subtitle.textContent = "Antes de empezar";
    dest.textContent = "";
    renderCaptions([]);
    return;
  }
  renderAccount(auth);

  if (!tab || !tab.url || !MEETING_URL_RE.test(tab.url)) {
    dot.className = "dot";
    subtitle.textContent = "Asistente de reuniones";
    dest.textContent = "";
    if (auth.token) notices.append(notice("Abre una reunión de Google Meet para grabarla.", "info"));
    renderCaptions([]);
    return;
  }
  tabId = tab.id;
  meetingUrl = `https://meet.google.com/${tab.url.match(MEETING_URL_RE)[1].toLowerCase()}`;
  invokedCache = Boolean((await chrome.runtime.sendMessage({ type: "IS_INVOKED", tabId }).catch(() => null))?.invoked);
  const key = "live:" + tab.id;
  const stored = await chrome.storage.session.get(key);
  const state = stored[key];
  lastState = state || null;
  const recording = Boolean(state && state.recording);
  const stopped = Boolean(state && state.stopped && !state.recording);
  await renderDest(state, !recording && !stopped);
  await refreshBotFlag();

  if (!auth.token) {
    dot.className = "dot";
    subtitle.textContent = "Reunión detectada";
    renderCaptions([]);
    return;
  }

  // Sin grabar, o ya terminada: se puede empezar una grabación (nueva) desde aquí mismo.
  if (!recording) {
    dot.className = "dot" + (stopped ? " done" : "");
    subtitle.textContent = stopped ? "Grabación terminada" : "Reunión detectada";
    if (stopped) showDoneBox(state);
    void showRecordBox(auth.token, { fresh: stopped ? state.recordingId : null });
    renderCaptions([]); // terminada y enviada: el panel queda limpio
    return;
  }

  const audio = state.audio || {};
  const paused = Boolean(state.paused);
  dot.className = "dot" + (paused ? " pause" : " rec");
  paintHeaderStatus();
  stopBtn.disabled = false;
  pauseBtn.disabled = false;
  pauseBtn.textContent = paused ? "Reanudar" : "Pausar";

  if (paused) chips.append(chip("En pausa: no se guarda nada", "warn"));
  chips.append(chip(`Subtítulos: ${state.lines || 0} líneas`, state.lines ? "ok" : ""));
  if (state.audioOff) {
    // «Grabar audio» apagado: solo subtítulos. Sin chips ni avisos de audio ni de micrófono.
    chips.append(chip("Audio: apagado (solo subtítulos)"));
    if (state.warning) notices.append(notice(state.warning, "warn"));
    hideToggle.checked = state.hideMeetCaptions !== false;
    renderCaptions(state.last);
    return;
  }
  if (audio.active) chips.append(chip(`Audio: ${paused ? "en pausa" : "grabando"} · ${audio.uploaded || 0} partes enviadas`, paused ? "warn" : "ok"));
  else if (audio.starting) chips.append(chip("Audio: iniciando…"));
  else if (audio.lastError || audio.failed) chips.append(chip("Audio: con problemas", "bad"));
  else chips.append(chip("Audio: sin grabar"));
  if (audio.active && audio.micAvailable) {
    const name = audio.micLabel ? ` (${audio.micLabel.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, "")})` : "";
    chips.append(chip(state.micMuted ? "Micrófono: silenciado, no se graba" : "Micrófono: grabando" + name, state.micMuted ? "warn" : ""));
  } else if (audio.active && audio.micState === "off") {
    chips.append(chip("Micrófono: apagado en Ajustes"));
  }

  if (state.warning) notices.append(notice(state.warning, "warn"));
  if (audio.active && (audio.micState === "denied" || audio.micState === "needs-permission")) {
    notices.append(
      notice(
        audio.micState === "denied"
          ? "El micrófono está bloqueado para la extensión: tu voz no se está grabando."
          : "Falta activar el micrófono (una sola vez): tu voz todavía no se graba. Cuando lo actives se suma sola, sin cortar la grabación.",
        "warn",
        "Activar micrófono",
        () => void openMicTab(),
      ),
    );
  } else if (audio.active && audio.micState === "none") {
    notices.append(notice("No se encontró ningún micrófono: solo se graban las voces de los demás.", "warn"));
  }
  const pickerArgs = { organizationId: state.organizationId, title: state.title, recordingId: state.recordingId, meetingId: state.meetingId || null };
  const askPicker = () => void pickAudio(pickerArgs);
  if (audio.lastError) {
    const needsPicker = /invoked|activeTab|not been invoked|Chrome no dejó/i.test(audio.lastError);
    notices.append(notice("Audio: " + friendlyAudioError(audio.lastError), "error", needsPicker ? "Elegir la pestaña de Meet (audio)" : undefined, askPicker));
  }
  if (audio.failed) notices.append(notice(`${audio.failed} parte(s) del audio no se pudieron subir (se reintenta cada minuto).`, "error"));
  if (!audio.active && !audio.starting && audio.part === undefined && !audio.lastError && Date.now() - (state.startedAt || 0) > 6000) {
    notices.append(notice("El audio no está grabando. Puedes elegir la pestaña de Meet con el selector de Chrome, o abrir el panel con el ícono de la extensión, detener y volver a grabar.", "warn", "Elegir la pestaña de Meet (audio)", askPicker));
  }

  hideToggle.checked = state.hideMeetCaptions !== false;
  renderCaptions(state.last);
}

// ───────── Botones ─────────
pauseBtn.addEventListener("click", async () => {
  if (tabId == null || !lastState) return;
  const pausing = !lastState.paused;
  pauseBtn.disabled = true;
  try {
    await chrome.tabs.sendMessage(tabId, { type: pausing ? "PAUSE_RECORDING" : "RESUME_RECORDING" });
  } catch {
    /* la pestaña ya no está */
  }
  chrome.runtime.sendMessage({ type: pausing ? "OFFSCREEN_PAUSE" : "OFFSCREEN_RESUME" }).catch(() => {});
  void render();
});

$("screenBtn").addEventListener("click", () => chrome.runtime.sendMessage({ type: "OPEN_SCREEN_RECORDER" }));

stopBtn.addEventListener("click", async () => {
  if (tabId == null) return;
  stopBtn.disabled = true;
  stopBtn.textContent = "Enviando…";
  try {
    // Si la página no contesta (enviando con mala red, pestaña colgada) el botón no se queda pegado: a los 60 s se libera.
    await Promise.race([chrome.tabs.sendMessage(tabId, { type: "STOP_AND_SEND" }), new Promise((resolve) => setTimeout(resolve, 60000))]);
  } catch {
    /* la pestaña ya no está: nada que enviar desde aquí */
  }
  stopBtn.textContent = "Detener y enviar";
  void render();
});


// ───────── Ajustes ─────────
async function loadSettings() {
  const s = await chrome.storage.local.get(["hideMeetCaptions", "autoOpenWindow", "captionLang", "micDeviceId", "recordMic", "audioMethod", "recordAudio"]);
  recordAudioToggle.checked = s.recordAudio !== false;
  paintAudioSetting();
  audioMethod = s.audioMethod === "picker" ? "picker" : "auto";
  audioMethodSelect.value = audioMethod;
  hideToggle.checked = s.hideMeetCaptions !== false;
  autoOpenToggle.checked = Boolean(s.autoOpenWindow);
  recordMicToggle.checked = s.recordMic !== false;
  langSelect.value = s.captionLang || "es";
  await loadMics(s.micDeviceId || "");
}

hideToggle.addEventListener("change", async () => {
  await chrome.storage.local.set({ hideMeetCaptions: hideToggle.checked });
  if (tabId != null) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: "SET_HIDE_CAPTIONS", hidden: hideToggle.checked });
    } catch {
      /* sin grabación activa en esa pestaña: queda guardado para la próxima */
    }
  }
});
autoOpenToggle.addEventListener("change", () => chrome.storage.local.set({ autoOpenWindow: autoOpenToggle.checked }));
// «Grabar audio» apagado = solo subtítulos: no se pide micrófono ni captura de pestaña, y se atenúan los ajustes de audio.
function paintAudioSetting() {
  audioSettings.style.opacity = recordAudioToggle.checked ? "" : "0.45";
  audioSettings.style.pointerEvents = recordAudioToggle.checked ? "" : "none";
  void renderMicSetup();
}
recordAudioToggle.addEventListener("change", async () => {
  await chrome.storage.local.set({ recordAudio: recordAudioToggle.checked });
  paintAudioSetting();
});
recordMicToggle.addEventListener("change", () => chrome.storage.local.set({ recordMic: recordMicToggle.checked }));
langSelect.addEventListener("change", () => chrome.storage.local.set({ captionLang: langSelect.value }));
audioMethodSelect.addEventListener("change", () => {
  audioMethod = audioMethodSelect.value === "picker" ? "picker" : "auto";
  chrome.storage.local.set({ audioMethod });
});

// Micrófonos: la lista sale del navegador; los nombres solo aparecen si el permiso ya se concedió.
async function loadMics(selectedId) {
  let devices = [];
  try {
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications");
  } catch {
    /* sin acceso a los dispositivos */
  }
  micSelect.replaceChildren();
  const def = document.createElement("option");
  def.value = "";
  def.textContent = "Predeterminado del sistema";
  micSelect.append(def);
  const named = devices.some((d) => d.label);
  devices.forEach((d, i) => {
    const option = document.createElement("option");
    option.value = d.deviceId;
    option.textContent = d.label || `Micrófono ${i + 1}`;
    micSelect.append(option);
  });
  micSelect.value = devices.some((d) => d.deviceId === selectedId) ? selectedId : "";
  micHint.textContent = named
    ? "Habla para ver si se mueve la barra: así sabes que ese es el micrófono correcto."
    : "Para ver los nombres de tus micrófonos, primero activa el micrófono (botón «Activar micrófono»).";
}

micSelect.addEventListener("change", async () => {
  await chrome.storage.local.set({ micDeviceId: micSelect.value });
  chrome.runtime.sendMessage({ type: "OFFSCREEN_SET_MIC_DEVICE", deviceId: micSelect.value }).catch(() => {}); // en vivo si ya graba
  if (document.body.classList.contains("settings-open")) void startMeter();
});
navigator.mediaDevices.addEventListener?.("devicechange", () => void loadSettings());

// Medidor de nivel del micrófono elegido (solo mientras los Ajustes están abiertos, y solo en este panel).
let meterStream = null;
let meterCtx = null;
let meterFrame = 0;
const meterBar = $("meterBar");
function stopMeter() {
  cancelAnimationFrame(meterFrame);
  if (meterStream) meterStream.getTracks().forEach((t) => t.stop());
  if (meterCtx && meterCtx.state !== "closed") void meterCtx.close();
  meterStream = meterCtx = null;
  meterBar.style.width = "0";
}
async function startMeter() {
  stopMeter();
  if ((await micPermissionState()) !== "granted") return; // nunca se pide el permiso desde aquí
  try {
    meterStream = await navigator.mediaDevices.getUserMedia({ audio: micSelect.value ? { deviceId: { exact: micSelect.value } } : true });
  } catch {
    return; // sin permiso o sin micrófono: la barra queda quieta
  }
  meterCtx = new AudioContext();
  const analyser = meterCtx.createAnalyser();
  analyser.fftSize = 512;
  meterCtx.createMediaStreamSource(meterStream).connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const tick = () => {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += ((v - 128) / 128) ** 2;
    meterBar.style.width = Math.min(100, Math.round(Math.sqrt(sum / data.length) * 320)) + "%";
    meterFrame = requestAnimationFrame(tick);
  };
  tick();
}
// Ajustes: otra vista del mismo panel (engranaje arriba a la derecha; «Volver» regresa).
function showSettings(on) {
  document.body.classList.toggle("settings-open", on);
  gearBtn.setAttribute("aria-pressed", String(on));
  if (on) {
    void renderDebug();
    void startMeter();
  } else {
    stopMeter();
  }
}
gearBtn.addEventListener("click", () => showSettings(!document.body.classList.contains("settings-open")));
backBtn.addEventListener("click", () => showSettings(false));
window.addEventListener("pagehide", stopMeter);

// ───────── Diagnóstico ─────────
const debugBox = $("debugBox");
let debugTimer = null;
function scheduleDebug() {
  if (debugTimer) return;
  debugTimer = setTimeout(() => {
    debugTimer = null;
    void renderDebug();
  }, 1000);
}
async function renderDebug() {
  const { debug = [] } = await chrome.storage.session.get("debug");
  const state = tabId != null ? (await chrome.storage.session.get("live:" + tabId))["live:" + tabId] : null;
  const head = `extensión v${chrome.runtime.getManifest().version} · pestaña ${tabId}\nestado: ${JSON.stringify(state ? { ...state, last: undefined } : null)}\n---\n`;
  debugBox.value = head + debug.map((d) => `${d.t} ${d.text}`).join("\n");
}
$("copyDebug").addEventListener("click", async () => {
  await navigator.clipboard.writeText(debugBox.value);
  $("copyDebug").textContent = "¡Copiado!";
  setTimeout(() => ($("copyDebug").textContent = "Copiar diagnóstico"), 1800);
});

// ───────── Arranque ─────────
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session") {
    void render();
    scheduleDebug();
  }
  // La sesión del CRM la guarda la página del CRM al conectarte: el panel se actualiza solo.
  if (area === "local" && changes.consent) void render();
  if (area === "local" && (changes.token || changes.userName)) void render();
});
if (!detached) {
  chrome.tabs.onActivated.addListener(() => void render());
  chrome.tabs.onUpdated.addListener((_id, info) => {
    if (info.url || info.status === "complete") void render();
  });
}
clockTimer = setInterval(paintHeaderStatus, 1000);
void clockTimer;
// ───────── Aviso de versión nueva ─────────
// Instalada «sin empaquetar» Chrome no la actualiza sola: se consulta al CRM cuál es la versión desplegada y, si es más nueva,
// se avisa con el enlace a Ajustes (descargar el .zip, reemplazar los archivos de la carpeta y pulsar «Recargar»).
function newer(a, b) {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
async function checkUpdate() {
  try {
    const base = await apiBase();
    const res = await fetch(`${base}/api/extension/version`, { cache: "no-store" });
    const { version } = await res.json();
    const mine = chrome.runtime.getManifest().version;
    const box = $("updateBox");
    if (version && newer(version, mine)) {
      $("updateText").textContent = `Hay una versión nueva de la extensión: ${version} (tienes la ${mine}).`;
      $("updateBtn").onclick = () => chrome.tabs.create({ url: `${base}/dashboard/ajustes` });
      box.style.display = "block";
    } else box.style.display = "none";
  } catch {
    /* sin conexión: no se avisa */
  }
}

// ───────── Actualizar sola ─────────
// Chrome no actualiza las extensiones «sin empaquetar», pero esta puede reescribir sus propios archivos: la primera vez la persona
// elige la carpeta donde está instalada (permiso de Chrome para esa carpeta), y desde ahí «Actualizar ahora» baja los archivos
// nuevos del CRM, los escribe y recarga la extensión. Si no hay carpeta elegida o se niega el permiso, queda la descarga a mano.
function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("proshop-update", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(key) {
  const db = await idb();
  return new Promise((resolve) => {
    const r = db.transaction("kv").objectStore("kv").get(key);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => resolve(null);
  });
}
async function idbSet(key, value) {
  const db = await idb();
  return new Promise((resolve) => {
    const tx = db.transaction("kv", "readwrite");
    if (value == null) tx.objectStore("kv").delete(key);
    else tx.objectStore("kv").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}
async function writeFile(dir, path, bytes) {
  const parts = path.split("/");
  const name = parts.pop();
  for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
}
async function updateNow() {
  const status = $("updateStatus");
  const btn = $("updateNowBtn");
  if (lastState && lastState.recording) {
    status.textContent = "Termina la grabación antes de actualizar: la extensión se reinicia.";
    return;
  }
  btn.disabled = true;
  try {
    let dir = await idbGet("dir");
    if (!dir) {
      status.textContent = "Elige la carpeta donde instalaste la extensión (la que cargaste en chrome://extensions).";
      dir = await window.showDirectoryPicker({ id: "proshop-ext", mode: "readwrite" });
    }
    if ((await dir.queryPermission({ mode: "readwrite" })) !== "granted" && (await dir.requestPermission({ mode: "readwrite" })) !== "granted") {
      status.textContent = "Chrome no dio permiso para escribir en esa carpeta.";
      return;
    }
    // Comprobación: la carpeta tiene que ser la de ESTA extensión (mismo manifest), si no se escribiría en cualquier lado.
    let name = null;
    try {
      const mf = await (await dir.getFileHandle("manifest.json")).getFile();
      name = JSON.parse(await mf.text()).name;
    } catch {
      /* sin manifest */
    }
    if (name !== chrome.runtime.getManifest().name) {
      await idbSet("dir", null);
      status.textContent = "Esa no es la carpeta de la extensión (no tiene su manifest.json). Vuelve a pulsar y elige la correcta.";
      return;
    }
    await idbSet("dir", dir);
    status.textContent = "Descargando la versión nueva…";
    const { token } = await chrome.storage.local.get(["token"]);
    const res = await fetch(`${await apiBase()}/api/extension/files`, { headers: { Authorization: `Bearer ${token || ""}` }, cache: "no-store" });
    if (!res.ok) throw new Error(res.status === 401 ? "Inicia sesión para actualizar." : `El CRM respondió ${res.status}.`);
    const data = await res.json();
    if (!data.files || !data.files.some((f) => f.path === "manifest.json")) throw new Error("Respuesta incompleta del CRM.");
    status.textContent = "Instalando…";
    const decode = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    // El manifest va al final: si algo falla a medias, la extensión sigue arrancando con el anterior.
    const ordered = [...data.files.filter((f) => f.path !== "manifest.json"), ...data.files.filter((f) => f.path === "manifest.json")];
    for (const f of ordered) await writeFile(dir, f.path, decode(f.base64));
    status.textContent = `Versión ${data.version} instalada. Reiniciando la extensión…`;
    setTimeout(() => chrome.runtime.reload(), 600);
  } catch (error) {
    if (error && error.name === "AbortError") status.textContent = "";
    else status.textContent = "No se pudo actualizar: " + (error && error.message ? error.message : error);
  } finally {
    btn.disabled = false;
  }
}
$("updateNowBtn").addEventListener("click", () => void updateNow());

// ───────── Recuperar una grabación que quedó sin cerrar ─────────
// Mientras se graba, la página de Meet guarda cada ~30 s una copia local («rec:<id>») y se borra al enviarse bien. Si queda una
// (se cerró el navegador, falló la red al detener…), aquí se ofrece mandarla al CRM. Se considera «sin cerrar» si lleva más de 5
// minutos sin actualizarse (las que están grabando ahora se actualizan cada 30 s) o si ya se detuvo pero el envío falló.
const RECOVER_STALE_MS = 5 * 60 * 1000;
const RECOVER_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
let recoverKey = null;
async function checkRecover() {
  try {
    const all = await chrome.storage.local.get(null);
    const now = Date.now();
    const old = [];
    let found = null;
    for (const [key, rec] of Object.entries(all)) {
      if (!key.startsWith("rec:") || !rec) continue;
      if (now - (rec.updatedAt || 0) > RECOVER_MAX_AGE_MS) {
        old.push(key);
        continue;
      }
      const live = lastState && lastState.recording && lastState.recordingId === rec.recordingId;
      if (live) continue;
      if (rec.closed || now - (rec.updatedAt || 0) > RECOVER_STALE_MS) {
        if (!found || (rec.updatedAt || 0) > (found.rec.updatedAt || 0)) found = { key, rec };
      }
    }
    if (old.length) await chrome.storage.local.remove(old);
    const box = $("recoverBox");
    if (!found) {
      recoverKey = null;
      box.style.display = "none";
      return;
    }
    recoverKey = found.key;
    const rec = found.rec;
    const pendingLines = (rec.lines || []).length - (rec.sentCount || 0);
    const when = new Date(rec.updatedAt || now).toLocaleString("es", { dateStyle: "short", timeStyle: "short" });
    $("recoverText").textContent = `Quedó una grabación sin cerrar${rec.title ? ` («${rec.title}»)` : ""} del ${when}: ${rec.lines.length} líneas de subtítulos, ${Math.max(0, pendingLines)} sin enviar. ¿La mando al CRM?`;
    $("recoverStatus").textContent = "";
    box.style.display = "block";
  } catch {
    /* sin acceso al almacenamiento: no se ofrece nada */
  }
}
async function recoverSend() {
  if (!recoverKey) return;
  const status = $("recoverStatus");
  const btn = $("recoverSend");
  btn.disabled = true;
  try {
    const rec = (await chrome.storage.local.get(recoverKey))[recoverKey];
    if (!rec) return;
    const { token, orgId } = await chrome.storage.local.get(["token", "orgId"]);
    if (!token) {
      status.textContent = "Inicia sesión para enviarla.";
      return;
    }
    const all = (rec.lines || []).join("\n");
    if (all.trim().length < 40) {
      await chrome.storage.local.remove(recoverKey);
      await checkRecover();
      return;
    }
    status.textContent = "Enviando…";
    const org = rec.organizationId || orgId || null;
    const res = await fetch(`${await apiBase()}/api/extension/transcript`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        meetingUrl: rec.meetingUrl,
        transcript: (rec.lines || []).slice(rec.sentCount || 0).join("\n"),
        recordingId: rec.recordingId,
        final: true,
        ...((rec.sentCount || 0) === 0 ? { start: true } : {}),
        ...(org ? { organizationId: org } : {}),
        ...(rec.title ? { title: rec.title } : {}),
        ...(rec.meetingId ? { meetingId: rec.meetingId } : {}),
      }),
    });
    if (!res.ok) throw new Error(`El CRM respondió ${res.status}.`);
    await chrome.storage.local.remove(recoverKey);
    status.textContent = "✓ Enviada al CRM.";
    setTimeout(checkRecover, 1500);
  } catch (error) {
    status.textContent = "No se pudo enviar: " + (error && error.message ? error.message : error);
  } finally {
    btn.disabled = false;
  }
}
$("recoverSend").addEventListener("click", () => void recoverSend());
$("recoverDiscard").addEventListener("click", async () => {
  if (recoverKey) await chrome.storage.local.remove(recoverKey);
  await checkRecover();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && Object.keys(changes).some((k) => k.startsWith("rec:"))) void checkRecover();
});
void checkRecover();
setInterval(checkRecover, 60 * 1000);

void checkUpdate();
setInterval(checkUpdate, 60 * 60 * 1000);

void loadSettings();
void render().then(renderDebug);
