/* API-backed v21 render core. The loader owns authentication and requests. */
let P = window.OCTA_PAYLOAD;
if (!P || P.meta?.schemaVersion !== "v21.1")
  throw new Error("OCTA v21.1 payload required");

/* Owner decision 2026-12-05: the first client release publishes admission conversion and compliance
   only. Every service (PET-CT, CT, MRI, USG, LINAC, OPP, Pharmacy, Lab) keeps its card and tab, which
   read "Available in the next release" instead of a figure; set this to true to release them. */
// Tests that check the services' own logic set OCTA_FORCE_SERVICES; the app never does.
const SERVICES_RELEASED = window.OCTA_FORCE_SERVICES === true;
window.OCTA_SERVICES_RELEASED = SERVICES_RELEASED;
const SERVICE_KEYS = [
  "opp",
  "linac",
  "pet",
  "ct",
  "mri",
  "pharm",
  "lab",
  "usg",
];
const SERVICE_MATRIX_KEYS = [
  "opct",
  "opmri",
  "oppet",
  "oplinac",
  "oppharm",
  "oplab",
  "opusg",
];
const SERVICE_TABS = [
  "PET-CT",
  "CT",
  "MRI",
  "USG",
  "LAB",
  "Pharmacy",
  "LINAC",
  "OPP",
];
const NEXT_RELEASE = "Available in the next release";
const nextReleaseCard = (k) => ({
  ...k,
  nextRelease: true,
  currentValue: null,
  previousValue: null,
  series: [],
  target: null,
  targetApproved: false,
  statusBands: null,
  note: null,
  reason: null,
});
const serviceShown = (key) =>
  SERVICES_RELEASED ||
  (!SERVICE_KEYS.includes(key) &&
    !SERVICE_MATRIX_KEYS.includes(key) &&
    !SERVICE_TABS.includes(key));

// Escape at the output boundary; never alter payload identities.
function octaText(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}
// Content of a single-quoted JS argument inside a double-quoted HTML attribute.
function octaArg(value) {
  return octaText(
    JSON.stringify(String(value ?? ""))
      .slice(1, -1)
      .replace(/'/g, "\\u0027")
      .replace(/</g, "\\u003c")
      .replace(/>/g, "\\u003e"),
  );
}
const octaMarkup = (value) => ({
  octaMarkup: value,
  toString() {
    return value;
  },
});
const octaCell = (value) =>
  value && typeof value === "object" && Object.hasOwn(value, "octaMarkup")
    ? value.octaMarkup
    : octaText(value);
function octaAction(value) {
  const text = String(value || "");
  return /^(?:go|goService|goAdvisedService|goAdmissionService|goOppService|goLinacService|openModal)\((?:'[a-zA-Z0-9_-]*')?\);?$/.test(
    text,
  )
    ? octaText(text)
    : "";
}
function octaClearViews() {
  // The Actions workspace's section (.ws-view) is its own: a redraw of the figures never empties it.
  document
    .querySelectorAll(".view:not(.ws-view)")
    .forEach((el) => el.replaceChildren());
  const body = document.getElementById("m-body");
  if (body) body.replaceChildren();
  const modal = document.getElementById("modal");
  if (modal) modal.classList.remove("on");
  Object.keys(rendered).forEach((k) => (rendered[k] = false));
}

const C = {
  navy: "#080f1a",
  navy2: "#22376F",
  navy3: "#0566ff",
  blue: "#4d8dff",
  teal: "#0566ff",
  tealL: "#8FD8C6",
  amber: "#9a6b00",
  red: "#d92d20",
  redL: "#F5A3A0",
  slate: "#647491",
  line: "#E4DDCE",
};

let DB = P.db;

let GROUP_UNIT_DEFS = P.scope.units;
function makeSampleUnit(def) {
  return { name: def.name, live: true, data: P.units[def.name].ruleInput };
}
function buildGroup() {
  return GROUP_UNIT_DEFS.map((def) => makeSampleUnit(def, DB));
}

/* derived helpers */
const PENDING = "…";
/* KPI sheet: every percentage shows 2 decimal places. */
const pct2 = (n) =>
  n.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const octaPctText = (v) =>
  v === PENDING
    ? PENDING
    : v == null || !Number.isFinite(Number(v))
      ? "Not available"
      : pct2(Number(v)) + "%";
/* A difference of two rates. Owner: "% everywhere, never pts", so it reads "6.00%", not "6 pts". */
const octaPpText = (d) =>
  d == null || !Number.isFinite(Number(d))
    ? "Not available"
    : pct2(Number(d)) + "%";
/* A call-coverage month: a count with its share; a month with no open leads to call says so. */
const covCell = (v, share) =>
  v === 0 && (share == null || !Number.isFinite(Number(share)))
    ? '<td title="No open advised leads to call this month">—</td>'
    : `<td>${fmtIN(v)} (${octaPctText(share)})</td>`;
/* A lead age or average age: days at 1 dp. */
const octaDays = (n, suffix = "") =>
  n == null || !Number.isFinite(Number(n))
    ? "Not available"
    : Number(n).toLocaleString("en-IN", { maximumFractionDigits: 1 }) + suffix;
const fmtUnit = (suffix) => suffix.replace(/<[^>]*>/g, "").trim();
const fmtIN = (n, suffix = "", prefix = "") =>
  n == null || (typeof n === "number" && !Number.isFinite(n))
    ? "Not available"
    : prefix +
      // KPI sheet: percentages and ₹ lakhs (" L") at 2 dp, also when the unit is set in <small>.
      // Any other figure keeps at most 2 dp, so an average never shows a run of decimals.
      (typeof n === "number" &&
      (fmtUnit(suffix).includes("%") || fmtUnit(suffix) === "L")
        ? pct2(n)
        : typeof n === "number"
          ? n.toLocaleString("en-IN", { maximumFractionDigits: 2 })
          : n.toLocaleString("en-IN")) +
      suffix;
const ratioPct = (a, b) =>
  a == null || b == null || !b ? null : (a / b) * 100;
// Funnel share: "x% of advised", or just "Not available" when there is no share to state.
const ofAdvised = (t) => (t === "Not available" ? t : t + " of advised");
const pct = (a, b, suffix = "") =>
  ratioPct(a, b) == null
    ? "Not available"
    : suffix
      ? pct2(ratioPct(a, b)) + suffix
      : Math.round(ratioPct(a, b) * 100) / 100;
/* =====================================================================
   RENDER LAYER
   ===================================================================== */
const state = { view: "", mode: "pit", dept: "", slm: "" };
const rendered = {};
const charts = {};
const VIEWMETA = {
  doctor: { t: "Doctor", c: "Doctor View", w: "", toggle: false },
  command: {
    t: "Command Center",
    c: "Daily Operations Briefing",
    w: "",
    toggle: false,
  },
  insights: {
    t: "Insights",
    c: "Top specialties to focus on",
    w: "",
    toggle: false,
  },
  payorwise: {
    t: "Payor Wise Conversion",
    c: "All · CTI · Non-CTI side by side",
    w: "",
    toggle: false,
  },
  compliance: {
    t: "Prescription Capture Compliance",
    c: "Vision AI and EMR · OPD digitisation",
    w: "",
    toggle: true,
  },
  conversion: {
    t: "Conversion Analysis",
    c: "OP → IP Funnel · All Specialties",
    w: "",
    toggle: true,
  },
  pipeline: {
    t: "Admission Pipeline",
    c: "Open Surgical Opportunities",
    w: "",
    toggle: false,
  },
  cluster: {
    t: "Cluster Command Center",
    c: "Cluster Head View",
    w: "",
    toggle: false,
  },
  advised: {
    t: "Admission Advisory",
    c: "IP Advised · Marking & Sign-off",
    w: "",
    toggle: true,
  },
  group: {
    t: "Group Command Center",
    c: "All Units · CXO View",
    w: "",
    toggle: false,
  },
  reports: {
    t: "Reports",
    c: "Flash Report · Doctor-Level Matrix",
    w: "",
    toggle: false,
  },
  settings: {
    t: "Settings",
    c: "Access Control · Rules · Formulas",
    w: "",
    toggle: false,
  },
  slm: {
    t: "SLM Conversion Analysis",
    c: "Service Line Managers · Inputs & Outputs",
    w: "",
    toggle: false,
  },
};

/* Advice texts — the Case Mix classifier reads these (see caseMixOf) */

/* ---- Case Mix classification --------------------------------------------
   Derived from the advice text, not stored separately:
     • mentions "surgery"/"surgical"/"procedure"  → Surgical
     • mentions "MM"/"medical management"/"admit" → Medical (MM)
   Surgical wins when both appear ("advised procedure, on MM till then").      */

/* true when a row passes the global Case Mix filter */
function caseMixPass(row) {
  const sel =
    (["conversion", "advised", "pipeline", "slm"].includes(state.view) &&
      gstate.casemix) ||
    "All";
  if (sel === "All") return true;
  return (row && row.admType) === sel;
}

/* ---- Period → trendline granularity (default: Month over Month) ---- */
function periodLabel() {
  const p = (typeof gstate !== "undefined" && gstate.period) || "off";
  if (p === "off") return "Selected range";
  return p === "QoQ"
    ? "Quarter over Quarter"
    : p === "YoY"
      ? "Year over Year"
      : "Month over Month";
}
/* The previous period a KPI delta is measured against, in words (owner: not dates). The server
   picks it by the Period filter: MoM the previous month, QoQ the previous quarter, YoY last year,
   always the same days. */
function octaCompareWord() {
  const p =
    (typeof P !== "undefined" && P && P.meta && P.meta.period) ||
    (typeof gstate !== "undefined" && gstate.period) ||
    "MoM";
  return p === "QoQ"
    ? "last quarter"
    : p === "YoY"
      ? "last year"
      : p === "off"
        ? "previous period"
        : "last month";
}

/* Trend series are held monthly. MoM (default) plots them as-is; QoQ/YoY roll them up. */
function trendAgg(labels, series) {
  return { labels: labels || [], series: series || [] };
}

/* Names the trendline granularity + span in words, for the KPI cards */
function periodSpanText(monthlyLabels) {
  const p = (typeof gstate !== "undefined" && gstate.period) || "off";
  const agg = trendAgg(
    monthlyLabels,
    monthlyLabels.map(() => 0),
  );
  const L = agg.labels || [];
  const name =
    p === "QoQ"
      ? "Quarter-over-quarter"
      : p === "YoY"
        ? "Year-over-year"
        : "Month-over-month";
  const unit = p === "QoQ" ? "quarters" : p === "YoY" ? "years" : "months";
  if (!L.length) return "";
  if (p === "off")
    return "<b>Monthly trendline</b> · " + L[0] + " → " + L[L.length - 1];
  return (
    "<b>" +
    name +
    " trendline</b> · " +
    L[0] +
    " → " +
    L[L.length - 1] +
    " · " +
    L.length +
    " " +
    unit +
    " (each point = 1 " +
    unit.slice(0, -1) +
    ")"
  );
}

/* ---- drill-down navigation stack (Back button) ---- */
let NAV_STACK = [];
// Index in NAV_STACK where the current breadcrumb trail starts; a tab click starts a new trail.
let CRUMB_BASE = 0;
function navSnapshot() {
  return {
    v: state.view,
    crumbBase: CRUMB_BASE,
    p: gstate.persona,
    u: ACTIVE_UNIT,
    filters: { ...gstate },
    basis: BASIS,
    mode: state.mode,
    dept: state.dept,
    slm: state.slm,
    unit: renderPayload.selectedUnit,
    pageFilters: [
      ...document.querySelectorAll("#page-filters-slot select"),
    ].map((el) => [el.id, el.value]),
  };
}
// Top-nav keeps Back history (PRD global rules): only the breadcrumb trail restarts.
function navTo(v) {
  // The Command Center tab is each leader's own level: the cluster or the group.
  if (v === "command") {
    const role = window.OCTA_PROFILE?.role;
    const home = { "cluster-head": "cluster", cxo: "group", admin: "group" }[
      role
    ];
    if (home) {
      gstate.persona = home;
      v = home;
    }
  }
  go(v);
  // The Conversion tab always opens on Admission, whatever service tab was left open.
  if (v === "conversion" && state.view === v) {
    const t = [...document.querySelectorAll("#svc-tabs button")].find((b) =>
      /Admission/.test(b.textContent),
    );
    if (t && CONV_TAB !== "Admission") svcTab(t, "Admission");
  }
  if (state.view === v) CRUMB_BASE = NAV_STACK.length;
  syncBackBtn();
}
// Breadcrumb level: drop everything above that level, then restore it as Back would.
function jumpCrumb(index) {
  if (!Number.isInteger(index) || index < 0 || index >= NAV_STACK.length)
    return;
  NAV_STACK.length = index + 1;
  return goBack();
}
async function goBack() {
  if (document.getElementById("modal-veil")?.classList.contains("on")) {
    closeModal();
    return;
  }
  const dialog = document.querySelector?.("dialog[open]");
  if (typeof dialog?.close === "function") {
    dialog.close();
    return;
  }
  if (!NAV_STACK.length) return;
  const prev = NAV_STACK.pop();
  CRUMB_BASE = Math.min(prev?.crumbBase ?? 0, NAV_STACK.length);
  const p = (prev && prev.p) || "unit";
  const v = (prev && prev.v) || prev;
  if (prev?.filters) {
    const mix = ["conversion", "advised", "pipeline", "slm"].includes(v)
      ? prev.filters.casemix
      : "All";
    const changed =
      JSON.stringify(gstate) !== JSON.stringify(prev.filters) ||
      BASIS !== prev.basis ||
      renderPayload.selectedUnit !== prev.unit ||
      (renderPayload.appliedCaseMix && renderPayload.appliedCaseMix !== mix);
    Object.assign(gstate, prev.filters);
    BASIS = prev.basis;
    state.mode = prev.mode;
    if (prev.u !== ACTIVE_UNIT) setActiveUnit(prev.u);
    renderPayload.selectedUnit = prev.unit;
    if (changed) {
      state.view = v;
      await refreshForFilters();
    }
    state.dept = prev.dept;
    state.slm = prev.slm;
    syncDateLabel();
    syncDateBounds();
    document
      .querySelectorAll("#seg-period button")
      .forEach((b) =>
        b.classList.toggle(
          "on",
          b.textContent.trim().toUpperCase() === gstate.period.toUpperCase(),
        ),
      );
    syncFilterButtons();
    document
      .getElementById("mode-pit")
      ?.classList.toggle("on", state.mode === "pit");
    document
      .getElementById("mode-trend")
      ?.classList.toggle("on", state.mode === "trend");
  } else if (prev?.u && prev.u !== ACTIVE_UNIT) setActiveUnit(prev.u);
  gstate.persona = p;
  for (const persona of ["unit", "cluster", "group"])
    document
      .getElementById("persona-" + persona)
      ?.classList.toggle("on", p === persona);
  // Tab visibility is the signed-in role's (runtime.js), never the view Back returns to.
  go(v, { noPush: true });
  if (prev?.pageFilters?.length) {
    for (const [id, value] of prev.pageFilters) {
      const el = document.getElementById(id);
      if (el && [...el.options].some((o) => o.value === value))
        el.value = value;
    }
    applyFilters();
  }
}
function syncBackBtn() {
  const b = document.getElementById("back-btn");
  const crumb = document.getElementById("crumb");
  const row = document.getElementById("crumb-row");
  if (!b) return;
  const drilled = NAV_STACK.length > 0;
  // With a trail of levels, its last link is the way back: one control, not two.
  const trail = NAV_STACK.slice(CRUMB_BASE).length > 0;
  if (drilled && !trail) {
    const prevEntry = NAV_STACK[NAV_STACK.length - 1];
    const prev = (prevEntry && prevEntry.v) || prevEntry;
    b.style.display = "";
    b.textContent =
      "← Back to " + ((VIEWMETA[prev] && VIEWMETA[prev].t) || prev);
  } else {
    b.style.display = "none";
  }
  if (crumb) {
    const levels = NAV_STACK.slice(CRUMB_BASE);
    const titleOf = (view) => VIEWMETA[view]?.t || view;
    // No drill below the tab: the sub-heading stands alone, and yields to Back.
    crumb.style.display = drilled && !levels.length ? "none" : "";
    crumb.innerHTML = levels.length
      ? levels
          .map(
            (entry, i) =>
              '<button type="button" onclick="jumpCrumb(' +
              (CRUMB_BASE + i) +
              ')" class="crumb-link">' +
              octaText(titleOf(entry?.v || entry)) +
              "</button> › ",
          )
          .join("") +
        '<span aria-current="page">' +
        octaText(state.view === "command" ? ACTIVE_UNIT : titleOf(state.view)) +
        "</span>"
      : octaText(VIEWMETA[state.view]?.c || "");
  }
  if (row) row.classList.toggle("has-back", drilled);
}
// The Pipeline page (owner-approved mockup, 2026-12-02): the dates pick when its leads were advised;
// open means open today. Its "all open leads" figures below stay as on today.
function pipelineAsOn() {
  return (
    "Advised " +
    octaWindowText(P.meta.window.label) +
    " · open as on " +
    octaDay(P.meta.today)
  );
}
function syncPipelineDateControl() {
  document
    .querySelectorAll("#gfilters .dp-wrap")
    .forEach((el) => (el.style.display = ""));
}
function scrollViewTop() {
  // reset every plausible scroller: window, body, and the app's own content wrapper
  try {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  } catch {
    window.scrollTo(0, 0);
  }
  ["main", "content", "app", "shell", "page", "scroll"].forEach(function (id) {
    const el = document.getElementById(id);
    if (el) el.scrollTop = 0;
  });
  document
    .querySelectorAll(".main,.content,.app-main,.shell,.page-wrap")
    .forEach(function (el) {
      el.scrollTop = 0;
    });
  if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  if (document.documentElement) document.documentElement.scrollTop = 0;
  if (document.body) document.body.scrollTop = 0;
}
function selectView(v, opts) {
  opts = opts || {};
  closeDatePicker();
  // any go() that isn't a top-nav click or a Back is a drill-down → remember where we came from
  if (!opts.noPush && state.view && state.view !== v) {
    NAV_STACK.push(navSnapshot());
  }
  if (state.view !== v) TABLE_SORT.clear();
  if (state.view !== v && v === "conversion" && CONV_TAB !== "Admission") {
    CONV_TAB = "Admission";
    // A page drawn earlier keeps its DOM: show Admission again.
    const t = document.querySelector("#svc-tabs button");
    if (t) svcTab(t, "Admission");
  }
  state.view = v;
  // Payor is on Pipeline only: leaving it puts Payor back to All and reads again.
  if (syncPayorAvailability() && !octaLoading) refreshForFilters();
  // While the Actions workspace is open (body.ws-on) it owns the screen: figures that arrive late
  // keep the dashboard's state but must not take back the page or its heading (seen 7 Dec 2026).
  // A tab click leaves the workspace first (ws-app.js), so a user's own move is never held here.
  if (document.body?.classList?.contains("ws-on")) return;
  document
    .querySelectorAll(".nav-btn")
    .forEach((b) =>
      b.classList.toggle(
        "active",
        b.dataset.view === v ||
          (b.dataset.view === "command" && ["cluster", "group"].includes(v)),
      ),
    );
  document
    .querySelectorAll(".view")
    .forEach((s) => s.classList.toggle("on", s.id === "view-" + v));
  const m = VIEWMETA[v];
  document.getElementById("page-title").textContent = m.t;
  document.getElementById("window-label").innerHTML =
    v === "doctor"
      ? octaText(dpPretty(gstate.dateFrom, gstate.dateTo))
      : m.w +
        (m.toggle && state.mode === "trend"
          ? " · Trendline · " + periodLabel()
          : "");
  document.getElementById("mode-toggle").style.display = m.toggle ? "" : "none";
  syncPipelineDateControl(v);
  syncBackBtn();
}
/* Section names the reader knows, and the pages each one appears on. Keys left out
   (settings, contacts, launch-excluded OPP and LINAC) never reach a hospital user. */
const UNAVAILABLE_SECTIONS = {
  trends: ["Trend history", ["command", "compliance", "conversion", "advised"]],
  reconciliation: [
    "Capture and billing reconciliation",
    ["compliance", "conversion"],
  ],
  pipelineAgeBuckets: ["Lead age breakdown", ["pipeline"]],
  slmCallCoverage: ["Call coverage", ["slm"]],
  slmConverted: ["Organic and inorganic conversions", ["slm"]],
  reportsMom: ["Month-on-month report", ["reports"]],
  reportsFlash: ["Flash report", ["reports"]],
};
/* These fill in after first paint. The late flow speaks for them: while they load nothing is
   wrong yet, and a failed read has its own notice with Retry. */
const LATE_SECTIONS = ["trends", "reportsMom"];
function unavailableSentence(view) {
  const lateOwned = P.meta.late?.length && P.meta.lateSettled !== true;
  const keys = Object.keys(P.meta.unavailable || {}).filter(
    (key) => !(lateOwned && LATE_SECTIONS.includes(key)),
  );
  const names = keys
    .filter((key) => UNAVAILABLE_SECTIONS[key]?.[1].includes(view))
    .map((key) => UNAVAILABLE_SECTIONS[key][0]);
  if (keys.includes("section:" + view)) names.unshift("This page's tables");
  return names.length
    ? "Not available yet: " +
        names.join(", ") +
        ". These show as Not available, not as zero."
    : "";
}
/* "Sat, 4 Jul 2026" in hospital time. Anything that isn't a date passes through. */
const OCTA_DAY = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});
function octaDay(value) {
  const text = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return value;
  const date = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(text) ? text + "T00:00:00+05:30" : text,
  );
  return Number.isNaN(date.getTime()) ? value : OCTA_DAY.format(date);
}
window.octaDay = octaDay;
/* Every page but Settings opens on when its figures were updated, and, in italics, which are a day
   behind (owner decision 2026-12-07). The words come from the server (snapshot.ts). */
function renderDataUpdated(v) {
  const el = document.getElementById("data-updated");
  const u = P.meta?.updates;
  if (!el) return;
  if (!u?.text || v === "settings") {
    el.hidden = true;
    return;
  }
  el.innerHTML = octaText(u.text) + "<i>" + octaText(u.d1 || "") + "</i>";
  el.hidden = false;
}
function octaGoCore(v, opts = {}) {
  if (octaLoading) return;
  if (!Object.hasOwn(VIEWMETA, v) || typeof RENDER[v] !== "function") return;
  selectView(v, opts);
  renderDataUpdated(v);
  // Insights: Date alone; a hidden narrowing filter goes back to All and the figures are read again.
  if (syncInsightsFilters(v, document.getElementById("gfilters"))) return;
  const mix = ["conversion", "advised", "pipeline", "slm"].includes(v)
    ? gstate.casemix
    : "All";
  if (renderPayload.appliedCaseMix && renderPayload.appliedCaseMix !== mix) {
    refreshForFilters();
    return;
  }
  const coreFailed = P.meta.sourceStatus === "source_unavailable";
  const section = { slm: "slm", advised: "advised", reports: "reports" }[v];
  const unavailable = coreFailed || P.meta.unavailable?.[section];
  if (unavailable && v !== "settings") {
    // A read that ran out of time is being asked again (runtime.js fillCore, section fill): the
    // loader stays up and the page says so. "Not available" only once those asks have stopped.
    const filling = window.OCTA?.filling?.(
      coreFailed ? "core" : "section:" + section,
    );
    document.getElementById("view-" + v).textContent = filling
      ? "Still loading figures for this selection…"
      : "Not available for this selection.";
    clearPageFilters();
    syncBackBtn();
    return;
  }
  if (!rendered[v]) {
    RENDER[v]();
    rendered[v] = true;
  } else if (v === "settings") window.OCTA?.staffDirectory?.();
  const root = document.getElementById("view-" + v);
  const missing = unavailableSentence(v);
  if (missing && !root.querySelector(".octa-unavailable")) {
    const note = document.createElement("div");
    note.className = "octa-unavailable dq";
    note.textContent = missing;
    root.prepend(note);
  }
  const gf = document.getElementById("gfilters");
  if (gf) gf.style.display = v === "settings" ? "none" : "flex";
  // Case Mix is off on every page (owner, 2026-12-07): hidden, and held at All so it never applies.
  const cm = document.getElementById("gf-casemix");
  if (cm) cm.style.display = "none";
  gstate.casemix = "All";
  if (typeof syncPersonaFilters === "function") syncPersonaFilters();
  if (typeof syncDecNote === "function") syncDecNote(v);
  // Reports shows Period and Base, which its exports apply (Payor is All there); its Unit and Range are its own.
  if (gf) {
    const dp = gf.querySelector(".dp-wrap");
    if (dp) dp.style.display = v === "reports" ? "none" : "";
    const period = document.getElementById("seg-period")?.closest?.(".gfilter");
    // Compliance: capture has no Base, and Period only means something on its trend (review 2026-11-25).
    const compliance = v === "compliance";
    if (period)
      period.style.display =
        v === "pipeline" ||
        HOME_PERIOD_VIEWS.includes(v) ||
        (compliance && state.mode !== "trend")
          ? "none"
          : "";
    const basis = document.getElementById("gf-basis");
    // Conversion always reads the captured / advised base (review 2026-12-02): no Base there.
    if (basis)
      basis.style.display =
        compliance ||
        v === "conversion" ||
        v === "payorwise" ||
        HOME_PERIOD_VIEWS.includes(v)
          ? "none"
          : "";
    syncConvSpecialty(v);
    syncFilterViews(v);
    syncFilterExplain(v);
    const gu = document.getElementById("gf-unit");
    if (gu && v === "reports") gu.style.display = "none";
    const gm = document.getElementById("gf-member");
    if (gm && v === "reports") gm.style.display = "none";
  }
  if (["compliance", "conversion", "pipeline", "slm", "payorwise"].includes(v))
    mountFiltersFor(v);
  else clearPageFilters();
  syncTrendPanels();
  syncBackBtn();
  if (!opts.keepScroll) scrollViewTop();
  // MTD-by-default indicator on date-filtered content pages; Command Center already has one at Unit vitals.
  // Not on Conversion: its report header shows the dates themselves (review 2026-12-02).
  if (!["reports", "settings", "pipeline", "conversion"].includes(v)) {
    const view = document.getElementById("view-" + v);
    const st = view && view.querySelector(".sec-title");
    if (st && !st.querySelector(".mtd-tag")) {
      const tag = document.createElement("span");
      tag.className = "mtd-tag";
      tag.title =
        "Unless a different date range is selected, all figures are Month-to-Date";
      tag.textContent = "MTD by default";
      st.appendChild(tag);
    }
  }
}
function setMode(mode) {
  state.mode = mode;
  document.getElementById("mode-pit").classList.toggle("on", mode === "pit");
  document
    .getElementById("mode-trend")
    .classList.toggle("on", mode === "trend");
  go(state.view);
}
function syncTrendPanels() {
  const on = state.mode === "trend";
  document
    .querySelectorAll("#view-" + state.view + " .trend-panel")
    .forEach((p) => (p.style.display = on ? "" : "none"));
  document
    .querySelectorAll("#view-" + state.view + " .pit-panel")
    .forEach((p) => (p.style.display = on ? "none" : ""));
}
function applyFilters() {
  const fd = document.getElementById("f-dept");
  const fsl = document.getElementById("f-slm");
  const pd = document.getElementById("pipe-dept");
  const cd = document.getElementById("cf-dept");
  const vd = document.getElementById("conv-dept");
  state.dept =
    (cd && cd.value) ||
    (vd && vd.value) ||
    (pd && pd.value) ||
    (fd && fd.value) ||
    "";
  state.slm = (fsl && fsl.value) || "";
  syncConvDeptsButton();
  syncCompDeptsButton();
  syncSlmButtons();
  const v = state.view;
  const chosen = {};
  for (const id of PAGE_FILTER_IDS[v] || []) {
    const value = document.getElementById(id)?.value;
    if (value) chosen[id] = value;
  }
  PAGE_FILTER_STATE[v] = chosen;
  renderFilterChips();
  if (!PAGE_FILTER_IDS[v] || !rendered[v]) return;
  // Redraw the page, not one table: its tiles and charts recount from the same rows.
  const tab =
    v === "conversion"
      ? document.querySelector("#svc-tabs button.on")?.textContent
      : "";
  rendered[v] = false;
  go(v, { noPush: true, keepScroll: true });
  if (tab && !/Admission$/.test(tab))
    document
      .querySelectorAll("#svc-tabs button")
      .forEach(
        (b) =>
          b.textContent === tab && svcTab(b, tab.replace(/^Conversion – /, "")),
      );
}
// True only when a dataset holds at least one real point; null is not zero.
function chartHasData(cfg) {
  return (cfg?.data?.datasets || []).some((set) =>
    (set.data || []).some((point) =>
      Number.isFinite(
        point && typeof point === "object" ? point.y : (point ?? NaN),
      ),
    ),
  );
}
function syncChartUnavailable(el, unavailable, reason) {
  const box = el?.parentNode;
  if (!box?.querySelector) return;
  el.style.display = unavailable ? "none" : "";
  const shown = box.querySelector(".octa-chart-na");
  if (shown && !unavailable) shown.remove();
  if (shown || !unavailable) return;
  const note = document.createElement("div");
  note.className = "octa-chart-na";
  note.style.cssText =
    "display:flex;align-items:center;justify-content:center;height:100%;color:var(--slate2);font-size:12px";
  note.textContent =
    reason && !/^source not available$/i.test(reason)
      ? "Not available: " + reason
      : "Not available";
  box.appendChild(note);
}
/* The services a list can narrow its advice to (drill-filter adviceFlagSchema). */
const ADVICE_FLAGS = ["ct", "mri", "pet", "pharm", "lab"];
const CHART_DRILLS = {
  // A Conversion tab's split and leakage bars: the patients behind the segment or bar.
  "svc-split": (label) =>
    svcPatients("", "", "All", /^not /i.test(label || "") ? "0" : "1"),
  "svc-dept": (label) =>
    label ? svcPatients(label, "", "All", "0") : undefined,
  "ch-lost": (label) => window.openLostModal?.({ reasonGroup: label }),
  "ch-age": (label) => openPipeDetail({ age: label, label }),
  "ch-challenge": (label) => openPipeDetail({ challenge: label, label }),
  // A segment opens that source's advised patients, under the page's own filters.
  "ch-source": (label) =>
    label
      ? window.octaList?.("advised", {
          leadSource: label,
          title: "Advised leads — " + label,
          sub: "Lead source: " + label,
        })
      : openModal("leadsource"),
  // A department's bar opens its missed captures: OPD visits billed with no prescription captured.
  "capgap-chart": (label) =>
    label
      ? window.octaList?.("billedNotCap", {
          deptLabel: label,
          title: "Missed captures — " + label,
          sub: "OPD visits billed in HIS with no prescription captured",
        })
      : undefined,
  "adv-split": (label) =>
    /^not /i.test(label)
      ? goAdvisedDeptTable()
      : window.octaList?.("advised", {
          title: label,
          // The service on screen, not every advice.
          ...(ADVICE_FLAGS.includes(ADVISED_STATE.service)
            ? { adviceFlag: ADVISED_STATE.service, pageCohort: "all" }
            : {}),
        }),
  "ins-advgap": (label) => (label ? openDoctor(label) : goAdvisedDeptTable()),
};
/* PRD: a bar or segment drills; a trend point shows that month without navigating. */
function chartClickHandler(id, cfg) {
  const drill = CHART_DRILLS[id];
  return (_event, elements) => {
    const hit = elements?.[0];
    if (!hit) return;
    const label = cfg.data?.labels?.[hit.index];
    if (drill) return drill(label);
    if (cfg.type !== "line") return;
    const value =
      cfg.data?.datasets?.[hit.datasetIndex ?? 0]?.data?.[hit.index];
    const card = document.getElementById(id)?.closest?.(".ucard");
    const sub = card?.querySelector?.(".u-sub");
    if (sub) sub.textContent = label + ": " + fmtIN(value);
    else {
      // A chart in a plain card, such as the Advised trend, has no footer line of its own.
      const box = document.getElementById(id)?.closest?.(".card");
      if (!box) return;
      const point =
        box.querySelector(".octa-point") ||
        box.appendChild(
          Object.assign(document.createElement("div"), {
            className: "note octa-point",
          }),
        );
      point.textContent = label + ": " + fmtIN(value);
    }
  };
}
/* A canvas cannot read CSS variables: "var(--red)" paints black while the HTML legend beside it
   paints red. Every chart colour is resolved to the token's value first, so chart and legend agree. */
function chartColor(value) {
  if (typeof value !== "string" || !value.startsWith("var(")) return value;
  const name = value.slice(4, -1).split(",")[0].trim();
  const root = typeof document !== "undefined" && document.documentElement;
  const read =
    root && typeof getComputedStyle === "function"
      ? getComputedStyle(root).getPropertyValue(name).trim()
      : "";
  return read || value;
}
function resolveChartColors(cfg) {
  for (const set of cfg?.data?.datasets || [])
    for (const key of [
      "backgroundColor",
      "borderColor",
      "pointBackgroundColor",
      "pointBorderColor",
      "hoverBackgroundColor",
    ])
      if (Array.isArray(set[key])) set[key] = set[key].map(chartColor);
      else if (set[key] !== undefined) set[key] = chartColor(set[key]);
}
function makeChart(id, cfg) {
  resolveChartColors(cfg);
  cfg.options = { ...(cfg.options || {}), onClick: chartClickHandler(id, cfg) };
  if (!chartHasData(cfg)) {
    if (charts[id]) {
      charts[id].destroy();
      delete charts[id];
    }
    syncChartUnavailable(
      document.getElementById(id),
      true,
      cfg.unavailableReason,
    );
    return;
  }
  if (typeof Chart === "undefined") {
    const el = document.getElementById(id);
    if (el && el.parentNode)
      el.parentNode.innerHTML =
        '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--slate2);font-size:12px">Chart library unavailable in this viewer — data unaffected.</div>';
    return;
  }
  try {
    if (charts[id]) charts[id].destroy();
    const el = document.getElementById(id);
    if (!el) return;
    syncChartUnavailable(el, false);
    charts[id] = new Chart(el.getContext("2d"), cfg);
  } catch (e) {
    console.warn("chart skipped:", id, e.message);
  }
}
if (typeof Chart !== "undefined") {
  // CarePro's type, as the rest of the page.
  Chart.defaults.font.family = "'Outfit','Segoe UI',Arial,sans-serif";
  Chart.defaults.font.size = 11;
  Chart.defaults.color = "#354869";
  // Hover values: whole numbers in Indian grouping, anything else at 2 dp. A chart with its
  // own label callback keeps it.
  const tooltipDefaults = Chart.defaults.plugins?.tooltip?.callbacks;
  if (tooltipDefaults)
    tooltipDefaults.label = (ctx) => {
      const p = ctx.parsed;
      const v =
        typeof p === "number"
          ? p
          : p && (ctx.chart.options.indexAxis === "y" ? p.x : p.y);
      // A percentage axis (its ticks end in "%") gives its hover value the sign too.
      const axis =
        ctx.chart.scales[ctx.chart.options.indexAxis === "y" ? "x" : "y"];
      const percent = (() => {
        try {
          const tick = axis?.options?.ticks?.callback;
          return !!tick && /%$/.test(String(tick.call(axis, 1, 0, [])));
        } catch {
          return false;
        }
      })();
      const text =
        typeof v === "number" && Number.isFinite(v)
          ? percent
            ? pct2(v) + "%"
            : Number.isInteger(v)
              ? v.toLocaleString("en-IN")
              : pct2(v)
          : ctx.formattedValue;
      return (ctx.dataset.label ? ctx.dataset.label + ": " : "") + text;
    };
}

/* Reference-only: exact stored units, not approved targets, eligibility or query windows. */
function configurationReferences(units) {
  if (window.OCTA_PROFILE?.admin !== true) return "";
  const rows = units.flatMap((u) => {
    const definition = P.scope.units.find((d) => d.name === u.name);
    const config = P.config.effective?.[definition?.unitId]?.["command-center"];
    return [
      "targets",
      "statusBands",
      "serviceWindows",
      "capabilities",
      "arpd",
    ].flatMap((namespace) =>
      Object.entries(config?.[namespace] || {})
        .filter(([, v]) => v.state === "configured")
        .map(
          ([key, v]) =>
            "<li>" +
            octaText(u.name) +
            " · " +
            octaText(key) +
            ": " +
            octaText(
              Array.isArray(v.value)
                ? JSON.stringify(v.value)
                : String(v.value),
            ) +
            (v.unit ? " " + octaText(v.unit) : "") +
            " · v" +
            octaText(String(v.version)) +
            " · " +
            octaText(v.scope) +
            " · " +
            octaText(v.approval) +
            "</li>",
        ),
    );
  });
  return rows.length
    ? '<details class="note" style="grid-column:1/-1"><summary>Configuration provenance</summary><p>Only version-approved targets drive status and target rules; other settings remain references.</p><ul>' +
        rows.join("") +
        "</ul></details>"
    : "";
}
/* ---------------- COMMAND CENTER ---------------- */
function renderCommand() {
  clearPageFilters();
  VIEWMETA.command.c = ACTIVE_UNIT;
  document.getElementById("view-command").innerHTML =
    // WhatsApp in-app alerts (trg-alerts): a strip for the unit on screen, filled by wa-alerts.js.
    (window.OCTA_WA_ALERTS?.strip?.("command", [ACTIVE_UNIT]) ?? "") +
    homeCardBar() +
    rolledUpNote() +
    '<div class="kgrid kgrid-4">' +
    scopedKpiCards(
      "unit",
      ACTIVE_UNIT,
      P.scope.units.filter((u) => u.name === ACTIVE_UNIT),
    ) +
    "</div>" +
    homeOverviewTables("command");
  window.OCTA_WA_ALERTS?.afterRender?.("command");
}
/* A unit whose conversion rolls into another (COPC into Banjara) says so above its cards, and offers
   the unit that holds those figures when the viewer may open it. */
function rolledUpNote() {
  const rolled = activeKpis().some((k) =>
    /rolled into Banjara/i.test(k.reason || ""),
  );
  if (!rolled) return "";
  const parent = P.scope.units.find((u) => u.unitId === "banjara")?.name;
  return (
    '<div class="dq rolled-note"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4m0-4h.01"/></svg><div><b>' +
    octaText(ACTIVE_UNIT) +
    " admits at Banjara Hills.</b> Its OPD Billed, OPD Captured and Compliance here are its own; advised, conversion, pipeline and revenue figures for its patients are counted in Banjara Hills." +
    (parent && parent !== ACTIVE_UNIT
      ? ' <button type="button" class="mx-action" onclick="drillUnit(\'' +
        octaArg(parent) +
        "')\">Open " +
        octaText(parent) +
        " →</button>"
      : "") +
    "</div></div>"
  );
}
/* A doctor's name anywhere opens the Doctor page for roles that may see it. */
function openDoctor(name) {
  return go("doctor", { name });
}
function octaDoctorLink(name) {
  if (window.OCTA?.permitted?.("doctor") === false || !name)
    return octaText(name);
  return (
    '<span class="q-link" onclick="openDoctor(\'' +
    octaText(octaArg(name)) +
    "')\">" +
    octaText(name) +
    "</span>"
  );
}
/* ===== INSIGHT CHARTS (chart-forward, minimal text) ===== */

/* ---- Metric ownership: who tracks each Command Center metric ---- */
let METRIC_OWNERS = P.metricOwners;

/* KPIs whose owner can be configured in Settings, per unit (drive the owner tags) */
const OWNER_KPIS = [
  { key: "capture", label: "Compliance (capture)" },
  { key: "advisory", label: "Advised (IP advisory)" },
  { key: "conversion", label: "Advised → IP conversion" },
  { key: "pet", label: "PET" },
  { key: "ct", label: "CT" },
  { key: "mri", label: "MRI" },
  { key: "pharm", label: "Pharmacy" },
  { key: "lab", label: "Lab" },
  { key: "opp", label: "OPP (procedures)" },
  { key: "linac", label: "LINAC" },
  { key: "pipeline", label: "Pipeline health" },
];
const OWNER_OF_CARD = {
  compliance: "capture",
  advrate: "advisory",
  opip: "conversion",
  pet: "pet",
  ct: "ct",
  mri: "mri",
  pharm: "pharm",
  lab: "lab",
  opp: "opp",
  linac: "linac",
};
const activeUnitId = () =>
  P.scope.units.find((u) => u.name === ACTIVE_UNIT)?.unitId;
const ownerOf = (key) => METRIC_OWNERS?.[activeUnitId()]?.[key];

function ownerTag(key) {
  const o = ownerOf(key);
  return (
    '<button class="own-tag" onclick="event.stopPropagation();openOwnerModal(\'' +
    octaArg(key) +
    '\')" title="Metric owner — click for contact">' +
    '<span class="own-ico">◍</span>' +
    (o ? octaText(o.name || o.role) : "Owner not configured") +
    "</button>"
  );
}
function openOwnerModal(key) {
  const o = ownerOf(key);
  if (!o) {
    octaModal(
      "Metric owner",
      ACTIVE_UNIT,
      '<div class="note">Owner not configured</div>',
    );
    return;
  }
  const T = document.getElementById("m-title"),
    S = document.getElementById("m-sub"),
    B = document.getElementById("m-body");
  T.textContent = "Metric owner";
  S.textContent = o.scope;
  B.innerHTML =
    '<div class="own-card">' +
    '<div class="own-avatar">' +
    octaText(
      (o.name || "")
        .split(" ")
        .map((x) => x[0])
        .join("")
        .slice(0, 2),
    ) +
    "</div>" +
    '<div class="own-meta"><div class="own-name">' +
    octaText(o.name) +
    '</div><div class="own-title">' +
    octaText(o.title) +
    "</div>" +
    '<div class="own-role"><span class="own-ico">◍</span>' +
    octaText(o.role) +
    "</div>" +
    '<div class="own-mail">' +
    octaText(o.email) +
    "</div></div></div>" +
    '<div class="own-note">Share this metric\u2019s current read and the drill-down list with the owner so they can action it.</div>' +
    '<div class="own-actions"><button class="btn-primary" onclick="emailOwner(\'' +
    octaArg(key) +
    "')\">\u2709 Send insight to " +
    octaText(o.name) +
    "</button></div>";
  document.getElementById("modal-veil").classList.add("on");
}
function emailOwner(metric) {
  return window.OCTA.composeAction("metricOwner", { metric });
}

// "significantly below" = at least this many pts under benchmark

/* Per-department economics from the Command Center section read (sections.ts deptEconomics):
   opd3mo, captured, advised, admitted over 90 days; adv and conv as fractions; arpd in ₹ or null. */

function fmtOppCr(v) {
  return v >= 1
    ? "₹" + octaFixed(v, v >= 10 ? 0 : 1) + " Cr"
    : "₹" + octaFixed(v * 100, 0) + " L";
}

/* Approved thresholds for a unit. A pooled view needs the same approved value in
   every unit, otherwise that key is unset and its family stays neutral. */
function approvedRuleConfig(unitName, scoped) {
  const listed = scoped ?? P.scope.units.filter((u) => u.name === unitName);
  const units = listed.length ? listed : P.scope.units;
  // Every page's projection holds the same saved targets, each showing those that page may read:
  // a viewer without Command Center still has Compliance's and Conversion's (Command Center's first).
  const targetsOf = (unitId) => {
    const pages = P.config.effective?.[unitId] || {};
    return Object.assign(
      {},
      ...Object.keys(pages)
        .filter((page) => page !== "command-center")
        .map((page) => pages[page]?.targets || {}),
      pages["command-center"]?.targets || {},
    );
  };
  // A combined unit (Vizag) is listed under its pair's key; its targets are its members' (unitKeys).
  const reads = units.flatMap((u) =>
    (Array.isArray(u.unitKeys) && u.unitKeys.length
      ? u.unitKeys
      : [u.unitId]
    ).map(targetsOf),
  );
  const cfg = { approvedOnly: true };
  const keys = new Set(reads.flatMap((r) => Object.keys(r)));
  keys.forEach((key) => {
    const values = reads.map((r) => r[key]);
    if (
      values.every(
        (v) =>
          v?.approval === "approved" &&
          Number.isFinite(v.value) &&
          v.value === values[0].value,
      )
    )
      cfg[key] = values[0].value;
  });
  return cfg;
}
function unitRuleData(unitName) {
  const unit = P.units[unitName];
  const input = unit?.ruleInput || {};
  const card = unit?.cmdKpis?.find((k) => k.key === "compliance");
  return Number.isFinite(card?.denominator) && Number.isFinite(card?.numerator)
    ? { ...input, billed: card.denominator, captured: card.numerator }
    : input;
}
function unitRuleResult(unitName) {
  if (typeof OCTARules === "undefined") return null;
  return OCTARules.evaluate(
    unitRuleData(unitName),
    approvedRuleConfig(unitName),
  );
}

function worstDepartment(view) {
  const biggest = (rows, gap) =>
    rows
      .map((d) => [d[0], gap(d)])
      .filter(([name, n]) => name && Number.isFinite(n))
      .sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  if (view === "compliance")
    return biggest(DB.compliance?.depts || [], (d) => d[1] - d[2]);
  if (view === "conversion")
    return biggest(DB.conversion?.depts || [], (d) => d[7] - d[9]);
  return null;
}
/* Correct page, correct department, already expanded; dates are left alone. */
function octaOpenDepartment(view, dept) {
  if (dept) {
    if (view === "compliance") compExpanded[dept] = true;
    if (view === "conversion") CONV_OPEN.depts[dept] = true;
    if (view === "advised") advDeptExpanded[dept] = true;
  }
  go(view);
  const refill = {
    compliance: () => fillComplianceTables(),
    conversion: () => fillConversionTable(),
  }[view];
  let tries = 0;
  const settle = () => {
    if (state.view !== view) return;
    const name = dept || worstDepartment(view);
    if (!name) {
      if (++tries < 16) setTimeout(settle, 250);
      return;
    }
    if (!dept) {
      if (view === "compliance") compExpanded[name] = true;
      if (view === "conversion") CONV_OPEN.depts[name] = true;
      refill?.();
    }
    const row = [
      ...document.querySelectorAll("#view-" + view + " tbody tr"),
    ].find((r) => r.cells[0]?.textContent.includes(name));
    row?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  };
  setTimeout(settle, 200);
}
function ruleDrill(rule) {
  const a = (rule.actions || [])[0];
  if (!a) return;
  if (a.kind === "view")
    return octaOpenDepartment(a.target, rule.dept || worstDepartment(a.target));
  return openModal(a.target);
}
const RULE_ROWS = [];
function ruleRowOpen(i) {
  if (RULE_ROWS[i]) ruleDrill(RULE_ROWS[i]);
}
function ruleRowAttrs(rule) {
  if (!(rule.actions || []).length) return "";
  RULE_ROWS.push(rule);
  return (
    ' style="cursor:pointer" onclick="ruleRowOpen(' +
    (RULE_ROWS.length - 1) +
    ')"'
  );
}
/* A page's insight rows. With nothing to say the block does not show: never an empty red heading. */
function pageInsightBlock(title, families) {
  if (P.config.targetApproved !== true || typeof OCTARules === "undefined")
    return "";
  const fired = (unitRuleResult(ACTIVE_UNIT).fired || []).filter((r) =>
    families.includes(r.family),
  );
  if (!fired.length) return "";
  return (
    '<div class="actions-block"><div class="sec-title" style="margin:0 0 10px"><h2 style="color:var(--red)">' +
    title +
    '</h2><div class="rule"></div></div><div class="queue">' +
    fired
      .map(
        (r, i) =>
          '<div class="q-item ' +
          (r.severity === "RED" ? "sev-red" : "sev-amber") +
          '"' +
          ruleRowAttrs(r) +
          '><div class="q-num">' +
          (i + 1) +
          '</div><div class="q-body"><div class="q-t">' +
          octaText(r.headline) +
          '</div><div class="q-d">' +
          octaText(r.detail) +
          "</div></div></div>",
      )
      .join("") +
    "</div></div>"
  );
}

/* ---------------- COMPLIANCE ---------------- */

/* Page filters: one selection per page. Tiles, charts, tables and lists read the same rows. */
const PAGE_FILTER_IDS = {
  compliance: ["cf-dept", "cf-doctor"],
  conversion: ["conv-dept", "conv-doctor"],
  pipeline: ["pipe-dept", "pipe-doctor", "pipe-age", "pipe-chal"],
  slm: ["slm-dept", "slm-doctor", "slm-slm"],
  payorwise: ["pw-dept", "pw-doctor"],
};
const PAGE_FILTER_STATE = {};
function pf(id) {
  const el = document.getElementById(id);
  if (el?.tagName === "SELECT") return el.value || "";
  return PAGE_FILTER_STATE[state.view]?.[id] || "";
}
const sumOf = (rows, read) =>
  rows.length && rows.every((r) => Number.isFinite(read(r)))
    ? rows.reduce((n, r) => n + read(r), 0)
    : null;
const pctOf = (n, d) => (Number.isFinite(n) && d ? (n / d) * 100 : null);
const round1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const FILTERED_TREND = "monthly history is unit-wide; clear the page filter";
/* The Compliance rows behind the page filters. A coordinator's own captures count against each
   of that coordinator's doctors' billed once, as the coordinator table reads. */
/* PRD:419. With a page filter set a tile is the server's, counted from the same rows as the page's tables.
   Tables and charts still narrow from the rows they already hold; nothing is summed here for a tile. */
const CARD_READS = new WeakMap();
function serverCards(view, filter) {
  const payload = P;
  const reads = CARD_READS.get(payload) || new Map();
  CARD_READS.set(payload, reads);
  const key = view + JSON.stringify(filter);
  if (!reads.has(key)) {
    reads.set(key, { pending: true });
    const done = (cards) => {
      reads.set(key, { cards: cards || {} });
      if (state.view !== view || payload !== P) return;
      rendered[view] = false;
      go(view, { noPush: true, keepScroll: true });
    };
    if (window.OCTA?.sectionCards)
      window.OCTA.sectionCards(view, filter).then(done, () => done(null));
    else reads.set(key, { cards: {} });
  }
  const read = reads.get(key);
  return read.pending
    ? new Proxy({}, { get: () => PENDING })
    : new Proxy(read.cards, { get: (t, k) => t[k] ?? null });
}
const onlySet = (filter) =>
  Object.fromEntries(Object.entries(filter).filter(([, v]) => v));
function complianceView() {
  const r = DB.compliance;
  const dept = pf("cf-dept"),
    doc = pf("cf-doctor");
  // Several departments or doctors ticked: tiles, tables and charts are about all of them together.
  const many = COMP_DEPTS.length > 1 ? COMP_DEPTS : null;
  const docs = COMP_DOCS.length > 1 ? COMP_DOCS : null;
  if (!dept && !doc && !many && !docs) return r;
  const inDept = (d) => (many ? many.includes(d) : !dept || d === dept);
  const inDoc = (n) => (docs ? docs.includes(n) : !doc || n === doc);
  const tiles = serverCards(
    "compliance",
    onlySet({
      department: many ? "" : dept,
      departments: many ? JSON.stringify(many) : "",
      doctor: docs ? "" : doc,
      doctors: docs ? JSON.stringify(docs) : "",
    }),
  );
  const coordinators = r.coordinators.filter(
    (x) => inDept(x[1]) && inDoc(x[2]),
  );
  const deptDoctors = {};
  Object.entries(r.deptDoctors).forEach(([d, rows]) => {
    if (!inDept(d)) return;
    const kept = rows.filter((x) => inDoc(x[0]));
    if (kept.length) deptDoctors[d] = kept;
  });
  const depts =
    doc || docs
      ? Object.entries(deptDoctors).map(([d, rows]) => [
          d,
          sumOf(rows, (x) => x[1]),
          sumOf(rows, (x) => x[2]),
          sumOf(rows, (x) => x[3]),
          sumOf(rows, (x) => x[4]),
        ])
      : r.depts.filter((d) => inDept(d[0]));
  return {
    ...r,
    filtered: true,
    billed: tiles.billed,
    captured: tiles.captured,
    matched: tiles.matched,
    rate: tiles.rate,
    emrOctaSplit: { emr: tiles.emr, octa: tiles.octa },
    depts,
    deptDoctors,
    coordinators,
  };
}
/* A segment opens its source's captured patients; the rest of the card opens them all, as the bar counts them. */
function openSourceSplit(event) {
  const source = event?.target?.closest?.("[data-source]")?.dataset?.source;
  return window.octaList?.("captured", {
    pageCohort: "all",
    title: source
      ? (source === "OCTA" ? "Vision AI" : source) + " captured"
      : "Captured by source",
    ...(source ? { capturedSource: source } : {}),
    ...compListScope(),
  });
}
/* The page's department and doctor filters, as a list narrows by them: one or several. */
function compListScope() {
  const depts = compDeptsChosen(),
    docs = compDocsChosen();
  return {
    ...(depts.length === 1 ? { deptLabel: depts[0] } : {}),
    ...(depts.length > 1 ? { deptLabels: JSON.stringify(depts) } : {}),
    ...(docs.length === 1 ? { doctorLabel: docs[0] } : {}),
    ...(docs.length > 1 ? { doctorLabels: JSON.stringify(docs) } : {}),
  };
}
/* Compliance Rate tile: the change against the previous period's compliance over the same days
   (the Command Center card's comparison; last month under MoM). A department, doctor or
   coordinator filter has no such figure, so it says so rather than compare unlike things. */
function complianceVsLast(r) {
  const card = (CMD_KPIS || []).find((k) => k.key === "compliance");
  const word = "vs " + octaCompareWord();
  if (card?.previousValue === PENDING)
    return '<span class="note">' + word + " " + PENDING + "</span>";
  const prev = card?.previousValue;
  // The card's unrounded figure for the same window; the tile's own (1 dp) otherwise.
  const curr = Number.isFinite(card?.currentValue) ? card.currentValue : r.rate;
  if (r.filtered || !Number.isFinite(prev) || !Number.isFinite(curr))
    return '<span class="note">' + word + ": Not available</span>";
  const d = curr - prev;
  const flat = Math.abs(d) < 0.005;
  return (
    '<span class="' +
    (flat ? "delta-flat" : d > 0 ? "delta-good" : "delta-bad") +
    '"' +
    (card.comparisonLabel
      ? ' title="Compared with ' + octaText(card.comparisonLabel) + '"'
      : "") +
    ">" +
    (flat ? "→" : d > 0 ? "▲" : "▼") +
    " " +
    octaPpText(Math.abs(d)) +
    " " +
    word +
    "</span>"
  );
}
/* A count card against the previous period over the same days (the Compliance card's own previous
   window). Up is good for every count here. Filtered figures have no such comparison: nothing shows. */
function compCountVsLast(curr, prev, filtered) {
  if (filtered || !Number.isFinite(curr) || !Number.isFinite(prev) || !prev)
    return "";
  const d = ((curr - prev) / prev) * 100;
  const flat = Math.abs(d) < 0.05;
  return (
    '<span class="' +
    (flat ? "delta-flat" : d > 0 ? "delta-good" : "delta-bad") +
    '">' +
    (flat ? "→" : d > 0 ? "▲" : "▼") +
    " " +
    octaFixed(Math.abs(d), 1) +
    "% vs " +
    octaText(octaCompareWord()) +
    "</span>"
  );
}
/* Vision AI share of captured against the previous period, in points. */
function compShareVsLast(r, octaPct) {
  const card = (CMD_KPIS || []).find((k) => k.key === "compliance");
  // All captures last period (the card's numerator is now only the billed visits captured).
  const prevCap = card?.previousCaptured,
    prevEmr = card?.emrPrevious;
  if (
    r.filtered ||
    !Number.isFinite(octaPct) ||
    !Number.isFinite(prevCap) ||
    !prevCap ||
    !Number.isFinite(prevEmr)
  )
    return "";
  const d = octaPct - (1 - prevEmr / prevCap) * 100;
  const flat = Math.abs(d) < 0.005;
  return (
    '<span class="' +
    (flat ? "delta-flat" : d > 0 ? "delta-good" : "delta-bad") +
    '">' +
    (flat ? "→" : d > 0 ? "▲" : "▼") +
    " " +
    octaPpText(Math.abs(d)) +
    " vs " +
    octaText(octaCompareWord()) +
    "</span>"
  );
}
/* The Compliance patient list: captured but not billed, or billed but not captured, under the
   page's department and doctor filters (review 2026-12-01). */
function openCompPatientList(side) {
  return window.octaList?.(
    side === "billedNotCap" ? "billedNotCap" : "capNotBilled",
    {
      title: "Patient list",
      sub: "",
      patientList: true,
      ...compListScope(),
    },
  );
}
function renderCompliance() {
  const r = complianceView();
  const octaPct = ratioPct(r.emrOctaSplit.octa, r.captured);
  const emrPct = ratioPct(r.emrOctaSplit.emr, r.captured);
  const card = (CMD_KPIS || []).find((k) => k.key === "compliance");
  document.getElementById("view-compliance").innerHTML =
    `<div class="pit-panel">
  <div class="grid g-kpi comp-cards" style="margin-top:16px">
    <div class="ucard"><div class="u-lbl">OPD Billed <span class="info" tabindex="0" data-tip="OPD consults billed in HIS during the window.">i</span></div><div class="u-val">${fmtIN(r.billed)}</div><div class="u-sub">${compCountVsLast(r.billed, card?.previousDenominator, r.filtered)}</div></div>
    <div class="ucard teal"><div class="u-lbl">Prescription Capture <span class="info" tabindex="0" data-tip="Prescription capture = billed OPD visits with a prescription captured for the same patient, date and doctor ÷ OPD billed × 100. It can't pass 100%: a capture with no bill counts under Captured, not billed. The figure in brackets is the billed visits captured.">i</span></div><div class="u-val">${fmtIN(r.rate, "<small>%</small>")} <small class="u-count">(${fmtIN(r.matched)})</small></div><div class="u-sub">${complianceVsLast(r)}</div></div>
    <div class="ucard teal" style="cursor:pointer" onclick="openSourceSplit(event)"><div class="u-lbl">Vision AI vs EMR <span class="info" tabindex="0" data-tip="How the captured prescriptions came in: Vision AI or direct EMR entry.">i</span></div>
      ${octaPct == null || emrPct == null ? '<div class="u-val">Not available</div>' : `<div class="split-kpi" aria-hidden="true"><div class="split-seg octa" data-source="OCTA" style="width:${octaPct}%"></div><div class="split-seg emr" data-source="EMR" style="width:${emrPct}%"></div></div><div class="split-legend"><span class="lg-item" data-source="OCTA"><i class="dot-octa"></i>Vision AI · ${fmtIN(r.emrOctaSplit.octa)}</span><span class="lg-item" data-source="EMR"><i class="dot-emr"></i>EMR · ${fmtIN(r.emrOctaSplit.emr)}</span></div><div class="u-val split-val" data-source="OCTA">${fmtIN(octaPct, "<small>% Vision AI</small>")}</div><div class="u-sub" data-source="EMR">EMR ${octaPctText(emrPct)} ${compShareVsLast(r, octaPct)}</div>`}</div>
    <div class="ucard"><div class="u-lbl">Captured, not billed <span class="info" tabindex="0" data-tip="Prescriptions captured with no OPD bill in HIS for the same patient, date and doctor. Revenue leakage = this count × the standard consultation charge (the average consultation tariff on this list).">i</span></div><div class="u-val" id="recon-capnotbilled">…</div><div class="u-sub">100% via Vision AI</div><div class="u-val2" id="recon-leakage">…</div><button type="button" class="mx-action comp-list-btn" onclick="openCompPatientList('capNotBilled')">View patient list →</button></div>
  </div>
  ${diagPanel("compliance")}
  </div>

  <div class="ct-span trend-panel" id="ct-span" style="display:none"></div>
  <div class="comp-trend-grid trend-panel" style="display:none">
    <div class="ucard"><div class="u-lbl">OPD Billed</div><div class="tcard-box"><canvas id="ct-billed"></canvas></div><div class="u-sub">${octaText(octaWindowText(P.meta.window.label))}</div></div>
    <div class="ucard teal"><div class="u-lbl">OPD Captured</div><div class="tcard-box"><canvas id="ct-captured"></canvas></div><div class="u-sub">via Vision AI and EMR</div></div>
    <div class="ucard amber"><div class="u-lbl">Prescription Capture %</div><div class="tcard-box"><canvas id="ct-rate"></canvas></div><div class="u-sub">billed visits captured ÷ billed</div></div>
    <div class="ucard teal"><div class="u-lbl">Vision AI share of captured %</div><div class="tcard-box"><canvas id="ct-octa"></canvas></div><div class="u-sub">Vision AI vs EMR source</div></div>
    <div class="ucard red"><div class="u-lbl">Capture, not billed</div><div class="tcard-box"><canvas id="ct-cnb"></canvas></div><div class="u-sub">recoverable leakage</div></div>
    <div class="ucard"><div class="u-lbl">Billed, not captured</div><div class="tcard-box"><canvas id="ct-bnc"></canvas></div><div class="u-sub">missed digitisation</div></div>
  </div>

  <div class="sec-title"><h2>Detailed Compliance Report</h2><div class="rule"></div></div>
  <div class="tbl-actionbar"><button class="mx-action lg" type="button" disabled aria-disabled="true" title="Email is switched on once it has been tested">✉ Alert a department's SLM · coming soon</button></div>
  <div class="kpi-matrix-wrap"><table class="matrix-tbl comp-tbl" id="tbl-comp-dept"><thead><tr>${compSortHead("dept")}</tr></thead><tbody></tbody></table></div>

  <div class="sec-title"><h2>Coordinator Compliance Report</h2><div class="rule"></div></div>
  <div class="kpi-matrix-wrap"><table class="matrix-tbl comp-tbl" id="tbl-comp-coord"><thead><tr>${compSortHead("coord")}</tr></thead><tbody></tbody></table></div>`;
  const CT_LABELS = r.trend.labels;
  const ctChart = (id, series, color, pct, unavailableReason) => {
    const t = trendAgg(CT_LABELS, series);
    return makeChart(id, {
      unavailableReason,
      type: "line",
      data: {
        labels: t.labels,
        datasets: [
          {
            data: t.series,
            borderColor: color,
            backgroundColor: "rgba(40,57,95,.06)",
            fill: true,
            tension: 0.35,
            pointRadius: 2,
            pointBackgroundColor: color,
          },
        ],
      },
      options: {
        layout: { padding: { bottom: 2 } },
        plugins: { legend: { display: false }, tooltip: { enabled: true } },
        scales: {
          y: {
            ticks: {
              font: { size: 9 },
              maxTicksLimit: 4,
              callback: (v) => (pct ? v + "%" : fmtIN(v)),
            },
          },
          x: {
            grid: { display: false },
            ticks: {
              font: { size: 8 },
              color: "#647491",
              autoSkip: false,
              maxRotation: 52,
              minRotation: 52,
            },
          },
        },
        maintainAspectRatio: false,
      },
    });
  };
  const cs = document.getElementById("ct-span");
  if (cs) cs.innerHTML = periodSpanText(CT_LABELS);
  const unitWide = (series) => (r.filtered ? [] : series || []);
  ctChart(
    "ct-billed",
    unitWide(r.trend.billed),
    C.navy2,
    false,
    FILTERED_TREND,
  );
  ctChart(
    "ct-captured",
    unitWide(r.trend.captured),
    "#0566ff",
    false,
    FILTERED_TREND,
  );
  ctChart(
    "ct-rate",
    unitWide(r.trend.capture),
    "#e0a800",
    true,
    FILTERED_TREND,
  );
  // Read by the Compliance section, by month; a failed or blocked read says why.
  const trendReason = (key) =>
    r.filtered
      ? FILTERED_TREND
      : P.meta.unavailable?.[key]?.reason || "not loaded yet";
  ctChart(
    "ct-octa",
    unitWide(r.trend.octaShare),
    "#0566ff",
    true,
    trendReason("trendOctaShare"),
  );
  ctChart(
    "ct-cnb",
    unitWide(r.trend.capNotBilled),
    "#f94839",
    false,
    trendReason("trendCapNotBilled"),
  );
  ctChart(
    "ct-bnc",
    unitWide(r.trend.billedNotCap),
    C.navy3,
    false,
    trendReason("trendBilledNotCap"),
  );
  fillComplianceTables();
  fillReconCounts();
}
/* Revenue leakage at a standard consultation charge (review 2026-12-01): every captured-but-not-billed
   prescription counts at the list's average consultation tariff, so a doctor with no tariff on file is
   still counted rather than left out. */
function standardLeakage(s) {
  const total = s?.total,
    amount = s?.amount;
  const priced = Number.isFinite(total)
    ? total - (Number(s?.amountUnpriced) || 0)
    : null;
  if (!Number.isFinite(amount) || !priced || priced <= 0) return null;
  return (amount / priced) * total;
}
/* The card counts its own list under the page's filters, so the card and its patient list agree. */
function fillReconCounts() {
  const leak = document.getElementById("recon-leakage");
  const count = document.getElementById("recon-capnotbilled");
  if (typeof window.OCTA?.listSummary !== "function") return;
  const put = (el, t) => {
    if (!el?.isConnected) return;
    el.textContent = t;
    el.classList?.toggle?.("octa-na", /not available/i.test(t));
  };
  window.OCTA.listSummary("capNotBilled", compListScope()).then(
    (s) => {
      put(count, Number.isFinite(s?.total) ? fmtIN(s.total) : "Not available");
      const v = standardLeakage(s);
      put(
        leak,
        v == null
          ? "Revenue leakage not available"
          : diagMoney(v / 1e5) + " revenue leakage",
      );
    },
    () => {
      put(count, "Not available");
      put(leak, "Revenue leakage not available");
    },
  );
}
let compExpanded = {};
let coordExpanded = {};
function toggleCoord(name) {
  coordExpanded[name] = !coordExpanded[name];
  fillComplianceTables();
}
/* Doctor row: that doctor's missed prescriptions, the compliance gap itself: OPD visits billed in HIS
   with no prescription captured (KPI sheet K07), not the admission reconciliation. */
function openMissedPrescriptions(doctor) {
  return window.octaList?.("billedNotCap", {
    doctorLabel: doctor,
    title: "Missed prescriptions — " + doctor,
    sub: "This doctor's OPD visits billed with no prescription captured",
  });
}
const compPct = (matched, billed) =>
  // Unrounded: every display goes through octaPctText (2 dp), so 49.6% never reads 50%.
  billed && Number.isFinite(matched) ? (matched / billed) * 100 : null;
function toggleCompDept(dept) {
  compExpanded[dept] = !compExpanded[dept];
  fillComplianceTables();
}
/* OCTA/EMR split-only cell (no bar) */
function splitOnlyCell(captured, name, emr) {
  return Number.isFinite(emr) && Number.isFinite(captured)
    ? "<span>EMR " +
        fmtIN(emr) +
        " · Vision AI " +
        fmtIN(captured - emr) +
        "</span>"
    : '<span class="note">Not available</span>';
}
/* compliance % as coloured text (no bar) */
function compPctText(p) {
  return "<span>" + octaPctText(p) + "</span>";
}
/* Both tables sort by any figure column, as Power BI does; most contribution first by default. */
const COMP_SORT = {
  dept: { key: "share", dir: "desc" },
  coord: { key: "captured", dir: "desc" },
};
const COMP_COLS = {
  dept: [
    ["name", "Department"],
    ["billed", "Billed"],
    ["captured", "Captured"],
    ["rate", "Compliance %"],
    ["octa", "Vision AI / EMR split"],
    ["share", "Share of OPD"],
  ],
  coord: [
    ["name", "Coordinator"],
    ["depts", "Depts"],
    ["doctors", "Doctors"],
    ["captured", "Captured"],
    ["volume", "% of volume handled"],
  ],
};
function compSortHead(table) {
  const sort = COMP_SORT[table];
  return COMP_COLS[table]
    .map(([key, label], i) => {
      const on = sort.key === key;
      return (
        "<th" +
        (i === 0 ? ' style="text-align:left"' : "") +
        ' class="comp-sort' +
        (on ? " on" : "") +
        '" role="button" tabindex="0" aria-sort="' +
        (on ? (sort.dir === "asc" ? "ascending" : "descending") : "none") +
        '" onclick="compSortBy(\'' +
        table +
        "','" +
        key +
        "')\" onkeydown=\"if(event.key==='Enter')this.click()\">" +
        label +
        ' <span class="sort-mark">' +
        (on ? (sort.dir === "asc" ? "▲" : "▼") : "↕") +
        "</span></th>"
      );
    })
    .join("");
}
function compSortBy(table, key) {
  const sort = COMP_SORT[table];
  sort.dir =
    sort.key === key
      ? sort.dir === "desc"
        ? "asc"
        : "desc"
      : key === "name"
        ? "asc"
        : "desc";
  sort.key = key;
  document
    .querySelectorAll("#tbl-comp-" + table + " thead tr")
    .forEach((tr) => (tr.innerHTML = compSortHead(table)));
  fillComplianceTables();
}
const compSorted = (rows, table) => {
  const { key, dir } = COMP_SORT[table];
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key],
      y = b[key];
    if (key === "name") return sign * String(x).localeCompare(String(y));
    const nx = Number.isFinite(x),
      ny = Number.isFinite(y);
    if (!nx || !ny) return nx === ny ? 0 : nx ? -1 : 1;
    return sign * (x - y);
  });
};
function fillComplianceTables() {
  const r = complianceView();
  const unitBilled = DB.compliance.billed;
  // Compliance = billed visits with a matching capture ÷ billed (review 2026-12-01): never over 100%.
  const row = (name, b, c, emr, m) => ({
    name,
    billed: b,
    captured: c,
    emr,
    matched: m,
    rate: compPct(m, b),
    octa: Number.isFinite(emr) && c ? ((c - emr) / c) * 100 : null,
    share: Number.isFinite(b) && unitBilled ? (b / unitBilled) * 100 : null,
  });
  const cells = (x) =>
    `<td>${fmtIN(x.billed)}</td><td>${fmtIN(x.captured)}</td><td>${compPctText(x.rate)}</td><td>${splitOnlyCell(x.captured, x.name, x.emr)}</td><td>${Number.isFinite(x.share) ? octaFixed(x.share, 2) + "%" : "—"}</td>`;
  const depts = compSorted(
    r.depts.map(([d, b, c, emr, m]) => row(d, b, c, emr, m)),
    "dept",
  );
  let html = "";
  depts.forEach((x) => {
    const d = x.name;
    const hasDocs = r.deptDoctors[d];
    const caret = hasDocs
      ? `<span class="mx-caret">${compExpanded[d] ? "▾" : "▸"}</span> `
      : '<span style="display:inline-block;width:24px"></span>';
    html += `<tr class="matrix-row"${hasDocs ? ` onclick="toggleCompDept('${octaText(octaArg(d))}')"` : ""}><td style="text-align:left">${caret}${octaText(d)}</td>${cells(x)}</tr>`;
    if (hasDocs && (compExpanded[d] || r.filtered))
      html += compSorted(
        r.deptDoctors[d].map(([doc, db, dc, de, dm]) =>
          row(doc, db, dc, de, dm),
        ),
        "dept",
      )
        .map(
          (y) =>
            `<tr class="drill-row comp-drill"><td style="text-align:left;padding-left:34px">${octaText(y.name)}</td>${cells(y)}</tr>`,
        )
        .join("");
  });
  // Totals: the unit's own figures, or the shown rows added up under a filter.
  const total = r.filtered
    ? row(
        "Total",
        sumOf(depts, (x) => x.billed),
        sumOf(depts, (x) => x.captured),
        sumOf(depts, (x) => x.emr),
        sumOf(depts, (x) => x.matched),
      )
    : row("Total", r.billed, r.captured, r.emrOctaSplit?.emr, r.matched);
  const tb = document.querySelector("#tbl-comp-dept tbody");
  if (tb)
    tb.innerHTML =
      (html ||
        '<tr><td colspan="6" class="note">No records for this selection</td></tr>') +
      (depts.length
        ? `<tr class="total-row"><td style="text-align:left">Total</td>${cells(total)}</tr>`
        : "");
  // Coordinators: what each captured and their share of all captures shown. A coordinator serves
  // several doctors and a doctor several coordinators, so billed and compliance aren't theirs.
  const byCoordinator = new Map();
  r.coordinators.forEach((x) =>
    byCoordinator.set(x[0], [...(byCoordinator.get(x[0]) || []), x]),
  );
  const allCaptured = sumOf(r.coordinators, (x) => x[4]);
  const volume = (c) =>
    Number.isFinite(c) && allCaptured ? (c / allCaptured) * 100 : null;
  const coords = compSorted(
    [...byCoordinator.entries()].map(([co, list]) => {
      const captured = sumOf(list, (x) => x[4]);
      return {
        name: co,
        list,
        depts: new Set(list.map((x) => x[1])).size,
        doctors: new Set(list.map((x) => x[1] + "\u0000" + x[2])).size,
        captured,
        volume: volume(captured),
      };
    }),
    "coord",
  );
  const tc = document.querySelector("#tbl-comp-coord tbody");
  if (!tc) return;
  tc.innerHTML = coords.length
    ? coords
        .map((x) => {
          const open = !!coordExpanded[x.name];
          let out = `<tr class="matrix-row" onclick="toggleCoord('${octaText(octaArg(x.name))}')"><td style="text-align:left"><span class="mx-caret">${open ? "▾" : "▸"}</span> ${octaText(x.name)}</td><td>${fmtIN(x.depts)}</td><td>${fmtIN(x.doctors)}</td><td>${fmtIN(x.captured)}</td><td>${octaPctText(x.volume)}</td></tr>`;
          // Opened: a department → doctor matrix under the coordinator's name, as the Reports tables
          // are (owner 2026-12-07). Names stay in the first column; the figure columns hold figures.
          if (open) {
            const byDept = new Map();
            x.list.forEach((row) =>
              byDept.set(row[1], [...(byDept.get(row[1]) || []), row]),
            );
            out += [...byDept.entries()]
              .map(([d, rows]) => ({
                d,
                rows: [...rows].sort((a, b) => (b[4] ?? 0) - (a[4] ?? 0)),
                captured: sumOf(rows, (row) => row[4]),
              }))
              .sort((a, b) => (b.captured ?? 0) - (a.captured ?? 0))
              .map(
                (g) =>
                  `<tr class="drill-row comp-drill coord-dept"><td style="text-align:left;padding-left:34px">${octaText(g.d)}</td><td></td><td>${fmtIN(new Set(g.rows.map((row) => row[2])).size)}</td><td>${octaCell(g.captured)}</td><td>${octaPctText(volume(g.captured))}</td></tr>` +
                  g.rows
                    .map(
                      ([, , doc, , c]) =>
                        `<tr class="drill-row comp-drill coord-doc"><td style="text-align:left;padding-left:56px">${octaText(doc)}</td><td></td><td></td><td>${octaCell(c)}</td><td>${octaPctText(volume(c))}</td></tr>`,
                    )
                    .join(""),
              )
              .join("");
          }
          return out;
        })
        .join("") +
      `<tr class="total-row"><td style="text-align:left">Total</td><td>${fmtIN(new Set(r.coordinators.map((x) => x[1])).size)}</td><td>${fmtIN(new Set(r.coordinators.map((x) => x[1] + "\u0000" + x[2])).size)}</td><td>${fmtIN(allCaptured)}</td><td>${allCaptured ? "100%" : "—"}</td></tr>`
    : '<tr><td colspan="5" class="note">No records for this selection</td></tr>';
}
/* Action button → email the Department's/Doctor's SLM to lift compliance */

function emailComplianceSLM(department, line) {
  return window.octaRowEmail?.("SLM for " + department, { department, line });
}
let ALERT_PICK = { kind: "dept", ticked: new Set() };
/* Rows the alert can tick. With an approved target, those below it; without one, all, and says so. */
function alertRows(kind) {
  const r = complianceView();
  const card = CMD_KPIS.find((k) => k.key === "compliance");
  const target = card?.targetApproved === true ? card.target : null;
  const rows =
    kind === "coord"
      ? [
          ...new Map(
            r.coordinators.map((x) => [x[0] + "\u0000" + x[1], [x[0], x[1]]]),
          ).values(),
        ].map(([co, d]) => {
          const list = r.coordinators.filter((x) => x[0] === co && x[1] === d);
          const billed = sumOf(
            [...new Map(list.map((x) => [x[2], x[3]])).values()],
            (v) => v,
          );
          const captured = sumOf(list, (x) => x[4]);
          return {
            id: co + "\u0000" + d,
            label: co + " · " + d,
            department: d,
            p: compPct(captured, billed),
            line:
              "Coordinator " +
              co +
              " (" +
              d +
              "): " +
              fmtIN(captured) +
              " captured of " +
              fmtIN(billed) +
              " doctors' billed",
          };
        })
      : r.depts.map(([d, b, c, , m]) => ({
          id: d,
          label: d,
          department: d,
          p: compPct(m, b),
          line: d + ": " + fmtIN(c) + " captured of " + fmtIN(b) + " billed",
        }));
  const below =
    target == null ? rows : rows.filter((x) => x.p != null && x.p < target);
  return {
    target,
    rows: below
      .sort((a, b) => (a.p ?? 101) - (b.p ?? 101))
      .map((x) => ({
        ...x,
        line: x.line + ", " + octaPctText(x.p) + " compliance",
      })),
  };
}
function alertBody() {
  const { kind, ticked } = ALERT_PICK;
  const { rows, target } = alertRows(kind);
  const word = kind === "coord" ? "coordinators" : "departments";
  document.getElementById("m-body").innerHTML =
    '<div class="ca-note">' +
    (target == null
      ? "No approved target yet, so every one is listed, lowest compliance first."
      : "Below the " + target + "% target, lowest compliance first.") +
    ' <button type="button" class="mx-action" onclick="alertSelectAll()">Select All</button> <button type="button" class="btn-primary" onclick="alertPrepare()">Review emails →</button> <span id="alert-note" role="status"></span></div>' +
    (rows.length
      ? '<div class="ca-list">' +
        rows
          .map(
            (x, i) =>
              '<label class="ca-row"><div class="ca-main"><input type="checkbox" onchange="alertToggle(' +
              i +
              ')"' +
              (ticked.has(x.id) ? " checked" : "") +
              "> <b>" +
              octaText(x.label) +
              '</b></div><div class="ca-right">' +
              compPctText(x.p) +
              "</div></label>",
          )
          .join("") +
        "</div>"
      : '<div class="note">All ' + word + " on target</div>");
}
function alertToggle(i) {
  const x = alertRows(ALERT_PICK.kind).rows[i];
  if (!x) return;
  if (ALERT_PICK.ticked.has(x.id)) ALERT_PICK.ticked.delete(x.id);
  else ALERT_PICK.ticked.add(x.id);
}
/* Ticks only the rows showing. Selection alone never sends anything. */
function alertSelectAll() {
  alertRows(ALERT_PICK.kind).rows.forEach((x) => ALERT_PICK.ticked.add(x.id));
  alertBody();
}
/* One personalised draft per SLM, each with only that SLM's ticked rows, for the sender to send. */
function alertPrepare() {
  const items = alertRows(ALERT_PICK.kind)
    .rows.filter((x) => ALERT_PICK.ticked.has(x.id))
    .map((x) => ({ department: x.department, line: x.line }));
  if (!items.length) {
    settingNote("alert-note", "Tick at least one.");
    return;
  }
  closeModal();
  return window.octaAlert?.(
    ALERT_PICK.kind === "coord" ? "alertCoordinator" : "alertDepartment",
    items,
  );
}

/* top-of-table action: tick departments or coordinators below target, then alert their SLMs */
function openComplianceAction(kind) {
  ALERT_PICK = { kind, ticked: new Set() };
  document.getElementById("m-title").textContent =
    kind === "coord" ? "Alert a coordinator's SLM" : "Alert a department's SLM";
  document.getElementById("m-sub").textContent =
    "Pick the " +
    (kind === "coord" ? "coordinator" : "department") +
    " below target and send the SLM a compliance alert";
  alertBody();
  document.getElementById("modal-veil").classList.add("on");
}

/* ---------------- CONVERSION ---------------- */
/* funnel-step footer: target line + vs-last-month delta (pp for %, count otherwise) */
function fstepFoot(o) {
  // A row with no figure only made every funnel card taller.
  const rows = [];
  // Extra [label, value html] rows, first, under the same rule as Target (review 2026-12-03).
  for (const [label, value] of o.extra || [])
    if (value)
      rows.push(
        `<div class="fs-fl"><span class="ffk">${label}</span><span class="ffv">${value}</span></div>`,
      );
  const missing = /Not available/.test(String(o.metaVal ?? "Not available"));
  if (o.metaLabel && !missing)
    rows.push(
      `<div class="fs-fl"><span class="ffk">${o.metaLabel}</span><span class="ffv">${o.metaVal}</span></div>`,
    );
  // The Admin-approved benchmark for this stage, coloured by whether the figure meets it.
  if (Number.isFinite(o.target)) {
    const met = Number.isFinite(o.curr)
      ? o.goodDir === "down"
        ? o.curr <= o.target
        : o.curr >= o.target
      : null;
    rows.push(
      `<div class="fs-fl"><span class="ffk">Target</span><span class="ffv ${met === null || o.plainTarget ? "" : met ? "delta-good" : "delta-bad"}">${o.goodDir === "down" ? "≤" : ""}${octaPctText(o.target)}</span></div>`,
    );
  }
  // Last full month from the page's own monthly history (rates only: a window's count against a
  // whole month's would mislead). Up is good unless the stage reads lower-is-better.
  if (Number.isFinite(o.prev) && Number.isFinite(o.curr)) {
    const d = o.curr - o.prev;
    const flat = Math.abs(d) < 0.05;
    const good = o.goodDir === "down" ? d < 0 : d > 0;
    rows.push(
      `<div class="fs-fl"><span class="ffk">vs last month</span><span class="ffv delta-${flat ? "flat" : good ? "good" : "bad"}">${flat ? "→" : d > 0 ? "▲" : "▼"} ${octaPpText(Math.abs(d))}</span></div>`,
    );
  }
  return rows.length ? '<div class="fs-foot">' + rows.join("") + "</div>" : "";
}
/* The month before the window's last month, from a 13-month series ending in that month. */
function lastMonthOf(series) {
  return Array.isArray(series) && series.length > 1
    ? series[series.length - 2]
    : null;
}
/* A funnel stage's approved target in percent (Settings → Targets), or null. */
function funnelTarget(name) {
  const value = approvedRuleConfig(ACTIVE_UNIT)?.[name];
  return Number.isFinite(value) ? value * 100 : null;
}
/* ---- Compliance: several departments and several doctors at once (review 2026-12-01) ---- */
/* One panel for every multi-select filter: search from the first letter, tick several, Apply. */
function msPanelHtml(key, names, ticked) {
  const a = octaText(octaArg(key));
  return (
    '<input type="search" class="gf-sel ms-search" placeholder="Search" aria-label="Search" oninput="msSearch(this)">' +
    '<div class="dp-row"><button type="button" class="mx-action" onclick="msTickAll(\'' +
    a +
    '\',true)">Select all</button> <button type="button" class="mx-action" onclick="msTickAll(\'' +
    a +
    "',false)\">Clear</button></div>" +
    '<div class="dept-list">' +
    (names.length
      ? names
          .map(
            (n) =>
              '<label><input type="checkbox" value="' +
              octaText(n) +
              '"' +
              (ticked.has(n) ? " checked" : "") +
              "> " +
              octaText(n) +
              "</label>",
          )
          .join("")
      : '<span class="note">Nothing to choose for this selection</span>') +
    "</div>" +
    '<div class="dp-row"><button type="button" class="btn" onclick="msApply(\'' +
    a +
    '\')">Apply</button> <button type="button" class="mx-action" onclick="msToggle(\'' +
    a +
    "',false)\">Close</button></div>"
  );
}
/* Names narrow as the user types, from the first letter. */
function msSearch(input) {
  const q = String(input?.value || "")
    .trim()
    .toLowerCase();
  input
    ?.closest?.(".dept-panel")
    ?.querySelectorAll(".dept-list label")
    .forEach((l) => {
      l.hidden = !!q && !l.textContent.toLowerCase().includes(q);
    });
}
/* Select all ticks what the search shows; Clear unticks the same. */
function msTickAll(key, on) {
  document
    .querySelectorAll("#" + key + "-panel .dept-list label:not([hidden]) input")
    .forEach((i) => (i.checked = on));
}
const compDeptNames = () =>
  [...new Set((DB.compliance.depts || []).map((d) => d[0]))].sort();
const compDeptsChosen = () =>
  COMP_DEPTS.length ? COMP_DEPTS : [pf("cf-dept")].filter(Boolean);
/* The doctor list follows the departments chosen: Cardiology shows Cardiology's doctors. */
function compDoctorNames() {
  const depts = compDeptsChosen();
  const all = DB.compliance.deptDoctors || {};
  const names = new Set();
  Object.entries(all).forEach(([d, rows]) => {
    if (depts.length && !depts.includes(d)) return;
    rows.forEach((x) => names.add(x[0]));
  });
  return [...names].sort();
}
const compDocsChosen = () =>
  COMP_DOCS.length ? COMP_DOCS : [pf("cf-doctor")].filter(Boolean);
/* Conversion doctors and SLM departments and doctors: several at once, as on Compliance (owner 2026-12-05). */
let CONV_DOCS = [];
let SLM_DEPTS = [];
let SLM_DOCS = [];
const listOr = (list, id) => (list.length ? list : [pf(id)].filter(Boolean));
const convDeptsChosen = () => listOr(CONV_DEPTS, "conv-dept");
const convDocsChosen = () => listOr(CONV_DOCS, "conv-doctor");
const slmDeptsChosen = () => listOr(SLM_DEPTS, "slm-dept");
const slmDocsChosen = () => listOr(SLM_DOCS, "slm-doctor");
/* No doctor chosen keeps every doctor. */
const inConvDoc = (name) => {
  const docs = convDocsChosen();
  return !docs.length || docs.includes(name);
};
/* The doctor list follows the departments chosen. */
function convDoctorNames() {
  const depts = convDeptsChosen();
  const names = new Set();
  Object.entries(DB.conversion.deptDoctors || {}).forEach(([d, rows]) => {
    if (depts.length && !depts.includes(d)) return;
    rows.forEach((x) => names.add(x[0]));
  });
  return [...names].sort();
}
const slmDeptNames = () =>
  [...new Set((DB.slm.reportDetail || []).map((r) => r[1]))].sort();
function slmDoctorNames() {
  const depts = slmDeptsChosen();
  return [
    ...new Set(
      (DB.slm.reportDetail || [])
        .filter((r) => !depts.length || depts.includes(r[1]))
        .map((r) => r[2]),
    ),
  ].sort();
}
/* One list into its hidden single select (one name) and the page's buttons, then the page redraws. */
function setMultiList(id, list) {
  const single = document.getElementById(id);
  if (single) single.value = list.length === 1 ? list[0] : "";
}
function setConvDocs(list) {
  CONV_DOCS = [...new Set(list)];
  setMultiList("conv-doctor", CONV_DOCS);
  syncConvDeptsButton();
  applyFilters();
}
function clearConvDocs() {
  CONV_DOCS = [];
  syncConvDeptsButton();
}
function setSlmDepts(list) {
  SLM_DEPTS = [...new Set(list)];
  setMultiList("slm-dept", SLM_DEPTS);
  // A doctor outside the departments now chosen no longer applies.
  const keep = new Set(slmDoctorNames());
  SLM_DOCS = slmDocsChosen().filter((n) => keep.has(n));
  setMultiList("slm-doctor", SLM_DOCS);
  syncSlmButtons();
  applyFilters();
}
function setSlmDocs(list) {
  SLM_DOCS = [...new Set(list)];
  setMultiList("slm-doctor", SLM_DOCS);
  syncSlmButtons();
  applyFilters();
}
function clearSlmDepts() {
  SLM_DEPTS = [];
  syncSlmButtons();
}
function clearSlmDocs() {
  SLM_DOCS = [];
  syncSlmButtons();
}
function syncSlmButtons() {
  const d = document.getElementById("slm-depts-btn");
  if (d) d.textContent = msButtonText(SLM_DEPTS, pf("slm-dept"), "departments");
  const o = document.getElementById("slm-docs-btn");
  if (o) o.textContent = msButtonText(SLM_DOCS, pf("slm-doctor"), "doctors");
}
function toggleConvDocs(force) {
  msToggle("conv-docs", force);
}
function toggleSlmDepts(force) {
  msToggle("slm-depts", force);
}
function toggleSlmDocs(force) {
  msToggle("slm-docs", force);
}
const MS_FILTERS = {
  "pw-depts": {
    names: () => pwDeptNames(),
    chosen: () => listOr(PW_DEPTS, "pw-dept"),
    set: (list) => setPwList("dept", list),
  },
  "pw-docs": {
    names: pwDoctorNames,
    chosen: () => listOr(PW_DOCS, "pw-doctor"),
    set: (list) => setPwList("doctor", list),
  },
  "conv-docs": {
    names: convDoctorNames,
    chosen: convDocsChosen,
    set: (list) => setConvDocs(list),
  },
  "slm-depts": {
    names: slmDeptNames,
    chosen: slmDeptsChosen,
    set: (list) => setSlmDepts(list),
  },
  "slm-docs": {
    names: slmDoctorNames,
    chosen: slmDocsChosen,
    set: (list) => setSlmDocs(list),
  },
  "cf-depts": {
    names: compDeptNames,
    chosen: compDeptsChosen,
    set: (list) => setCompDepts(list),
  },
  "cf-docs": {
    names: compDoctorNames,
    chosen: compDocsChosen,
    set: (list) => setCompDocs(list),
  },
};
function msToggle(key, force) {
  const panel = document.getElementById(key + "-panel");
  const btn = document.getElementById(key + "-btn");
  const spec = MS_FILTERS[key];
  if (!panel || !spec) return;
  const open = force ?? panel.style.display === "none";
  // One panel open at a time.
  if (open)
    Object.keys(MS_FILTERS)
      .filter((k) => k !== key)
      .forEach((k) => msToggle(k, false));
  panel.style.display = open ? "" : "none";
  btn?.setAttribute("aria-expanded", String(open));
  if (!open) return;
  panel.innerHTML = msPanelHtml(key, spec.names(), new Set(spec.chosen()));
  panel.querySelector(".ms-search")?.focus?.();
}
function msApply(key) {
  const spec = MS_FILTERS[key];
  if (!spec) return;
  const ticked = [
    ...document.querySelectorAll("#" + key + "-panel .dept-list input:checked"),
  ].map((i) => i.value);
  msToggle(key, false);
  // Every name ticked is the same as All.
  spec.set(ticked.length === spec.names().length ? [] : ticked);
}
let COMP_DEPTS = [];
let COMP_DOCS = [];
function clearCompDepts() {
  COMP_DEPTS = [];
  syncCompDeptsButton();
}
function clearCompDocs() {
  COMP_DOCS = [];
  syncCompDeptsButton();
}
function msButtonText(list, single, word) {
  return (
    (list.length > 1
      ? list.length + " " + word
      : list.length === 1
        ? list[0]
        : single || "All") + " ▾"
  );
}
function syncCompDeptsButton() {
  const b = document.getElementById("cf-depts-btn");
  if (b)
    b.textContent = msButtonText(
      COMP_DEPTS,
      document.getElementById("cf-dept")?.value,
      "departments",
    );
  const d = document.getElementById("cf-docs-btn");
  if (d)
    d.textContent = msButtonText(
      COMP_DOCS,
      document.getElementById("cf-doctor")?.value,
      "doctors",
    );
}
function setCompDepts(list) {
  COMP_DEPTS = [...new Set(list)];
  const single = document.getElementById("cf-dept");
  if (single) single.value = COMP_DEPTS.length === 1 ? COMP_DEPTS[0] : "";
  // A doctor outside the departments now chosen no longer applies.
  const keep = new Set(compDoctorNames());
  const docs = compDocsChosen().filter((n) => keep.has(n));
  COMP_DOCS = docs;
  const doc = document.getElementById("cf-doctor");
  if (doc) doc.value = docs.length === 1 ? docs[0] : "";
  syncCompDeptsButton();
  applyFilters();
}
function setCompDocs(list) {
  COMP_DOCS = [...new Set(list)];
  const single = document.getElementById("cf-doctor");
  if (single) single.value = COMP_DOCS.length === 1 ? COMP_DOCS[0] : "";
  syncCompDeptsButton();
  applyFilters();
}
function toggleCompDepts(force) {
  msToggle("cf-depts", force);
}
function toggleCompDocs(force) {
  msToggle("cf-docs", force);
}
function tickAllCompDepts(on) {
  msTickAll("cf-depts", on);
}
function applyCompDeptsPanel() {
  msApply("cf-depts");
}
/* Each chosen filter value as a chip with a cross, so it comes off without reopening the filter. */
function filterChips() {
  const v = state.view;
  const chips = [];
  const label = (id) =>
    document
      .getElementById(id)
      ?.closest?.(".gfilter")
      ?.querySelector?.(".gf-lbl")?.textContent || "";
  if (v === "compliance") {
    compDeptsChosen().forEach((n) => chips.push(["cf-depts", n]));
    compDocsChosen().forEach((n) => chips.push(["cf-docs", n]));
  } else if (v === "conversion") {
    (CONV_DEPTS.length
      ? CONV_DEPTS
      : [pf("conv-dept")].filter(Boolean)
    ).forEach((n) => chips.push(["conv-depts", n]));
    convDocsChosen().forEach((n) => chips.push(["conv-docs", n]));
  } else if (v === "slm") {
    slmDeptsChosen().forEach((n) => chips.push(["slm-depts", n]));
    slmDocsChosen().forEach((n) => chips.push(["slm-docs", n]));
    if (pf("slm-slm")) chips.push(["slm-slm", pf("slm-slm"), label("slm-slm")]);
  } else
    for (const id of PAGE_FILTER_IDS[v] || []) {
      const value = document.getElementById(id)?.value;
      if (value) chips.push([id, value, label(id)]);
    }
  return chips;
}
function renderFilterChips() {
  const gf = document.getElementById("gfilters");
  if (!gf) return;
  let box = document.getElementById("filter-chips");
  const chips = PAGE_FILTERS[state.view] ? filterChips() : [];
  if (!chips.length) {
    box?.remove?.();
    return;
  }
  if (!box) {
    box = document.createElement("div");
    box.id = "filter-chips";
    box.className = "filter-chips";
    gf.appendChild(box);
  }
  box.innerHTML = chips
    .map(
      ([key, value, what]) =>
        '<span class="fchip">' +
        (what ? "<small>" + octaText(what) + "</small> " : "") +
        octaText(value) +
        '<button type="button" aria-label="Remove ' +
        octaText(value) +
        '" onclick="removeFilterChip(\'' +
        octaText(octaArg(key)) +
        "','" +
        octaText(octaArg(value)) +
        "')\">×</button></span>",
    )
    .join("");
}
function removeFilterChip(key, value) {
  const without = (list) => list.filter((n) => n !== value);
  if (key === "cf-depts") return setCompDepts(without(compDeptsChosen()));
  if (key === "cf-docs") return setCompDocs(without(compDocsChosen()));
  if (key === "conv-docs") return setConvDocs(without(convDocsChosen()));
  if (key === "slm-depts") return setSlmDepts(without(slmDeptsChosen()));
  if (key === "slm-docs") return setSlmDocs(without(slmDocsChosen()));
  if (key === "conv-depts")
    return setConvDepts(
      without(
        CONV_DEPTS.length ? CONV_DEPTS : [pf("conv-dept")].filter(Boolean),
      ),
    );
  const el = document.getElementById(key);
  if (el) el.value = "";
  applyFilters();
}
/* ---- Conversion: several departments at once, and the user's own saved views of them ---- */
let CONV_DEPTS = [];
let MY_DEPT_VIEWS = null;
function clearConvDepts() {
  CONV_DEPTS = [];
  syncConvDeptsButton();
}
function syncConvDeptsButton() {
  const o = document.getElementById("conv-docs-btn");
  if (o) o.textContent = msButtonText(CONV_DOCS, pf("conv-doctor"), "doctors");
  const b = document.getElementById("conv-depts-btn");
  if (!b) return;
  b.textContent =
    CONV_DEPTS.length > 1
      ? CONV_DEPTS.length + " departments ▾"
      : CONV_DEPTS.length === 1
        ? CONV_DEPTS[0] + " ▾"
        : (document.getElementById("conv-dept")?.value || "All") + " ▾";
}
function setConvDepts(list) {
  CONV_DEPTS = [...new Set(list)];
  const single = document.getElementById("conv-dept");
  if (single) single.value = CONV_DEPTS.length === 1 ? CONV_DEPTS[0] : "";
  // A doctor outside the departments now chosen no longer applies.
  const keep = new Set(convDoctorNames());
  CONV_DOCS = convDocsChosen().filter((n) => keep.has(n));
  setMultiList("conv-doctor", CONV_DOCS);
  syncConvDeptsButton();
  applyFilters();
}
async function loadMyDeptViews() {
  try {
    const r = await window.OCTA.request("/api/octa/my-views?page=conversion");
    MY_DEPT_VIEWS = Array.isArray(r?.views) ? r.views : [];
  } catch {
    MY_DEPT_VIEWS = [];
  }
}
async function toggleConvDepts(force) {
  const panel = document.getElementById("conv-depts-panel");
  const btn = document.getElementById("conv-depts-btn");
  if (!panel) return;
  const open = force ?? panel.style.display === "none";
  panel.style.display = open ? "" : "none";
  btn?.setAttribute("aria-expanded", String(open));
  if (!open) return;
  if (MY_DEPT_VIEWS === null) await loadMyDeptViews();
  renderConvDeptsPanel();
}
function renderConvDeptsPanel(note = "") {
  const panel = document.getElementById("conv-depts-panel");
  if (!panel) return;
  const names = [
    ...new Set((DB.conversion.depts || []).map((d) => d[0])),
  ].sort();
  const ticked = new Set(
    CONV_DEPTS.length ? CONV_DEPTS : [pf("conv-dept")].filter(Boolean),
  );
  panel.innerHTML =
    '<div class="dp-row"><select id="conv-view-sel" class="gf-sel" onchange="pickConvView(this.value)" aria-label="My saved views"><option value="">My saved views…</option>' +
    (MY_DEPT_VIEWS || [])
      .map((v) => "<option>" + octaText(v.name) + "</option>")
      .join("") +
    '</select> <button type="button" class="mx-action" onclick="deleteConvView()">Delete view</button></div>' +
    '<input type="search" class="gf-sel ms-search" placeholder="Search" aria-label="Search" oninput="msSearch(this)">' +
    '<div class="dp-row"><button type="button" class="mx-action" onclick="tickAllConvDepts(true)">Select all</button> <button type="button" class="mx-action" onclick="tickAllConvDepts(false)">Clear</button></div>' +
    '<div class="dept-list">' +
    names
      .map(
        (n) =>
          '<label><input type="checkbox" value="' +
          octaText(n) +
          '"' +
          (ticked.has(n) ? " checked" : "") +
          "> " +
          octaText(n) +
          "</label>",
      )
      .join("") +
    "</div>" +
    '<div class="dp-row"><input id="conv-view-name" class="gf-sel" maxlength="80" placeholder="Name this view" aria-label="View name"> <button type="button" class="mx-action" onclick="saveConvView()">Save view</button></div>' +
    '<div class="dp-row"><button type="button" class="btn" onclick="applyConvDeptsPanel()">Apply</button> <button type="button" class="mx-action" onclick="toggleConvDepts(false)">Close</button></div>' +
    '<div class="note" role="status" id="conv-view-note">' +
    octaText(note) +
    "</div>";
}
const convDeptsTicked = () =>
  [
    ...document.querySelectorAll("#conv-depts-panel .dept-list input:checked"),
  ].map((i) => i.value);
function tickAllConvDepts(on) {
  document
    .querySelectorAll("#conv-depts-panel .dept-list label:not([hidden]) input")
    .forEach((i) => (i.checked = on));
}
function applyConvDeptsPanel() {
  setConvDepts(convDeptsTicked());
  toggleConvDepts(false);
}
function pickConvView(name) {
  const view = (MY_DEPT_VIEWS || []).find((v) => v.name === name);
  if (!view) return;
  setConvDepts(view.departments || []);
  toggleConvDepts(false);
}
async function saveConvView() {
  const name = document.getElementById("conv-view-name")?.value.trim();
  const departments = convDeptsTicked();
  if (!name || !departments.length)
    return renderConvDeptsPanel("Tick departments and name the view first.");
  try {
    await window.OCTA.request("/api/octa/my-views", {
      method: "PUT",
      body: JSON.stringify({ page: "conversion", name, departments }),
    });
    await loadMyDeptViews();
    CONV_DEPTS = departments;
    renderConvDeptsPanel("Saved “" + name + "”. It's yours only.");
    setConvDepts(departments);
  } catch (e) {
    renderConvDeptsPanel("Not saved: " + (e.message || "try again"));
  }
}
async function deleteConvView() {
  const name = document.getElementById("conv-view-sel")?.value;
  if (!name) return renderConvDeptsPanel("Pick a saved view to delete.");
  try {
    await window.OCTA.request(
      "/api/octa/my-views?page=conversion&name=" + encodeURIComponent(name),
      { method: "DELETE" },
    );
    await loadMyDeptViews();
    renderConvDeptsPanel("Deleted “" + name + "”.");
  } catch (e) {
    renderConvDeptsPanel("Not deleted: " + (e.message || "try again"));
  }
}
/* Conversion rows behind the page filters; HIS-only figures have no department or doctor row. */
function conversionView() {
  const cv = DB.conversion;
  const dept = pf("conv-dept"),
    docs = convDocsChosen(),
    doc = docs.length > 0;
  // Several departments ticked (or a saved view): the page is about all of them.
  const many = CONV_DEPTS.length > 1 ? CONV_DEPTS : null;
  if (!dept && !doc && !many) return cv;
  const inDept = (d) => (many ? many.includes(d) : !dept || d === dept);
  const doctorRows = Object.entries(cv.deptDoctors || {}).flatMap(
    ([d, rows]) =>
      inDept(d)
        ? rows.filter((x) => inConvDoc(x[0])).map((x) => [d, ...x])
        : [],
  );
  // Rows: [department, doctor, billed, -, -, captured, -, advised, -, admitted, -, lost, -, spillover]
  const depts = doc
    ? [...new Set(doctorRows.map((x) => x[0]))].map((d) => {
        const rows = doctorRows.filter((x) => x[0] === d);
        const billed = sumOf(rows, (x) => x[2]),
          captured = sumOf(rows, (x) => x[5]),
          advised = sumOf(rows, (x) => x[7]),
          admitted = sumOf(rows, (x) => x[9]),
          lost = sumOf(rows, (x) => x[11]),
          spill = sumOf(rows, (x) => x[13]);
        return [
          d,
          billed,
          null,
          null,
          null,
          captured,
          pctOf(captured, billed),
          advised,
          pctOf(advised, captured),
          admitted,
          pctOf(admitted, advised),
          lost,
          pctOf(lost, advised),
          null,
          null,
          null,
          spill,
        ];
      })
    : cv.depts.filter((d) => inDept(d[0]));
  const tiles = serverCards(
    "conversion",
    onlySet({
      department: many ? "" : dept,
      departments: many ? JSON.stringify(many) : "",
      doctor: docs.length === 1 ? docs[0] : "",
      doctors: docs.length > 1 ? JSON.stringify(docs) : "",
    }),
  );
  return {
    ...cv,
    filtered: true,
    depts,
    pipelineValueL: tiles.pipelineValueL,
    opdRevenueL: null,
    // K25 under the page filters: the server's breakdown of the same advised leads as the tiles.
    leadSource: Array.isArray(tiles.leadSource) ? tiles.leadSource : null,
    cards: {
      billed: tiles.billed,
      captured: tiles.captured,
      capPct: tiles.capPct,
      advised: tiles.advised,
      advPct: tiles.advPct,
      admitted: tiles.admitted,
      convPct: tiles.convPct,
      pipeline: tiles.pipeline,
      // The pipeline for the dates under these filters (review 2026-12-02).
      periodPipeline: tiles.periodPipeline,
      periodPipelineValueL: tiles.periodPipelineValueL,
      hisAdm: null,
      opip: null,
      revenue: null,
    },
    leadLost: {
      ...cv.leadLost,
      vol: tiles.lost,
      pct: tiles.lostPct,
      valueLacs: tiles.lostValueL,
      reasons: [],
    },
    moveHospital: { vol: null, rows: [] },
  };
}
/* A funnel stage opens those patients. Billed visits have no patient list, and the list says so. */
function funnelStage(kind, title, service, stage) {
  // A service funnel counts every doctor. Its later stages are that service's own patients.
  return window.octaList?.(kind, {
    title,
    ...(service ? { pageCohort: "all" } : {}),
    ...(service && stage ? { adviceFlag: service } : {}),
    ...(service && stage === 2 ? { converted: "1" } : {}),
  });
}
/* The pipeline for the picked dates behind the page filters (owner decision 2026-12-02): rows of
   [department, doctor, payor group, open leads, their ₹ L, unpriced, lost leads, ₹ L, unpriced].
   null until the Conversion section's read is in. */
function convPeriodRows() {
  const pp = DB.conversion.periodPipeline;
  if (!pp || !Array.isArray(pp.rows)) return null;
  const dept = pf("conv-dept");
  const many = CONV_DEPTS.length > 1 ? CONV_DEPTS : null;
  return pp.rows.filter(
    (r) =>
      (many ? many.includes(r[0]) : !dept || r[0] === dept) && inConvDoc(r[1]),
  );
}
const convSum = (rows, i) => rows.reduce((n, r) => n + (Number(r[i]) || 0), 0);
/* ₹ lakhs over the priced rows; leads none of which has an ARPD are no figure, no leads ₹0. */
function convPriced(rows, valueAt, leadsAt) {
  const v = rows.map((r) => r[valueAt]).filter(Number.isFinite);
  return v.length
    ? v.reduce((a, b) => a + b, 0)
    : convSum(rows, leadsAt)
      ? null
      : 0;
}
/* A stage's rate, green or red only when there is a yardstick: its target, else last month. */
function convTone(curr, target, prev, goodDir) {
  if (!Number.isFinite(curr)) return "";
  const better = (a, b) => (goodDir === "down" ? a <= b : a >= b);
  if (Number.isFinite(target)) return better(curr, target) ? "good" : "bad";
  if (Number.isFinite(prev) && Math.abs(curr - prev) >= 0.05)
    return better(curr, prev) ? "good" : "bad";
  return "";
}
const CONV_TREND_ICON =
  '<svg class="fs-trend" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><polyline points="1,12 6,7 9,10 15,3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
/* One funnel card: the number opens its patients, the rest of the card its trend (review 2026-12-02). */
/* A Conversion hero card (owner 2026-12-07): the same four slots in every card, so each card's
   footer line sits at the same height and nothing leaves an empty band. Title; the count, with its
   value in brackets where it has one; the share line; the footer. */
function convStage(o) {
  return `<div class="fstep conv-stage" role="button" tabindex="0" title="Click for the ${octaText(o.label)} trend" onclick="openConvTrend('${o.trend}')" onkeydown="if(event.key==='Enter'&&event.target===this)openConvTrend('${o.trend}')">
    <div class="fs-lbl">${o.label}${CONV_TREND_ICON}</div>
    <div class="fs-valrow"><button type="button" class="fs-val fs-num" title="Open the patients behind this number" onclick="event.stopPropagation();${o.list}">${o.value}</button>${o.value2 ? `<span class="fs-val2">${o.value2}</span>` : ""}</div>
    <div class="fs-pct${o.tone ? " " + o.tone : ""}">${o.pct || o.sub || ""}</div>
    ${o.foot || '<div class="fs-foot"></div>'}
  </div>`;
}
/* "(₹1,620.20 L)" beside a count; nothing when the value is not known. */
function convValueInBrackets(lakhs) {
  return Number.isFinite(lakhs) ? "(" + fmtIN(lakhs, " L", "₹") + ")" : "";
}
/* A footer row whose figure goes on the line under its name: "Overall pipeline" / "4,120 (₹8,120.40 L)".
   Always drawn, so Pipeline and Lost carry the same lines; a figure not read says so. */
function convOverallRow(label, value) {
  return `<div class="fs-foot"><div class="fs-fl fs-stack"><span class="ffk">${label}</span><span class="ffv">${value || "Not available"}</span></div></div>`;
}
/* The pipeline and lost cards' figures for the dates: the unfiltered page's from its own reads, a
   filtered page's from the server's tiles for those filters. */
function convPeriodFigures(cv) {
  const k = cv.cards;
  const rows = convPeriodRows();
  const pp = DB.conversion.periodPipeline;
  if (cv.filtered)
    return {
      leads: k.periodPipeline,
      valueL: k.periodPipelineValueL,
      lostValueL: cv.leadLost.valueLacs,
      today: k.pipeline,
      todayValueL: cv.pipelineValueL,
      rows,
    };
  return {
    /* The dates' own advised leads still open today, in the pipeline's cohort (owner decision
       2026-12-03: before 1 Dec 2026 only the Pipeline page's doctors), as the server counts them. */
    leads: pp && Number.isFinite(pp.leads) ? pp.leads : null,
    valueL: pp ? pp.value : null,
    valueNote: pp ? pp.valueNote : null,
    lostValueL: cv.leadLost.valueLacs,
    today: k.pipeline,
    todayValueL: cv.pipelineValueL,
    rows,
  };
}
/* The picked dates as the Pipeline card names them (review 2026-12-03): a whole month is "Nov 2026",
   anything else its dates. */
function convRangeLabel() {
  const from = gstate.dateFrom,
    to = gstate.dateTo;
  if (!from || !to) return "";
  const end = new Date(Number(to.slice(0, 4)), Number(to.slice(5, 7)), 0);
  return from.slice(8) === "01" &&
    from.slice(0, 7) === to.slice(0, 7) &&
    Number(to.slice(8)) === end.getDate()
    ? MON3[end.getMonth()] + " " + to.slice(0, 4)
    : dpPretty(from, to);
}
/* A count against the same days last month, as a funnel footer value: "▲ 4.2%". */
function convCountDelta(curr, prev) {
  if (!Number.isFinite(curr) || !Number.isFinite(prev) || !prev) return "";
  const d = ((curr - prev) / prev) * 100;
  const flat = Math.abs(d) < 0.05;
  return `<span class="delta-${flat ? "flat" : d > 0 ? "good" : "bad"}">${flat ? "→" : d > 0 ? "▲" : "▼"} ${octaFixed(Math.abs(d), 1)}%</span>`;
}
/* Every lead lost as on today, whatever its advice date, under the page's department and doctor
   filters (review 2026-12-03): [count, ₹ L or null]. */
function convLostToDate() {
  const rows = DB.conversion.lostToDate;
  if (!Array.isArray(rows)) return null;
  const dept = pf("conv-dept");
  const many = CONV_DEPTS.length > 1 ? CONV_DEPTS : null;
  const kept = rows.filter(
    (r) =>
      (many ? many.includes(r[0]) : !dept || r[0] === dept) && inConvDoc(r[1]),
  );
  return [convSum(kept, 2), convPriced(kept, 3, 2)];
}
function renderConversion() {
  const cv = conversionView(),
    k = cv.cards;
  const per = convPeriodFigures(cv);
  const capTarget = funnelTarget("COMPLIANCE_TARGET"),
    advTarget = funnelTarget("ADVISED_TARGET"),
    convTarget = funnelTarget("ADVISED_TO_IP_TARGET");
  const prev = (s) => (cv.filtered ? null : lastMonthOf(s));
  const variants = cv.filtered ? null : DB.conversion.opipVariants;
  document.getElementById("view-conversion").innerHTML = `
  <div class="svc-tabs" id="svc-tabs" role="group" aria-label="Conversion by service">
    ${[
      "Admission",
      "PET-CT",
      "CT",
      "MRI",
      "USG",
      "LAB",
      "Pharmacy",
      "LINAC",
      "OPP",
    ]
      .map(
        (s) =>
          `<button class="${s === "Admission" ? "on" : ""}" onclick="svcTab(this,'${s}')">${s}</button>`,
      )
      .join("")}
  </div>
  <div id="svc-admission">
    ${diagPanel("opip")}
    <div class="conv-hint">${CONV_TREND_ICON} Click any card to see its trend · click a number to open its patients ${payorwiseLink()}</div>
    <div class="funnel-wrap">
      <div class="funnel-row conv-funnel">
        ${convStage({
          label: "OPD Billed",
          trend: "billed",
          value: fmtIN(k.billed),
          list: "funnelStage('billed','OPD Billed')",
          sub: "HIS · base",
          foot: fstepFoot({
            metaLabel: "OPD Revenue",
            metaVal: fmtIN(cv.opdRevenueL, " L", "₹"),
            // Against the same days last month, as Compliance's OPD Billed (review 2026-12-03).
            extra: [
              [
                "vs last month",
                cv.filtered
                  ? ""
                  : convCountDelta(
                      k.billed,
                      (CMD_KPIS || []).find((c) => c.key === "compliance")
                        ?.previousDenominator,
                    ),
              ],
            ],
          }),
        })}
        ${convStage({
          label: "Captured",
          trend: "captured",
          value: fmtIN(k.captured),
          list: "funnelStage('captured','Captured')",
          pct: octaPctText(k.capPct) + " of billed",
          tone: convTone(k.capPct, capTarget, prev(cv.trend?.capPct), "up"),
          foot: fstepFoot({
            target: capTarget,
            curr: k.capPct,
            prev: prev(cv.trend?.capPct),
            goodDir: "up",
            plainTarget: true,
          }),
        })}
        ${convStage({
          label: "Advised",
          trend: "advised",
          value: fmtIN(k.advised),
          list: "funnelStage('advised','Advised')",
          pct: octaPctText(k.advPct) + " of captured",
          tone: convTone(k.advPct, advTarget, prev(cv.trend?.advPct), "up"),
          foot: fstepFoot({
            target: advTarget,
            curr: k.advPct,
            prev: prev(cv.trend?.advPct),
            goodDir: "up",
            plainTarget: true,
          }),
        })}
        ${convStage({
          label: "Converted",
          trend: "admitted",
          value: fmtIN(k.admitted),
          list: "funnelStage('admitted','Converted')",
          pct: ofAdvised(octaPctText(k.convPct)),
          tone: convTone(k.convPct, convTarget, prev(cv.trend?.advIP), "up"),
          foot: fstepFoot({
            target: convTarget,
            curr: k.convPct,
            prev: prev(cv.trend?.advIP),
            goodDir: "up",
            plainTarget: true,
          }),
        })}
        ${convStage({
          // The pipeline is the chosen dates' own: the title does not repeat them (owner 2026-12-07).
          label: "Pipeline",
          trend: "pipeline",
          value: fmtIN(per.leads),
          list: "convPeriodList()",
          value2: convValueInBrackets(per.valueL),
          pct: ofAdvised(octaPctText(ratioPct(per.leads, k.advised))),
          foot: convOverallRow(
            "Overall pipeline",
            Number.isFinite(per.today)
              ? `<button type="button" class="lnk" onclick="event.stopPropagation();funnelStage('pipeline','Pipeline, as on today')">${fmtIN(per.today)}</button> ${convValueInBrackets(per.todayValueL)}`
              : "",
          ),
        })}
        ${convStage({
          // The same lines as Pipeline, with the lost figures (owner 2026-12-07).
          label: "Lost",
          trend: "lost",
          value: fmtIN(cv.leadLost.vol),
          list: "funnelStage('lost','Lost')",
          value2: convValueInBrackets(per.lostValueL),
          pct: ofAdvised(octaPctText(cv.leadLost.pct)),
          tone: convTone(
            cv.leadLost.pct,
            null,
            prev(cv.trend?.lostPct),
            "down",
          ),
          foot: convOverallRow(
            "Overall lost",
            (() => {
              const t = convLostToDate();
              return t && Number.isFinite(t[0])
                ? fmtIN(t[0]) + " " + convValueInBrackets(t[1])
                : "";
            })(),
          ),
        })}
      </div>
      ${
        /* With no figure in it, the panel only stretched every funnel card to its height. */
        ![k.hisAdm, k.opip, k.revenue].some((x) => Number.isFinite(x))
          ? ""
          : `<div class="funnel-side">
        <div class="ha-card">
          <div class="ha-head"><span class="ha-title">Hospital Actuals</span><span class="ha-tag">HIS</span></div>
          <div class="ha-metrics">
            <div class="ha-m"><span class="ha-k">Actual Admissions</span><span class="ha-v">${fmtIN(k.hisAdm)}</span></div>
            <div class="ha-m"><span class="ha-k">OP → IP %</span><span class="ha-v">${octaPctText(k.opip)}${octaCaveat(P.meta.opipNote)}</span></div>
            ${
              variants && variants.available
                ? `<div class="ha-m ha-sm"><span class="ha-k">without ER &amp; non-admitting</span><span class="ha-v">${octaPctText(variants.noEr)}</span></div>
            <div class="ha-m ha-sm"><span class="ha-k">without non-admitting (with ER)</span><span class="ha-v">${octaPctText(variants.admitting)}</span></div>`
                : ""
            }
            <div class="ha-m"><span class="ha-k">${cv.revenueFromLeads === true ? "Lead revenue" : "Revenue"}</span><span class="ha-v">${fmtIN(k.revenue, " L", "₹")}${Number.isFinite(k.revenue) && cv.revenueNote ? octaCaveat(cv.revenueNote) : ""}</span></div>
          </div>
          ${P.meta.unavailable?.reconciliation ? "" : `<button class="ha-recon" onclick="openModal('reconcile')">⇄ Reconcile admission data</button>`}
        </div>
      </div>`
      }
    </div>

    <div class="grid conv-charts" style="margin-top:16px">
      <div class="card chart-card"><div class="cc-head"><h3>Lead Lost Details</h3><button class="mx-action" onclick="openModal('leadlost')">Details</button></div><div class="ch-sub"><b style="color:var(--red)">${fmtIN(cv.leadLost.vol)} lost · ${octaPctText(cv.leadLost.pct)} · ${fmtIN(cv.leadLost.valueLacs, " L", "₹")}</b></div><div class="chart-box tall"><canvas id="ch-lost"></canvas></div>${(() => {
        const moved = (cv.leadLost.reasons || []).find(
          (x) => x[0] === "Move to Another Hospital",
        );
        const n = moved ? Number(moved[1]) || 0 : 0;
        return cv.leadLost.vol > 0
          ? `<div class="ch-foot lost-moved"><b>${fmtIN(n)}</b> ${n === 1 ? "patient" : "patients"} chose another hospital · ${octaPctText(ratioPct(n, cv.leadLost.vol))} of lost</div>`
          : "";
      })()}</div>
      <div class="card chart-card"><div class="cc-head"><h3>Pipeline by CTI / Non-CTI</h3>${convModeSeg("cti")}</div><div class="ch-sub" id="ch-cti-sub"></div><div class="chart-box tall"><canvas id="ch-cti"></canvas></div></div>
      <div class="card chart-card"><div class="cc-head"><h3>Top 5 doctors by pipeline</h3>${convModeSeg("doc")}</div><div class="ch-sub" id="ch-doc-sub"></div><div class="chart-box tall"><canvas id="ch-topdoc"></canvas></div></div>
    </div>

    <div class="sec-title"><h2>Conversion report</h2><div class="rule"></div></div>
    <div class="tbl-actionbar conv-actionbar">
      <button class="mx-action" onclick="toggleConvCols()">⚙ Choose columns</button>
      <button class="mx-action" onclick="applyConvTemplate('')">Reset</button>
      <button class="mx-action lg" onclick="downloadConvReport()">⬇ Download Excel</button>
      <span class="note" style="margin-left:6px">click a column header to sort ▲▼ · + opens a department's doctors</span>
      <div class="conv-col-panel" id="conv-col-panel" style="display:none">
        <div class="ccp-hd"><span>Choose columns to display</span><button type="button" class="mx-action ccp-close" onclick="toggleConvCols(false)" aria-label="Close column chooser">Close ✕</button></div>
        <div class="ccp-grid" id="ccp-grid"></div>
        <div class="ccp-foot"><select class="gf-sel" id="conv-tpl-sel" aria-label="Saved views" onchange="applyConvTemplate(this.value)"><option value="">Saved views…</option></select><input id="conv-tpl-name" placeholder="Name this view…"><button class="mx-action" onclick="saveConvTemplate()">Save view</button><button class="mx-action" id="conv-tpl-share" onclick="shareConvTemplate()">Share view with unit</button><span id="conv-tpl-note" class="note" role="status" aria-live="polite"></span><button class="mx-action" onclick="applyConvTemplate('')">Reset</button></div>
      </div>
    </div>
    <div class="tbl-wrap"><table id="tbl-conv" class="sortable-tbl conv-grouped"><thead>${convHead()}</thead><tbody></tbody></table></div>

    ${pageInsightBlock("Insights & actionables", ["conversion", "attribution", "opipBand", "lostConc", "coaching", "effort", "recon"])}

  </div>
  <div id="svc-opp" style="display:none"></div>
  <div id="svc-linac" style="display:none"></div>
  <div id="svc-other" style="display:none;margin-top:16px"></div>`;
  const lostReasons = cv.leadLost.reasons;
  const lostBase = [
    "#647491",
    "#0566ff",
    "#9a6b00",
    "#080f1a",
    "#7C3AED",
    "#DB6BA2",
    "#E8590C",
    "#d92d20",
    "#4d8dff",
    "#0566ff",
    "#EAB308",
    "#DC2626",
  ];
  // Every reason alike (review 2026-12-02: no segment pulled out for moving to another hospital).
  const lostCols = lostReasons.map((_, i) => lostBase[i % lostBase.length]);
  // "Reason · count (share of advised)"; the label itself stays the reason, which a click narrows by.
  const lostAdvised = DB.conversion.cards?.advised;
  const lostShareText = (row) =>
    row[0] +
    " · " +
    fmtIN(row[1]) +
    (Number.isFinite(lostAdvised) && lostAdvised > 0
      ? " (" + octaPctText((row[1] / lostAdvised) * 100) + ")"
      : "");
  makeChart("ch-lost", {
    type: "doughnut",
    data: {
      labels: lostReasons.map((x) => x[0]),
      datasets: [
        {
          data: lostReasons.map((x) => x[1]),
          backgroundColor: lostCols,
          borderWidth: 2,
          borderColor: "#fff",
        },
      ],
    },
    options: {
      plugins: {
        // KPI sheet K23: each reason's count, and its share of advised leads (K08).
        legend: {
          position: "right",
          labels: {
            boxWidth: 9,
            boxHeight: 9,
            font: { size: 10 },
            generateLabels: (chart) =>
              Chart.overrides.doughnut.plugins.legend.labels
                .generateLabels(chart)
                .map((item, i) => ({
                  ...item,
                  text: lostShareText(lostReasons[i]),
                })),
          },
        },
        tooltip: {
          callbacks: {
            label: (ctx) => lostShareText(lostReasons[ctx.dataIndex]),
          },
        },
      },
      cutout: "58%",
      maintainAspectRatio: false,
    },
  });
  drawConvPipelineCharts();
  fillConversionTable();
  void loadConvViews();
  refreshConvTemplateSel();
  if (CONV_TAB !== "Admission") {
    const t = [...document.querySelectorAll("#svc-tabs button")].find(
      (b) => b.textContent === CONV_TAB,
    );
    if (t) svcTab(t, CONV_TAB);
  }
}
/* The pipeline for the dates opens its advised leads: those still Open are the pipeline. */
function convPeriodList() {
  return window.octaList?.("advised", {
    title: "Pipeline for these dates",
    sub: "Leads advised in these dates; status Open = still in the pipeline today",
  });
}
/* Volume or ₹ value, per chart (review 2026-12-02). */
const CONV_CHART_MODE = { cti: "volume", doc: "volume" };
function convModeSeg(which) {
  return (
    '<div class="seg conv-mode" role="group" aria-label="Volume or value">' +
    ["volume", "value"]
      .map(
        (m) =>
          '<button type="button" class="' +
          (CONV_CHART_MODE[which] === m ? "on" : "") +
          '" onclick="setConvChartMode(\'' +
          which +
          "','" +
          m +
          "',this)\">" +
          (m === "volume" ? "Volume" : "Value") +
          "</button>",
      )
      .join("") +
    "</div>"
  );
}
function setConvChartMode(which, mode, btn) {
  CONV_CHART_MODE[which] = mode === "value" ? "value" : "volume";
  btn?.parentElement
    ?.querySelectorAll("button")
    .forEach((b) => b.classList.toggle("on", b === btn));
  drawConvPipelineCharts();
}
/* CTI / Non-CTI and top-5 doctors of the dates' pipeline, from the rows behind the page filters. The
   page's own CTI filter leaves only its group in the rows. */
function convPipelineSplit(rows) {
  return ["CTI", "Non-CTI"].map((g) => {
    const of = rows.filter((r) => r[2] === g);
    return { label: g, leads: convSum(of, 3), valueL: convPriced(of, 4, 3) };
  });
}
function convTopDoctors(rows, mode, n = 5) {
  const by = new Map();
  for (const r of rows) {
    const key = r[0] + "\u0000" + r[1];
    by.set(key, [...(by.get(key) || []), r]);
  }
  return [...by.values()]
    .map((g) => ({
      doctor: g[0][1],
      department: g[0][0],
      leads: convSum(g, 3),
      valueL: convPriced(g, 4, 3),
    }))
    .filter((d) => d.leads > 0 && !/^\(unmapped\)$/i.test(d.doctor))
    .sort((a, b) =>
      mode === "value"
        ? (b.valueL ?? -1) - (a.valueL ?? -1) || b.leads - a.leads
        : b.leads - a.leads || (b.valueL ?? -1) - (a.valueL ?? -1),
    )
    .slice(0, n);
}
function drawConvPipelineCharts() {
  const rows = convPeriodRows();
  const why =
    DB.conversion.periodPipeline === undefined &&
    !P.meta.unavailable?.periodPipeline
      ? "loading…"
      : "the pipeline for these dates did not load";
  const ctiSub = document.getElementById("ch-cti-sub"),
    docSub = document.getElementById("ch-doc-sub");
  const value = (m) => m === "value";
  const fmt = (m, v) => (value(m) ? fmtIN(v, " L", "₹") : fmtIN(v));
  const split = rows ? convPipelineSplit(rows) : [];
  const ctiMode = CONV_CHART_MODE.cti;
  if (ctiSub)
    ctiSub.textContent = rows
      ? "Advised in these dates, still open today · " +
        split
          .map(
            (s) =>
              s.label + " " + fmt(ctiMode, value(ctiMode) ? s.valueL : s.leads),
          )
          .join(" · ")
      : "Not available: " + why;
  makeChart("ch-cti", {
    unavailableReason: rows ? "no pipeline for these dates" : why,
    type: "doughnut",
    data: {
      labels: split.map((s) => s.label),
      datasets: [
        {
          data: split.map((s) => (value(ctiMode) ? s.valueL : s.leads)),
          backgroundColor: ["#0566ff", "#9aa8bd"],
          borderWidth: 2,
          borderColor: "#fff",
        },
      ],
    },
    options: {
      plugins: {
        legend: {
          position: "right",
          labels: { boxWidth: 9, boxHeight: 9, font: { size: 11 } },
        },
        tooltip: {
          callbacks: {
            label: (ctx) => ctx.label + " · " + fmt(ctiMode, ctx.raw),
          },
        },
      },
      cutout: "58%",
      maintainAspectRatio: false,
    },
  });
  const docMode = CONV_CHART_MODE.doc;
  const top = rows ? convTopDoctors(rows, docMode) : [];
  if (docSub)
    docSub.textContent = rows
      ? "Ranked by " +
        (value(docMode) ? "₹ value (ARPD)" : "open leads") +
        " · click a bar for the doctor's advised leads"
      : "Not available: " + why;
  makeChart("ch-topdoc", {
    unavailableReason: rows ? "no pipeline for these dates" : why,
    type: "bar",
    data: {
      labels: top.map((d) => d.doctor),
      datasets: [
        {
          data: top.map((d) => (value(docMode) ? d.valueL : d.leads)),
          backgroundColor: "#0566ff",
          borderRadius: 5,
        },
      ],
    },
    options: {
      indexAxis: "y",
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) =>
              top[ctx.dataIndex].department + " · " + fmt(docMode, ctx.raw),
          },
        },
      },
      scales: {
        y: { grid: { display: false }, ticks: { font: { size: 10 } } },
        x: { ticks: { font: { size: 9 }, callback: (v) => fmt(docMode, v) } },
      },
      maintainAspectRatio: false,
    },
  });
}

/* ---- The Conversion trend pop-up (review 2026-12-02) ----
   Monthly counts from the page's history reads; a rate is always one count over another, so a quarter
   adds its months' counts first. Only complete quarters are quarters. */
const CONV_TREND_SERIES = [
  { key: "billed", label: "OPD billed", n: "billed", color: "#080f1a" },
  {
    key: "captured",
    label: "Captured",
    n: "captured",
    d: "billed",
    dn: "matched",
    color: "#0566ff",
    rate: "Capture %",
  },
  {
    key: "advised",
    label: "Advised",
    n: "advised",
    d: "captured",
    color: "#9a6b00",
    rate: "Advised %",
  },
  {
    key: "admitted",
    label: "Converted",
    n: "admitted",
    d: "advised",
    color: "#08a742",
    rate: "Converted %",
  },
  {
    key: "lost",
    label: "Lost",
    n: "lost",
    d: "advised",
    color: "#f94839",
    rate: "Lost %",
  },
  {
    key: "opip",
    label: "OP→IP overall",
    n: "hisAdm",
    d: "billed",
    color: "#7C3AED",
    rate: "OP→IP % overall",
    opip: true,
  },
  {
    key: "opipNoEr",
    label: "OP→IP w/o ER & non-admitting",
    n: "headlineAdmitted",
    d: "headlineBilled",
    color: "#DB6BA2",
    rate: "OP→IP % w/o ER & non-admitting",
    opip: true,
  },
  {
    key: "opipAdm",
    label: "OP→IP w/o non-admitting (with ER)",
    n: "admittingAdmitted",
    d: "headlineBilled",
    color: "#E8590C",
    rate: "OP→IP % w/o non-admitting",
    opip: true,
  },
];
const CONV_TREND = {
  on: new Set(["billed", "captured", "advised", "admitted"]),
  mode: "number",
  grain: "month",
  cagr: false,
};
/* A card's trend: its own series ticked as well as the default four. */
function openConvTrend(focus) {
  const map = { pipeline: "advised" };
  const key = map[focus] || focus;
  if (CONV_TREND_SERIES.some((s) => s.key === key)) CONV_TREND.on.add(key);
  CONV_TREND.focus = key;
  octaModal(
    "Conversion trend",
    "Monthly history; the last month counts to the picked date" +
      (cv0Filtered()
        ? " · unit-wide: the page's department and doctor filters do not narrow it"
        : ""),
    '<div id="conv-trend"></div>',
  );
  drawConvTrend();
}
const cv0Filtered = () =>
  !!(pf("conv-dept") || convDocsChosen().length || CONV_DEPTS.length > 1);
const MON_INDEX = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};
/* Monthly labels ("Nov 25") grouped into calendar quarters; a quarter is complete with all 3 months. */
function convQuarters(labels, partialLast) {
  const groups = [];
  labels.forEach((l, i) => {
    const [m, y] = String(l).split(" ");
    const q = Math.floor((MON_INDEX[String(m).slice(0, 3)] ?? 0) / 3) + 1;
    const name = "Q" + q + " " + y;
    const last = groups[groups.length - 1];
    if (last && last.label === name) last.idx.push(i);
    else groups.push({ label: name, idx: [i] });
  });
  const last = labels.length - 1;
  return groups.map((g) => ({
    ...g,
    complete: g.idx.length === 3 && !(partialLast && g.idx.includes(last)),
  }));
}
/* The history's last month is the picked dates' own: a part month unless the dates reach its end. */
function convLastMonthPartial() {
  const to = String(P.meta.window?.to || "");
  if (!to) return false;
  const end = new Date(
    Number(to.slice(0, 4)),
    Number(to.slice(5, 7)),
    0,
  ).getDate();
  return Number(to.slice(8, 10)) < end;
}
/* The count series by period: a month's own, or the months of a quarter added (any month missing
   leaves the quarter without a figure). */
function convTrendCounts(t, name, periods) {
  const s = Array.isArray(t[name]) ? t[name] : [];
  return periods.map((p) =>
    p.idx.every((i) => Number.isFinite(s[i]))
      ? p.idx.reduce((n, i) => n + s[i], 0)
      : null,
  );
}
function convTrendValues(t, series, periods, mode) {
  const n = convTrendCounts(t, series.n, periods);
  if (mode === "number" || !series.d) return n;
  const d = convTrendCounts(t, series.d, periods);
  const top = series.dn ? convTrendCounts(t, series.dn, periods) : n;
  return top.map((v, i) =>
    Number.isFinite(v) && Number.isFinite(d[i]) && d[i] > 0
      ? (v / d[i]) * 100
      : null,
  );
}
/* First to last period with a figure, and quarter-on-quarter CAGR over complete quarters. */
function convGrowth(values, periods, quarterly) {
  const pts = values
    .map((v, i) => ({ v, i }))
    .filter((p) => Number.isFinite(p.v) && periods[p.i].complete !== false);
  if (pts.length < 2) return { growth: null, cagr: null, n: pts.length };
  const a = pts[0],
    b = pts[pts.length - 1];
  const growth = a.v ? ((b.v - a.v) / a.v) * 100 : null;
  const steps = b.i - a.i;
  const cagr =
    quarterly && a.v > 0 && b.v >= 0 && steps >= 1
      ? (Math.pow(b.v / a.v, 1 / steps) - 1) * 100
      : null;
  return {
    growth,
    cagr,
    n: pts.length,
    from: periods[a.i].label,
    to: periods[b.i].label,
  };
}
function setConvTrend(key, value) {
  if (key === "series") {
    if (CONV_TREND.on.has(value)) CONV_TREND.on.delete(value);
    else CONV_TREND.on.add(value);
  } else if (key === "cagr") CONV_TREND.cagr = !CONV_TREND.cagr;
  else CONV_TREND[key] = value;
  drawConvTrend();
}
function drawConvTrend() {
  const box = document.getElementById("conv-trend");
  if (!box) return;
  const t = DB.conversion.trend || {};
  const labels = t.labels || [];
  const quarterly = CONV_TREND.grain === "quarter";
  const partial = convLastMonthPartial();
  // A part month is drawn, marked "to date", and left out of growth and CAGR.
  const periods = quarterly
    ? convQuarters(labels, partial)
    : labels.map((l, i) => ({
        label: l + (partial && i === labels.length - 1 ? " (to date)" : ""),
        idx: [i],
        complete: !(partial && i === labels.length - 1),
      }));
  const pctMode = CONV_TREND.mode === "pct";
  const shown = CONV_TREND_SERIES.filter((s) => CONV_TREND.on.has(s.key));
  const seg = (key, options) =>
    '<div class="seg" role="group">' +
    options
      .map(
        ([v, text]) =>
          '<button type="button" class="' +
          (CONV_TREND[key] === v ? "on" : "") +
          '" onclick="setConvTrend(\'' +
          key +
          "','" +
          v +
          "')\">" +
          text +
          "</button>",
      )
      .join("") +
    "</div>";
  const growthRows = shown
    .filter((s) => !pctMode || s.rate)
    .map((s) => {
      const values = convTrendValues(t, s, periods, CONV_TREND.mode);
      const g = convGrowth(values, periods, quarterly);
      const signed = (v, unit) =>
        v == null
          ? "—"
          : '<span class="' +
            (v > 0 ? "delta-good" : v < 0 ? "delta-bad" : "") +
            '">' +
            (v > 0 ? "▲ " : v < 0 ? "▼ " : "") +
            octaFixed(Math.abs(v), 1) +
            unit +
            "</span>";
      // Lost is the one series where a fall is the good news.
      const flip = (html) =>
        s.key === "lost"
          ? html
              .replace("delta-good", "x")
              .replace("delta-bad", "delta-good")
              .replace('"x"', '"delta-bad"')
          : html;
      const cagr = !CONV_TREND.cagr
        ? ""
        : "<td>" +
          (!quarterly
            ? '<span class="note">switch to Quarter</span>'
            : g.n < 2
              ? '<span class="note">needs at least 2 full quarters</span>'
              : flip(signed(g.cagr, "% per quarter"))) +
          "</td>";
      return (
        '<tr><td><i class="ct-dot" style="background:' +
        s.color +
        '"></i>' +
        octaText(pctMode && s.rate ? s.rate : s.label) +
        "</td><td>" +
        (g.from ? octaText(g.from + " → " + g.to) : "—") +
        "</td><td>" +
        flip(signed(g.growth, "%")) +
        "</td>" +
        cagr +
        "</tr>"
      );
    });
  box.innerHTML =
    '<div class="ct-controls">' +
    seg("mode", [
      ["number", "Number"],
      ["pct", "Percentage"],
    ]) +
    seg("grain", [
      ["month", "Month"],
      ["quarter", "Quarter"],
    ]) +
    '<label class="ct-cagr"><input type="checkbox"' +
    (CONV_TREND.cagr ? " checked" : "") +
    " onchange=\"setConvTrend('cagr')\"> CAGR (per quarter)</label></div>" +
    '<div class="ct-series">' +
    CONV_TREND_SERIES.map(
      (s) =>
        '<label class="ct-pick"><input type="checkbox"' +
        (CONV_TREND.on.has(s.key) ? " checked" : "") +
        " onchange=\"setConvTrend('series','" +
        s.key +
        '\')"><i class="ct-dot" style="background:' +
        s.color +
        '"></i>' +
        octaText(pctMode && s.rate ? s.rate : s.label) +
        "</label>",
    ).join("") +
    "</div>" +
    (pctMode && shown.some((s) => !s.rate)
      ? '<div class="note">OPD billed has no percentage; it is left off the Percentage view.</div>'
      : "") +
    '<div class="chart-box tall ct-chart"><canvas id="ch-conv-trend"></canvas></div>' +
    '<table class="tbl no-sort ct-growth"><thead><tr><th>Series</th><th>From → to</th><th>Growth / degrowth</th>' +
    (CONV_TREND.cagr ? "<th>CAGR, quarter on quarter</th>" : "") +
    "</tr></thead><tbody>" +
    (growthRows.join("") ||
      '<tr><td colspan="4">Tick a series above.</td></tr>') +
    "</tbody></table>" +
    '<div class="note">Growth is the last ' +
    (quarterly ? "complete quarter" : "month") +
    " against the first with a figure; a part month or quarter is drawn but not counted. CAGR = (last ÷ first)^(1 ÷ quarters between) − 1, over complete quarters only." +
    (shown.some((s) => s.opip)
      ? " OP→IP figures come from the HIS admission feed and fill in a moment after the rest."
      : "") +
    "</div>";
  makeChart("ch-conv-trend", {
    unavailableReason: labels.length
      ? "no history for these series"
      : "the monthly history is loading",
    type: "line",
    data: {
      labels: periods.map(
        (p) => p.label + (quarterly && !p.complete ? " (part)" : ""),
      ),
      datasets: shown
        .filter((s) => !pctMode || s.rate)
        .map((s) => ({
          label: pctMode && s.rate ? s.rate : s.label,
          data: convTrendValues(t, s, periods, CONV_TREND.mode),
          borderColor: s.color,
          backgroundColor: s.color,
          tension: 0.3,
          pointRadius: 2.5,
          borderWidth: CONV_TREND.focus === s.key ? 3 : 1.8,
          spanGaps: false,
        })),
    },
    options: {
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) =>
              ctx.dataset.label +
              ": " +
              (pctMode ? octaPctText(ctx.raw) : fmtIN(ctx.raw)),
          },
        },
      },
      scales: {
        y: {
          ticks: {
            font: { size: 10 },
            callback: (v) => (pctMode ? v + "%" : fmtIN(v)),
          },
        },
        x: { grid: { display: false }, ticks: { font: { size: 10 } } },
      },
      maintainAspectRatio: false,
    },
  });
}
/* The tab in view: the page always opens on Admission (spec D.3), and a redraw keeps the tab. */
let CONV_TAB = "Admission";
function svcTab(btn, svc) {
  CONV_TAB = svc;
  document
    .querySelectorAll("#svc-tabs button")
    .forEach((b) => b.classList.toggle("on", b === btn));
  const s = SVC_TABS[svc];
  document.getElementById("svc-admission").style.display = s ? "none" : "";
  for (const id of ["svc-opp", "svc-linac", "svc-other"])
    document.getElementById(id).style.display =
      s && s.host === id ? "" : "none";
  for (const id of ["svc-opp", "svc-linac", "svc-other"])
    if (!s || s.host !== id) document.getElementById(id).innerHTML = "";
  if (s && !serviceShown(svc))
    document.getElementById(s.host).innerHTML =
      '<div class="next-release-panel">Conversion – ' +
      octaText(s.name) +
      ": " +
      NEXT_RELEASE.toLowerCase() +
      ".</div>";
  else if (s) renderServiceTab(svc);
  syncTrendPanels();
}
/* ---------------------------------------------------------------------------
   Conversion – PET-CT, CT, MRI, USG, LAB, Pharmacy, LINAC and OPP. Spec D.3: the same layout as
   Admission, from each service's own rows in the Advised section read (sections.ts
   conversionServicesSql): funnel, department → doctor → payor → patients, the advised that did not
   convert, and the monthly trend from the service's card series.
   --------------------------------------------------------------------------- */
const SVC_TABS = {
  "PET-CT": { id: "pet", host: "svc-other", name: "PET-CT" },
  CT: { id: "ct", host: "svc-other", name: "CT" },
  MRI: { id: "mri", host: "svc-other", name: "MRI" },
  USG: { id: "usg", host: "svc-other", name: "USG" },
  LAB: { id: "lab", host: "svc-other", name: "Lab" },
  Pharmacy: { id: "pharm", host: "svc-other", name: "Pharmacy" },
  LINAC: { id: "linac", host: "svc-linac", name: "LINAC" },
  OPP: { id: "opp", host: "svc-opp", name: "OPP" },
};
/* What converted means, per service: the card's info text says the same. */
const SVC_RULE = {
  linac:
    "Advised: a prescription captured in Radiation Oncology (the radiation oncologist's advice). Converted: a radiotherapy bill (IGRT, VMAT, IMRT, 3DCRT, SRS/SBRT, simulation or RT planning) at the unit within the saved LINAC window, default 15 days. Consultation bills don't count.",
  opp: "Advised: the prescription's OPP flag. Converted: the unit marks the procedure converted after advice (D-06). A unit that never marks it shows 0 converted.",
  usg: "Advised: the prescription's USG flag. Converted: an ultrasound or doppler bill at the unit within the saved USG window, default 7 days.",
};
const svcRule = (s) =>
  SVC_RULE[s.id] ||
  "Advised: the prescription's " +
    s.name +
    " flag. Converted: a " +
    s.name +
    " bill at the unit within the saved service window, default 7 days.";
let SVC_CURRENT = null;
const SVC_OPEN = { depts: {}, doctors: {} };
/* The page's department and doctor filters carry into every tab. */
function svcRows(detail) {
  const dept = pf("conv-dept");
  const many = CONV_DEPTS.length > 1 ? CONV_DEPTS : null;
  return (detail?.deptDoc || []).filter(
    (r) =>
      (many ? many.includes(r[0]) : !dept || r[0] === dept) && inConvDoc(r[1]),
  );
}
const svcSum = (rows, i) =>
  rows.length && rows.every((r) => Number.isFinite(r[i]))
    ? rows.reduce((n, r) => n + r[i], 0)
    : null;
const svcLeft = (advised, converted, base) =>
  Number.isFinite(converted) && Number.isFinite(base ?? advised)
    ? Math.max(0, (base ?? advised) - converted)
    : null;
function svcPatients(dept, doctor, payor, converted) {
  const s = SVC_CURRENT;
  if (!s) return;
  return window.octaList?.("advised", {
    pageCohort: "all",
    adviceFlag: s.id,
    ...(dept ? { deptLabel: dept } : {}),
    ...(doctor ? { doctorLabel: doctor } : {}),
    ...(payor ? { payor } : {}),
    ...(converted ? { converted } : {}),
    title: [
      s.name,
      converted === "1"
        ? "converted"
        : converted === "0"
          ? "advised, not converted"
          : "advised",
      doctor || dept || "",
      payor && payor !== "All" ? payor : "",
    ]
      .filter(Boolean)
      .join(" · "),
  });
}
function toggleSvcDept(dept) {
  SVC_OPEN.depts[dept] = !SVC_OPEN.depts[dept];
  fillSvcTable();
}
function toggleSvcDoctor(key) {
  SVC_OPEN.doctors[key] = !SVC_OPEN.doctors[key];
  fillSvcTable();
}
/* Department → Doctor → Payor → patient list, as the Admission conversion report. */
function fillSvcTable() {
  const s = SVC_CURRENT;
  const tb = document.querySelector("#tbl-svc tbody");
  if (!s || !tb) return;
  const rows = svcRows(ADVISED_DETAIL?.[s.id]).filter((r) => r[3] > 0);
  if (!rows.length) {
    tb.innerHTML =
      '<tr><td colspan="7" class="note">Nothing here: no ' +
      octaText(s.name) +
      " advice in these dates.</td></tr>";
    return;
  }
  const groups = {};
  rows.forEach((r) => (groups[r[0]] = groups[r[0]] || []).push(r));
  const cells = (cap, adv, conv, base) =>
    "<td>" +
    fmtIN(cap) +
    "</td><td>" +
    fmtIN(adv) +
    "</td><td>" +
    octaPctText(pctOf(adv, cap)) +
    "</td><td>" +
    fmtIN(conv) +
    "</td><td>" +
    octaPctText(pctOf(conv, base ?? adv)) +
    "</td><td>" +
    fmtIN(svcLeft(adv, conv, base)) +
    "</td>";
  tb.innerHTML = Object.keys(groups)
    .sort((a, b) => svcSum(groups[b], 3) - svcSum(groups[a], 3))
    .map((dept) => {
      const docs = groups[dept];
      const open = !!SVC_OPEN.depts[dept];
      let html =
        '<tr class="matrix-row" style="cursor:pointer" onclick="toggleSvcDept(\'' +
        octaText(octaArg(dept)) +
        '\')"><td style="text-align:left"><span class="mx-caret">' +
        (open ? "▾" : "▸") +
        "</span> " +
        octaText(dept) +
        "</td>" +
        cells(
          svcSum(docs, 2),
          svcSum(docs, 3),
          svcSum(docs, 7),
          svcSum(docs, 8),
        ) +
        "</tr>";
      if (open)
        html += docs
          .sort((a, b) => b[3] - a[3])
          .map((r) => {
            const key = dept + "\u0000" + r[1];
            const args =
              octaText(octaArg(dept)) + "','" + octaText(octaArg(r[1]));
            return (
              '<tr class="matrix-drill" style="cursor:pointer" onclick="toggleSvcDoctor(\'' +
              octaText(octaArg(key)) +
              '\')"><td style="text-align:left;padding-left:38px"><span class="mx-caret">' +
              (SVC_OPEN.doctors[key] ? "▾" : "▸") +
              '</span> <span onclick="event.stopPropagation()">' +
              octaDoctorLink(r[1]) +
              "</span></td>" +
              cells(r[2], r[3], r[7], r[8]) +
              "</tr>" +
              (SVC_OPEN.doctors[key]
                ? '<tr class="matrix-drill"><td colspan="7" style="text-align:left;padding-left:60px">' +
                  ["All", "CTI", "Non-CTI"]
                    .map(
                      (payor) =>
                        '<button class="mx-action"' +
                        payorLock(payor) +
                        " onclick=\"svcPatients('" +
                        args +
                        "','" +
                        payor +
                        "')\">" +
                        payor +
                        " patients →</button>",
                    )
                    .join(" ") +
                  ' <button class="mx-action" onclick="svcPatients(\'' +
                  args +
                  "','All','0')\">Not converted →</button></td></tr>"
                : "")
            );
          })
          .join("");
      return html;
    })
    .join("");
}
/* The service's monthly rate: its Command Center card series (USG, with no card, its own). */
function svcSeries(id) {
  const card = (P.units[ACTIVE_UNIT]?.cmdKpis || CMD_KPIS).find(
    (k) => k.key === id,
  );
  return P.units[ACTIVE_UNIT]?.kpiSeries?.[id] ?? card?.series ?? [];
}
function renderServiceTab(tab) {
  const s = SVC_TABS[tab];
  const host = s && document.getElementById(s.host);
  if (!host) return;
  SVC_CURRENT = s;
  SVC_OPEN.depts = {};
  SVC_OPEN.doctors = {};
  // The Advised page's read holds every service's rows; this tab asks for it once.
  window.OCTA?.loadSection?.("advised");
  const detail = ADVISED_DETAIL?.[s.id];
  const title = "Conversion – " + tab;
  if (!detail?.funnel) {
    const failed =
      P.meta.unavailable?.conversionServices ||
      P.meta.unavailable?.advisedDetail ||
      P.meta.unavailable?.["section:advised"];
    host.innerHTML =
      '<div class="empty-state"><b id="svc-other-title">' +
      octaText(title) +
      "</b>" +
      (failed
        ? "Not available: this service's figures couldn't be read. Try again shortly."
        : window.OCTA?.sectionLoaded?.("advised")
          ? "No figures for this service at this unit in the selected window."
          : "Loading this service's figures…") +
      "</div>";
    return;
  }
  const filtered =
    !!pf("conv-dept") || convDocsChosen().length > 0 || CONV_DEPTS.length > 1;
  const rows = svcRows(detail);
  const f = detail.funnel;
  const captured = filtered ? svcSum(rows, 2) : f.captured;
  const advised = filtered ? svcSum(rows, 3) : f.advised;
  const converted = filtered ? svcSum(rows, 7) : f.fulfilled;
  const base = filtered ? svcSum(rows, 8) : (f.fulfilledBase ?? f.advised);
  const left = svcLeft(advised, converted, base);
  const convPct = pctOf(converted, base);
  const label = s.id === "opp" ? "Converted" : "Billed in window";
  const notes = (detail.unitNotes || [])
    .map((n) => '<div class="note">' + octaText(n) + "</div>")
    .join("");
  const step = (cls, lbl, value, sub, kind, stage, foot) =>
    '<div class="fstep ' +
    cls +
    '" style="cursor:pointer" onclick="' +
    (stage === 3
      ? "svcPatients('','','All','0')"
      : "funnelStage('" +
        kind +
        "','" +
        octaText(octaArg(tab + " · " + lbl)) +
        "','" +
        s.id +
        "'," +
        stage +
        ")") +
    '"><div class="fs-lbl">' +
    octaText(lbl) +
    '</div><div class="fs-val">' +
    fmtIN(value) +
    '</div><div class="fs-pct">' +
    octaText(sub) +
    "</div>" +
    (foot || "") +
    "</div>";
  const series = svcSeries(s.id);
  host.innerHTML =
    (s.id === "linac" || s.id === "opp" ? "" : diagPanel(s.id)) +
    '<div class="note" style="margin-top:12px">' +
    octaText(svcRule(s)) +
    "</div>" +
    notes +
    '<div class="pit-panel"><div class="funnel-wrap" style="margin-top:14px"><div class="funnel-row">' +
    step(
      "f-captured",
      "Captured",
      captured,
      "OPD prescriptions",
      "captured",
      0,
    ) +
    step(
      "f-advised",
      s.name + " advised",
      advised,
      octaPctText(pctOf(advised, captured)) + " of captured",
      "advised",
      1,
    ) +
    step(
      "f-converted",
      label,
      converted,
      octaPctText(convPct) + " of advised",
      "advised",
      2,
      fstepFoot({
        curr: convPct,
        prev: filtered || BASIS === "op" ? null : lastMonthOf(series),
        goodDir: "up",
      }),
    ) +
    step(
      "f-lost",
      "Advised, not converted",
      left,
      octaPctText(pctOf(left, base)) + " of advised",
      "advised",
      3,
    ) +
    "</div></div>" +
    (s.id === "opp" ? oppTiles(left, advised) : "") +
    '<div class="grid g-2" style="margin-top:16px">' +
    '<div class="card chart-card"><div class="cc-head"><h3>Converted vs not converted</h3></div><div class="ch-sub">' +
    octaText(s.name) +
    " advised in these dates · tap a segment for its patients</div>" +
    '<div class="chart-box tall"><canvas id="svc-split"></canvas></div></div>' +
    '<div class="card chart-card"><div class="cc-head"><h3>Advised, not converted — by department</h3></div><div class="ch-sub">where ' +
    octaText(s.name) +
    " leaks · tap a bar for its patients</div>" +
    '<div class="chart-box tall"><canvas id="svc-dept"></canvas></div></div>' +
    "</div></div>" +
    '<div class="comp-trend-grid trend-panel" style="display:none">' +
    '<div class="ucard teal"><div class="u-lbl">' +
    octaText(
      svcLabel(s.id, (BASIS === "adv" ? "Advised" : "OP") + " to " + s.name),
    ) +
    ' %</div><div class="tcard-box"><canvas id="ct-svc-rate"></canvas></div><div class="u-sub">monthly · the Command Center rate</div></div>' +
    "</div>" +
    '<div class="sec-title"><h2>' +
    octaText(s.name) +
    ' conversion report</h2><div class="rule"></div><span class="note">department → doctor → payor → patients</span></div>' +
    '<div class="tbl-wrap"><table id="tbl-svc" class="matrix-tbl"><thead><tr><th style="text-align:left">Department</th><th>OPD Captured</th><th>Advised</th><th>Advised %</th><th>' +
    octaText(label) +
    "</th><th>Conversion %</th><th>Not converted</th></tr></thead><tbody></tbody></table></div>" +
    (s.id === "opp" ? oppTopFive() : "");
  fillSvcTable();
  if (s.id === "opp") fillOppTable();
  makeChart("svc-split", {
    type: "doughnut",
    data: {
      labels: [label, "Not converted"],
      datasets: [
        {
          data: [converted, left],
          backgroundColor: ["#0566ff", "#C7CEDC"],
          borderWidth: 2,
          borderColor: "#fff",
        },
      ],
    },
    options: {
      cutout: "62%",
      plugins: { legend: { position: "right" } },
      maintainAspectRatio: false,
    },
  });
  const byDept = {};
  rows.forEach((r) => {
    const n = svcLeft(r[3], r[7], r[8]);
    if (Number.isFinite(n) && n > 0) byDept[r[0]] = (byDept[r[0]] || 0) + n;
  });
  const top = Object.entries(byDept)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  makeChart("svc-dept", {
    unavailableReason: "every advised patient converted, or none was advised",
    type: "bar",
    data: {
      labels: top.map((x) => x[0]),
      datasets: [
        {
          data: top.map((x) => x[1]),
          backgroundColor: "#f94839",
          borderRadius: 4,
        },
      ],
    },
    options: {
      indexAxis: "y",
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { font: { size: 9 } } },
        y: { grid: { display: false }, ticks: { font: { size: 9 } } },
      },
      maintainAspectRatio: false,
    },
  });
  const t = trendAgg(P.meta.monthLabels, filtered ? [] : series);
  makeChart("ct-svc-rate", {
    unavailableReason: filtered ? FILTERED_TREND : undefined,
    type: "line",
    data: {
      labels: t.labels,
      datasets: [
        {
          data: t.series,
          borderColor: "#0566ff",
          backgroundColor: "rgba(40,57,95,.06)",
          fill: true,
          tension: 0.35,
          pointRadius: 2,
        },
      ],
    },
    options: {
      plugins: { legend: { display: false } },
      scales: {
        y: { ticks: { font: { size: 9 }, callback: (v) => v + "%" } },
        x: { grid: { display: false }, ticks: { font: { size: 9 } } },
      },
      maintainAspectRatio: false,
    },
  });
  syncTrendPanels();
}
/* deep-link from the Command Center "Advised to LINAC %" card */
function goLinacService() {
  go("conversion");
  const tabs = document.querySelectorAll("#svc-tabs button");
  const t = [...tabs].find((b) => /LINAC/.test(b.textContent));
  if (t) svcTab(t, "LINAC");
}
/* deep-link from the Command Center "OP to OPP %" card */
function goOppService() {
  go("conversion");
  const tabs = document.querySelectorAll("#svc-tabs button");
  const t = [...tabs].find((b) => /OPP/.test(b.textContent));
  if (t) svcTab(t, "OPP");
}
const CONV_OPEN = { depts: {}, doctors: {} };
function toggleConvDept(dept) {
  CONV_OPEN.depts[dept] = !CONV_OPEN.depts[dept];
  fillConversionTable();
}
function toggleConvDoctor(dept, doctor) {
  const key = dept + "\u0000" + doctor;
  CONV_OPEN.doctors[key] = !CONV_OPEN.doctors[key];
  fillConversionTable();
}
/* The bottom of the drill: everyone advised under this department, doctor and payor. */
function convPatients(dept, doctor, payor, slm) {
  return window.OCTA.drill(slm ? "pipeline" : "advised", {
    deptLabel: dept,
    doctorLabel: doctor,
    payor,
    ...(slm ? { slm } : {}),
    title: [doctor, payor === "All" ? "" : payor].filter(Boolean).join(" · "),
  });
}
function conversionDoctorList(dept) {
  const cv = DB.conversion;
  const served = cv.deptDoctors?.[dept];
  if (Array.isArray(served)) return served.filter((x) => inConvDoc(x[0]));
  if (dept === "Cardiology" && cv.cardiologyDoctors?.length)
    return cv.cardiologyDoctors;
  return (ADVISED_DETAIL?.opip?.deptDoc || [])
    .filter((r) => r[0] === dept)
    .map((r) => [r[1], null, null, null, r[2], null, r[3], r[4], r[7], r[5]]);
}
/* The pipeline for the dates by department, or by one department's doctors, from the page's rows. */
function convPeriodBy(level, dept) {
  const rows = convPeriodRows();
  if (!rows) return null;
  const out = new Map();
  for (const r of rows) {
    if (level === "doctor" && r[0] !== dept) continue;
    const key = level === "doctor" ? r[1] : r[0];
    out.set(key, [...(out.get(key) || []), r]);
  }
  return {
    of: (key) => {
      const g = out.get(key) || [];
      return { leads: convSum(g, 3), valueL: convPriced(g, 4, 3) };
    },
  };
}
/* A doctor row in the table's column order: Department -> Doctor, nothing below the doctor (review
   2026-12-02; the page's CTI filter covers the payor split the drill used to hold). */
function conversionDoctorRows(dept) {
  const list = conversionDoctorList(dept);
  const shown = CONV_ORDER.filter((id) => !CONV_HIDDEN.has(id));
  if (!list.length)
    return (
      '<tr class="drill-row"><td colspan="' +
      shown.length +
      '" class="note">Nothing here</td></tr>'
    );
  const period = convPeriodBy("doctor", dept);
  const admitting = convAdmitting(dept);
  return list
    .map(
      ([
        name,
        billed,
        adm,
        opip,
        cap,
        comp,
        adv,
        advP,
        admitted,
        conv,
        lost,
        lostP,
        spill,
      ]) => {
        const open = period ? period.of(name) : null;
        const values = {
          dept: octaDoctorLink(name),
          billed,
          adm,
          opip,
          opipNoEr: null,
          opipAdm: admitting ? opip : null,
          rev: null,
          cap,
          comp,
          adv,
          advP,
          admitted,
          conv,
          spill,
          lost,
          lostP,
          periodPipe: open ? open.leads : null,
          periodValue: open ? open.valueL : null,
          pipe: null,
          pipeP: null,
          pv: null,
        };
        return '<tr class="drill-row">' + convCells(values, true) + "</tr>";
      },
    )
    .join("");
}
/* The non-admitting specialties (owner's list, 2026-12-02): the server's one list, overview.ts
   SHEET_NON_ADMITTING, which K21 and the OP to IP variants use. octa-ui-contract pins the two equal. */
const CONV_NON_ADMITTING = [
  "anaesthesiology",
  "clinical psychology",
  "dental",
  "dermatology",
  "dietetics",
  "dietician",
  "dietitian",
  "endocrinology",
  "diabetology",
  "interventional radiology",
  "nuclear medicine",
  "physiotherapy",
  "psychiatry",
];
const convAdmitting = (dept) =>
  !CONV_NON_ADMITTING.includes(
    String(dept || "")
      .trim()
      .toLowerCase(),
  );
/* The report's columns (review 2026-12-02): a stable key each, grouped under a two-row header. A view
   saves the keys it hides, so a later column never shifts an old view. */
const CONV_COLUMNS = [
  { key: "dept", label: "Department", group: "" },
  { key: "billed", label: "OPD Billed", group: "Volume", fmt: "n" },
  { key: "adm", label: "Admitted (HIS)", group: "Volume", fmt: "n" },
  {
    key: "opip",
    label: "OP → IP % (overall, with ER)",
    group: "Volume",
    fmt: "p",
  },
  {
    key: "opipNoEr",
    label: "OP → IP % without ER & non-admitting",
    group: "Volume",
    fmt: "p",
  },
  {
    key: "opipAdm",
    label: "OP → IP % without non-admitting (with ER)",
    group: "Volume",
    fmt: "p",
  },
  { key: "rev", label: "Revenue (₹ Lacs)", group: "Volume", fmt: "l" },
  { key: "cap", label: "OPD Captured", group: "Capture", fmt: "n" },
  { key: "comp", label: "Capture %", group: "Capture", fmt: "p" },
  { key: "adv", label: "Advised", group: "Advice", fmt: "n" },
  { key: "advP", label: "Advised %", group: "Advice", fmt: "p" },
  { key: "admitted", label: "Converted", group: "Conversion", fmt: "n" },
  { key: "conv", label: "Converted %", group: "Conversion", fmt: "p" },
  { key: "spill", label: "Spillover Adm.", group: "Conversion", fmt: "n" },
  { key: "lost", label: "Lost Leads", group: "Pipeline / Lost", fmt: "n" },
  { key: "lostP", label: "Lost %", group: "Pipeline / Lost", fmt: "p" },
  {
    key: "periodPipe",
    label: "Pipeline (these dates)",
    group: "Pipeline / Lost",
    fmt: "n",
  },
  {
    key: "periodValue",
    label: "Pipeline Value (₹ Lacs, these dates)",
    group: "Pipeline / Lost",
    fmt: "l",
  },
  {
    key: "pipe",
    label: "Pipeline (as on today)",
    group: "Pipeline / Lost",
    fmt: "n",
  },
  {
    key: "pipeP",
    label: "Pipeline % (as on today)",
    group: "Pipeline / Lost",
    fmt: "p",
  },
  {
    key: "pv",
    label: "Pipeline Value (₹ Lacs, as on today)",
    group: "Pipeline / Lost",
    fmt: "l",
  },
];
const CONV_ORDER = CONV_COLUMNS.map((c) => c.key);
/* Choosable, not shown at first: the other OP to IP figures and the as-on-today pipeline. */
const CONV_DEFAULT_HIDDEN = ["opipNoEr", "opipAdm", "pipe", "pipeP", "pv"];
/* A view saved before the keys held the old table's column positions. */
const CONV_LEGACY = [
  "dept",
  "billed",
  "adm",
  "opip",
  "rev",
  "cap",
  "comp",
  "adv",
  "advP",
  "admitted",
  "conv",
  "lost",
  "lostP",
  "pipe",
  "pipeP",
  "pv",
  "spill",
];
const convKeysOf = (hidden) =>
  (hidden || [])
    .map((h) => (typeof h === "number" ? CONV_LEGACY[h] : h))
    .filter((h) => CONV_ORDER.includes(h) && h !== "dept");
/* KPI sheet K18 and spec D-53, worded as the server counts them (sections.spilloverSql, cohort.lostLead). */
const CONV_COL_TIPS = {
  lost: "Advised leads in the window marked lost in the source data. A lead the source has not marked won or lost stays in the pipeline, whatever its age.",
  spill:
    "Converted leads admitted in the selected dates whose consult was in the calendar month before the month of admission. Across several months, each admission is compared with the month before its own. The admission is the patient's first HIS admission at the unit within 90 days of the consult.",
  periodPipe:
    "Leads advised in the selected dates that are still open today: neither converted nor lost. Advised − converted − lost.",
  opipNoEr:
    "The app's without-ER figure (KPI sheet K21): admissions that are not ER-only, ÷ OPD billed, for admitting specialties only. Blank for a non-admitting department.",
  opipAdm:
    "Admissions with ER kept ÷ OPD billed, for admitting specialties only (K21's list). Blank for a non-admitting department.",
};
let CONV_SORT = { key: "billed", dir: "desc" };
function setConvSort(key) {
  if (typeof key === "number") key = CONV_LEGACY[key] || "billed";
  if (CONV_SORT.key === key) {
    CONV_SORT.dir = CONV_SORT.dir === "desc" ? "asc" : "desc";
  } else {
    CONV_SORT = { key, dir: "desc" };
  }
  refreshConvHead();
  fillConversionTable();
}
function refreshConvHead() {
  const head = document.querySelector("#tbl-conv thead");
  if (head) head.innerHTML = convHead();
}
/* Two header rows: each group over its shown columns, a light rule where a group starts. */
function convHead() {
  const shown = CONV_COLUMNS.filter((c) => !CONV_HIDDEN.has(c.key));
  const groups = [];
  for (const c of shown) {
    const last = groups[groups.length - 1];
    if (last && last.group === c.group) last.n++;
    else groups.push({ group: c.group, n: 1 });
  }
  const starts = convGroupStarts();
  const top = groups
    .map((g) =>
      g.group
        ? '<th scope="colgroup" class="cg-head cg-start" colspan="' +
          g.n +
          '">' +
          octaText(g.group) +
          "</th>"
        : '<th scope="col" rowspan="2" class="sortable conv-first' +
          (CONV_SORT.key === "dept" ? " sorted" : "") +
          '" onclick="setConvSort(\'dept\')">Department ' +
          convArrow("dept") +
          "</th>",
    )
    .join("");
  const bottom = shown
    .filter((c) => c.group)
    .map(
      (c) =>
        '<th scope="col" class="sortable' +
        (CONV_SORT.key === c.key ? " sorted" : "") +
        (starts.has(c.key) ? " cg-start" : "") +
        '" onclick="setConvSort(\'' +
        c.key +
        "')\">" +
        octaText(c.label) +
        (CONV_COL_TIPS[c.key]
          ? ' <span class="info" tabindex="0" data-tip="' +
            octaText(CONV_COL_TIPS[c.key]) +
            '" onclick="event.stopPropagation()">i</span>'
          : "") +
        " " +
        convArrow(c.key) +
        "</th>",
    )
    .join("");
  return "<tr>" + top + "</tr><tr>" + bottom + "</tr>";
}
function convArrow(key) {
  return CONV_SORT.key === key
    ? '<span class="sort-ar on">' +
        (CONV_SORT.dir === "asc" ? "▲" : "▼") +
        "</span>"
    : '<span class="sort-ar">⇅</span>';
}
/* The first shown column of every group. */
function convGroupStarts() {
  const starts = new Set();
  let group = null;
  for (const c of CONV_COLUMNS) {
    if (CONV_HIDDEN.has(c.key)) continue;
    if (c.group !== group) starts.add(c.key);
    group = c.group;
  }
  return starts;
}
/* One row's cells in column order, each formatted as its column reads. */
function convCells(values, doctorRow) {
  const starts = convGroupStarts();
  return CONV_COLUMNS.filter((c) => !CONV_HIDDEN.has(c.key))
    .map((c) => {
      const v = values[c.key];
      const cls = starts.has(c.key) && c.group ? ' class="cg-start"' : "";
      if (c.key === "dept")
        return (
          "<td" + (doctorRow ? ' class="conv-doc"' : "") + ">" + v + "</td>"
        );
      if (c.key === "pv" && values.pvHtml)
        return values.pvHtml.replace("<td", "<td" + cls);
      if (c.key === "periodValue" && v == null && values.periodPipe > 0)
        return "<td" + cls + ">No ARPD</td>";
      if (c.key === "pv" && v == null && values.pipe > 0)
        return "<td" + cls + ">No ARPD</td>";
      let text;
      if (v == null || (typeof v === "number" && !Number.isFinite(v)))
        text = "—";
      else if (c.fmt === "p")
        text =
          typeof v === "number"
            ? octaFixed(v, Number.isInteger(v) ? 0 : 2) + "%"
            : v;
      else if (c.fmt === "l")
        text = Number(v).toLocaleString("en-IN", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
      else text = typeof v === "number" ? fmtIN(v) : v;
      return "<td" + cls + ">" + text + "</td>";
    })
    .join("");
}
function downloadConvReport() {
  return window.OCTA.exportView("csv");
}
/* ---- Conversion report: column chooser + saved view templates ---- */
let CONV_HIDDEN = new Set(CONV_DEFAULT_HIDDEN);

function applyConvColVisibility() {
  refreshConvHead();
  fillConversionTable();
}
function toggleConvCols(force) {
  const p = document.getElementById("conv-col-panel");
  if (!p) return;
  const show = typeof force === "boolean" ? force : p.style.display === "none";
  p.style.display = show ? "block" : "none";
  if (show) {
    buildConvColPanel();
    refreshConvTemplateSel();
  }
}
/* The column chooser closes like any pop-over: its Close button, Escape, or a click outside it. */
if (typeof document !== "undefined" && document.addEventListener) {
  const chooserOpen = () => {
    const p = document.getElementById?.("conv-col-panel");
    return p && p.style.display !== "none" ? p : null;
  };
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && chooserOpen()) toggleConvCols(false);
  });
  document.addEventListener("click", (event) => {
    const p = chooserOpen();
    const target = event.target;
    if (
      !p ||
      !target?.closest ||
      !target.isConnected ||
      p.contains(target) ||
      target.closest('[onclick^="toggleConvCols"]')
    )
      return;
    toggleConvCols(false);
  });
}
function buildConvColPanel() {
  const g = document.getElementById("ccp-grid");
  if (!g) return;
  let group = null;
  g.innerHTML = CONV_COLUMNS.map((c) => {
    const head =
      c.group && c.group !== group
        ? '<div class="ccp-group">' + octaText(c.group) + "</div>"
        : "";
    group = c.group;
    if (c.key === "dept")
      return (
        '<label class="ccp-item ccp-fixed"><input type="checkbox" checked disabled> ' +
        c.label +
        "</label>"
      );
    const on = !CONV_HIDDEN.has(c.key);
    return (
      head +
      '<label class="ccp-item"><input type="checkbox" ' +
      (on ? "checked" : "") +
      " onchange=\"toggleConvCol('" +
      c.key +
      "',this.checked)\"> " +
      octaText(c.label) +
      "</label>"
    );
  }).join("");
}
function toggleConvCol(key, on) {
  if (typeof key === "number") key = CONV_LEGACY[key];
  if (!key || key === "dept") return;
  if (on) CONV_HIDDEN.delete(key);
  else CONV_HIDDEN.add(key);
  applyConvColVisibility();
}
function loadConvTemplates() {
  return JSON.parse(octaStore.getItem("octaConvViews") || "{}");
}
async function storeConvTemplates(t) {
  await octaStore.setItem("octaConvViews", JSON.stringify(t));
}
async function loadConvViews() {
  void loadSharedConvViews();
  if (!window.OCTA?.store?.getItem) return;
  try {
    const views = await window.OCTA.store.getItem("octaConvViews");
    if (views && !Array.isArray(views)) {
      octaStoreCache.set("octaConvViews", JSON.stringify(views));
      refreshConvTemplateSel();
    }
  } catch {
    // The picker stays at the default view; saving still reports its own failure.
  }
}
/* D-41: a saved view can be shared with the unit it was saved for; the others stay the user's own. */
let SHARED_CONV_VIEWS = [];
const activeUnitKey = () =>
  P.scope.units.find((u) => u.name === ACTIVE_UNIT)?.unitId || null;
async function loadSharedConvViews() {
  const unitKey = activeUnitKey();
  SHARED_CONV_VIEWS = [];
  if (!unitKey || !window.OCTA?.request) return refreshConvTemplateSel();
  try {
    const r = await window.OCTA.request(
      "/api/octa/shared-conv-views?unitKey=" + encodeURIComponent(unitKey),
    );
    SHARED_CONV_VIEWS = Array.isArray(r?.views) ? r.views : [];
  } catch {
    // The user's own views still work.
  }
  refreshConvTemplateSel();
}
async function shareConvTemplate() {
  const unitKey = activeUnitKey();
  const note = document.getElementById("conv-tpl-note");
  const say = (text) => {
    if (note) note.textContent = text;
  };
  const inp = document.getElementById("conv-tpl-name");
  const sel = document.getElementById("conv-tpl-sel");
  const name =
    (inp?.value || "").trim() || (sel?.value || "").replace(/^shared:/, "");
  if (!unitKey) return say("Choose one unit to share a view with it.");
  if (!name) return say("Name the view first.");
  try {
    await window.OCTA.request("/api/octa/shared-conv-views", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ unitKey, name, hidden: [...CONV_HIDDEN] }),
    });
    say("Shared with " + ACTIVE_UNIT + ".");
    await loadSharedConvViews();
    if (sel) sel.value = "shared:" + name;
  } catch {
    say("Could not share this view. Try again.");
  }
}
function refreshConvTemplateSel() {
  const sel = document.getElementById("conv-tpl-sel");
  if (!sel) return;
  const t = loadConvTemplates();
  const cur = sel.value;
  sel.innerHTML =
    '<option value="">Saved views…</option>' +
    Object.keys(t)
      .map(
        (n) =>
          '<option value="' + octaText(n) + '">' + octaText(n) + "</option>",
      )
      .join("") +
    SHARED_CONV_VIEWS.map(
      (v) =>
        '<option value="shared:' +
        octaText(v.name) +
        '">Shared: ' +
        octaText(v.name) +
        "</option>",
    ).join("");
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}
async function saveConvTemplate() {
  const inp = document.getElementById("conv-tpl-name");
  if (!inp) return;
  const name = (inp.value || "").trim();
  if (!name) {
    inp.focus();
    return;
  }
  const t = loadConvTemplates();
  t[name] = [...CONV_HIDDEN];
  await storeConvTemplates(t);
  inp.value = "";
  refreshConvTemplateSel();
  const sel = document.getElementById("conv-tpl-sel");
  if (sel) sel.value = name;
}
/* No name: the default columns (Reset). */
function applyConvTemplate(name) {
  if (!name) {
    CONV_HIDDEN = new Set(CONV_DEFAULT_HIDDEN);
  } else if (name.startsWith("shared:")) {
    const view = SHARED_CONV_VIEWS.find((v) => "shared:" + v.name === name);
    CONV_HIDDEN = new Set(convKeysOf(view?.hidden));
  } else {
    const t = loadConvTemplates();
    CONV_HIDDEN = new Set(convKeysOf(t[name]));
  }
  applyConvColVisibility();
  buildConvColPanel();
}
function fillConversionTable() {
  const cv = conversionView();
  const tb = document.querySelector("#tbl-conv tbody");
  if (!tb) return;
  const period = convPeriodBy("department");
  const variants = DB.conversion.opipVariants;
  const rows = cv.depts.map((d) => {
    const [
      dept,
      b,
      adm,
      opip,
      rev,
      cap,
      comp,
      advN,
      advP,
      admAdv,
      conv,
      lost,
      lostP,
      pipe,
      pipeP,
      pv,
      spill,
    ] = d;
    const v = variants?.available ? variants.depts?.[dept] : null;
    const open = period ? period.of(dept) : null;
    return {
      dept,
      billed: b,
      adm,
      opip,
      opipNoEr: v ? v.noEr : null,
      opipAdm: v ? v.admitting : null,
      rev,
      cap,
      comp,
      adv: advN,
      advP,
      admitted: admAdv,
      conv,
      spill,
      lost,
      lostP,
      periodPipe: open ? open.leads : null,
      periodValue: open ? open.valueL : null,
      pipe,
      pipeP,
      pv,
    };
  });
  const key = CONV_SORT.key,
    dir = CONV_SORT.dir === "asc" ? 1 : -1;
  rows.sort((a, b) => {
    const av = a[key],
      bv = b[key];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === "string") return dir * av.localeCompare(bv);
    return dir * (av - bv);
  });
  const per = convPeriodFigures(cv);
  tb.innerHTML =
    rows
      .map((r) => {
        const deptOpen = !!CONV_OPEN.depts[r.dept];
        const cells = convCells({
          ...r,
          dept: `<button class="expand-btn" onclick="toggleConvDept('${octaText(octaArg(r.dept))}')" aria-label="Expand department doctors">${deptOpen ? "−" : "+"}</button>${octaText(r.dept)}`,
        });
        return (
          "<tr>" +
          cells +
          "</tr>" +
          (deptOpen ? conversionDoctorRows(r.dept) : "")
        );
      })
      .join("") +
    (cv.filtered
      ? ""
      : '<tr class="total-row">' +
        convCells({
          dept: "Total",
          billed: cv.cards.billed,
          adm: cv.cards.hisAdm,
          opip: cv.cards.opip,
          opipNoEr: variants?.available ? variants.noEr : null,
          opipAdm: variants?.available ? variants.admitting : null,
          rev: cv.cards.revenue,
          cap: cv.cards.captured,
          comp: cv.cards.capPct,
          adv: cv.cards.advised,
          advP: cv.cards.advPct,
          admitted: cv.cards.admitted,
          conv: cv.cards.convPct,
          spill: cv.spillover,
          lost: cv.leadLost.vol,
          lostP: cv.leadLost.pct,
          periodPipe: per.leads,
          periodValue: per.valueL,
          pipe: cv.cards.pipeline,
          pipeP: null,
          pvHtml: convValueTotal(cv.pipelineValue),
        }) +
        "</tr>");
}
/* K16 total: the priced leads' value, and which open leads it leaves out for want of an ARPD. */
function convValueTotal(v) {
  if (!v) return "<td>—</td>";
  const text =
    v.valueL == null
      ? "No ARPD"
      : Number(v.valueL).toLocaleString("en-IN", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
  return (
    "<td>" +
    text +
    (v.note
      ? ' <span class="info" tabindex="0" data-tip="' +
        octaText(v.note) +
        '">i</span>'
      : "") +
    "</td>"
  );
}
/* Owner decision 2026-11-19: no separate card for leads open 90 days or more. Kept as a function so
   every page that placed it renders nothing in its place. */
const CUBE_AGE_BANDS = {
  "0–7 days": ["0-7"],
  "8–14 days": ["8-13", "14"],
  "15–30 days": ["15-30"],
  "31–60 days": ["31-60"],
  "61+ days": ["61-89"],
};
/* The Pipeline page behind the page filters, recounted from one grouped read of every open lead.
   Row: [slm, department, doctor, challenge, band, leads, value ₹ L, days open summed, estimate yes]. */
function pipelineView() {
  const p = DB.pipeline;
  const dept = pf("pipe-dept"),
    doc = pf("pipe-doctor"),
    age = pf("pipe-age"),
    chal = pf("pipe-chal");
  if (!dept && !doc && !age && !chal) return p;
  if (!Array.isArray(p.cube))
    return {
      ...p,
      filtered: true,
      vol: null,
      olderOpen: null,
      valueLacs: null,
      avgAge: null,
      stale: { count: null, pct: null, over1mo: null },
      estimate: { yes: null, no: null },
      slmRows: [],
      staleHot: [],
      staleBySlm: [],
      challenges: [],
      ageBuckets: p.ageBuckets.map(([label]) => [label, null]),
      slmTotal: { vol: null, valLacs: null, avgAge: null },
    };
  const tiles = serverCards(
    "pipeline",
    onlySet({ department: dept, doctor: doc, age, challenge: chal }),
  );
  const rows = p.cube.filter(
    (r) =>
      (!dept || r[1] === dept) &&
      (!doc || r[2] === doc) &&
      (!age || CUBE_AGE_BANDS[age]?.includes(r[4])) &&
      (!chal || r[3] === chal),
  );
  const leads = (list) => list.reduce((n, r) => n + (r[5] ?? 0), 0);
  const value = (list) => {
    const v = list.map((r) => r[6]).filter(Number.isFinite);
    return v.length ? v.reduce((n, x) => n + x, 0) : null;
  };
  const avgAge = (list) => {
    const n = leads(list);
    return n ? round1(list.reduce((t, r) => t + (r[7] ?? 0), 0) / n) : null;
  };
  const vol = leads(rows),
    totalValue = value(rows);
  const stale = rows.filter((r) => !["0-7", "8-13"].includes(r[4]));
  const grouped = (list) => {
    const groups = new Map();
    list.forEach((r) => {
      const key = r[0] + "\u0000" + r[1] + "\u0000" + r[2];
      groups.set(key, [...(groups.get(key) || []), r]);
    });
    return [...groups.values()];
  };
  const staleBySlm = grouped(stale)
    .map((g) => [g[0][0], g[0][2], g[0][1], leads(g), value(g), avgAge(g)])
    .sort((a, b) => (b[4] ?? -1) - (a[4] ?? -1) || b[3] - a[3]);
  const challenges = new Map();
  rows.forEach((r) =>
    challenges.set(r[3], (challenges.get(r[3]) || 0) + (r[5] ?? 0)),
  );
  return {
    ...p,
    filtered: true,
    vol: tiles.leads,
    // The 90+ list has no grouped read, so no figure; its list still narrows.
    olderOpen: null,
    valueLacs: tiles.valueL,
    avgAge: tiles.avgAge,
    stale: {
      count: tiles.stale,
      pct: tiles.stalePct,
      over1mo: tiles.over1mo,
    },
    estimate: { yes: tiles.estimateYes, no: tiles.estimateNo },
    ageBuckets: Object.entries(CUBE_AGE_BANDS).map(([label, bands]) => [
      label,
      leads(rows.filter((r) => bands.includes(r[4]))),
    ]),
    challenges: [...challenges.entries()].sort((a, b) => b[1] - a[1]),
    slmRows: grouped(rows).map((g) => [
      g[0][0],
      g[0][1],
      g[0][2],
      leads(g),
      pctOf(leads(g), vol),
      value(g),
      pctOf(value(g), totalValue),
      avgAge(g),
    ]),
    staleBySlm,
    staleHot: staleBySlm.slice(0, 5),
    slmTotal: { vol, valLacs: totalValue, avgAge: avgAge(rows) },
  };
}
/* ---------------- PIPELINE · where to take action (owner-approved mockup, 2026-12-02) ----------------
   The period's open leads by who has worked them, what they are worth, how long they have waited and
   who holds them. One grouped read (DB.pipeline.focus, sections.ts pipelineFocusSql) answers every
   card, focus row, band, challenge and SLM here; a patient list is read only when one is opened.
   Row: [track, cti, surgical, congo, high, band, challenge, slm, leads, value ₹ L, unpriced, days]. */
const PF_STEPS = [
  {
    label: "CTI",
    hint: "cash, corporate, TPA and insurance payors first",
    on: (r) => r[1] === 1,
  },
  {
    label: "Surgical",
    hint: "surgical advice converts to more revenue",
    on: (r) => r[2] === 1,
  },
  {
    label: "CONGO",
    hint: "cardiology, oncology, neurology, gastro, ortho",
    on: (r) => r[3] === 1,
  },
  { label: "₹1.5 L+", hint: "highest value first", on: (r) => r[4] === 1 },
];
const PF_BANDS = [
  ["all", "All ages"],
  ["0", "Under 1 day"],
  ["1-7", "1–7 days"],
  ["8-14", "8–14 days"],
  ["15-30", "15–30 days"],
  ["30+", "Over 30 days"],
];
const PF_TRACKS = { never: "Never worked", under: "Under work" };
// The page's picks survive a redraw; a new payload (dates, unit, payor) closes an open list.
const PF = {
  track: "never",
  depth: 0,
  age: "all",
  chal: "all",
  slm: null,
  list: null,
  payload: null,
  chals: [],
  slms: [],
};
const pfFmt = (n) => (Number.isFinite(n) ? n.toLocaleString("en-IN") : "—");
// Value in lakhs: crore from ₹100 L. Leads with no ARPD are left out of a value (K16).
const pfMoney = (v) =>
  !Number.isFinite(v)
    ? "No ARPD"
    : v >= 100
      ? "₹" + (v / 100).toFixed(2) + " Cr"
      : "₹" + v.toFixed(1) + " L";
const pfPct = (a, b) => (b ? Math.round((a / b) * 100) + "%" : "—");
function pfSum(rows) {
  let n = 0,
    v = 0,
    priced = 0,
    age = 0;
  for (const r of rows) {
    n += r[8] ?? 0;
    age += r[11] ?? 0;
    if (Number.isFinite(r[9])) {
      v += r[9];
      priced++;
    }
  }
  return { n, v: priced ? v : n ? null : 0, age };
}
const pfStepLabel = (depth) =>
  PF_STEPS.slice(0, depth)
    .map((s) => s.label)
    .join(" › ");
/** Everything the page shows, sliced from the grouped rows for the current picks. */
function pfView() {
  const F = DB.pipeline?.focus;
  if (!F || !Array.isArray(F.rows)) return null;
  if (PF.payload !== P) {
    PF.payload = P;
    PF.slm = null;
    PF.list = null;
  }
  const never = F.rows.filter((r) => r[0] === "never");
  const under = F.rows.filter((r) => r[0] === "under");
  const base = PF.track === "never" ? never : under;
  // Value comes last, and only for leads already being worked.
  const maxDepth = PF.track === "never" ? 3 : 4;
  const depth = Math.min(PF.depth, maxDepth);
  const sets = [base];
  PF_STEPS.slice(0, maxDepth).forEach((s, i) =>
    sets.push(sets[i].filter(s.on)),
  );
  const atDepth = sets[depth];
  const atAge =
    PF.age === "all" ? atDepth : atDepth.filter((r) => r[5] === PF.age);
  const showChal = PF.track === "under";
  const chal = showChal ? PF.chal : "all";
  const sel = chal === "all" ? atAge : atAge.filter((r) => r[6] === chal);
  const bySlm = new Map();
  for (const r of sel) {
    if (!bySlm.has(r[7])) bySlm.set(r[7], []);
    bySlm.get(r[7]).push(r);
  }
  const ranked = [...bySlm.entries()]
    .map(([name, rs]) => [name, pfSum(rs)])
    .sort(
      (a, b) =>
        b[1].n - a[1].n ||
        (b[1].v ?? 0) - (a[1].v ?? 0) ||
        (a[0] < b[0] ? -1 : 1),
    );
  const byChal = new Map();
  for (const r of atAge)
    byChal.set(r[6], (byChal.get(r[6]) || 0) + (r[8] ?? 0));
  return {
    F,
    never: pfSum(never),
    under: pfSum(under),
    total: pfSum(F.rows),
    base: pfSum(base),
    maxDepth,
    depth,
    sets: sets.map(pfSum),
    atDepth,
    atAge,
    chal,
    showChal,
    chals: [...byChal.entries()].sort(
      (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
    ),
    sel: pfSum(sel),
    ranked,
  };
}
function pfRedraw() {
  if (state.view === "pipeline") renderPipeline();
}
function pfTrack(track) {
  if (!PF_TRACKS[track]) return;
  Object.assign(PF, {
    track,
    depth: 0,
    age: "all",
    chal: "all",
    slm: null,
    list: null,
  });
  pfRedraw();
}
function pfDepth(depth) {
  Object.assign(PF, {
    depth: Number(depth) || 0,
    chal: "all",
    slm: null,
    list: null,
  });
  pfRedraw();
}
function pfAge(i) {
  const band = PF_BANDS[Number(i)];
  if (!band) return;
  Object.assign(PF, { age: band[0], slm: null, list: null });
  pfRedraw();
}
function pfChal(i) {
  const k = Number(i);
  Object.assign(PF, {
    chal: k < 0 ? "all" : (PF.chals[k] ?? "all"),
    slm: null,
    list: null,
  });
  pfRedraw();
}
function pfClose() {
  Object.assign(PF, { slm: null, list: null });
  pfRedraw();
}
/** One SLM's patients at the current focus, highest value first (drill kind pipelineFocus). */
function pfOpen(i) {
  const slm = PF.slms[Number(i)];
  const v = pfView();
  if (slm == null || !v) return;
  const focus = `${PF.track}.${v.depth}.${PF.age}`;
  const key = JSON.stringify([focus, v.chal, slm]);
  PF.slm = slm;
  PF.list = { key, status: "loading", rows: [] };
  pfRedraw();
  const done = (list) => {
    if (PF.list?.key !== key) return;
    PF.list = { key, ...list };
    pfRedraw();
  };
  if (!window.OCTA?.pipelineFocusList)
    return done({ status: "error", reason: "Not available right now." });
  window.OCTA.pipelineFocusList({
    focus,
    ...(v.chal === "all" ? {} : { challenge: v.chal }),
    slm,
  }).then(
    (res) =>
      done(
        Array.isArray(res?.rows) && res.status === "available"
          ? { status: "ok", rows: res.rows, hasMore: !!res.hasMore }
          : { status: "error", reason: "Not available right now." },
      ),
    (e) =>
      done({
        status: "error",
        reason:
          e?.status === 401
            ? "Session expired. Sign in again."
            : /not authorized/i.test(String(e?.message))
              ? "Patient detail is not authorized for your role."
              : "Not available right now. Try again in a moment.",
      }),
  );
}
/** The open list as a file, through the audited export: every patient of the focus, not only those shown. */
function pfDownload() {
  const v = pfView();
  if (!PF.slm || !v || !window.OCTA?.exportView) return;
  const list = PF.list;
  return window.OCTA.exportView("pipelineFocus", {
    focus: `${PF.track}.${v.depth}.${PF.age}`,
    ...(v.chal === "all" ? {} : { challenge: v.chal }),
    slm: PF.slm,
  }).catch((e) => {
    if (PF.list !== list) return;
    PF.list = {
      ...list,
      note: e?.message || "This file can't be prepared right now.",
    };
    pfRedraw();
  });
}
function pfListHtml(v) {
  const L = PF.list;
  if (!PF.slm || !L) return "";
  const n = v.ranked.find(([name]) => name === PF.slm)?.[1].n ?? null;
  const body =
    L.status === "loading"
      ? '<div class="pf-note">Loading the patient list…</div>'
      : L.status === "error"
        ? `<div class="pf-note">${octaText(L.reason)}</div>`
        : !L.rows.length
          ? '<div class="pf-note">No records for this selection</div>'
          : `<div class="tbl-wrap pf-tbl-wrap"><table class="pf-tbl pf-plist no-sort"><thead><tr><th>UHID</th><th>Department · doctor</th><th>Payor</th><th>Days open</th><th>Value</th><th>Last attempt</th><th>Last comment</th></tr></thead><tbody>${L.rows
              .map(
                (r) =>
                  `<tr><td class="pf-strong">${octaText(r.uhid ?? "—")}</td><td>${octaText(r.department ?? "—")} · ${octaText(r.doctor ?? "—")}</td><td>${octaText(r.payor ?? "—")}</td><td>${pfFmt(r.leadAge)}</td><td>${pfMoney(r.valueL)}</td><td>${
                    r.lastAttempt
                      ? octaText(octaDay(String(r.lastAttempt).slice(0, 10)))
                      : PF.track === "never"
                        ? "Never called"
                        : "—"
                  }</td><td class="pf-muted pf-wrap">${octaText(r.remarks || "—")}</td></tr>`,
              )
              .join("")}</tbody></table></div>`;
  const foot =
    L.status !== "ok" || !L.rows.length
      ? ""
      : `<div class="pf-foot">${
          L.hasMore
            ? `Showing the ${pfFmt(L.rows.length)} highest-value patients of ${pfFmt(n)}`
            : `All ${pfFmt(L.rows.length)} patients shown`
        } · patients advised in these dates and still open today${L.note ? " · " + octaText(L.note) : ""}</div>`;
  const download =
    L.status === "ok" && L.rows.length && window.OCTA?.canExport?.()
      ? '<button type="button" class="mx-action" onclick="pfDownload()">⬇ Download Excel</button>'
      : "";
  return `<div class="card pf-panel pf-list"><div class="pf-ph"><h3>Patient list · ${octaText(PF.slm)} · ${pfFmt(n)} patients, highest value first</h3><span class="pf-actions">${download}<button type="button" class="mx-action" onclick="pfClose()">Close list</button></span></div>${body}${foot}</div>`;
}
function renderPipeline() {
  const root = document.getElementById("view-pipeline");
  const v = pfView();
  // Owner 2026-12-08: no dates line (the filters already say it); the hint sits at the right, over Under work.
  const head = `<div class="pf-top"><span class="pf-tip">Click on the cards to see the detailed analysis</span></div>`;
  const missing = P.meta.unavailable?.pipelineFocus;
  if (!v) {
    root.innerHTML =
      head +
      `<div class="card pf-panel"><div class="pf-note">${
        missing || window.OCTA?.sectionLoaded?.("pipeline")
          ? "Not available for this selection."
          : "Loading the pipeline…"
      }</div></div>` +
      pipelineSnapshotHtml();
    return;
  }
  const trackCard = (track, s, sub) =>
    `<button type="button" class="pf-card pf-${track}${PF.track === track ? " on" : ""}" aria-pressed="${PF.track === track}" onclick="pfTrack('${track}')"><span class="pf-lbl">${PF_TRACKS[track]}</span><span class="pf-num">${pfFmt(s.n)}</span><span class="pf-val">${pfMoney(s.v)}</span><span class="pf-sub">${sub}</span></button>`;
  const overall = v.F.overall || {};
  const cards = `<div class="pf-cards">
    <div class="pf-card pf-static"><span class="pf-lbl">Pipeline</span><span class="pf-num">${pfFmt(v.total.n)}</span><span class="pf-val pf-blue">${pfMoney(v.total.v)}</span><span class="pf-sub">Overall pipeline till date: <b class="q-link" role="button" tabindex="0" onclick="openPipeDetail({})">${pfFmt(overall.leads)}</b> (${pfMoney(overall.valueL)})</span></div>
    ${trackCard("never", v.never, `${pfPct(v.never.n, v.total.n)} of the pipeline · no call ever attempted`)}
    ${trackCard("under", v.under, "at least one call attempted · prioritise below")}
  </div>`;
  const totalOn = v.depth === 0;
  const steps = PF_STEPS.slice(0, v.maxDepth)
    .map((s, i) => {
      const k = i + 1,
        sum = v.sets[k],
        on = k === v.depth,
        past = k < v.depth;
      const w = Math.max(2, Math.round((sum.n / (v.base.n || 1)) * 100));
      return `<button type="button" class="pf-step${on ? " on" : past ? " past" : ""}" aria-pressed="${on}" onclick="pfDepth(${k})"><span class="pf-line"><b>${octaText(pfStepLabel(k))}</b><span><b>${pfFmt(sum.n)}</b> <span class="pf-muted">· ${pfMoney(sum.v)}</span></span></span><span class="pf-bar"><span style="width:${w}%"></span></span><span class="pf-tiny">${octaText(s.hint)}</span></button>`;
    })
    .join("");
  const focusCard = `<div class="card pf-panel"><div class="pf-ph"><h3>What to focus on</h3><span class="pf-muted">Click a row to focus on it</span></div>
    <button type="button" class="pf-total${totalOn ? " on" : ""}" aria-pressed="${totalOn}" onclick="pfDepth(0)"><span class="pf-line"><b>${PF_TRACKS[PF.track]}</b><span><b>${pfFmt(v.base.n)}</b> · ${pfMoney(v.base.v)}</span></span><span class="pf-tiny">Total in this bucket · the rows below are its breakdown</span></button>
    <div class="pf-steps">${steps}</div></div>`;
  PF.chals = v.chals.map(([name]) => name);
  const chMax = Math.max(1, ...v.chals.map(([, n]) => n));
  const chalRow = (label, n, i, on, width) =>
    `<button type="button" class="pf-chal${on ? " on" : ""}" aria-pressed="${on}" onclick="pfChal(${i})"><span class="pf-chal-l">${octaText(label)}</span><span class="pf-bar sm"><span style="width:${width}%"></span></span><span class="pf-chal-n">${pfFmt(n)}</span></button>`;
  const chalCard = v.showChal
    ? `<div class="card pf-panel"><div class="pf-ph"><h3>Why they're stuck</h3><span class="pf-muted">challenge marked by the SLM · click to filter</span></div><div class="pf-chals">${chalRow("All challenges", pfSum(v.atAge).n, -1, v.chal === "all", 100)}${v.chals
        .map(([name, n], i) =>
          chalRow(
            name,
            n,
            i,
            v.chal === name,
            Math.max(2, Math.round((n / chMax) * 100)),
          ),
        )
        .join("")}</div></div>`
    : "";
  const atDepth = pfSum(v.atDepth);
  const ages = PF_BANDS.map(([k, label], i) => {
    const rows = k === "all" ? v.atDepth : v.atDepth.filter((r) => r[5] === k);
    const s = pfSum(rows),
      on = PF.age === k;
    return `<button type="button" class="pf-age${on ? " on" : ""}${k === "30+" ? " late" : ""}" aria-pressed="${on}" onclick="pfAge(${i})"><span class="pf-muted">${label}</span><span class="pf-age-n">${pfFmt(s.n)}</span><span class="pf-tiny">${k === "all" ? pfMoney(s.v) : pfPct(s.n, atDepth.n)}</span></button>`;
  }).join("");
  const top = v.ranked.slice(0, 3),
    rest = v.ranked.slice(3);
  PF.slms = top.map(([name]) => name);
  const restSum = {
    n: rest.reduce((t, [, s]) => t + s.n, 0),
    v: rest.some(([, s]) => Number.isFinite(s.v))
      ? rest.reduce((t, [, s]) => t + (s.v ?? 0), 0)
      : null,
    age: rest.reduce((t, [, s]) => t + s.age, 0),
  };
  const allSum = {
    n: v.ranked.reduce((t, [, s]) => t + s.n, 0),
    v: v.ranked.some(([, s]) => Number.isFinite(s.v))
      ? v.ranked.reduce((t, [, s]) => t + (s.v ?? 0), 0)
      : null,
    age: v.ranked.reduce((t, [, s]) => t + s.age, 0),
  };
  const slmRow = (name, s, i) => {
    const on = i != null && PF.slm === name;
    const w = Math.max(2, Math.round((s.n / (v.sel.n || 1)) * 100));
    return `<tr${on ? ' class="pf-on"' : ""}><td class="pf-strong">${i == null ? octaText(name) : i + 1 + ". " + octaText(name)}</td><td class="pf-strong">${pfFmt(s.n)}</td><td><span class="pf-share"><span class="pf-bar sm"><span style="width:${w}%"></span></span><span>${pfPct(s.n, v.sel.n)}</span></span></td><td>${pfMoney(s.v)}</td><td>${s.n ? Math.round(s.age / s.n) + " d" : "—"}</td><td>${
      i == null
        ? ""
        : `<button type="button" class="pf-open" onclick="pfOpen(${i})">${on ? "Showing list" : "Open " + pfFmt(s.n) + (s.n === 1 ? " patient" : " patients")}</button>`
    }</td></tr>`;
  };
  const topShare = top.length
    ? pfPct(
        top.reduce((t, [, s]) => t + s.n, 0),
        v.sel.n,
      )
    : "—";
  const path = [PF_TRACKS[PF.track]];
  if (v.depth) path.push(pfStepLabel(v.depth));
  if (PF.age !== "all") path.push(PF_BANDS.find((b) => b[0] === PF.age)[1]);
  if (v.chal !== "all") path.push(v.chal);
  const holders = `<div class="card pf-panel"><div class="pf-ph"><h3>Who holds them: ${pfFmt(v.sel.n)} patients · top 3 SLMs hold ${topShare}</h3><span class="pf-muted">${octaText(path.join(" › "))}</span></div>
    <div class="pf-ages-head"><b>Days in pipeline</b><span class="pf-muted">96% of conversions happen within 30 days · pick a band to filter the SLMs below</span></div>
    <div class="pf-ages">${ages}</div>
    <div class="tbl-wrap pf-tbl-wrap"><table class="pf-tbl no-sort"><thead><tr><th>SLM</th><th>Patients</th><th>Share of these</th><th>Value</th><th>Avg age</th><th></th></tr></thead><tbody>${
      v.ranked.length
        ? top.map(([name, s], i) => slmRow(name, s, i)).join("") +
          (rest.length
            ? slmRow(`All other SLMs (${rest.length})`, restSum, null)
            : "") +
          // Every report shows its total (owner request 2026-12-05).
          slmRow("Total", allSum, null).replace(
            "<tr>",
            '<tr class="total-row">',
          )
        : '<tr><td colspan="6">No records for this selection</td></tr>'
    }</tbody></table></div></div>`;
  root.innerHTML = `${head}${cards}<div class="pf-pair">${focusCard}${chalCard}</div>${holders}${pfListHtml(v)}<div class="pf-foot pf-def">Pipeline = patients advised in the chosen dates who are not yet converted or lost in the source data, whatever their age. Never worked = no call attempt logged for the patient. Under work = at least one attempt. Value = the department's ARPD per patient; patients in a department with no ARPD are counted but carry no value. Page filters (unit, dates, CTI / Non-CTI, specialty) apply on top.</div>${pipelineSnapshotHtml()}`;
}
/** The Stale & valuable total: leads and value add up, the age is lead-weighted. */
function staleHotTotal(rows) {
  const leads = rows.reduce((t, r) => t + (Number(r[3]) || 0), 0);
  const value = rows.reduce((t, r) => t + (Number(r[4]) || 0), 0);
  const age = leads
    ? rows.reduce((t, r) => t + (Number(r[5]) || 0) * (Number(r[3]) || 0), 0) /
      leads
    : null;
  return `<tr class="total-row"><td>Total</td><td></td><td></td><td>${fmtIN(leads)}</td><td>${octaFixed(value, 2)}</td><td>${age == null ? "—" : octaDays(Math.round(age), " days")}</td></tr>`;
}
/** The open pipeline as on today, whatever the advice date: what the funnel above does not show. */
function pipelineSnapshotHtml() {
  const p = pipelineView();
  const notMarked = p.challenges.find((c) => /not marked/i.test(c[0]));
  // No "not marked" row in the challenge table means none are, once that table has loaded.
  const notMarkedN = notMarked ? notMarked[1] : p.challenges.length ? 0 : null;
  const notMarkedPct = pct(notMarkedN, p.vol, "% untagged");
  return `
  <div class="sec-title"><h2>Overall pipeline</h2><div class="rule"></div><span class="note">every lead since go-live that is neither won nor lost, whatever its advice date · <span class="q-link" style="cursor:pointer;color:var(--navy3);font-weight:600" onclick="openModal('pipefull')">full UHID detail →</span></span></div>
  <div class="grid g-kpi">
    <div class="ucard teal"><div class="u-lbl">Pipeline Volume <span class="info" tabindex="0" data-tip="Advised leads the source still holds open, since go-live: neither won nor lost in the source data, whatever their age.">i</span></div><div class="u-val">${fmtIN(p.vol)}</div><div class="u-sub"><span class="q-link" style="cursor:pointer;color:var(--navy3);font-weight:600" onclick="openPipeDetail({})">UHID detail →</span></div></div>
    <div class="ucard clickable" onclick="openPipeDetail({label:'Full pipeline value',title:'Pipeline value — UHID detail',sub:'All open leads${p.valueLacs == null ? "" : " · ₹" + octaArg(p.valueLacs) + " L"}'})"><div class="u-lbl">Pipeline Value${p.valueNote && !p.filtered ? ' <span class="info" tabindex="0" data-tip="' + octaText(p.valueNote) + '" onclick="event.stopPropagation()">i</span>' : ""}</div><div class="u-val">${fmtIN(p.valueLacs, "<small> L</small>", "₹")}</div><div class="u-sub">${p.valueNote && !p.filtered ? "Priced leads only · " : ""}view UHID detail →</div></div>
    <div class="ucard amber"><div class="u-lbl">Average Lead Age</div><div class="u-val">${octaDays(p.avgAge, "<small> days</small>")}</div><div class="u-sub">volume-weighted</div></div>
    <div class="ucard clickable" onclick="openPipeDetail({label:'Stale leads (≥14 days)',title:'Stale leads — UHID detail',sub:'Lead age 14 days or more',ageSubset:'stale',total:${Number.isFinite(p.stale.count) ? p.stale.count : "null"}})"><div class="u-lbl">Stale share (≥14 d)</div><div class="u-val">${fmtIN(p.stale.pct, "<small>%</small>")}</div><div class="u-sub"><span>${fmtIN(p.stale.count)} leads</span> · view UHID detail →</div></div>
    <div class="ucard red clickable" onclick="openPipeDetail({label:'Estimate coverage',title:'Estimate coverage — UHID detail',sub:'Every open lead, with and without an estimate; see Estimate amount',total:${Number.isFinite(p.vol) ? p.vol : "null"}})"><div class="u-lbl">Estimate coverage</div><div class="u-val">${pct(p.estimate.yes, p.vol, "<small>%</small>")}</div><div class="u-sub">${fmtIN(p.estimate.yes)} of ${fmtIN(p.vol)} with estimates · view detail →</div></div>
    <div class="ucard amber clickable" onclick="openPipeDetail({label:'Not marked',title:'Not-marked leads — UHID detail',sub:'Challenge = Not marked',challenge:'${octaText(octaArg(notMarked ? notMarked[0] : "Not marked"))}',total:${Number.isFinite(notMarkedN) ? notMarkedN : "null"}})"><div class="u-lbl">Not marked <span class="info" tabindex="0" data-tip="Leads with recorded challenge = 'Not marked'.">i</span></div><div class="u-val">${fmtIN(notMarkedN)}</div><div class="u-sub">${notMarkedPct} · view UHID detail →</div></div>
  </div>

  <div class="card" style="margin-top:14px;border-left:4px solid var(--red)">
    <div class="sec-title" style="margin:0 0 8px"><h2 style="color:var(--red)">Stale & valuable</h2><div class="rule"></div><button class="btn-primary" onclick="octaWorkNow()"${p.staleHot.length ? "" : ' disabled title="No stale leads to send"'}>⚡ Work now — send to SLMs</button></div>
    <div class="tbl-wrap" style="border:none;box-shadow:none"><table style="min-width:0"><thead><tr><th>SLM</th><th>Doctor</th><th>Department</th><th>Leads</th><th>Value ₹L</th><th>Avg Age</th></tr></thead><tbody>
    ${p.staleHot.length ? p.staleHot.map((r) => `<tr><td><span class="slm-name">${r[0]}</span></td><td>${octaDoctorLink(r[1])}</td><td class="wrap">${r[2]}</td><td>${fmtIN(r[3])}</td><td>${octaFixed(r[4], 2)}</td><td><span class="pill neutral">${octaDays(r[5], " days")}</span></td></tr>`).join("") + staleHotTotal(p.staleHot) : '<tr><td colspan="6">No records for this selection</td></tr>'}
    </tbody></table></div>
    <div class="pf-foot pf-def stale-how"><b>How this table counts leads.</b> Stale = an open lead (advised, not yet converted or lost) advised 14 days or more before today. Valuable = the value of those stale leads, each priced at its department's ARPD; leads in a department with no ARPD are counted but carry no value. Stale leads are grouped by SLM, doctor and department, and the 5 groups with the highest value are shown (equal value: more leads first). Avg Age = average days since the patient was advised. Work now sends every stale group, not only these 5.</div>
  </div>

  ${pageInsightBlock("Insights & priority actions", ["stale", "estimates", "tagging", "neverCalled"])}`;
}

/* ---------------- SLM CONVERSION ANALYSIS (mirrors source layout) ---------------- */
/* The SLM page behind the page filters, recounted from the SLM, department and doctor rows. */
function slmView() {
  const s = DB.slm;
  const depts = slmDeptsChosen(),
    docs = slmDocsChosen(),
    slm = pf("slm-slm");
  if (!depts.length && !docs.length && !slm) return s;
  const rows = (s.reportDetail || []).filter(
    (r) =>
      (!depts.length || depts.includes(r[1])) &&
      (!docs.length || docs.includes(r[2])) &&
      (!slm || r[0] === slm),
  );
  const total = (list, i) => sumOf(list, (r) => r[i]);
  const tiles = serverCards(
    "slm",
    onlySet({
      department: depts.length === 1 ? depts[0] : "",
      departments: depts.length > 1 ? JSON.stringify(depts) : "",
      doctor: docs.length === 1 ? docs[0] : "",
      doctors: docs.length > 1 ? JSON.stringify(docs) : "",
      slm,
    }),
  );
  const names = [...new Set(rows.map((r) => r[0]))];
  return {
    ...s,
    filtered: true,
    cards: {
      captured: tiles.captured,
      capPct: null,
      advised: tiles.advised,
      advPct: tiles.advPct,
      won: tiles.won,
      wonPct: tiles.wonPct,
      lost: tiles.lost,
      lostPct: tiles.lostPct,
      pipe: tiles.pipe,
      pipePct: tiles.pipePct,
      pipeVal: tiles.pipeVal,
      pipeWindow: tiles.pipeWindow,
      pipeWindowVal: tiles.pipeWindowVal,
    },
    report: names.map((name) => {
      const list = rows.filter((r) => r[0] === name);
      return [
        name,
        total(list, 3),
        total(list, 4),
        total(list, 5),
        pctOf(total(list, 5), total(list, 4)),
        total(list, 6),
        pctOf(total(list, 6), total(list, 4)),
        total(list, 7),
        pctOf(total(list, 7), total(list, 4)),
        null,
        total(list, 8),
      ];
    }),
    reportDetail: rows,
    reportTotal: {
      captured: tiles.captured,
      advised: tiles.advised,
      won: tiles.won,
      wonPct: tiles.wonPct,
      lost: tiles.lost,
      lostPct: tiles.lostPct,
      pipe: tiles.pipe,
      pipePct: tiles.pipePct,
      pipeWindow: tiles.pipeWindow,
      rxCap: null,
    },
  };
}
function renderSlm() {
  const s = slmView(),
    // The period pipeline and its value sit on the report total for the whole unit (owner 2026-12-04).
    k = {
      ...s.cards,
      pipeWindow: s.cards?.pipeWindow ?? s.reportTotal?.pipeWindow,
      pipeWindowVal: s.cards?.pipeWindowVal ?? s.reportTotal?.pipeWindowVal,
    };
  const rev = (a) => a.slice().reverse();
  const m = s.monthly;
  // The data's own months, newest first, as the Input tables: a header always sits over its value.
  const mCols = m.labels?.length ? rev(m.labels) : P.meta.momCols;
  const arrow = (cur, prev, higherBetter) => {
    if (prev == null || cur == null) return "";
    if (Math.abs(cur - prev) < 0.01)
      return ' <span style="color:var(--slate2)">→</span>';
    const up = cur > prev;
    const good = up === higherBetter;
    return up
      ? ' <span style="color:' +
          (good ? "var(--green)" : "var(--red)") +
          '">▲</span>'
      : ' <span style="color:' +
          (good ? "var(--green)" : "var(--red)") +
          '">▼</span>';
  };
  const mRow = (label, arr, fmt, higherBetter = true) => {
    const r = rev(arr); /* newest first */
    return `<tr><td>${label}</td>${mCols.map((c, i) => (i < r.length ? `<td>${r[i] == null ? "Not available" : fmt(r[i])}${arrow(r[i], r[i + 1], higherBetter)}</td>` : "<td>--</td>")).join("")}</tr>`;
  };
  // Input tables: with no months loaded, one Not available column, so every row has a value cell.
  const covN = (s.callCoverage.labels || []).length;
  const convN = (s.converted.labels || []).length;
  const heads = (labels) =>
    (labels || []).length
      ? rev(labels)
          .map((x) => `<th>${x}</th>`)
          .join("")
      : "<th>Not available</th>";
  const cells = (n, build) => (n ? build() : "<td>Not available</td>");
  const icon = (p) =>
    `<span class="oc-ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">${p}</svg></span>`;
  const ic = {
    cap: '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 21h8"/>',
    adv: '<path d="M9 11l3 3 8-8"/><path d="M21 12v6a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2h11"/>',
    won: '<circle cx="12" cy="12" r="10"/><path d="M8 12l3 3 5-6"/>',
    lost: '<circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/>',
    pipe: '<path d="M22 3H2l8 9.5V19l4 2v-8.5L22 3z"/>',
    val: '<path d="M3 3v18h18M8 15l3-4 3 2 4-6"/>',
    inc: '<circle cx="12" cy="8" r="4"/><path d="M6 21v-1a6 6 0 0112 0v1"/>',
  };
  document.getElementById("view-slm").innerHTML = `
  <div class="eyebrow" style="margin-top:16px"><h2>Output Metrics</h2></div>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">
    <div class="ocard">${icon(ic.cap)}<div class="oc-l">Total OPD Captured</div><div class="oc-v">${fmtIN(k.captured)}</div><div class="oc-p">(${octaPctText(k.capPct)})</div></div>
    <div class="ocard">${icon(ic.adv)}<div class="oc-l">Total Advised Leads</div><div class="oc-v">${fmtIN(k.advised)}</div><div class="oc-p">(${octaPctText(k.advPct)})</div></div>
    <div class="ocard">${icon(ic.won)}<div class="oc-l">Won</div><div class="oc-v">${fmtIN(k.won)}</div><div class="oc-p">(${octaPctText(k.wonPct)})</div></div>
    <div class="ocard">${icon(ic.lost)}<div class="oc-l">Lost</div><div class="oc-v">${fmtIN(k.lost)}</div><div class="oc-p">(${octaPctText(k.lostPct)})</div></div>
    <div class="ocard">${icon(ic.pipe)}<div class="oc-l">Pipeline${convRangeLabel() ? " (" + octaText(convRangeLabel()) + ")" : ""}</div><div class="oc-v">${fmtIN(k.pipeWindow)}</div><div class="oc-p">Overall pipeline: ${fmtIN(k.pipe)}</div></div>
    <div class="ocard">${icon(ic.val)}<div class="oc-l">Pipeline Value${convRangeLabel() ? " (" + octaText(convRangeLabel()) + ")" : ""}</div><div class="oc-v">${k.pipeWindowVal == null || !Number.isFinite(Number(k.pipeWindowVal)) ? "Not available" : Number(k.pipeWindowVal).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div><div class="oc-p">₹ lacs · Overall: ${k.pipeVal == null || !Number.isFinite(Number(k.pipeVal)) ? "Not available" : "₹" + Number(k.pipeVal).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " L"}</div></div>
    <div class="ocard">${icon(ic.pipe)}<div class="oc-l">SLM to Pipeline Ratio · overall</div><div class="oc-v">${octaDays(k.slmRatio)}</div><div class="oc-p">open leads per SLM</div></div>
    <div class="ocard">${icon(ic.inc)}<div class="oc-l">SLM Incentive <span class="info" tabindex="0" data-tip="Binds to the SLM payout model once incentive rules are configured in CarePro.">i</span></div><div class="oc-v octa-na">Not available</div><div class="oc-p">&nbsp;</div></div>
  </div>

  <div class="tbl-wrap" style="margin-top:14px"><table class="metric-tbl"><thead><tr><th>Metrics</th>${mCols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>
    ${mRow("Prescription Capture Compliance", m.rxCapture, (v) => octaPctText(v), true)}
    ${mRow("Advised To IP Conversion", m.advIP, (v) => octaFixed(v, 2) + "%", true)}
    ${mRow("OP To IP Conversion % (with ER)", m.opipER, (v) => octaFixed(v, 2) + "%", true)}
    ${mRow("OP To IP Conversion % (w/o ER)", m.opipNoER, (v) => octaFixed(v, 2) + "%", true)}
    <tr><td>SLM Incentive</td>${mCols.map(() => "<td>—</td>").join("")}</tr>
  </tbody></table></div>

  ${s.filtered ? '<div class="note" style="margin-top:8px">The monthly tables are unit-wide; they do not narrow by the page filters.</div>' : ""}
  <div class="eyebrow"><h2>Input Metrics</h2></div>
  <div class="tbl-wrap"><table class="metric-tbl"><thead><tr><th>Call Coverage <button class="fd-btn" onclick="openModal('slmcalls')" style="margin-left:8px">Full Detail View</button></th>${heads(s.callCoverage.labels)}</tr></thead><tbody>
    <tr><td>Follow-up Completed <span class="info" tabindex="0" data-tip="Advised leads where the SLM completed at least one follow-up call.">i</span></td>${cells(
      covN,
      () =>
        rev(s.callCoverage.done)
          .map((v, i) => covCell(v, rev(s.callCoverage.donePct)[i]))
          .join(""),
    )}</tr>
    <tr><td>Leads on Which Call not Attempted <span class="info" tabindex="0" data-tip="Advised leads with zero call attempts.">i</span></td>${cells(
      covN,
      () =>
        rev(s.callCoverage.notAttempted)
          .map((v, i) => covCell(v, rev(s.callCoverage.naPct)[i]))
          .join(""),
    )}</tr>
    <tr><td>Follow-up Attempted but not Completed <span class="info" tabindex="0" data-tip="Calls attempted but the conversation did not complete (DNP, disconnects).">i</span></td>${cells(
      covN,
      () =>
        rev(s.callCoverage.attemptedNC)
          .map((v, i) =>
            v == null
              ? "<td>Not available</td>"
              : s.callCoverage.ancPct
                ? covCell(v, rev(s.callCoverage.ancPct)[i])
                : `<td>${v}</td>`,
          )
          .join(""),
    )}</tr>
  </tbody></table></div>

  <div class="tbl-wrap" style="margin-top:12px"><table class="metric-tbl"><thead><tr><th>Total Leads Converted <button class="fd-btn" onclick="openModal('slmconv')" style="margin-left:8px">Full Detail View</button></th>${heads(s.converted.labels)}</tr></thead><tbody>
    <tr><td>Inorganic (Leads Converted after SLM follow up) <span class="info" tabindex="0" data-tip="Conversions preceded by at least one SLM follow-up.">i</span></td>${cells(
      convN,
      () =>
        rev(s.converted.inorganic)
          .map(
            (v, i) =>
              `<td>${fmtIN(v)} (${pct(v, v + rev(s.converted.organic)[i], "%")})</td>`,
          )
          .join(""),
    )}</tr>
    <tr><td>Organic (Leads Converted without any SLM follow up) <span class="info" tabindex="0" data-tip="Conversions with no SLM touch.">i</span></td>${cells(
      convN,
      () =>
        rev(s.converted.organic)
          .map(
            (v, i) =>
              `<td>${fmtIN(v)} (${pct(v, v + rev(s.converted.inorganic)[i], "%")})</td>`,
          )
          .join(""),
    )}</tr>
    <tr class="total-row"><td>Follow-up done per Conversion (Avg)</td><td>${s.converted.fuPerConv ?? "Not available"}</td>${convN > 1 ? `<td colspan="${convN - 1}"></td>` : ""}</tr>
  </tbody></table></div>

  <div class="eyebrow"><h2>Detailed SLM Conversion Report</h2></div>
  <div class="tbl-wrap"><table id="tbl-slm-rep"><thead><tr><th>SLM</th><th>Total OPD Captured</th><th>Advised From Captured</th><th>Won</th><th>Won (%)</th><th>Lost</th><th>Lost (%)</th><th>Overall pipeline</th><th>Overall pipeline (%)</th><th>Pipeline (selected dates) <span class="info" tabindex="0" data-tip="Leads advised in the selected dates that are neither won nor lost. Overall pipeline: every open lead since go-live.">i</span></th><th>Prescription capture (%)</th><th>Advised to IP (%)</th></tr></thead><tbody></tbody></table></div>
`;
  fillSlmReport();
}
/* One muted marker for a missing value in every SLM table cell; the words stay in its tooltip. */
function slmMarkMissing() {
  document.querySelectorAll("#view-slm td").forEach((td) => {
    const t = td.textContent.trim();
    if (
      td.title ||
      td.children.length ||
      !["Not available", "--", "—"].includes(t)
    )
      return;
    td.textContent = "—";
    td.title = "Not available";
    td.classList.add("na-cell");
  });
}
const SLM_OPEN = { slms: {}, depts: {}, doctors: {} };
function toggleSlmLevel(level, key) {
  SLM_OPEN[level][key] = !SLM_OPEN[level][key];
  fillSlmReport();
}
/* SLM -> Department -> Doctor -> Payor -> patient list (PRD global rules), for every row. */
function slmDrillRows(s, name) {
  const rows = (s.reportDetail || []).filter((r) => r[0] === name);
  const arg = (v) => octaText(octaArg(v));
  const cells = (list) => {
    const sum = (i) => sumOf(list, (r) => r[i]);
    return (
      "<td>" +
      fmtIN(sum(3)) +
      "</td><td>" +
      fmtIN(sum(4)) +
      "</td><td>" +
      fmtIN(sum(5)) +
      "</td><td>" +
      octaPctText(pctOf(sum(5), sum(4))) +
      "</td><td>" +
      fmtIN(sum(6)) +
      "</td><td>" +
      octaPctText(pctOf(sum(6), sum(4))) +
      "</td><td>" +
      fmtIN(sum(7)) +
      "</td><td>Not available</td><td>" +
      fmtIN(sum(8)) +
      "</td><td>Not available</td><td>" +
      octaPctText(pctOf(sum(5), sum(4))) +
      "</td>"
    );
  };
  return [...new Set(rows.map((r) => r[1]))]
    .map((dept) => {
      const inDept = rows.filter((r) => r[1] === dept);
      const deptKey = name + "\u0000" + dept;
      const open = SLM_OPEN.depts[deptKey];
      let html =
        '<tr class="drill-row"><td style="padding-left:30px"><button class="expand-btn" onclick="toggleSlmLevel(\'depts\',\'' +
        arg(deptKey) +
        '\')" aria-label="Expand department">' +
        (open ? "−" : "+") +
        "</button>" +
        octaText(dept) +
        "</td>" +
        cells(inDept) +
        "</tr>";
      if (open)
        html += inDept
          .map((r) => {
            const docKey = deptKey + "\u0000" + r[2];
            const docOpen = SLM_OPEN.doctors[docKey];
            return (
              '<tr class="drill-row"><td style="padding-left:52px"><button class="expand-btn" onclick="toggleSlmLevel(\'doctors\',\'' +
              arg(docKey) +
              '\')" aria-label="Expand doctor">' +
              (docOpen ? "−" : "+") +
              "</button>" +
              octaDoctorLink(r[2]) +
              "</td>" +
              cells([r]) +
              "</tr>" +
              (docOpen
                ? '<tr class="drill-row"><td colspan="12" style="padding-left:74px">' +
                  ["All", "CTI", "Non-CTI"]
                    .map(
                      (payor) =>
                        '<button class="mx-action"' +
                        payorLock(payor) +
                        " onclick=\"convPatients('" +
                        arg(dept) +
                        "','" +
                        arg(r[2]) +
                        "','" +
                        payor +
                        "','" +
                        arg(name) +
                        "')\">" +
                        payor +
                        " patients →</button>",
                    )
                    .join(" ") +
                  "</td></tr>"
                : "")
            );
          })
          .join("");
      return html;
    })
    .join("");
}
function fillSlmReport() {
  const s = slmView();
  const tb = document.querySelector("#tbl-slm-rep tbody");
  tb.innerHTML =
    s.report
      .map((r) => {
        const [n, cap, adv, won, wonp, lost, lostp, pipe, pipep, rx, pipew] = r;
        const open = !!SLM_OPEN.slms[n];
        const canOpen = (s.reportDetail || []).some((x) => x[0] === n);
        let html = `<tr><td>${canOpen ? `<button class="expand-btn" onclick="toggleSlmLevel('slms','${octaText(octaArg(n))}')" aria-label="Expand drill">${open ? "−" : "+"}</button>` : ""}<b>${octaText(n)}</b></td><td>${fmtIN(cap)}</td><td>${fmtIN(adv)}</td><td>${fmtIN(won)}</td><td>${octaPercent(wonp, 2)}</td><td>${fmtIN(lost)}</td><td>${lostp == null ? "Not available" : octaFixed(lostp, 2) + "%"}</td><td>${fmtIN(pipe)}</td><td>${octaPctText(pipep)}</td><td>${fmtIN(pipew)}</td><td>${octaPctText(rx)}</td><td>${wonp == null ? "Not available" : octaFixed(wonp, 2) + "%"}</td></tr>`;
        if (canOpen && open) html += slmDrillRows(s, n);
        return html;
      })
      .join("") +
    (s.filtered
      ? ""
      : `<tr class="total-row"><td>Total</td><td>${fmtIN(s.reportTotal.captured)}</td><td>${fmtIN(s.reportTotal.advised)}</td><td>${fmtIN(s.reportTotal.won)}</td><td>${octaPctText(s.reportTotal.wonPct)}</td><td>${fmtIN(s.reportTotal.lost)}</td><td>${octaPctText(s.reportTotal.lostPct)}</td><td>${fmtIN(s.reportTotal.pipe)}</td><td>${octaPctText(s.reportTotal.pipePct)}</td><td>${fmtIN(s.reportTotal.pipeWindow)}</td><td>${octaPctText(s.reportTotal.rxCap)}</td><td>${octaPctText(s.reportTotal.wonPct)}</td></tr>`);
  slmMarkMissing();
}
/* ---------------- MODALS ---------------- */
const tableHTML = (heads, rows) =>
  `<div class="tbl-wrap" style="box-shadow:none"><table style="min-width:0"><thead><tr>${heads.map((h, i) => `<th style="${i === 0 ? "text-align:left" : ""}">${octaText(h)}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.map((r) => `<tr>${r.map((c, i) => `<td style="${i === 0 ? "" : "text-align:left"}">${octaCell(c)}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${heads.length}" style="text-align:center;color:var(--slate2);padding:22px">No rows match these filters.</td></tr>`}</tbody></table></div>`;
const mono = (u) => octaMarkup(`<span class="mono">${octaText(u)}</span>`);
const selHTML = (id, label, opts) =>
  `<select id="${id}" onchange="${id.startsWith("pf") ? "fillPipeFull()" : id.startsWith("sc") ? "fillSlmCalls()" : "fillSlmConv()"}" aria-label="${label}"><option value="">${label}: All</option>${opts.map((o) => `<option>${octaText(o)}</option>`).join("")}</select>`;
const PIPE_AGE_BUCKETS = [
  "0–7 days",
  "8–14 days",
  "15–30 days",
  "31–60 days",
  "61+ days",
];
const ageBucketOf = (d) =>
  !Number.isFinite(d) || d < 0 || d >= 90
    ? "Not available"
    : PIPE_AGE_BUCKETS[
        d <= 7 ? 0 : d <= 14 ? 1 : d <= 30 ? 2 : d <= 60 ? 3 : 4
      ];

/* --- pipeline full detail (filterable) --- */
let PIPE_PRESET = {};
function pipeUhidRows() {
  const g = (id) => document.getElementById(id)?.value || "";
  const [fa, fp, fe, fc] = [
    g("pf-age"),
    g("pf-payor"),
    g("pf-est"),
    g("pf-chal"),
  ];
  const pred = PIPE_PRESET.predicate || (() => true);
  return DB.pipeline.fullDetail.filter(
    (r) =>
      pred(r) &&
      (!fa || ageBucketOf(r[7]) === fa) &&
      (!fp || r[6] === fp) &&
      (!fe || r[8] === fe) &&
      (!fc || r[9] === fc),
  );
}
function fillPipeFull() {
  if (!document.getElementById("pf-count")) return;
  const rows = pipeUhidRows();
  const base = DB.pipeline.fullDetail.filter(
    PIPE_PRESET.predicate || (() => true),
  );
  const older = rows.filter((r) => r[7] >= 14).length;
  const k1 = document.getElementById("pf-k1"),
    k3 = document.getElementById("pf-k3");
  if (k1) k1.textContent = rows.length;
  if (k3) k3.textContent = older;
  document.getElementById("pf-count").textContent =
    "showing " +
    rows.length +
    " of " +
    base.length +
    " rows; total " +
    fmtIN(
      Object.hasOwn(PIPE_PRESET, "total") ? PIPE_PRESET.total : DB.pipeline.vol,
    );
  document.getElementById("pf-table").innerHTML = tableHTML(
    [
      "Date",
      "UHID",
      "Patient",
      "SLM",
      "Department",
      "Doctor",
      "Payor",
      "Lead Age",
      "Estimate",
      "Challenge",
      "Last Note",
      "Last Activity",
    ],
    rows.map((r) => [
      r[0],
      mono(r[1]),
      r[2],
      r[3],
      r[4],
      r[5],
      r[6],
      octaMarkup(
        `<span class="pill neutral">${octaText(fmtIN(r[7], " d"))}</span>`,
      ),
      r[8] === "Yes"
        ? octaMarkup('<span class="pill neutral">Yes</span>')
        : "No",
      r[9],
      pipeLastNote(r),
      pipeLastActivity(r),
    ]),
  );
}

function pipeLastNote(r) {
  return r[11] || "Not available";
}
function pipeLastActivity(r) {
  return r[10] || "Not available";
}
function downloadPipeUhid() {
  return window.OCTA.exportView("pipeline");
}
function clearPipePreset() {
  PIPE_PRESET = {};
  openModal("pipefull");
}
/* open the UHID detail with a preset (card/chart-specific pre-filter) */
function openPipeDetail(preset) {
  PIPE_PRESET = preset || {};
  openModal("pipefull");
}
/* Stale & valuable: send each pocket to its SLM to work on priority */
function workNowStale() {
  return window.OCTA.compose("", "CarePro action", "");
}
/* --- SLM call coverage full detail (filterable, mirrors source drill page) --- */
function fillSlmCalls() {
  if (!document.getElementById("sc-count")) return;
  const g = (id) => document.getElementById(id)?.value || "";
  const [fd, fdoc, fs, fst] = [
    g("sc-dept"),
    g("sc-doc"),
    g("sc-slm"),
    g("sc-status"),
  ];
  const rows = DB.slm.callDrill.filter(
    (r) =>
      (!fd || r[4] === fd) &&
      (!fdoc || r[3] === fdoc) &&
      (!fs || r[5] === fs) &&
      (!fst || r[6] === fst),
  );
  document.getElementById("sc-count").textContent =
    "showing " +
    rows.length +
    " of " +
    DB.slm.callDrill.length +
    " loaded rows";
  document.getElementById("sc-table").innerHTML = tableHTML(
    ["Date", "UHID", "Patient", "Doctor", "Department", "SLM", "Status"],
    rows.map((r) => [
      r[0],
      mono(r[1]),
      r[2],
      r[3],
      r[4],
      r[5],
      r[6] === "Never Attempted"
        ? octaMarkup(`<span class="pill red">${octaText(r[6])}</span>`)
        : r[6] === "Followup Completed"
          ? octaMarkup(`<span class="pill neutral">${octaText(r[6])}</span>`)
          : octaMarkup(`<span class="pill amber">${octaText(r[6])}</span>`),
    ]),
  );
}
/* --- SLM converted leads full detail (filterable) --- */
function fillSlmConv() {
  if (!document.getElementById("sv-count")) return;
  const g = (id) => document.getElementById(id)?.value || "";
  const [fd, fdoc, fs, ft] = [
    g("sv-dept"),
    g("sv-doc"),
    g("sv-slm"),
    g("sv-type"),
  ];
  const rows = DB.slm.convertedRows.filter(
    (r) =>
      (!fd || r[4] === fd) &&
      (!fdoc || r[3] === fdoc) &&
      (!fs || r[5] === fs) &&
      (!ft || r[6] === ft),
  );
  document.getElementById("sv-count").textContent =
    "showing " +
    rows.length +
    " of " +
    DB.slm.convertedRows.length +
    " loaded rows";
  document.getElementById("sv-table").innerHTML = tableHTML(
    [
      "Date",
      "UHID",
      "Patient",
      "Doctor",
      "Department",
      "SLM",
      "Conversion Type",
    ],
    rows.map((r) => [
      r[0],
      mono(r[1]),
      r[2],
      r[3],
      r[4],
      r[5],
      r[6] === "Organic"
        ? octaMarkup(`<span class="pill teal">${octaText(r[6])}</span>`)
        : octaMarkup(`<span class="pill navy">${octaText(r[6])}</span>`),
    ]),
  );
}
const uniq = (arr, i) => [...new Set(arr.map((r) => r[i]))].sort();

/* ---- Reconcile dataset: HIS admits NOT in the tracked-advised funnel (173 outside-funnel) ---- */
let RECON_ROWS = null;
function buildReconRows() {
  return RECON_ROWS || [];
}
let RECON_FILTERS = { source: "", dept: "", doctor: "", remark: "" };
function reconFiltered() {
  const f = RECON_FILTERS;
  return buildReconRows().filter(
    (x) =>
      caseMixPass(x) &&
      (!f.source || x.source === f.source) &&
      (!f.dept || x.dept === f.dept) &&
      (!f.doctor || x.doctor === f.doctor) &&
      (!f.remark || x.remark === f.remark),
  );
}
function setReconFilter(k, v) {
  RECON_FILTERS[k] = v;
  renderReconModal();
}
function renderReconModal() {
  const rows = reconFiltered();
  const all = buildReconRows();
  const opts = (key) => [...new Set(all.map((x) => x[key]))].sort();
  const sel = (id, label, key) =>
    '<label class="sf">' +
    label +
    "<select onchange=\"setReconFilter('" +
    key +
    '\',this.value)"><option value="">All</option>' +
    opts(key)
      .map(
        (o) =>
          "<option" +
          (RECON_FILTERS[key] === o ? " selected" : "") +
          ">" +
          octaText(o) +
          "</option>",
      )
      .join("") +
    "</select></label>";
  // Waterfall of reconcile-audit reasons: 199 HIS admits → minus each audit reason → 26 via advised funnel
  const order = [
    "Not captured on CarePro",
    "Captured · never marked advised",
    "ER-route admission",
    "Direct / planned admission",
    "Advised but not logged in CRM",
  ];
  const shortLbl = {
    "Not captured on CarePro": "Not captured",
    "Captured · never marked advised": "Never marked",
    "ER-route admission": "ER-route",
    "Direct / planned admission": "Direct/planned",
    "Advised but not logged in CRM": "Not logged",
  };
  const cnt = {};
  all.forEach((x) => {
    cnt[x.remark] = (cnt[x.remark] || 0) + 1;
  });
  const START = DB.conversion.cards.hisAdm,
    TRACKED = DB.conversion.cards.admitted;
  const wLabels = ["HIS admits"],
    wData = [[0, START]],
    wCols = ["#0566ff"];
  const decCols = ["#d92d20", "#9a6b00", "#e0a800", "#0566ff", "#647491"];
  let run = START;
  order.forEach((rk, i) => {
    const c = cnt[rk] || 0;
    wLabels.push(shortLbl[rk]);
    wData.push([run - c, run]);
    wCols.push(decCols[i % decCols.length]);
    run -= c;
  });
  wLabels.push("Via advised funnel");
  wData.push([0, TRACKED]);
  wCols.push("#08a742");
  document.getElementById("m-body").innerHTML =
    '<div class="m-kpis"><div class="mk"><div class="v">' +
    fmtIN(DB.conversion.cards.hisAdm) +
    '</div><div class="l">HIS admits</div></div><div class="mk"><div class="v">' +
    fmtIN(DB.conversion.cards.admitted) +
    '</div><div class="l">Via advised funnel</div></div><div class="mk hot"><div class="v">' +
    all.length +
    '</div><div class="l">Outside funnel</div></div><div class="mk hot"><div class="v">' +
    fmtIN(DB.conversion.attribution.pct) +
    '%</div><div class="l">Attribution</div></div></div>' +
    '<div class="recon-wf-title">Reconcile audit — HIS admissions breakdown</div>' +
    '<div class="recon-wf"><canvas id="recon-waterfall"></canvas></div>' +
    '<div class="stale-filters">' +
    sel("rf-source", "Admission Source", "source") +
    sel("rf-dept", "Department", "dept") +
    sel("rf-doctor", "Doctor", "doctor") +
    sel("rf-remark", "Reconcile Audit", "remark") +
    '<button class="btn-primary" onclick="emailReconList()">✉ Send to Ops Head — admitted without advice</button></div>' +
    tableHTML(
      [
        "Date",
        "UHID",
        "Patient",
        "Adm Type",
        "Dept",
        "Doctor",
        "Admission Source",
        "Reconcile Remarks",
      ],
      rows.map((x) => [
        x.date,
        mono(x.uhid),
        x.patient,
        x.admType,
        x.dept,
        x.doctor,
        x.source,
        x.remark,
      ]),
    ) +
    '<div class="ch-sub" style="margin-top:10px">Showing ' +
    rows.length +
    " of " +
    all.length +
    " outside-funnel admits.</div>";
  makeChart("recon-waterfall", {
    type: "bar",
    data: {
      labels: wLabels,
      datasets: [
        {
          data: wData,
          backgroundColor: wCols,
          borderRadius: 4,
          barPercentage: 0.72,
          categoryPercentage: 0.8,
        },
      ],
    },
    options: {
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const v = ctx.raw;
              return Math.abs(v[1] - v[0]) + " admits";
            },
          },
        },
      },
      scales: {
        y: { beginAtZero: true, ticks: { font: { size: 10 } } },
        x: {
          grid: { display: false },
          ticks: { font: { size: 9.5 }, maxRotation: 0, autoSkip: false },
        },
      },
      maintainAspectRatio: false,
    },
  });
}
function emailReconList() {
  return window.OCTA.compose("", "CarePro action", "");
}

/* ---- Lost-lead rich dataset (UHID level) ---- */
let LOSTLEAD_ROWS = null;
function buildLostLeadRows() {
  return LOSTLEAD_ROWS || [];
}
let LOST_FILTERS = {
  age: "",
  reason: "",
  dept: "",
  doctor: "",
  payor: "",
  admType: "",
};
let LOST_SELECTED = new Set();
function lostFiltered() {
  const f = LOST_FILTERS;
  return buildLostLeadRows().filter(
    (x) =>
      caseMixPass(x) &&
      (!f.age || ageBucketOf(x.age) === f.age) &&
      (!f.reason || x.reason === f.reason) &&
      (!f.dept || x.dept === f.dept) &&
      (!f.doctor || x.doctor === f.doctor) &&
      (!f.payor || x.payor === f.payor) &&
      (!f.admType || x.admType === f.admType),
  );
}
function setLostFilter(k, v) {
  LOST_FILTERS[k] = v;
  renderLostModal();
}
function toggleLostSel(uhid) {
  if (LOST_SELECTED.has(uhid)) LOST_SELECTED.delete(uhid);
  else LOST_SELECTED.add(uhid);
  renderLostModal();
}
function toggleLostAll() {
  const rows = lostFiltered();
  const allSel = rows.every((r) => LOST_SELECTED.has(r.uhid));
  rows.forEach((r) => {
    if (allSel) LOST_SELECTED.delete(r.uhid);
    else LOST_SELECTED.add(r.uhid);
  });
  renderLostModal();
}
function renderLostModal() {
  const rows = lostFiltered(),
    all = buildLostLeadRows();
  const opts = (k) => [...new Set(all.map((x) => x[k]))].sort();
  const sel = (label, key, list) =>
    '<label class="sf">' +
    label +
    "<select onchange=\"setLostFilter('" +
    key +
    '\',this.value)"><option value="">All</option>' +
    (list || opts(key))
      .map(
        (o) =>
          "<option" +
          (LOST_FILTERS[key] === o ? " selected" : "") +
          ">" +
          octaText(o) +
          "</option>",
      )
      .join("") +
    "</select></label>";
  const selCount = lostFiltered().filter((r) =>
    LOST_SELECTED.has(r.uhid),
  ).length;
  document.getElementById("m-title").textContent = "Lost leads — UHID detail";
  document.getElementById("m-sub").textContent =
    DB.conversion.leadLost.window +
    " · select leads and send to the concerned SPOC with insight";
  const allSel = rows.length && rows.every((r) => LOST_SELECTED.has(r.uhid));
  document.getElementById("m-body").innerHTML =
    '<div class="m-kpis"><div class="mk hot"><div class="v">' +
    fmtIN(DB.conversion.leadLost.vol) +
    '</div><div class="l">Lost</div></div><div class="mk hot"><div class="v">' +
    fmtIN(DB.conversion.leadLost.pct) +
    '%</div><div class="l">Of advised</div></div><div class="mk hot"><div class="v">₹' +
    fmtIN(DB.conversion.leadLost.valueLacs) +
    ' L</div><div class="l">Value</div></div><div class="mk"><div class="v">' +
    selCount +
    '</div><div class="l">Selected</div></div></div>' +
    '<div class="stale-filters">' +
    sel("Lead Age", "age", PIPE_AGE_BUCKETS) +
    sel("Lost Reason", "reason") +
    sel("Dept", "dept") +
    sel("Doctor", "doctor") +
    sel("Payor", "payor") +
    sel("Admission Type", "admType") +
    '<button class="btn-primary" onclick="emailLostList()">✉ Send selected to SPOC</button>' +
    '<button class="mx-action" onclick="downloadLostList()">⬇ CSV</button></div>' +
    '<table class="stale-tbl"><thead><tr><th><input type="checkbox" ' +
    (allSel ? "checked" : "") +
    ' onclick="toggleLostAll()"></th><th>Date of Advise</th><th>UHID</th><th>Patient</th><th>Adm Type</th><th>Dept</th><th>Doctor</th><th>Estimate</th><th>Payor</th><th>Lost Reason</th><th>Last Note</th><th>Last Activity</th></tr></thead><tbody>' +
    rows
      .map(
        (x) =>
          '<tr><td><input type="checkbox" ' +
          (LOST_SELECTED.has(x.uhid) ? "checked" : "") +
          " onclick=\"toggleLostSel('" +
          octaArg(x.uhid) +
          "')\"></td><td>" +
          x.advDate +
          "</td><td>" +
          mono(x.uhid) +
          "</td><td>" +
          x.patient +
          "</td><td>" +
          x.admType +
          "</td><td>" +
          x.dept +
          "</td><td>" +
          x.doctor +
          "</td><td>₹" +
          x.est +
          "L</td><td>" +
          x.payor +
          "</td><td>" +
          x.reason +
          "</td><td>" +
          x.note +
          "</td><td>" +
          x.lastAct +
          "</td></tr>",
      )
      .join("") +
    '</tbody></table><div class="ch-sub" style="margin-top:10px">Showing ' +
    rows.length +
    " of " +
    all.length +
    " · ₹" +
    octaFixed(
      rows.reduce((a, x) => a + x.est, 0),
      1,
    ) +
    "L in view.</div>";
}
function emailLostList() {
  return window.OCTA.compose("", "CarePro action", "");
}
function downloadLostList() {
  return window.OCTA.exportView("lost");
}

/* KPI sheet K25: how many advised leads carry a source. */
/* The rows the Lead Source chart last drew (the chart left Conversion on 2026-12-02: none since). */
let LEAD_SOURCE_SHOWN = null;
function renderSourceModal() {
  document.getElementById("m-title").textContent = "Lead source";
  document.getElementById("m-body").textContent = "Not available";
}

function openModal(key) {
  const T = document.getElementById("m-title"),
    S = document.getElementById("m-sub"),
    B = document.getElementById("m-body");
  const r = DB.compliance.recon,
    cv = DB.conversion,
    p = DB.pipeline,
    s = DB.slm;
  if (key === "capnotbilled") {
    T.textContent = "Recon — captured but not billed";
    S.textContent = "Direct revenue recovery list · hand to billing today";
    B.innerHTML =
      `<div class="m-kpis"><div class="mk hot"><div class="v">Not available</div><div class="l">Patients</div></div><div class="mk hot"><div class="v">Not available</div><div class="l">Revenue leakage</div></div></div>` +
      tableHTML(
        ["Date", "UHID", "Patient"],
        r.capNotBilled.rows.map((x) => [x[0], mono(x[1]), x[2]]),
      ) +
      `<div class="ch-sub" style="margin-top:10px">Loaded ${r.capNotBilled.rows.length} of ${r.capNotBilled.vol}.</div>`;
  } else if (key === "billednotcap") {
    T.textContent = "Recon — billed but not captured";
    S.textContent =
      "OPDs billed in HIS with no CarePro digitisation — the compliance gap, patient by patient";
    B.innerHTML =
      `<div class="m-kpis"><div class="mk"><div class="v">Not available</div><div class="l">Patients</div></div></div>` +
      tableHTML(
        ["Date", "UHID", "Patient"],
        r.billedNotCap.rows.map((x) => [x[0], mono(x[1]), x[2]]),
      ) +
      `<div class="ch-sub" style="margin-top:10px">Loaded ${r.billedNotCap.rows.length} of ${r.billedNotCap.vol}.</div>`;
  } else if (key === "reconcile") {
    T.textContent = "Reconcile — admitted without advice";
    S.textContent =
      "HIS admissions not present in the admitted-out-of-advised list · filter & escalate";
    RECON_FILTERS = { source: "", dept: "", doctor: "", remark: "" };
    renderReconModal();
  } else if (key === "leadlost") {
    LOST_FILTERS = {
      age: "",
      reason: "",
      dept: "",
      doctor: "",
      payor: "",
      admType: "",
    };
    LOST_SELECTED = new Set();
    renderLostModal();
    document.getElementById("modal-veil").classList.add("on");
    return;
  } else if (key === "leadsource") {
    renderSourceModal();
    document.getElementById("modal-veil").classList.add("on");
    return;
  } else if (key === "movehosp") {
    T.textContent = "Moved to another hospital";
    S.textContent = "Which-hospital field: not available";
    B.innerHTML =
      `<div class="m-kpis"><div class="mk hot"><div class="v">Not available</div><div class="l">Patients</div></div></div>` +
      tableHTML(
        ["Date", "UHID", "Patient", "Department"],
        cv.moveHospital.rows.map((x) => [x[0], mono(x[1]), x[2], x[3]]),
      );
  } else if (key === "pipefull") {
    T.textContent = PIPE_PRESET.title || "Pipeline — UHID-level detail";
    S.textContent =
      PIPE_PRESET.sub || "Current pipeline snapshot · patient-level open leads";
    const presetNote = PIPE_PRESET.label
      ? `<div class="preset-chip">Showing: <b>${PIPE_PRESET.label}</b> · <span class="preset-clear" onclick="clearPipePreset()">clear filter ✕</span></div>`
      : "";
    B.innerHTML = `<div class="m-kpis"><div class="mk"><div class="v" id="pf-k1">Not available</div><div class="l">Leads in view</div></div><div class="mk"><div class="v" id="pf-k2">₹${p.valueLacs} L</div><div class="l">Value</div></div><div class="mk hot"><div class="v" id="pf-k3">Not available</div><div class="l">Aged 14 d or more</div></div></div>
    ${presetNote}
    <div class="m-filterbar">
      ${selHTML("pf-age", "Lead Age", PIPE_AGE_BUCKETS)}
      ${selHTML("pf-payor", "Payor", uniq(p.fullDetail, 6))}
      ${selHTML("pf-est", "Estimate Given", ["Yes", "No"])}
      ${selHTML("pf-chal", "Challenge", uniq(p.fullDetail, 9))}
      <button class="mx-action" onclick="downloadPipeUhid()">⬇ CSV</button>
      <span class="m-count" id="pf-count"></span>
    </div><div id="pf-table"></div>`;
    fillPipeFull();
  } else if (key === "slmcalls" || key === "notattempted") {
    T.textContent = "Call Coverage — Full Detail";
    S.textContent =
      "" + P.meta.slmWindow.label + " · advised leads with follow-up status";
    B.innerHTML = `<div class="m-kpis"><div class="mk"><div class="v">Not available</div><div class="l">Total Advised Leads</div></div><div class="mk"><div class="v">Not available</div><div class="l">Followup Completed</div></div><div class="mk hot"><div class="v">Not available</div><div class="l">Never Attempted</div></div><div class="mk hot"><div class="v">Not available</div><div class="l">Attempted, Not Completed</div></div></div>
    <div class="m-filterbar">
      ${selHTML("sc-dept", "Department", uniq(s.callDrill, 4))}
      ${selHTML("sc-doc", "Doctor", uniq(s.callDrill, 3))}
      ${selHTML("sc-slm", "SLM", uniq(s.callDrill, 5))}
      ${selHTML("sc-status", "Status", ["Followup Completed", "Never Attempted", "Attempted But Not Completed"])}
      <span class="m-count" id="sc-count"></span>
    </div><div id="sc-table"></div>
    `;
    fillSlmCalls();
    if (key === "notattempted") {
      document.getElementById("sc-status").value = "Never Attempted";
      fillSlmCalls();
    }
  } else if (key === "slmconv") {
    T.textContent = "Total Leads Converted — Full Detail";
    S.textContent = "" + P.meta.slmWindow.label + " · converted leads";
    B.innerHTML = `<div class="m-kpis"><div class="mk"><div class="v">Not available</div><div class="l">Inorganic · MTD</div></div><div class="mk"><div class="v">Not available</div><div class="l">Organic · MTD</div></div><div class="mk"><div class="v">Not available</div><div class="l">Follow-ups per conversion</div></div></div>
    <div class="m-filterbar">
      ${selHTML("sv-dept", "Department", uniq(s.convertedRows, 4))}
      ${selHTML("sv-doc", "Doctor", uniq(s.convertedRows, 3))}
      ${selHTML("sv-slm", "SLM", uniq(s.convertedRows, 5))}
      ${selHTML("sv-type", "Conversion Type", ["Inorganic", "Organic"])}
      <span class="m-count" id="sv-count"></span>
    </div><div id="sv-table"></div>`;
    fillSlmConv();
  } else if (key === "stalehot") {
    T.textContent = "Stale high-value leads";
    S.textContent =
      "Open 14 days or more with the largest estimated value — today's rescue list";
    B.innerHTML =
      `<div class="m-kpis"><div class="mk hot"><div class="v">Not available</div><div class="l">At risk</div></div><div class="mk"><div class="v">Not available</div><div class="l">Leads</div></div></div>` +
      tableHTML(
        ["SLM", "Doctor", "Department", "Leads", "Value ₹L", "Avg Age"],
        p.staleHot.map((x) => [
          x[0],
          x[1],
          x[2],
          x[3],
          octaFixed(x[4], 2),
          octaMarkup(`<span class="pill red">${octaText(x[5])} d</span>`),
        ]),
      );
  }
  document.getElementById("modal-veil").classList.add("on");
}
function closeModal() {
  document.getElementById("modal-veil").classList.remove("on");
}
/* Command Center → Advised page dept/doctor advices table */
function goAdvisedDeptTable() {
  go("advised");
  // this one is an explicit "take me to that table" link, so the jump is intended
  setTimeout(function () {
    const t = document.getElementById("tbl-adv-dept");
    if (t && t.scrollIntoView)
      t.scrollIntoView({ behavior: "smooth", block: "start" });
  }, 140);
}
/* Send a specific pipeline lead segment to the Ops Head */
function octaModal(title, sub, body) {
  document.getElementById("m-title").textContent = title;
  document.getElementById("m-sub").textContent = sub;
  document.getElementById("m-body").innerHTML = body;
  document.getElementById("modal-veil").classList.add("on");
}
function activeUnitDefinition() {
  return P.scope.units.find((u) => u.name === ACTIVE_UNIT) ?? null;
}
/* Composer pre-filled for the Ops Head; nothing goes until the user presses send. */
function sendLeads(kind) {
  if (window.OCTA?.sendLeads) return window.OCTA.sendLeads(kind);
  const unit = activeUnitDefinition();
  const label = kind === "surgical" ? "Surgical" : "Medical";
  if (!unit?.opsHead) {
    octaModal(
      "Send " + label.toLowerCase() + " leads",
      ACTIVE_UNIT,
      '<div class="note">Operations Head has no email on file for ' +
        octaText(ACTIVE_UNIT) +
        "; nothing sent. Add one in Settings.</div>",
    );
    return;
  }
  const count = DB.pipeline.caseMix?.[kind]?.leads;
  return window.OCTA.compose(
    unit.opsHead,
    label + " leads to work — " + ACTIVE_UNIT,
    label +
      " leads, " +
      ACTIVE_UNIT +
      ", as on " +
      octaDay(P.meta.today) +
      ": " +
      fmtIN(count) +
      ". The full list follows the on-screen filters.",
  );
}
/* Composer addressed to that patient's own SLM: the server routes the department
   through the Settings mapping, names anything unmapped and sends nothing. */
function askFollowUp(department, doctor, slm) {
  return window.OCTA.composeAction("followup", {
    kind: "pipeline",
    scope: {
      department,
      ...(doctor ? { doctor } : {}),
      // From the Work now panel: that SLM's stale leads for this doctor only.
      ...(slm ? { slm, ageSubset: "stale" } : {}),
    },
  });
}
let WORK_NOW = { selected: new Set(), filter: "" };
function workNowGroups() {
  const groups = new Map();
  const p = pipelineView();
  (p.staleBySlm || p.staleHot || []).forEach(
    ([slm, doctor, dept, stale, valueL, age]) => {
      if (!groups.has(slm)) groups.set(slm, { slm, count: 0, rows: [] });
      const g = groups.get(slm);
      g.count += stale ?? 0;
      g.rows.push({ doctor, dept, stale, valueL, age });
    },
  );
  return [...groups.values()];
}
const workNowShowing = () =>
  workNowGroups().filter((g) =>
    g.slm.toLowerCase().includes(WORK_NOW.filter.toLowerCase()),
  );
function renderWorkNow() {
  const groups = workNowShowing();
  const body =
    '<div class="tbl-actionbar" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">' +
    '<input aria-label="Filter SLM" placeholder="Filter SLM" value="' +
    octaText(WORK_NOW.filter) +
    '" onchange="workNowFilter(this.value)">' +
    '<button class="mx-action" onclick="workNowSelectAll()">Select All</button>' +
    '<button class="btn-primary" onclick="workNowPrepare()">Review emails →</button></div>' +
    (groups.length
      ? groups
          .map(
            (g, i) =>
              '<div class="q-item"><div class="q-body"><label class="q-t"><input type="checkbox" onchange="workNowToggle(' +
              i +
              ')"' +
              (WORK_NOW.selected.has(g.slm) ? " checked" : "") +
              "> " +
              octaText(g.slm) +
              " · " +
              fmtIN(g.count) +
              ' stale</label><div class="q-d">' +
              g.rows
                .map(
                  (r) =>
                    octaDoctorLink(r.doctor) +
                    " · " +
                    octaText(r.dept) +
                    " · " +
                    fmtIN(r.stale) +
                    " leads · avg " +
                    fmtIN(r.age) +
                    ' d <span class="q-link" onclick="askFollowUp(\'' +
                    octaText(octaArg(r.dept)) +
                    "','" +
                    octaText(octaArg(r.doctor)) +
                    "','" +
                    octaText(octaArg(g.slm)) +
                    "')\">Ask for follow-up</span>",
                )
                .join("<br>") +
              "</div></div></div>",
          )
          .join("")
      : '<div class="note">No stale leads</div>');
  octaModal(
    "Work now — stale leads by SLM",
    "Pipeline as on " + octaDay(P.meta.today),
    body,
  );
}
function octaWorkNow() {
  WORK_NOW = { selected: new Set(), filter: "" };
  renderWorkNow();
}
function workNowFilter(value) {
  WORK_NOW.filter = value || "";
  renderWorkNow();
}
function workNowToggle(index) {
  const g = workNowShowing()[index];
  if (!g) return;
  if (WORK_NOW.selected.has(g.slm)) WORK_NOW.selected.delete(g.slm);
  else WORK_NOW.selected.add(g.slm);
  renderWorkNow();
}
/* Ticks only rows currently showing. Selection never sends or changes a record. */
function workNowSelectAll() {
  workNowShowing().forEach((g) => WORK_NOW.selected.add(g.slm));
  renderWorkNow();
}
/* One personalised email per SLM comes from the composer action, which holds each
   SLM's own rows, the Excel attachment and the missing-recipient check. */
function workNowPrepare() {
  // The ticked SLMs themselves: each gets their own stale leads, never another SLM's in a shared
  // department.
  const slms = workNowGroups()
    .filter((g) => WORK_NOW.selected.has(g.slm))
    .map((g) => g.slm);
  if (!slms.length) return;
  return window.OCTA.composeAction("workNow", {
    kind: "pipeline",
    scope: { ageSubset: "stale" },
    slms,
  });
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeDatePicker();
    closeModal();
  }
});
document.addEventListener("click", (e) => {
  const panel = document.getElementById("dp-panel");
  if (!panel || panel.style.display === "none") return;
  if (!e.target?.closest?.(".dp-wrap")) closeDatePicker();
});

const PAGE_FILTERS = {
  compliance:
    '<select id="cf-dept" class="gf-sel" hidden aria-hidden="true" tabindex="-1" onchange="clearCompDepts();applyFilters()"><option value="">All</option></select><div class="gfilter dept-multi"><span class="gf-lbl">Department</span><button type="button" id="cf-depts-btn" class="gf-sel" onclick="toggleCompDepts()" aria-expanded="false">All ▾</button><div id="cf-depts-panel" class="dept-panel" style="display:none"></div></div><select id="cf-doctor" class="gf-sel" hidden aria-hidden="true" tabindex="-1" onchange="clearCompDocs();applyFilters()"><option value="">All</option></select><div class="gfilter dept-multi"><span class="gf-lbl">Doctor</span><button type="button" id="cf-docs-btn" class="gf-sel" onclick="toggleCompDocs()" aria-expanded="false">All ▾</button><div id="cf-docs-panel" class="dept-panel" style="display:none"></div></div>',
  conversion:
    '<select id="conv-dept" class="gf-sel" hidden aria-hidden="true" tabindex="-1" onchange="clearConvDepts();applyFilters()"><option value="">All</option></select><div class="gfilter dept-multi"><span class="gf-lbl">Department</span><button type="button" id="conv-depts-btn" class="gf-sel" onclick="toggleConvDepts()" aria-expanded="false">All ▾</button><div id="conv-depts-panel" class="dept-panel" style="display:none"></div></div><select id="conv-doctor" class="gf-sel" hidden aria-hidden="true" tabindex="-1" onchange="clearConvDocs();applyFilters()"><option value="">All</option></select><div class="gfilter dept-multi"><span class="gf-lbl">Doctor</span><button type="button" id="conv-docs-btn" class="gf-sel" onclick="toggleConvDocs()" aria-expanded="false">All ▾</button><div id="conv-docs-panel" class="dept-panel" style="display:none"></div></div>',
  // The Pipeline page slices by its own cards, bands and challenges (owner-approved mockup, 2026-12-02).
  pipeline: "",
  // Payor Wise Conversion (owner 2026-12-08): All, CTI and Non-CTI to pick, one or more (more than one
  // shows side by side), and several departments and doctors, as on the other pages.
  payorwise:
    '<div class="gfilter"><span class="gf-lbl">Payor</span><div class="seg" id="pw-sides" role="group" aria-label="Payor groups shown"></div></div><select id="pw-dept" class="gf-sel" hidden aria-hidden="true" tabindex="-1" onchange="PW_DEPTS=[];applyFilters()"><option value="">All</option></select><div class="gfilter dept-multi"><span class="gf-lbl">Department</span><button type="button" id="pw-depts-btn" class="gf-sel" onclick="msToggle(\'pw-depts\')" aria-expanded="false">All ▾</button><div id="pw-depts-panel" class="dept-panel" style="display:none"></div></div><select id="pw-doctor" class="gf-sel" hidden aria-hidden="true" tabindex="-1" onchange="PW_DOCS=[];applyFilters()"><option value="">All</option></select><div class="gfilter dept-multi"><span class="gf-lbl">Doctor</span><button type="button" id="pw-docs-btn" class="gf-sel" onclick="msToggle(\'pw-docs\')" aria-expanded="false">All ▾</button><div id="pw-docs-panel" class="dept-panel" style="display:none"></div></div>',
  slm: '<select id="slm-dept" class="gf-sel" hidden aria-hidden="true" tabindex="-1" onchange="clearSlmDepts();applyFilters()"><option value="">All</option></select><div class="gfilter dept-multi"><span class="gf-lbl">Department</span><button type="button" id="slm-depts-btn" class="gf-sel" onclick="toggleSlmDepts()" aria-expanded="false">All ▾</button><div id="slm-depts-panel" class="dept-panel" style="display:none"></div></div><select id="slm-doctor" class="gf-sel" hidden aria-hidden="true" tabindex="-1" onchange="clearSlmDocs();applyFilters()"><option value="">All</option></select><div class="gfilter dept-multi"><span class="gf-lbl">Doctor</span><button type="button" id="slm-docs-btn" class="gf-sel" onclick="toggleSlmDocs()" aria-expanded="false">All ▾</button><div id="slm-docs-panel" class="dept-panel" style="display:none"></div></div><div class="gfilter"><span class="gf-lbl">SLM</span><select id="slm-slm" class="gf-sel" onchange="applyFilters()"><option value="">All</option></select></div>',
};
function mountFiltersFor(v) {
  const slot = document.getElementById("page-filters-slot");
  if (!slot) return;
  slot.innerHTML = PAGE_FILTERS[v] || "";
  populatePageFilterOptions(v);
  // A selection survives a redraw and a data refresh; one no longer offered is dropped.
  const saved = PAGE_FILTER_STATE[v] || {};
  for (const [id, value] of Object.entries(saved)) {
    const el = document.getElementById(id);
    if (el && [...(el.options || [])].some((o) => o.value === value))
      el.value = value;
  }
  // The multi-department buttons say what is chosen after every redraw.
  syncConvDeptsButton();
  syncCompDeptsButton();
  syncSlmButtons();
  syncPwFilters();
  renderFilterChips();
  // These two pages count pipeline from the Pipeline table, read only once a filter needs it.
  const multi =
    (v === "conversion" && (CONV_DEPTS.length || CONV_DOCS.length)) ||
    (v === "slm" && (SLM_DEPTS.length || SLM_DOCS.length));
  if (["conversion", "slm"].includes(v) && (Object.keys(saved).length || multi))
    window.OCTA?.loadSection?.("pipeline");
}
/* The page's Payor select is the global Payor filter: same value, same server read. */
function setPagePayor(value) {
  gstate.payor = value || "All";
  document
    .querySelectorAll("#seg-payor button")
    .forEach((b) => b.classList.toggle("on", b.textContent === gstate.payor));
  return refreshForFilters();
}
function populatePageFilterOptions(v) {
  const add = (sel, vals) => {
    const el = document.getElementById(sel);
    if (!el) return;
    vals.forEach((x) => {
      const o = document.createElement("option");
      o.value = o.textContent = x;
      el.appendChild(o);
    });
  };
  // Payor and challenge values exist only where a source row supplies them.
  const addFromSource = (sel, vals) => {
    const el = document.getElementById(sel);
    if (!el) return;
    const options = [
      ...new Set(vals.filter((x) => x != null && x !== "").map(String)),
    ].sort();
    add(sel, options);
    el.disabled = !options.length;
    el.title = options.length ? "" : "Not available";
  };
  if (v === "compliance") {
    add("cf-dept", DB.compliance.depts.map((d) => d[0]).sort());
    const docs = new Set();
    Object.values(DB.compliance.deptDoctors).forEach((a) =>
      a.forEach((x) => docs.add(x[0])),
    );
    add("cf-doctor", [...docs].sort());
  }
  // Payor Wise Conversion offers the Conversion page's departments and doctors (doctor master names).
  if (v === "conversion" || v === "payorwise") {
    const p = v === "conversion" ? "conv" : "pw";
    add(p + "-dept", DB.conversion.depts.map((d) => d[0]).sort());
    add(
      p + "-doctor",
      [
        ...new Set(
          Object.values(DB.conversion.deptDoctors || {}).flatMap((rows) =>
            rows.map((d) => d[0]),
          ),
        ),
      ].sort(),
    );
  }
  if (v === "pipeline") {
    add("pipe-dept", [...new Set(DB.pipeline.slmRows.map((r) => r[1]))].sort());
    add(
      "pipe-doctor",
      [...new Set(DB.pipeline.slmRows.map((r) => r[2]))].sort(),
    );
    addFromSource("pipe-chal", [
      ...DB.pipeline.challenges.map((c) => c[0]),
      ...DB.pipeline.fullDetail.map((r) => r[9]),
    ]);
  }
  if (v === "slm") {
    const detail = DB.slm.reportDetail || [];
    add("slm-dept", [...new Set(detail.map((r) => r[1]))].sort());
    add("slm-doctor", [...new Set(detail.map((r) => r[2]))].sort());
    add("slm-slm", [...new Set(DB.slm.report.map((r) => r[0]))].sort());
  }
}

/* relocate a page's specific filters into the single global filter line */

function clearPageFilters() {
  const slot = document.getElementById("page-filters-slot");
  if (slot) slot.innerHTML = "";
  document.getElementById("filter-chips")?.remove?.();
}

/* ===== KPI CARD v3 BUILDER ===== */
function sparkline(series, opts) {
  if (!series?.length || series.some((v) => v == null || !Number.isFinite(v)))
    return "<div class=note>Not available</div>";
  opts = opts || {};
  const w = opts.w || 150,
    h = opts.h || 34,
    pad = 3;
  if (!series || series.length < 2) return "";
  const min = Math.min.apply(null, series),
    max = Math.max.apply(null, series);
  const rng = max - min || 1;
  const dx = (w - pad * 2) / (series.length - 1);
  const pts = series.map((v, i) => [
    pad + i * dx,
    h - pad - ((v - min) / rng) * (h - pad * 2),
  ]);
  const path = pts
    .map(
      (p, i) => (i ? "L" : "M") + octaFixed(p[0], 1) + " " + octaFixed(p[1], 1),
    )
    .join(" ");
  const areaPath =
    path +
    " L" +
    octaFixed(pts[pts.length - 1][0], 1) +
    " " +
    (h - pad) +
    " L" +
    octaFixed(pts[0][0], 1) +
    " " +
    (h - pad) +
    " Z";
  const col = opts.color || "var(--navy3)";
  const last = pts[pts.length - 1];
  let tgt = "";
  if (opts.target != null) {
    const ty = h - pad - ((opts.target - min) / rng) * (h - pad * 2);
    if (ty >= 0 && ty <= h)
      tgt =
        '<line x1="' +
        pad +
        '" y1="' +
        octaFixed(ty, 1) +
        '" x2="' +
        (w - pad) +
        '" y2="' +
        octaFixed(ty, 1) +
        '" stroke="var(--slate2)" stroke-width="1" stroke-dasharray="3 2" opacity="0.6"/>';
  }
  const gid = "sg" + Math.random().toString(36).slice(2, 7);
  // hover targets — one invisible band per point, carrying that period's value as a tooltip
  const labels = opts.labels || [];
  const sfx = opts.suffix || "";
  const bandW = (w - pad * 2) / Math.max(1, series.length - 1);
  const hov = pts
    .map(function (p, i) {
      const lab = labels[i] != null ? labels[i] + " · " : "";
      // As the card prints it: percentages at 2 dp, counts in Indian grouping.
      const val = sfx.includes("%")
        ? pct2(series[i])
        : series[i].toLocaleString("en-IN", { maximumFractionDigits: 2 });
      return (
        '<g class="k-hp"><title>' +
        lab +
        val +
        sfx +
        "</title>" +
        '<rect x="' +
        octaFixed(Math.max(0, p[0] - bandW / 2), 1) +
        '" y="0" width="' +
        octaFixed(bandW, 1) +
        '" height="' +
        h +
        '" fill="#fff" fill-opacity="0"/>' +
        '<circle cx="' +
        octaFixed(p[0], 1) +
        '" cy="' +
        octaFixed(p[1], 1) +
        '" r="3.4" fill="' +
        col +
        '"/></g>'
      );
    })
    .join("");
  // point values, drawn as HTML over the chart: the svg is stretched to the card width,
  // so text inside it would distort — these stay crisp and sit on the trendline
  const showLbl = opts.labelPoints !== false;
  const sfxL = opts.suffix || "";
  const dec = series.some((v) => v % 1 !== 0) ? 1 : 0;
  // As v21: a few points are labelled, or a year of months runs together. Hover has them all.
  const lblStep = Math.max(1, Math.ceil((pts.length - 1) / 3));
  const lblHTML = !showLbl
    ? ""
    : pts
        .map(function (p, i) {
          if (i % lblStep !== 0 && i !== pts.length - 1) return "";
          const cls =
            i === 0
              ? " k-vlbl-first"
              : i === pts.length - 1
                ? " k-vlbl-last"
                : "";
          const lx = octaFixed((p[0] / w) * 100, 1);
          return (
            '<span class="k-vlbl' +
            cls +
            '" style="left:' +
            lx +
            '%">' +
            (sfxL.includes("%")
              ? pct2(series[i])
              : series[i].toLocaleString("en-IN", {
                  maximumFractionDigits: dec,
                })) +
            sfxL +
            "</span>"
          );
        })
        .join("");
  const wrapOpen = showLbl ? '<div class="k-sparkwrap">' : "";
  const wrapClose = showLbl ? lblHTML + "</div>" : "";
  return (
    wrapOpen +
    '<svg class="k-spark" viewBox="0 0 ' +
    w +
    " " +
    h +
    '" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">' +
    '<defs><linearGradient id="' +
    gid +
    '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' +
    col +
    '" stop-opacity="0.18"/><stop offset="1" stop-color="' +
    col +
    '" stop-opacity="0"/></linearGradient></defs>' +
    '<path d="' +
    areaPath +
    '" fill="url(#' +
    gid +
    ')"/>' +
    tgt +
    '<path d="' +
    path +
    '" fill="none" stroke="' +
    col +
    '" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<circle cx="' +
    octaFixed(last[0], 1) +
    '" cy="' +
    octaFixed(last[1], 1) +
    '" r="2.4" fill="' +
    col +
    '"/>' +
    hov +
    "</svg>" +
    wrapClose
  );
}
/* ---- KPI status bands: Off track / Watch / On track ----
   Status is derived from attainment against the KPI target, not hard-coded.
   The bands below are editable in Settings -> KPI status bands (persisted per browser). */

let STATUS_BANDS = P.config.statusBands;
function statusAttainment(curr, target, goodDir) {
  if (
    curr == null ||
    target == null ||
    !Number.isFinite(curr) ||
    !Number.isFinite(target) ||
    target <= 0
  )
    return null;
  return goodDir === "down"
    ? curr > 0
      ? (target / curr) * 100
      : null
    : (curr / target) * 100;
}
function kpiStatusOf(curr, target, goodDir, bands = STATUS_BANDS) {
  if (P.config.targetApproved !== true) return { key: "neutral", att: null };
  const att = statusAttainment(curr, target, goodDir);
  if (att == null || !bands || bands.on == null || bands.watch == null)
    return { key: "neutral", att: null };
  return {
    key:
      att >= bands.on * 100 ? "on" : att >= bands.watch * 100 ? "watch" : "off",
    att,
  };
}
/* Gap 13: ⓘ and status chips open the definition; runtime stops the card's own tap. */
const CARD_OWNERS = [
  [/^compliance/i, "capture"],
  [/^advised %/i, "advisory"],
  [/to ip/i, "conversion"],
  [/to pet/i, "pet"],
  [/to ct/i, "ct"],
  [/to mri/i, "mri"],
  [/to pharm/i, "pharm"],
  [/to lab/i, "lab"],
  [/opp|procedure/i, "opp"],
  [/linac|radiotherapy/i, "linac"],
];
function octaShowDefinition(part) {
  const card =
    part.closest(".kcard,.ucard,.ocard,tr,.ins-card") || part.parentElement;
  const label = card
    .querySelector(".k-lbl,.u-lbl,.oc-l,.ins-title,td")
    ?.firstChild?.textContent?.trim();
  const ownerKey = card.classList.contains("kcard")
    ? CARD_OWNERS.find(([test]) => test.test(label || ""))?.[1]
    : null;
  const owner = ownerKey ? ownerOf(ownerKey) : null;
  const chip = part.classList.contains("k-status");
  octaModal(
    label || "Definition",
    chip ? "Status" : "Definition",
    '<p class="octa-def">' +
      octaText(part.dataset.tip) +
      "</p>" +
      (card.classList.contains("kcard")
        ? '<div class="octa-def-owner">Metric owner: <b>' +
          octaText(
            owner
              ? [owner.name, owner.role].filter(Boolean).join(" · ")
              : "Not configured",
          ) +
          "</b></div>"
        : ""),
  );
}
/* The mini graph opens the card's page in Trendline where that page has one. */
function octaOpenTrend(part) {
  const card = part.closest(".kcard");
  const before = state.view;
  card?.onclick?.();
  if (state.view !== before && VIEWMETA[state.view]?.toggle) setMode("trend");
}
window.octaShowDefinition = octaShowDefinition;
window.octaOpenTrend = octaOpenTrend;
function statusLabelOf(k) {
  return { off: "Off track", watch: "Watch", on: "On track" }[k] || "No target";
}
function statusTipOf(key, curr, target, unit, att) {
  return att == null
    ? "No target configured for this KPI, so it shows no status."
    : statusLabelOf(key) + ": " + curr + unit + " against " + target + unit;
}
function octaCaveat(note) {
  return note
    ? '<span class="octa-caveat" style="display:block;margin-top:3px;font-size:11px;font-weight:400;line-height:1.3;color:#92400e">⚠ ' +
        octaText(note) +
        "</span>"
    : "";
}
function opipNoteOf(unitName) {
  return (
    P.units[unitName]?.cmdKpis?.find((c) => c.key === "opip")?.note ?? null
  );
}
// cfg: {label, value, series, unit, goodDir:'up'|'down', target, targetLabel, bestName, bestValue, status, accent, onclick}
function kpiCard(cfg) {
  if (P.config.targetApproved !== true || cfg.targetApproved !== true)
    cfg = { ...cfg, target: null };
  const t = kpiTrend(cfg.series || [], cfg.trendCounts);
  const s = t.points;
  const explicit = cfg.currentValue !== undefined;
  // The trend leaves the running month out; the figure itself is the dates'.
  const all = cfg.series || [];
  const prev = explicit ? cfg.previousValue : (all.at(-2) ?? null);
  const curr = explicit ? cfg.currentValue : (all.at(-1) ?? null);
  const u = cfg.unit || "";
  let deltaHTML = "";
  if (prev != null && curr != null) {
    const d = curr - prev;
    const up = d > 0,
      flat = cfg.count ? d === 0 : Math.abs(d) < 0.05;
    const good = cfg.goodDir === "down" ? d < 0 : d > 0;
    const arrow = flat ? "\u2192" : up ? "\u25B2" : "\u25BC";
    const cls = flat
      ? ""
      : up
        ? good
          ? "up-good"
          : "up-bad"
        : good
          ? "down-good"
          : "down-bad";
    deltaHTML =
      '<span class="k-delta ' +
      cls +
      '"' +
      // The exact dates stay on hover; the card says it in words (owner).
      (cfg.comparisonLabel
        ? ' title="Compared with ' + octaText(cfg.comparisonLabel) + '"'
        : "") +
      ">" +
      arrow +
      " " +
      // A change in a rate reads as % (owner: never "pts"); other units keep their own suffix.
      (u === "%"
        ? octaPpText(Math.abs(d))
        : cfg.count
          ? fmtIN(Math.abs(d))
          : octaFixed(Math.abs(d), 2) + u) +
      " vs " +
      // Without the server's same-days comparison, the card compares its monthly series' last
      // two points, so the previous one is last month whatever the Period.
      (cfg.comparisonLabel ? octaCompareWord() : "last month") +
      "</span>";
  }
  // status now comes from the configurable bands whenever a target exists
  const st =
    cfg.targetApproved === true
      ? kpiStatusOf(curr, cfg.target, cfg.goodDir, cfg.statusBands)
      : { key: "neutral", att: null };
  const statusCls =
    st.key === "neutral"
      ? "s-neutral"
      : st.key === "off"
        ? "s-off"
        : st.key === "watch"
          ? "s-watch"
          : "s-ok";
  // A target with no On-track / Watch bands configured yet: say the target is set, not "No target".
  const statusTxt =
    st.key === "neutral" &&
    cfg.targetApproved === true &&
    Number.isFinite(cfg.target)
      ? "Target set"
      : statusLabelOf(st.key);
  const statusTip = octaText(statusTipOf(st.key, curr, cfg.target, u, st.att));
  const accentCol =
    st.key === "neutral"
      ? "var(--slate2)"
      : cfg.accent === "red"
        ? "var(--red)"
        : cfg.accent === "amber"
          ? "var(--amber2)"
          : cfg.accent === "green"
            ? "var(--green)"
            : cfg.accent === "teal"
              ? "#0566ff"
              : "var(--navy3)";
  const isBest =
    cfg.bestValue != null &&
    curr != null &&
    Math.abs(curr - cfg.bestValue) < 0.01;
  let foot = "";
  if (cfg.target != null)
    foot +=
      '<div class="k-line"><span class="k-k">' +
      (cfg.targetLabel || "Target") +
      '</span><span class="k-v">' +
      (u === "%" ? pct2(Number(cfg.target)) : fmtIN(cfg.target)) +
      u +
      "</span></div>";
  else if (cfg.illustrative != null)
    // D-31: shown for discussion until an Admin saves it; never drives colour. Worded as v21.
    foot +=
      '<div class="k-line"><span class="k-k">Benchmark</span><span class="k-v">' +
      (u === "%" ? pct2(Number(cfg.illustrative)) : fmtIN(cfg.illustrative)) +
      u +
      "</span></div>";
  if (cfg.bestName != null)
    foot +=
      '<div class="k-line k-bic"><span class="k-k">BIC' +
      (isBest ? " \u2014 this unit" : "") +
      '</span><span class="k-v">' +
      (cfg.bestValue != null
        ? u === "%"
          ? octaPctText(cfg.bestValue)
          : cfg.bestValue + u
        : "") +
      (cfg.bestName && !isBest ? " \u00B7 " + cfg.bestName : "") +
      "</span></div>";
  // period values printed under the trendline, not only on hover
  const spanHTML = s.some((v) => v != null)
    ? '<div class="k-months">' +
      // Twelve months print their first and last only; every point keeps its label on hover.
      t.labels
        .map(
          (l, i) =>
            "<span>" +
            (t.labels.length <= 6 || i === 0 || i === t.labels.length - 1
              ? l
              : "") +
            "</span>",
        )
        .join("") +
      "</div>"
    : "";
  return (
    '<div class="kcard ' +
    (st.key === "neutral" ? "neutral" : octaText(cfg.accent || "")) +
    (isBest ? " is-best" : "") +
    '"' +
    (cfg.onclick
      ? ' style="cursor:pointer" onclick="' + octaAction(cfg.onclick) + '"'
      : "") +
    ">" +
    '<div class="k-top"><div class="k-lbl">' +
    cfg.label +
    (cfg.info
      ? ' <span class="info" tabindex="0" data-tip="' +
        octaText(cfg.info) +
        '">i</span>'
      : "") +
    "</div>" +
    '<span class="k-status ' +
    statusCls +
    '" tabindex="0" data-tip="' +
    statusTip +
    '">' +
    statusTxt +
    "</span>" +
    "</div>" +
    '<div class="k-val">' +
    (cfg.displayValue != null
      ? cfg.displayValue
      : curr != null
        ? (u === "%" ? pct2(Number(curr)) : Number(Number(curr).toFixed(1))) + u
        : cfg.value != null
          ? cfg.value + u
          : cfg.reason === "Loading…"
            ? "Loading…"
            : "Not available") +
    "</div>" +
    octaCaveat(cfg.note) +
    (cfg.extra || "") +
    deltaHTML +
    sparkline(s, {
      color: accentCol,
      target: cfg.target,
      labels: t.labels,
      suffix: u,
    }) +
    spanHTML +
    '<div class="k-foot">' +
    foot +
    (cfg.ownerKey && ownerOf(cfg.ownerKey)
      ? '<div class="k-line"><span class="k-k">Owner</span><span class="k-v">' +
        ownerTag(cfg.ownerKey) +
        "</span></div>"
      : "") +
    "</div>" +
    "</div>"
  );
}
/* Period-aware trendline window for the KPI sparklines.
   Default = last 3 months (MoM). Switching QoQ/YoY re-windows + relabels.
   Labels are short — month abbreviations with no year. */

/* The dates' last month is still running: its figures are no whole month's. */
function monthRunning() {
  const to = P.meta.window?.to || P.meta.today;
  const d = dpParse(to);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return d.getDate() < last || to === P.meta.today;
}
const TREND_MONTH = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Sept: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};
/* A run of months as one figure: a rate from its summed parts (never an average of rates), a count
   as their sum. Months with no figure (before a source's data begins) are left out, and the caller
   names the months that were used; with none, the figure is unknown. */
function trendMonthsWith(idx, counts) {
  const ok = (list, i) =>
    typeof list?.[i] === "number" && Number.isFinite(list[i]);
  return idx.filter((i) => ok(counts?.n, i) && (!counts?.d || ok(counts.d, i)));
}
function trendRollup(idx, counts) {
  const used = trendMonthsWith(idx, counts);
  if (!used.length) return null;
  let n = 0,
    d = 0;
  for (const i of used) {
    n += counts.n[i];
    if (counts.d) d += counts.d[i];
  }
  return counts.d ? (d ? (n / d) * 100 : null) : n;
}
/* The hero cards' trendline follows Period (owner request 2026-12-05): MoM the last three completed
   months, QoQ the last three completed calendar quarters, YoY the last twelve completed months (the
   source starts Dec 2025, so there is no earlier year to draw; the card's change is still vs last year).
   counts: the card's monthly parts ({n, d}, or {n} for a count), aligned with P.meta.monthLabels. */
function kpiTrend(series, counts) {
  // A running month is no point on a trend (review 2026-11-25).
  const drop = monthRunning() ? 1 : 0;
  const cut = (list) => (list || []).slice(0, drop ? -1 : undefined);
  const months = cut(P.meta.monthLabels);
  const period = typeof gstate !== "undefined" ? gstate.period : "MoM";
  const trim = (points, labels) => {
    // A service whose billing began inside the window has no first period: draw what it has.
    while (
      points.length > 2 &&
      (points[0] == null || !Number.isFinite(points[0]))
    ) {
      points = points.slice(1);
      labels = labels.slice(1);
    }
    return { points, labels, unit: "period" };
  };
  if (period === "QoQ") {
    const quarters = new Map();
    months.forEach((label, i) => {
      const [mon, yr] = String(label).split(" ");
      const m = TREND_MONTH[mon];
      if (m === undefined) return;
      const key = "Q" + (Math.floor(m / 3) + 1) + " " + (yr || "");
      quarters.set(key, [...(quarters.get(key) || []), i]);
    });
    // The quarter in progress shows its completed months, named as such (the running month is
    // already left out above).
    const done = [...quarters.entries()];
    // A quarter the data only partly covers is drawn from its months and names them.
    const short = (i) => String(months[i]).split(" ")[0];
    const named = done.map(([key, idx]) => {
      const used = trendMonthsWith(idx, counts);
      const q = key.split(" ")[0];
      const label =
        used.length === 3 || !used.length
          ? key
          : q +
            " (" +
            short(used[0]) +
            (used.length > 1 ? "–" + short(used[used.length - 1]) : "") +
            ")";
      return [label, trendRollup(idx, counts)];
    });
    // Quarters before any data are no points.
    while (named.length && named[0][1] == null) named.shift();
    const last = named.slice(-3);
    return trim(
      last.map(([, v]) => v),
      last.map(([label]) => label),
    );
  }
  const all = cut(series);
  const n = Math.min(period === "YoY" ? 12 : 3, all.length);
  const points = n ? all.slice(-n) : [];
  const labels = points.length
    ? months.slice(-points.length).map((l) => String(l).split(" ")[0])
    : [];
  return trim(points, labels);
}

/* ---------------- GLOBAL FILTERS + PERSONA (v2.1) ---------------- */
let gstate = {
  persona: "unit",
  period: "MoM",
  payor: "All",
  casemix: "All",
  specialty: "All",
  dateFrom: P.meta.window.from,
  dateTo: P.meta.window.to,
  datePreset: "Custom range",
  // A combined unit's sub-filter: a member's key, or "" for Both (owner decision 2026-12-03).
  member: "",
};
/*
 * CTI / Non-CTI on every page (owner decision 2026-12-03): the CARE payor mapping landed on 1 Dec and
 * every page now splits by Compliance's rule (the bill's payor, the lead's own, then the census), so a
 * lead without a same-day OPD bill is no longer Non-CTI by default.
 */
const PAYOR_GROUPS_READY = true;
/* Owner decision (approved build): Compliance counts captures by their bill's payor, the same basis
   as OPD billed, so CTI and Non-CTI work there. Every other page keeps the lock. */
const PAYOR_GROUP_VIEWS = ["compliance"];
/* The Payor filter is on Pipeline only (owner, 2026-12-07): every other page hides it and reads All,
   saved views and Reports included. Payor Wise Conversion shows All, CTI and Non-CTI side by side.
   Owner 2026-12-08: hidden on every page until management agrees the payor logic (next release);
   put "pipeline" back here then. */
const PAYOR_FILTER_VIEWS = [];
const payorGroupsOn = (v = state.view) =>
  PAYOR_FILTER_VIEWS.includes(v) &&
  (PAYOR_GROUPS_READY || PAYOR_GROUP_VIEWS.includes(v));
const PAYOR_GROUPS_WAIT =
  "CTI and Non-CTI are off until payor data and mapping are in place";
function payorLock(payor) {
  return PAYOR_GROUPS_READY || payor === "All"
    ? ""
    : ' disabled title="' + PAYOR_GROUPS_WAIT + '"';
}
/* The top Payor filter: All only, the others greyed, and any CTI/Non-CTI choice reset. */
/* Returns true when it put a CTI/Non-CTI choice back to All, so the caller reads the server again. */
function syncPayorAvailability() {
  const on = payorGroupsOn();
  window.OCTA_PAYOR_GROUPS_READY = on;
  const reset = !on && gstate.payor !== "All";
  if (reset) gstate.payor = "All";
  const box = document.getElementById("gf-payor");
  if (box?.style) box.style.display = on ? "" : "none";
  document.querySelectorAll("#seg-payor button").forEach((b) => {
    const label = b.textContent.trim();
    const all = label === "All";
    b.disabled = !on && !all;
    b.title = on || all ? "" : PAYOR_GROUPS_WAIT;
    b.classList.toggle("on", label === gstate.payor);
  });
  return reset;
}
/* Every filter back to its default: Advised base, MoM (this month), all payors, all case mix, and
   none of the page's own filters. One refetch at the end, as a single filter change makes. */
async function resetFilters() {
  PAGE_FILTER_STATE[state.view] = {};
  document
    .querySelectorAll("#page-filters-slot select")
    .forEach((el) => (el.value = ""));
  if (typeof clearConvDepts === "function") clearConvDepts();
  CONV_DOCS = [];
  SLM_DEPTS = [];
  SLM_DOCS = [];
  PW_DEPTS = [];
  PW_DOCS = [];
  PW_SHOW = [0];
  if (typeof clearCompDepts === "function") clearCompDepts();
  if (typeof clearCompDocs === "function") clearCompDocs();
  // A combined unit's sub-filter back to Both.
  gstate.member = "";
  if (typeof syncMemberFilter === "function") syncMemberFilter();
  const click = (sel) => document.querySelector(sel);
  for (const [group, val] of [
    ["casemix", "All"],
    ["payor", "All"],
    ["specialty", "All"],
  ]) {
    if (group === "specialty") {
      gstate.specialty = "All";
      CONV_SPEC.congo = false;
      CONV_SPEC.adm = "All";
      syncConvSpecialty(state.view);
    }
    const btn = click(`[onclick="setSeg('${group}','${val}',this)"]`);
    if (btn) {
      gstate[group] = val;
      btn.parentElement
        .querySelectorAll("button")
        .forEach((b) => b.classList.toggle("on", b === btn));
    }
  }
  const adv = click(`[onclick="setBasis('adv',this)"]`);
  if (adv && BASIS !== "adv") await setBasis("adv", adv);
  // Period last: it sets this month's dates and refetches with everything above.
  const mom = click(`[onclick="setSeg('period','MoM',this)"]`);
  if (mom) setSeg("period", "MoM", mom);
  else refreshForFilters();
}
/* The Specialty filter (Conversion, review 2026-12-02; every page, owner 2026-12-05): All or CONGO, and
   Admitting / Non-admitting as a filter of its own. The server reads one specialty value; CONGO's specialties are all admitting, so
   CONGO with Admitting is CONGO, and CONGO with Non-admitting has nothing in it and is not offered. */
const CONV_SPEC = { congo: false, adm: "All" };
function syncConvSpecialty(v) {
  const seg = document.getElementById("seg-specialty");
  const host = document.getElementById("gf-specialty");
  if (!seg || !host) return;
  // Every page that shows Specialty (owner, 2026-12-05); Settings shows no filters.
  const on = v !== "settings";
  seg.querySelectorAll("button").forEach((b) => {
    if (/Admitting|Non-admitting/.test(b.textContent))
      b.style.display = on ? "none" : "";
  });
  let adm = document.getElementById("gf-admitting");
  if (!on) {
    if (adm) adm.style.display = "none";
    return;
  }
  const cur = gstate.specialty || "All";
  CONV_SPEC.congo = cur === "CONGO";
  if (cur === "Admitting" || cur === "Non-admitting") CONV_SPEC.adm = cur;
  else if (cur === "All") CONV_SPEC.adm = "All";
  if (!adm) {
    if (typeof host.after !== "function") return;
    adm = document.createElement("div");
    adm.className = "gfilter";
    adm.id = "gf-admitting";
    host.after(adm);
  }
  adm.style.display = host.style.display === "none" ? "none" : "";
  adm.innerHTML =
    '<span class="gf-lbl">Admitting</span><div class="seg" id="seg-admitting">' +
    ["All", "Admitting", "Non-admitting"]
      .map(
        (x) =>
          '<button type="button" class="' +
          (CONV_SPEC.adm === x ? "on" : "") +
          "\" onclick=\"setConvSpecialty('adm','" +
          x +
          "')\">" +
          x +
          "</button>",
      )
      .join("") +
    "</div>";
  seg.querySelectorAll("button").forEach((b) => {
    const t = b.textContent.trim();
    if (t === "All" || t === "CONGO")
      b.classList.toggle("on", (t === "CONGO") === CONV_SPEC.congo);
  });
}
function setConvSpecialty(kind, val) {
  if (kind === "spec") {
    CONV_SPEC.congo = val === "CONGO";
    if (CONV_SPEC.congo && CONV_SPEC.adm === "Non-admitting")
      CONV_SPEC.adm = "All";
  } else {
    CONV_SPEC.adm = val;
    if (val === "Non-admitting") CONV_SPEC.congo = false;
  }
  gstate.specialty = CONV_SPEC.congo ? "CONGO" : CONV_SPEC.adm;
  syncConvSpecialty(state.view);
  syncFilterExplain();
  return refreshForFilters();
}
function setSeg(group, val, btn) {
  if (group === "specialty") return setConvSpecialty("spec", val);
  if (group === "payor" && val !== "All" && !payorGroupsOn()) return;
  gstate[group] = val;
  if (group === "payor") syncFilterExplain();
  btn.parentElement
    .querySelectorAll("button")
    .forEach((b) => b.classList.toggle("on", b === btn));
  if (group === "period") {
    const t = dpParse(DP_TODAY),
      year = t.getFullYear();
    const range =
      val === "YoY"
        ? [year + "-01-01", dpFmtISO(t)]
        : val === "QoQ"
          ? [
              dpFmtISO(new Date(year, Math.floor(t.getMonth() / 3) * 3, 1)),
              dpFmtISO(t),
            ]
          : dpRangeFor("This month");
    gstate.dateFrom = range[0];
    gstate.dateTo = range[1];
    gstate.datePreset = PERIOD_PRESET[val] || "Custom range";
    const f = document.getElementById("date-from"),
      to = document.getElementById("date-to");
    if (f) f.value = range[0];
    if (to) to.value = range[1];
    syncDateLabel();
    syncDateBounds();
  }
  // re-render current view so filters take effect
  refreshForFilters();
}
/* ---- Date filter: quick presets + custom range ---- */
/* The picker preset each Period button's dates are (the ranges match dpRangeFor). */
const PERIOD_PRESET = {
  MoM: "This month",
  QoQ: "This quarter",
  YoY: "This year",
};
const DATE_PRESETS = [
  "Today",
  "Yesterday",
  "Last 7 days",
  "Last 30 days",
  "This month",
  "Last month",
  "This quarter",
  "This year",
  "Custom range",
];
let DP_TODAY = P.meta.today;
function dpParse(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function dpFmtISO(dt) {
  return (
    dt.getFullYear() +
    "-" +
    String(dt.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(dt.getDate()).padStart(2, "0")
  );
}
function dpShift(dt, days) {
  const x = new Date(dt.getTime());
  x.setDate(x.getDate() + days);
  return x;
}
function dpRangeFor(preset) {
  const t = dpParse(DP_TODAY);
  switch (preset) {
    case "Today":
      return [dpFmtISO(t), dpFmtISO(t)];
    case "Yesterday":
      return [dpFmtISO(dpShift(t, -1)), dpFmtISO(dpShift(t, -1))];
    case "Last 7 days":
      return [dpFmtISO(dpShift(t, -6)), dpFmtISO(t)];
    case "Last 30 days":
      return [dpFmtISO(dpShift(t, -29)), dpFmtISO(t)];
    case "This month":
      return [
        dpFmtISO(new Date(t.getFullYear(), t.getMonth(), 1)),
        dpFmtISO(t),
      ];
    case "Last month":
      return [
        dpFmtISO(new Date(t.getFullYear(), t.getMonth() - 1, 1)),
        dpFmtISO(new Date(t.getFullYear(), t.getMonth(), 0)),
      ];
    case "This quarter":
      return [
        dpFmtISO(
          new Date(t.getFullYear(), Math.floor(t.getMonth() / 3) * 3, 1),
        ),
        dpFmtISO(t),
      ];
    case "This year":
      return [dpFmtISO(new Date(t.getFullYear(), 0, 1)), dpFmtISO(t)];
    default:
      return null; // Custom range — user picks
  }
}
const MON3 = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
/* A window the server states in ISO dates, in the words the date picker uses. */
function octaWindowText(label) {
  return String(label ?? "").replace(
    /(\d{4}-\d{2}-\d{2}) – (\d{4}-\d{2}-\d{2})/g,
    (_, from, to) => dpPretty(from, to),
  );
}
function dpPretty(from, to) {
  const a = dpParse(from),
    b = dpParse(to);
  const one = (d) =>
    d.getDate() + " " + MON3[d.getMonth()] + " " + d.getFullYear();
  if (from === to) return one(a);
  if (a.getFullYear() === b.getFullYear())
    return a.getDate() + " " + MON3[a.getMonth()] + " – " + one(b);
  return one(a) + " – " + one(b);
}
/* Earliest selectable date: the first of the first month with data in the 13-month series the
   payload carries (Command Center cards, aligned to P.meta.monthLabels), else that series' first
   month. Kept once found, so picking an older window doesn't move it. */
let DP_MIN = null;
function dpEarliest() {
  if (DP_MIN) return DP_MIN;
  const labels = (typeof P !== "undefined" && P.meta?.monthLabels) || [];
  const iso = (label) => {
    const m = /^([A-Z][a-z]{2}) (\d{2})$/.exec(String(label || ""));
    const i = m ? MON3.indexOf(m[1]) : -1;
    return i < 0
      ? ""
      : 2000 + Number(m[2]) + "-" + String(i + 1).padStart(2, "0") + "-01";
  };
  const series = (typeof CMD_KPIS !== "undefined" && CMD_KPIS ? CMD_KPIS : [])
    .map((k) => k?.series)
    .filter(
      (s) => Array.isArray(s) && s.some((v) => Number.isFinite(v) && v !== 0),
    );
  if (series.length && labels.length) {
    const first = Math.min(
      ...series.map(
        (s) =>
          labels.length -
          s.length +
          s.findIndex((v) => Number.isFinite(v) && v !== 0),
      ),
    );
    const found = iso(labels[Math.max(0, first)]);
    if (found) DP_MIN = found;
    return found;
  }
  return iso(labels[0]);
}
function renderDatePresets() {
  const box = document.getElementById("dp-presets");
  if (!box) return;
  const min = dpEarliest();
  box.innerHTML = DATE_PRESETS.map((p) => {
    // A preset that ends before the first month with data has nothing to show.
    const r = dpRangeFor(p);
    const off = !!(min && r && r[1] < min);
    return (
      '<button class="' +
      (gstate.datePreset === p ? "on" : "") +
      '"' +
      (off ? ' disabled title="Before the first month with data"' : "") +
      " onclick=\"pickDatePreset('" +
      p +
      "')\">" +
      p +
      "</button>"
    );
  }).join("");
}
function syncDateLabel() {
  const l = document.getElementById("dp-label");
  if (!l) return;
  const pre =
    gstate.datePreset && gstate.datePreset !== "Custom range"
      ? gstate.datePreset + " · "
      : "";
  l.textContent = pre + dpPretty(gstate.dateFrom, gstate.dateTo);
}
function toggleDatePicker() {
  const p = document.getElementById("dp-panel");
  if (!p) return;
  const show = p.style.display === "none";
  p.style.display = show ? "flex" : "none";
  if (show) {
    renderDatePresets();
    syncDateBounds();
    placeDatePicker(p);
  }
}
/* The panel opens under its button, right-aligned; where the filter row wraps the button to the left
   edge that pushed it off screen (owner, 2026-12-05). Keep it inside the window either way. */
function placeDatePicker(p) {
  p.style.left = "";
  p.style.right = "";
  if (typeof p.getBoundingClientRect !== "function") return;
  const r = p.getBoundingClientRect();
  const width = window.innerWidth || 0;
  if (r.left >= 8) return;
  p.style.right = "auto";
  p.style.left = "0px";
  const moved = p.getBoundingClientRect();
  if (width && moved.right > width - 8)
    p.style.left = Math.max(8 - moved.left, width - 8 - moved.right) + "px";
}
function closeDatePicker() {
  const p = document.getElementById("dp-panel");
  if (p) p.style.display = "none";
  dpMessage("");
}
/* The custom range's inline message, under its dates. */
function dpMessage(text) {
  const box = document.querySelector?.("#dp-panel .dp-custom");
  if (!box?.querySelector) return;
  let m = box.querySelector(".dp-msg");
  if (!m && !text) return;
  if (!m) {
    m = document.createElement("div");
    m.className = "dp-msg field-error";
    m.setAttribute("role", "alert");
    box.insertBefore(m, box.querySelector(".dp-foot"));
  }
  m.textContent = text;
}
function syncDateBounds() {
  const f = document.getElementById("date-from"),
    t = document.getElementById("date-to");
  if (!f || !t) return;
  f.max = DP_TODAY;
  t.max = DP_TODAY;
  // Dates before the first month with data are greyed out (the inputs' own min).
  const earliest = dpEarliest();
  if (earliest) f.min = earliest;
  const from = f.value || gstate.dateFrom;
  t.min = earliest && (!from || from < earliest) ? earliest : from;
  if (t.value && t.value < t.min) t.value = "";
  f.onchange = syncDateBounds;
  t.onchange = () => {
    f.max = t.value && t.value < DP_TODAY ? t.value : DP_TODAY;
  };
}
function pickDatePreset(preset) {
  const r = dpRangeFor(preset);
  const earliest = dpEarliest();
  if (r && earliest && r[1] < earliest) return;
  gstate.datePreset = preset;
  if (r) {
    gstate.period = "";
    gstate.dateFrom = r[0];
    gstate.dateTo = r[1];
    const f = document.getElementById("date-from"),
      t = document.getElementById("date-to");
    if (f) f.value = r[0];
    if (t) t.value = r[1];
    syncDateLabel();
    syncDateBounds();
    renderDatePresets();
    closeDatePicker();
    refreshForFilters();
  } else {
    renderDatePresets(); // Custom range — leave the panel open for the two inputs
  }
}
function applyCustomDate() {
  const f = document.getElementById("date-from"),
    t = document.getElementById("date-to");
  if (!f || !t) return;
  const from = f.value,
    to = t.value;
  const earliest = dpEarliest();
  const problem =
    !from || !to
      ? "Choose a start and an end date"
      : from > to
        ? "Start must be on or before end"
        : to > DP_TODAY
          ? "End date can't be after today (" +
            dpPretty(DP_TODAY, DP_TODAY) +
            ")"
          : earliest && from < earliest
            ? "Data starts " + dpPretty(earliest, earliest)
            : "";
  dpMessage(problem);
  if (problem) return;
  gstate.period = "";
  gstate.dateFrom = from;
  gstate.dateTo = to;
  gstate.datePreset = "Custom range";
  syncDateLabel();
  syncDateBounds();
  closeDatePicker();
  refreshForFilters();
}
async function refreshForFilters() {
  return window.OCTA_RENDER.refetch();
}
/* email-to-SPOC */
let UNIT_SPOC = Object.fromEntries(P.scope.units.map((u) => [u.name, u.spoc]));
function emailSpoc(unit, subject, body) {
  return window.OCTA.compose(UNIT_SPOC[unit] || "", subject, body);
}

function hcoButton(label, unit, line) {
  return (
    '<button class="email-hco" onclick="event.stopPropagation();emailHcoDirect(\'' +
    octaText(octaArg(unit)) +
    "','" +
    octaText(octaArg((line || "").slice(0, 390))) +
    "')\">" +
    label +
    "</button>"
  );
}

/* ================= OPS-HEAD & DOCTOR ACTION EMAILS ================= */

function sendMail(to, subject, body) {
  return window.OCTA.compose(to, subject, body);
}

/* --- 1. Missed-capture list to Ops Head --- */
function emailMissedCaptures() {
  return window.OCTA.compose("", "CarePro action", "");
}

/* --- 2. Per-doctor advising performance email --- */
function emailAdvDoctor() {
  return window.OCTA.compose("", "CarePro action", "");
}

/* --- 3. Never-called pipeline list to Ops Head --- */
function neverCalledRows() {
  return (DB.slm.callDrill || []).filter((r) => r[6] === "Never Attempted");
}

function ncEstimate() {
  return null;
}
function ncPayor(uhid) {
  return (
    (DB.slm.callDrill.find((r) => r[1] === uhid) || [])[7] || "Not available"
  );
}
function emailNeverCalled() {
  return window.OCTA.compose("", "CarePro action", "");
}

/* --- Never-called UHID drill modal (view + action) --- */
/* lead age (days) from the advised date; supports dd/mm/yyyy and \'DD Mon YYYY\' */
function ncLeadAge(dateStr) {
  let d;
  if (/\d{2}\/\d{2}\/\d{4}/.test(dateStr)) {
    const [dd, mm, yy] = dateStr.split("/");
    d = new Date(+yy, +mm - 1, +dd);
  } else {
    d = new Date(dateStr.replace(/^[A-Za-z]{3},\s*/, ""));
  }
  if (isNaN(d)) return null;
  const today = dpParse(P.meta.today);
  return Math.max(0, Math.round((today - d) / 86400000));
}
function ncAgeBucket(age) {
  return ageBucketOf(age);
}
const NC_AGE_BUCKETS = PIPE_AGE_BUCKETS;
let NC_DRILL = { filters: { payor: "", age: "" } };

function renderNeverCalledModal() {
  const B = document.getElementById("m-body");
  const all = neverCalledRows(),
    total = DB.slm.notAttempted.vol,
    f = NC_DRILL.filters;
  const enriched = all.map((x) => ({
    row: x,
    payor: ncPayor(x[1]),
    est: ncEstimate(x[1]),
    age: ncLeadAge(x[0]),
  }));
  const rows = enriched.filter(
    (e) =>
      (!f.payor || e.payor === f.payor) &&
      (!f.age || ncAgeBucket(e.age) === f.age),
  );
  const payorOpts = [...new Set(enriched.map((e) => e.payor))].sort();
  const sel = (id, label, opts, val) =>
    '<label class="sf">' +
    label +
    "<select onchange=\"setNcFilter('" +
    id +
    '\',this.value)"><option value="">All</option>' +
    opts
      .map(
        (o) =>
          "<option" +
          (o === val ? " selected" : "") +
          ">" +
          octaText(o) +
          "</option>",
      )
      .join("") +
    "</select></label>";
  // An unknown estimate has no value to add: the total is unknown, not lower.
  const filtVal =
    rows.length && rows.every((e) => Number.isFinite(e.est))
      ? rows.reduce((a, e) => a + e.est, 0)
      : null;
  B.innerHTML =
    '<div class="m-kpis"><div class="mk hot"><div class="v">' +
    fmtIN(total) +
    '</div><div class="l">Never called</div></div><div class="mk"><div class="v">Not available</div><div class="l">Open pipeline</div></div><div class="mk"><div class="v">' +
    (filtVal == null ? "Not available" : "₹" + octaFixed(filtVal, 1) + "L") +
    '</div><div class="l">Value shown</div></div></div>' +
    '<div class="stale-filters">' +
    sel("payor", "Payor", payorOpts, f.payor) +
    '<label class="sf">Lead Age<select onchange="setNcFilter(\'age\',this.value)"><option value="">All</option>' +
    NC_AGE_BUCKETS.map(
      (o) =>
        "<option" +
        (o === f.age ? " selected" : "") +
        ">" +
        octaText(o) +
        "</option>",
    ).join("") +
    "</select></label>" +
    '<button class="btn-primary" onclick="emailNeverCalled()" style="margin-left:auto">✉ Take action — email list to Ops Head</button></div>' +
    tableHTML(
      [
        "Advised",
        "UHID",
        "Patient",
        "Doctor",
        "Department",
        "SLM (assigned)",
        "Estimate",
        "Payor",
        "Lead Age",
      ],
      rows.map((e) => {
        const x = e.row;
        return [
          x[0],
          mono(x[1]),
          x[2],
          x[3],
          x[4],
          octaMarkup("<b>" + octaText(x[5]) + "</b>"),
          e.est == null ? "Not available" : "₹" + e.est + "L",
          e.payor,
          e.age == null ? "—" : e.age + " d",
        ];
      }),
    ) +
    '<div class="ch-sub" style="margin-top:10px">Showing ' +
    rows.length +
    " of " +
    all.length +
    " loaded (" +
    fmtIN(total) +
    " total never-attempted).</div>";
}
function setNcFilter(k, v) {
  NC_DRILL.filters[k] = v;
  renderNeverCalledModal();
}

/* ================= CLUSTER CONFIG (edit cluster names & member units here) ================= */
/* Seeded with a sensible default. To remap: change cluster names and the `units` arrays. */
let CLUSTER_DEFS = P.scope.clusters;

let ACTIVE_CLUSTER = P.scope.homeCluster || ""; // which cluster the Cluster-Head view is showing

/* ---------------- GROUP CEO ROLLUP ---------------- */
let GROUP_CACHE = null;
function getGroup() {
  if (!GROUP_CACHE) {
    const units = buildGroup();
    const inputs = units.map((u) => ({
      name: u.name,
      data: unitRuleData(u.name),
      cfg: approvedRuleConfig(u.name),
    }));
    // Never the rule engine's default thresholds: only units holding approved targets.
    const evaluated =
      typeof OCTARules !== "undefined" &&
      inputs.some((u) => Object.keys(u.cfg).length > 1)
        ? OCTARules.evaluateGroup(inputs, { approvedOnly: true })
        : null;
    GROUP_CACHE = {
      units: units.map((u, i) => ({
        ...u,
        score: null,
        metrics: {
          compliancePct: matrixActual(u, "compliance"),
          advisedPct: matrixActual(u, "advised"),
        },
        states: evaluated?.units?.[i]?.states ?? {},
      })),
      aggregates: {},
      priorities: evaluated?.priorities ?? [],
      groupFired: evaluated?.groupFired ?? [],
      version: evaluated?.version ?? "unavailable",
    };
  }
  return GROUP_CACHE;
}
// admission-from-advised % target (config)

function achBar(pct) {
  if (pct == null || !Number.isFinite(pct))
    return '<span class="note">Not available</span>';
  const w = Math.max(2, Math.min(100, Math.round(pct)));
  const cls = pct >= 100 ? "ach-full" : pct >= 70 ? "ach-mid" : "ach-low";
  return (
    '<div class="ach"><div class="ach-track"><i class="' +
    cls +
    '" style="width:' +
    w +
    '%"></i></div><span class="ach-lbl">' +
    Math.round(pct) +
    "%</span></div>"
  );
}

function renderGroup() {
  clearPageFilters();
  document.getElementById("view-group").innerHTML =
    homeCardBar() +
    '<div class="kgrid kgrid-4">' +
    scopedKpiCards("group", "Group", getGroup().units) +
    "</div>" +
    homeOverviewTables("group");
}

async function drillUnit(name) {
  const from = navSnapshot();
  renderPayload.selectedUnit = name;
  ACTIVE_UNIT = name;
  gstate.persona = "unit";
  state.view = "command";
  await refreshForFilters();
  NAV_STACK.push(from);
  syncBackBtn();
}

/* ---------------- REPORTS (Flash Report doctor matrix + Excel export) ---------------- */
/* MOM Detailed Report — replicated from the uploaded Conversions (Wayforward) tracker, Apr26-Jul26(1-4) window */
let MOM_HEADERS = P.reports.momHeaders;
let MOM_DATA = P.reports.momData;
/* Why a column is blank, by column position (sections.ts momGrid): shown on its header. */
let MOM_NOTES = P.reports.momNotes || {};

let REPORT_DATA = P.reports.flash;

function renderReports() {
  const v = document.getElementById("view-reports");
  v.innerHTML = `
  <div class="pagefilters" id="pf-reports" style="display:flex">
    <span class="lbl-pair"><label>Unit</label><select id="rep-unit" onchange="onUnitFilterChange(this.value)">${(GROUP_UNIT_DEFS.length > 1 ? [{ name: "All units" }, ...GROUP_UNIT_DEFS] : GROUP_UNIT_DEFS).map((u) => `<option${u.name === (renderPayload.selectedUnit ?? ACTIVE_UNIT) ? " selected" : ""}>${octaText(u.name)}</option>`).join("")}</select></span>
    <span class="lbl-pair"><label>Department</label><select id="rep-dept" onchange="fillReport()"><option value="">All departments</option></select></span>
    <span class="lbl-pair"><label>Doctor</label><select id="rep-doctor" onchange="fillReport()"><option value="">All doctors</option></select></span>
    <span class="lbl-pair"><label>Range</label><input type="date" id="rep-from" class="pf-date" min="${octaText(dpEarliest())}" max="${octaText(DP_TODAY)}" value="${octaText(gstate.dateFrom)}" onchange="applyReportDates()"></span><span class="lbl-pair"><span style="color:var(--slate2)">–</span><input type="date" id="rep-to" class="pf-date" min="${octaText(dpEarliest())}" max="${octaText(DP_TODAY)}" value="${octaText(gstate.dateTo)}" onchange="applyReportDates()"></span><span id="rep-date-note" class="note" role="status"></span>
    <button class="mx-action lg" style="margin-left:auto" onclick="exportReportXLS()">⬇ Download Excel</button>
  </div>

  <div class="report-toolbar">
    <button class="btn" onclick="toggleCustomReport()">＋ Create Custom Report</button>
    <span class="note">pick columns for a matrix table, add an optional chart, view here, then download what you see</span>
  </div>
  <div class="tbl-actionbar dl-row" id="rep-other-reports">
    <button class="mx-action lg" onclick="downloadConvReport()">⬇ Conversion report</button>
    <button class="mx-action lg" onclick="downloadPipeUhid()">⬇ Pipeline UHID list</button>
    <button class="mx-action lg" onclick="downloadOppReport()">⬇ OPP patient list</button>
  </div>
  <div class="custom-builder" id="custom-builder" style="display:none">
    <div class="cb-hd">Custom Report Builder</div>
    <div class="cb-sub">Department &amp; Doctor are always included. Choose the columns for your matrix, optionally add a chart, then generate.</div>
    <div class="cb-lbl">Columns</div>
    <div class="ccp-grid" id="cb-cols"></div>
    <div class="cb-lbl" style="margin-top:14px">Chart (optional)</div>
    <div class="cb-chartopts">
      <div class="cb-field"><label>Chart type</label><select id="cb-chart-type" class="exc-sel"><option value="">Table</option><option value="bar">Bar</option><option value="line">Line</option><option value="pie">Pie</option><option value="doughnut">Doughnut</option></select></div>
      <div class="cb-field"><label>Metric</label><select id="cb-chart-metric" class="exc-sel"></select></div>
      <button class="btn" onclick="generateCustomReport()">Generate report</button>
    </div>
  </div>
  <div id="custom-report" style="display:none">
    <div class="sec-title" style="margin-top:20px"><h2>Custom Report</h2><div class="rule"></div><button class="mx-action lg" onclick="downloadCustomReport()">⬇ Download Excel</button><button class="mx-action lg" onclick="downloadCustomPDF()">⬇ Download PDF</button><button class="mx-action" onclick="closeCustomReport()">✕ Close</button></div>
    <div id="custom-chart-wrap" style="display:none;margin-bottom:14px"><div class="chart-box tall" style="max-width:860px"><canvas id="custom-chart"></canvas></div></div>
    <div class="tbl-wrap" style="overflow:auto;max-height:560px"><table id="tbl-custom" class="mom-tbl"><thead><tr id="custom-head"></tr></thead><tbody id="custom-body"></tbody></table></div>
  </div>

  <div class="sec-title"><h2>Flash Report</h2><div class="rule"></div><span class="note">last 4 months · MTD vs LMTD</span></div>
  <div class="tbl-actionbar report-actionbar">
    <button class="mx-action" onclick="toggleFlashCols()">⚙ Add / remove columns</button>
    <div class="conv-col-panel" id="flash-col-panel" style="display:none">
      <div class="ccp-hd">Add or remove Flash Report columns</div>
      <div class="ccp-grid" id="flash-cols"></div>
    </div>
  </div>
  <div class="tbl-wrap"><table id="tbl-report"><thead><tr>
    <th>Department</th><th>Doctor</th><th>OPD Billed</th><th>Adm Advised</th><th>Adm from Advised</th><th>Pipeline (as on today)</th><th>Pipeline Value ₹L (as on today)${P.reports.flashValueNote ? ' <span class="info" tabindex="0" data-tip="' + octaText(P.reports.flashValueNote) + '">i</span>' : ""}</th><th>Conv% Adv (MTD)</th><th>Conv% Adv (LMTD)</th><th>OP→IP% MTD</th><th>OP→IP% LMTD</th><th>MoM Var</th><th>Lost</th><th>Lost%</th>
  </tr></thead><tbody></tbody></table></div>

  <div class="sec-title" style="margin-top:26px"><h2>MOM Detailed Report</h2><div class="rule"></div><span class="note">month-on-month advised→admitted by doctor · selected reporting window</span></div>
  <div class="tbl-actionbar"><button class="mx-action lg" onclick="exportMomXLS()">⬇ Download Excel</button><span class="note" style="margin-left:12px">${MOM_DATA.length} rows · all columns</span></div>
  <div class="tbl-wrap" style="overflow:auto;max-height:680px;border-radius:12px;padding:0"><table id="tbl-mom" class="mom-tbl"><thead><tr>${MOM_HEADERS.map((h, i) => "<th" + (i < 2 ? ' class="mom-sticky"' : "") + ">" + h + (MOM_NOTES[i] ? ' <span class="info" tabindex="0" data-tip="' + octaText(MOM_NOTES[i]) + '">i</span>' : "") + "</th>").join("")}</tr></thead><tbody>${momRowsHTML()}</tbody></table></div>`;
  const rd = document.getElementById("rep-dept");
  [...new Set(REPORT_DATA.map((r) => r[0]))].sort().forEach((x) => {
    const o = document.createElement("option");
    o.value = o.textContent = x;
    rd.appendChild(o);
  });
  const rdoc = document.getElementById("rep-doctor");
  [...new Set(REPORT_DATA.map((r) => r[1]))].sort().forEach((x) => {
    const o = document.createElement("option");
    o.value = o.textContent = x;
    rdoc.appendChild(o);
  });
  fillReport();
}
/* The Reports page's own date boxes drive the same filter as the date picker elsewhere. */
function applyReportDates() {
  const from = document.getElementById("rep-from")?.value,
    to = document.getElementById("rep-to")?.value;
  if (!from || !to) return;
  if (from > to || to > DP_TODAY) {
    settingNote(
      "rep-date-note",
      "Choose a start on or before the end, and no future date.",
    );
    return;
  }
  const earliest = dpEarliest();
  if (earliest && from < earliest) {
    settingNote(
      "rep-date-note",
      "Data starts " + dpPretty(earliest, earliest) + ": choose a later start.",
    );
    return;
  }
  gstate.period = "";
  gstate.dateFrom = from;
  gstate.dateTo = to;
  gstate.datePreset = "Custom range";
  syncDateLabel();
  return refreshForFilters();
}
/* The list behind a flash number. LMTD columns open last month's same days. OP→IP% MTD and MoM Var
   are ratios of two sources or a difference, with no one list behind them: on a doctor row they open
   his doctor page, where OP consults and OP to IP sit side by side for the same dates. */
const FLASH_LMTD = new Set([8, 10]);
const FLASH_DOCTOR = new Set([9, 11]);
function lastMonthWindow() {
  const back = (iso) => {
    const [y, m, d] = iso.split("-").map(Number);
    const last = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
    return dpFmtISO(new Date(y, m - 2, Math.min(d, last)));
  };
  return { from: back(gstate.dateFrom), to: back(gstate.dateTo), period: "" };
}
const FLASH_LISTS = {
  8: "advised",
  10: "billedVisits",
  2: "billedVisits",
  3: "advised",
  4: "admitted",
  5: "pipeline",
  6: "pipeline",
  7: "advised",
  12: "lost",
  13: "lost",
};
function flashOpens(i, doctor) {
  return (
    !!FLASH_LISTS[i] ||
    (!!doctor &&
      FLASH_DOCTOR.has(i) &&
      window.OCTA?.permitted?.("doctor") !== false)
  );
}
function flashCell(i, dept, doctor) {
  if (FLASH_DOCTOR.has(i)) return doctor ? openDoctor(doctor) : undefined;
  const kind = FLASH_LISTS[i];
  if (!kind) return;
  return window.octaList?.(kind, {
    deptLabel: dept,
    ...(doctor ? { doctorLabel: doctor } : {}),
    ...(FLASH_LMTD.has(i) ? lastMonthWindow() : {}),
    title: [FLASH_COLS[i], dept, doctor].filter(Boolean).join(" · "),
  });
}
function reportRows() {
  const fd = (document.getElementById("rep-dept") || {}).value || "";
  const fdoc = (document.getElementById("rep-doctor") || {}).value || "";
  return REPORT_DATA.filter(
    (r) => (!fd || r[0] === fd) && (!fdoc || r[1] === fdoc),
  );
}
/* Owner request 2026-12-05: every report shows totals, departments once with their doctors beneath,
   then a grand total. The same rows as the file's (apps/api platform/report-matrix.ts): a count is a
   sum, a rate is rebuilt from its parts (denominator-weighted), and what no sum can rebuild is blank. */
const MATRIX_RATE_OVER = {
  "Conv% Adv (MTD)": "Adm Advised",
  "OP→IP% MTD": "OPD Billed",
  "Lost%": "Adm Advised",
  "Compliance %": "OPD Billed",
  "Advised %": "OPD Captured",
  "OP To IP Conv %": "OPD Billed",
  "Pipeline %": "Advised from Captured",
  "Lost %": "Advised from Captured",
};
const MATRIX_COUNTS = new Set([
  "OPD Billed",
  "Adm Advised",
  "Adm from Advised",
  "Pipeline",
  "Lost",
  "OPD Captured",
  "Advised from Captured",
  "Admitted from Advised",
  "Admitted (HIS)",
  "Lost Leads",
]);
const MATRIX_PRICED = new Set([
  "Pipeline Value ₹L",
  "Pipeline Value (Lacs)",
  "Revenue",
]);
function matrixTotal(header, i, rows, at) {
  const values = rows.map((r) => r[i] ?? null);
  if (MATRIX_COUNTS.has(header))
    return values.every((v) => typeof v === "number")
      ? values.reduce((a, b) => a + b, 0)
      : null;
  if (MATRIX_PRICED.has(header)) {
    const known = values.filter((v) => typeof v === "number");
    return known.length
      ? Math.round(known.reduce((a, b) => a + b, 0) * 100) / 100
      : null;
  }
  if (/Adv-Adm/.test(header)) {
    let adv = 0,
      adm = 0;
    for (const v of values) {
      const m = typeof v === "string" ? /^(\d+)-(\d+)$/.exec(v) : null;
      if (!m) return null;
      adv += Number(m[1]);
      adm += Number(m[2]);
    }
    return adv + "-" + adm;
  }
  const d =
    MATRIX_RATE_OVER[header] === undefined ? -1 : at(MATRIX_RATE_OVER[header]);
  if (d < 0) return null;
  let weighted = 0,
    weight = 0;
  for (const r of rows) {
    const w = r[d];
    if (typeof w !== "number") return null;
    if (w === 0) continue;
    if (typeof r[i] !== "number") return null;
    weighted += r[i] * w;
    weight += w;
  }
  return weight ? weighted / weight : null;
}
function reportMatrix(headers, rows) {
  if (headers[0] !== "Department" || headers[1] !== "Doctor" || !rows.length)
    return rows;
  const at = (name) => headers.indexOf(name);
  const totalRow = (group, first, second) =>
    headers.map((h, i) =>
      i === 0 ? first : i === 1 ? second : matrixTotal(h, i, group, at),
    );
  const byDept = new Map();
  rows.forEach((r) => {
    const dept = String(r[0] ?? "");
    byDept.set(dept, [...(byDept.get(dept) || []), r]);
  });
  const out = [];
  for (const [dept, doctors] of byDept) {
    out.push(totalRow(doctors, dept, "Total"));
    doctors.forEach((r) => out.push(["", ...r.slice(1)]));
  }
  if (byDept.size > 1) out.push(totalRow(rows, "Total", ""));
  return out;
}
const FLASH_KEYS = [
  "Department",
  "Doctor",
  "OPD Billed",
  "Adm Advised",
  "Adm from Advised",
  "Pipeline",
  "Pipeline Value ₹L",
  "Conv% Adv (MTD)",
  "Conv% Adv (LMTD)",
  "OP→IP% MTD",
  "OP→IP% LMTD",
  "MoM Var",
  "Lost",
  "Lost%",
];
/* The MOM grid and the custom report follow the page's Department and Doctor, as the file does. */
function momRows() {
  const fd = (document.getElementById("rep-dept") || {}).value || "";
  const fdoc = (document.getElementById("rep-doctor") || {}).value || "";
  return reportMatrix(
    MOM_HEADERS,
    MOM_DATA.filter((r) => (!fd || r[0] === fd) && (!fdoc || r[1] === fdoc)),
  );
}
function fillReport() {
  const rows = reportMatrix(FLASH_KEYS, reportRows());
  const mom = (v) =>
    v == null || !Number.isFinite(Number(v))
      ? "Not available"
      : v > 0
        ? `<span style="color:var(--green)">▲ ${octaFixed(v, 2)}%</span>`
        : v < 0
          ? `<span style="color:var(--red)">▼ ${octaFixed(Math.abs(v), 2)}%</span>`
          : `<span style="color:var(--slate2)">— 0.00%</span>`;
  const tb = document.querySelector("#tbl-report tbody");
  let html = "";
  let dept = "";
  rows.forEach((r) => {
    const grand = r[0] === "Total" && r[1] === "";
    const total = grand || r[1] === "Total";
    if (total && !grand) dept = r[0];
    const doctor = total ? "" : r[1];
    // A department's total opens its lists for that department; the grand total is figures only.
    const cell = (i, text) =>
      !grand && flashOpens(i, doctor)
        ? `<td style="cursor:pointer" onclick="flashCell(${i},'${octaText(octaArg(dept))}'${doctor ? `,'${octaText(octaArg(doctor))}'` : ""})">${text}</td>`
        : `<td>${text}</td>`;
    const pv = r[6] == null && r[5] > 0 ? "No ARPD" : octaFixed(r[6] ?? 0, 2);
    html +=
      `<tr${total ? ` class="total-row${grand ? " grand-total" : ""}"` : ""}>` +
      `<td>${total ? octaText(grand ? "Grand total" : dept) : ""}</td>` +
      `<td>${total ? "TOTAL" : octaDoctorLink(r[1])}</td>` +
      cell(2, fmtIN(r[2])) +
      cell(3, fmtIN(r[3])) +
      cell(4, fmtIN(r[4])) +
      cell(5, fmtIN(r[5])) +
      cell(6, pv) +
      cell(7, octaPercent(r[7], 1)) +
      (total
        ? "<td>—</td>" + cell(9, octaPercent(r[9], 1)) + "<td>—</td><td>—</td>"
        : cell(8, octaPercent(r[8], 1)) +
          cell(9, octaPercent(r[9], 1)) +
          cell(10, octaPercent(r[10], 1)) +
          cell(11, mom(r[11]))) +
      cell(12, fmtIN(r[12])) +
      cell(13, octaPercent(r[13], 1)) +
      "</tr>";
  });
  // One missing-value mark in this table: a muted dash, the words in its tooltip.
  tb.innerHTML = html.replace(
    />Not available<\/td>/g,
    ' title="Not available">—</td>',
  );
  applyFlashColClasses();
  applyFlashColVisibility();
  const mb = document.querySelector("#tbl-mom tbody");
  if (mb) mb.innerHTML = momRowsHTML();
}
/* ---- Flash Report: add / remove columns ---- */
const FLASH_COLS = [
  "Department",
  "Doctor",
  "OPD Billed",
  "Adm Advised",
  "Adm from Advised",
  "Pipeline (as on today)",
  "Pipeline Value ₹L (as on today)",
  "Conv% Adv (MTD)",
  "Conv% Adv (LMTD)",
  "OP→IP% MTD",
  "OP→IP% LMTD",
  "MoM Var",
  "Lost",
  "Lost%",
];
let FLASH_HIDDEN = new Set();

function applyFlashColClasses() {
  document.querySelectorAll("#tbl-report thead th").forEach((th, i) => {
    Array.prototype.slice.call(th.classList).forEach((c) => {
      if (/^flash-c\d+$/.test(c)) th.classList.remove(c);
    });
    th.classList.add("flash-c" + i);
  });
  document.querySelectorAll("#tbl-report tbody tr").forEach((tr) => {
    Array.prototype.forEach.call(tr.children, (td, i) =>
      td.classList.add("flash-c" + i),
    );
  });
}
function applyFlashColVisibility() {
  let st = document.getElementById("flash-col-style");
  if (!st) {
    st = document.createElement("style");
    st.id = "flash-col-style";
    (document.head || document.documentElement).appendChild(st);
  }
  st.textContent = [...FLASH_HIDDEN]
    .map((i) => "#tbl-report .flash-c" + i + "{display:none}")
    .join("");
}
function toggleFlashCols() {
  const p = document.getElementById("flash-col-panel");
  if (!p) return;
  const show = p.style.display === "none";
  p.style.display = show ? "block" : "none";
  if (show) buildFlashColPanel();
}
function buildFlashColPanel() {
  const g = document.getElementById("flash-cols");
  if (!g) return;
  g.innerHTML = FLASH_COLS.map((c, i) => {
    if (i < 2)
      return (
        '<label class="ccp-item ccp-fixed"><input type="checkbox" checked disabled> ' +
        c +
        "</label>"
      );
    const on = !FLASH_HIDDEN.has(i);
    return (
      '<label class="ccp-item"><input type="checkbox" ' +
      (on ? "checked" : "") +
      ' onchange="toggleFlashCol(' +
      i +
      ',this.checked)"> ' +
      c +
      "</label>"
    );
  }).join("");
}
function toggleFlashCol(i, on) {
  if (on) FLASH_HIDDEN.delete(i);
  else FLASH_HIDDEN.add(i);
  applyFlashColVisibility();
}

/* ---- Custom Report builder (matrix from MOM data + optional chart + Excel) ---- */
let CUSTOM_COLS = new Set([12, 14, 16, 19, 20, 23]); // OPD Billed, Compliance %, Advised %, OP To IP %, Pipeline, Lost Leads
function toggleCustomReport() {
  const p = document.getElementById("custom-builder");
  if (!p) return;
  const show = p.style.display === "none";
  p.style.display = show ? "block" : "none";
  if (show) {
    buildCustomColPanel();
    populateCustomMetric();
  }
}
function buildCustomColPanel() {
  const g = document.getElementById("cb-cols");
  if (!g) return;
  g.innerHTML = MOM_HEADERS.map((c, i) => {
    if (i < 2)
      return (
        '<label class="ccp-item ccp-fixed"><input type="checkbox" checked disabled> ' +
        c +
        "</label>"
      );
    if (i === 27) return "";
    const on = CUSTOM_COLS.has(i);
    return (
      '<label class="ccp-item"><input type="checkbox" ' +
      (on ? "checked" : "") +
      ' onchange="toggleCustomCol(' +
      i +
      ',this.checked)"> ' +
      octaText(c) +
      "</label>"
    );
  }).join("");
}
function toggleCustomCol(i, on) {
  if (on) CUSTOM_COLS.add(i);
  else CUSTOM_COLS.delete(i);
  populateCustomMetric();
}
function customNumericCols() {
  // Chartable columns hold numbers; the month "Adv-Adm" cells are text ("27-17").
  return [...CUSTOM_COLS]
    .filter(
      (i) =>
        i >= 2 &&
        i <= 26 &&
        MOM_DATA.some((r) => typeof r[i] === "number" && Number.isFinite(r[i])),
    )
    .sort((a, b) => a - b);
}
function customVisibleIdx() {
  return [0, 1].concat(
    [...CUSTOM_COLS].filter((i) => i > 1 && i !== 27).sort((a, b) => a - b),
  );
}
function populateCustomMetric() {
  const sel = document.getElementById("cb-chart-metric");
  if (!sel) return;
  const cur = sel.value;
  const cols = customNumericCols();
  sel.innerHTML = cols.length
    ? cols
        .map(
          (i) =>
            '<option value="' +
            i +
            '">' +
            octaText(MOM_HEADERS[i]) +
            "</option>",
        )
        .join("")
    : '<option value="">— add a numeric column —</option>';
  if (cols.map(String).includes(cur)) sel.value = cur;
}
function pctScaleForChart(v, col) {
  const pctCols = new Set([14, 16, 19, 21, 24]);
  return pctCols.has(col) ? +octaFixed(v * 100, 2) : v;
}
function generateCustomReport() {
  const idx = customVisibleIdx();
  const head = document.getElementById("custom-head"),
    body = document.getElementById("custom-body");
  head.innerHTML = idx
    .map(
      (i, k) =>
        "<th" +
        (k < 2 ? ' class="mom-sticky"' : "") +
        ">" +
        octaText(MOM_HEADERS[i]) +
        "</th>",
    )
    .join("");
  const rows = momRows();
  body.innerHTML = rows
    .map((r) => {
      const isTotal = r[1] === "" || r[1] === "Total";
      const cls =
        r[0] === "Total" && r[1] === ""
          ? "mom-grand total-row grand-total"
          : isTotal
            ? "mom-dept total-row"
            : "";
      return (
        '<tr class="' +
        cls +
        '">' +
        idx
          .map(
            (i, k) =>
              "<td" +
              (k < 2 ? ' class="mom-sticky"' : "") +
              ">" +
              momFmt(r[i], i) +
              "</td>",
          )
          .join("") +
        "</tr>"
      );
    })
    .join("");
  document.getElementById("custom-report").style.display = "";
  const type = (document.getElementById("cb-chart-type") || {}).value || "";
  const wrap = document.getElementById("custom-chart-wrap");
  if (type) {
    wrap.style.display = "";
    const metric = parseInt(
      (document.getElementById("cb-chart-metric") || {}).value,
      10,
    );
    // By department, from the table's own department totals; one department shows its doctors.
    const depts = rows.filter((r) => r[1] === "Total");
    let labels = [],
      data = [];
    if (!isNaN(metric)) {
      if (depts.length > 1) {
        depts.forEach((r) => {
          if (typeof r[metric] === "number") {
            labels.push(r[0]);
            data.push(pctScaleForChart(r[metric], metric));
          }
        });
      } else {
        const docs = rows
          .filter(
            (r) =>
              r[1] &&
              r[1] !== "Total" &&
              r[0] !== "Total" &&
              typeof r[metric] === "number",
          )
          .map((r) => [r[1], pctScaleForChart(r[metric], metric)])
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12);
        labels = docs.map((d) => d[0]);
        data = docs.map((d) => d[1]);
      }
      drawCustomChart(type, labels, data, MOM_HEADERS[metric]);
    }
  } else {
    wrap.style.display = "none";
    if (typeof charts !== "undefined" && charts["custom-chart"])
      charts["custom-chart"].destroy();
  }
  const cr = document.getElementById("custom-report");
  if (cr && cr.scrollIntoView)
    cr.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function drawCustomChart(type, labels, data, label) {
  const palette = [
    "#080f1a",
    "#0566ff",
    "#9a6b00",
    "#0566ff",
    "#7C3AED",
    "#DB6BA2",
    "#4d8dff",
    "#647491",
    "#0566ff",
    "#d92d20",
    "#0EA5A5",
    "#EAB308",
  ];
  const isPie = type === "pie" || type === "doughnut";
  makeChart("custom-chart", {
    type: type,
    data: {
      labels: labels,
      datasets: [
        {
          label: label,
          data: data,
          backgroundColor: isPie
            ? labels.map((_, i) => palette[i % palette.length])
            : "#0566ff",
          borderColor: isPie ? "#fff" : "#080f1a",
          borderWidth: isPie ? 2 : 0,
          fill: type === "line" ? false : undefined,
          tension: 0.3,
          pointRadius: type === "line" ? 3 : 0,
        },
      ],
    },
    options: {
      plugins: {
        legend: {
          display: isPie,
          position: "right",
          labels: { boxWidth: 10, font: { size: 10 } },
        },
      },
      scales: isPie
        ? {}
        : {
            y: { ticks: { font: { size: 10 } } },
            x: {
              grid: { display: false },
              ticks: { font: { size: 9 }, maxRotation: 60, minRotation: 0 },
            },
          },
      maintainAspectRatio: false,
    },
  });
}
function downloadCustomReport() {
  return window.OCTA.exportView("csv");
}
function closeCustomReport() {
  const cr = document.getElementById("custom-report");
  if (cr) cr.style.display = "none";
}
function downloadCustomPDF() {
  return window.OCTA.exportView("pdf");
}
function exportReportXLS() {
  return window.OCTA.exportView("csv");
}

/* ---------------- MOM Detailed Report (from uploaded Wayforward tracker) ---------------- */
function momFmt(v, col) {
  // A matrix row leaves Department (a doctor beneath it) or Doctor (the grand total) empty, not missing.
  if (v === "" && col < 2) return "";
  if (v === "" || v == null) return '<span class="mom-empty">—</span>';
  // percentage columns (stored as fractions in source)
  const pctCols = new Set([14, 16, 19, 21, 24]); // Compliance%, Advised%, OP To IP%, Pipeline%, Lost%
  if (pctCols.has(col) && typeof v === "number")
    return octaFixed(v * 100, 2) + "%";
  if (col === 26 && typeof v === "number")
    return "₹" + v.toLocaleString("en-IN"); // Revenue
  if (col === 22 && typeof v === "number") return "₹" + pct2(v) + " L"; // Pipeline Value (Lacs)
  if (typeof v === "number" && !Number.isInteger(v))
    return v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  if (typeof v === "number") return v.toLocaleString("en-IN");
  return octaText(v);
}
function momRowsHTML() {
  return momRows()
    .map((r) => {
      const row = r.slice(0, MOM_HEADERS.length); // drop trailing Lost remarks
      const isTotal = row[1] === "" || row[1] === "Total";
      const cls =
        row[0] === "Total" && row[1] === ""
          ? "mom-grand total-row grand-total"
          : isTotal
            ? "mom-dept total-row"
            : "";
      return (
        '<tr class="' +
        cls +
        '">' +
        row
          .map(
            (v, i) =>
              "<td" +
              (i < 2 ? ' class="mom-sticky"' : "") +
              (i >= 27 ? ' class="mom-remark"' : "") +
              ">" +
              (i === 22 && v == null && row[20] > 0
                ? "No ARPD"
                : momFmt(v, i)) +
              "</td>",
          )
          .join("") +
        "</tr>"
      );
    })
    .join("");
}
function exportMomXLS() {
  return window.OCTA.exportView("csv");
}

/* ---------------- SETTINGS (access control + configurable rules & formulas) ---------------- */
let SETTINGS_STATE = P.settings;
const SERVICE_WINDOW_KEYS = [
  "ct",
  "mri",
  "pet",
  "linac",
  "pharmacy",
  "lab",
  "usg",
  "opp",
  "procedure",
];
let serviceWindowScope = "group";
let serviceWindowValue;
async function loadServiceWindows() {
  const status = document.getElementById("service-window-status");
  if (!status || !window.OCTA?.canAccessSettings?.()) return;
  status.textContent = "Loading service windows…";
  try {
    serviceWindowValue = structuredClone(
      (await window.OCTA.store.getItem("serviceWindows")) || {},
    );
    if (!status.isConnected) return;
    renderServiceWindows();
    document.getElementById("service-window-save").disabled = false;
  } catch (e) {
    if (status.isConnected) status.textContent = e.message;
  }
}
function renderServiceWindows() {
  const scope = document.getElementById("service-window-scope");
  if (!scope || !window.OCTA?.canAccessSettings?.()) return;
  serviceWindowScope = scope.value;
  const unit =
    serviceWindowScope === "group"
      ? P.scope.units.find((u) => u.name === P.scope.homeUnit)
      : P.scope.units.find((u) => u.unitId === serviceWindowScope);
  const effective = P.config.effective?.[unit?.unitId]?.settings;
  const raw = serviceWindowValue?.[serviceWindowScope] || {};
  document.getElementById("service-window-body").innerHTML =
    SERVICE_WINDOW_KEYS.map(
      (key) =>
        '<tr><th scope="row">' +
        octaText(key) +
        "</th><td><label>" +
        octaText(key) +
        ' days (blank = unset/inherit) <input type="number" min="1" max="365" step="1" id="sw-' +
        key +
        '" value="' +
        octaText(raw[key] ?? "") +
        '"></label></td><td>' +
        octaText(
          effective?.serviceWindows?.[key]?.value == null
            ? "Unset"
            : effective.serviceWindows[key].value + " days",
        ) +
        " · " +
        octaText(effective?.serviceWindows?.[key]?.scope || "no scope") +
        "</td></tr>",
    ).join("");
  document.getElementById("service-window-status").textContent =
    "Effective at " +
    (unit?.name || "no unit") +
    " · version " +
    (effective?.versions?.serviceWindows ?? 0) +
    ". Sets how many days after the advice a billed service counts as converted.";
}
async function saveServiceWindows() {
  const status = document.getElementById("service-window-status");
  const button = document.getElementById("service-window-save");
  if (!status || !window.OCTA?.canAccessSettings?.()) return;
  button.disabled = true;
  try {
    const scope = document.getElementById("service-window-scope").value;
    if (scope !== "group" && !P.scope.units.some((u) => u.unitId === scope))
      throw new Error("Unit is not authorized");
    const value = structuredClone(serviceWindowValue);
    const fields = { ...(value[scope] || {}) };
    for (const key of SERVICE_WINDOW_KEYS) {
      const input = document.getElementById("sw-" + key);
      if (!input.value.trim()) delete fields[key];
      else if (
        !/^\d+$/.test(input.value.trim()) ||
        Number(input.value) < 1 ||
        Number(input.value) > 365
      )
        throw new Error("Service window must be an integer from 1 to 365 days");
      else fields[key] = Number(input.value);
    }
    if (Object.keys(fields).length) value[scope] = fields;
    else delete value[scope];
    const unit = P.scope.units.find((u) => u.name === P.scope.homeUnit);
    const expectedVersion =
      P.config.effective?.[unit?.unitId]?.settings?.versions?.serviceWindows ??
      0;
    await window.OCTA.store.setItem("serviceWindows", value, expectedVersion);
    serviceWindowValue = value;
    serviceWindowScope = scope;
    await OCTA_RENDER.refetch();
  } catch (e) {
    status.textContent =
      e.message +
      (e.status === 409 ? " Reload page for current settings." : "");
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

/* ---- Exception management: each rule alerts.ts runs, its owner and the movement settings ---- */
const EXC_KPIS = [
  {
    key: "compliance",
    label: "Compliance %",
    dir: "below",
    unit: "%",
    thr: null,
  },
  {
    key: "ipadvised",
    label: "IP Advised %",
    dir: "below",
    unit: "%",
    thr: null,
  },
  { key: "opip", label: "OP → IP %", dir: "below", unit: "%", thr: null },
  {
    key: "advip",
    label: "Advised → IP Conversion %",
    dir: "below",
    unit: "%",
    thr: null,
  },
  {
    key: "oppharm",
    label: "OP → Pharmacy %",
    dir: "below",
    unit: "%",
    thr: null,
  },
  {
    key: "stale",
    label: "Stale Lead Share %",
    dir: "above",
    unit: "%",
    thr: null,
  },
  {
    key: "estimate",
    label: "Estimate Coverage %",
    dir: "below",
    unit: "%",
    thr: null,
  },
  { key: "lost", label: "Lost %", dir: "above", unit: "%", thr: null },
];
let EXC_STATE = P.settings.exceptions;
function excState() {
  if (!EXC_STATE) {
    EXC_STATE = {};
    EXC_KPIS.forEach((k) => {
      EXC_STATE[k.key] = { dir: k.dir, thr: k.thr, user: "", on: false };
    });
  }
  EXC_KPIS.forEach((k) => {
    if (!EXC_STATE[k.key])
      EXC_STATE[k.key] = { dir: k.dir, thr: k.thr, user: "", on: false };
  });
  return EXC_STATE;
}
function renderExceptionRows() {
  const tb = document.getElementById("exc-body");
  if (!tb) return;
  const st = excState();
  // Alert recipients are staff IDs from the admin user list; other roles see no options.
  if (!SETTINGS_STATE.usersRequested) {
    SETTINGS_STATE.usersRequested = true;
    window.OCTA?.request?.("/api/octa/users")
      .then((body) => {
        SETTINGS_STATE.users = (body.users || []).filter(
          (u) => !u.disabled && u.role !== "doctor",
        );
        renderExceptionRows();
      })
      .catch(() => {});
  }
  const users = SETTINGS_STATE.users;
  tb.innerHTML = EXC_KPIS.filter((k) => MOVEMENT_RULES.includes(k.key))
    .map((k) => {
      const s = st[k.key];
      const usrSel =
        '<select id="exc-usr-' +
        k.key +
        '" class="exc-sel"><option value="">— select user —</option>' +
        users
          .map(
            (u) =>
              '<option value="' +
              octaText(u.userId) +
              '"' +
              (s.userId === u.userId ? " selected" : "") +
              ">" +
              octaText(u.displayName) +
              "</option>",
          )
          .join("") +
        "</select>";
      const onChk =
        '<label class="exc-toggle"><input type="checkbox" id="exc-on-' +
        k.key +
        '" ' +
        (s.on ? "checked" : "") +
        "> on</label>";
      const test =
        '<button class="mx-action" type="button" onclick="octaTestAlert(\'' +
        k.key +
        "')\">Test</button>";
      return (
        "<tr><td><b>" +
        k.label +
        "</b></td><td>" +
        usrSel +
        "</td><td>" +
        onChk +
        '</td><td style="text-align:right">' +
        test +
        '</td></tr><tr><td colspan="4" style="padding:0"><div id="exc-test-' +
        k.key +
        '" role="status"></div></td></tr>'
      );
    })
    .join("");
  renderMovementRows();
}
/* The rules alerts.ts runs: metrics with an Admin-approved target at launch. */
const MOVEMENT_RULES = ["compliance", "ipadvised", "advip"];
const MOVEMENT_FIELDS = [
  [
    "lookbackWeeks",
    "Earlier complete weeks that make up the usual range",
    12,
    12,
    26,
    "weeks",
    true,
  ],
  [
    "minUsableWeeks",
    "Fewest of those weeks that must be usable; with fewer it says insufficient history and sends nothing",
    10,
    8,
    26,
    "weeks",
    true,
  ],
  [
    "sensitivity",
    "How far outside the week-to-week spread counts as unusual (higher means fewer alerts)",
    3,
    1,
    10,
    "times the spread",
    false,
  ],
  [
    "minMovePoints",
    "A smaller move is never unusual",
    3,
    0,
    50,
    "points",
    false,
  ],
  [
    "minBase",
    "A week with fewer patients is not compared",
    30,
    1,
    10000,
    "patients",
    true,
  ],
  [
    "minBaseShare",
    "A week under this share of the usual patient count looks part loaded, so is not compared",
    0.5,
    0,
    1,
    "share",
    false,
  ],
  [
    "settlingWeeks",
    "Weeks after a unit's lead feed starts that stay out of its usual range",
    4,
    0,
    26,
    "weeks",
    true,
  ],
  [
    "admissionMaturityWeeks",
    "How long Advised to IP waits before a week is judged, while its patients finish admitting",
    4,
    0,
    13,
    "weeks",
    true,
  ],
];
function renderMovementRows() {
  const tb = document.getElementById("exc-movement");
  if (!tb) return;
  const saved = excState().movement || {};
  tb.innerHTML = MOVEMENT_FIELDS.map(
    ([key, label, def, min, max, unit]) =>
      "<tr><td>" +
      octaText(label) +
      '</td><td><input id="mv-' +
      key +
      '" class="exc-inp" value="' +
      octaText(saved[key] ?? def) +
      '"> <span class="exc-u">' +
      octaText(unit) +
      '</span></td><td class="note">Default ' +
      def +
      " · from " +
      min +
      " to " +
      max +
      "</td></tr>",
  ).join("");
}
/* A saved value outside its range would be ignored by the server, so it is refused here, in words. */
function readMovementRows() {
  const movement = {};
  for (const [key, label, , min, max, , whole] of MOVEMENT_FIELDS) {
    const input = document.getElementById("mv-" + key);
    if (!input) continue;
    const value = Number(input.value);
    if (
      input.value.trim() === "" ||
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      (whole && !Number.isInteger(value))
    )
      throw new Error(
        label +
          ": enter " +
          (whole ? "a whole number " : "a number ") +
          "from " +
          min +
          " to " +
          max +
          ".",
      );
    movement[key] = value;
  }
  if (movement.minUsableWeeks > movement.lookbackWeeks)
    throw new Error(
      "Usable weeks cannot be more than the weeks that make up the usual range.",
    );
  return movement;
}
async function saveExceptions() {
  const st = excState();
  const status = document.getElementById("exc-error");
  if (status) status.textContent = "";
  try {
    st.movement = readMovementRows();
  } catch (e) {
    if (status) status.textContent = e.message;
    return;
  }
  EXC_KPIS.forEach((k) => {
    const usr = document.getElementById("exc-usr-" + k.key),
      on = document.getElementById("exc-on-" + k.key);
    if (usr) st[k.key].userId = usr.value;
    if (on) st[k.key].on = on.checked;
  });
  await octaStore.setItem("octaExceptions", JSON.stringify(st));
  const note = document.getElementById("exc-applied");
  if (note) {
    note.style.display = "";
    setTimeout(() => (note.style.display = "none"), 3500);
  }
}

function testException() {
  return window.OCTA.compose("", "CarePro action", "");
}
function renderOwnerRows() {
  const tb = document.getElementById("owner-body");
  if (!tb) return;
  const esc = octaText;
  const unitId = document.getElementById("own-unit")?.value || activeUnitId();
  tb.innerHTML = OWNER_KPIS.map((k) => {
    const o = METRIC_OWNERS?.[unitId]?.[k.key] || {};
    return (
      "<tr><td><b>" +
      k.label +
      "</b></td>" +
      '<td><input class="own-inp" id="own-name-' +
      k.key +
      '" value="' +
      esc(o.name) +
      '" placeholder="Full name"></td>' +
      '<td><input class="own-inp" id="own-role-' +
      k.key +
      '" value="' +
      esc(o.role) +
      '" placeholder="Role / title"></td>' +
      '<td><input class="own-inp wide" id="own-mail-' +
      k.key +
      '" value="' +
      esc(o.email) +
      '" placeholder="name@carehospitals.com"></td></tr>'
    );
  }).join("");
}
async function saveMetricOwners() {
  const unitId = document.getElementById("own-unit")?.value || activeUnitId();
  const saved = {};
  const note = document.getElementById("owner-applied");
  const say = (text) => {
    if (note) {
      note.textContent = text;
      note.style.display = "";
    }
  };
  for (const k of OWNER_KPIS) {
    const name =
        document.getElementById("own-name-" + k.key)?.value?.trim() || "",
      role = document.getElementById("own-role-" + k.key)?.value?.trim() || "",
      email = document.getElementById("own-mail-" + k.key)?.value?.trim() || "";
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      say("Not saved: check the email for " + k.label + ".");
      return;
    }
    // A blank row is no owner, so its tag reads "not configured".
    if (name || role || email)
      saved[k.key] = { name, role, title: role, email };
  }
  const stored = JSON.parse(octaStore.getItem("octaMetricOwners") || "null");
  const all = {
    ...(stored && typeof stored === "object" ? stored : {}),
    [unitId]: saved,
  };
  await octaStore.setItem("octaMetricOwners", JSON.stringify(all));
  METRIC_OWNERS = { ...METRIC_OWNERS, [unitId]: saved };
  P.metricOwners = METRIC_OWNERS;
  if (typeof rendered !== "undefined") rendered.command = false; // force Command Center to pick up new tags
  say("✓ Saved — owner tags updated across the Command Center.");
  if (note) setTimeout(() => (note.style.display = "none"), 3500);
}
const SETTINGS_TARGET_LABELS = {
  COMPLIANCE_TARGET: "Capture compliance target",
  ADVISED_TARGET: "Advised % target",
  ADVISED_TO_IP_TARGET: "Advised to IP % target",
  OPIP_TARGET: "OP to IP % (with ER) target",
  ADMISSION_VOLUME_TARGET:
    "Admission volume target (admissions per unit, per month)",
  ADVISED_NORM_LOW: "IP advised norm — lower bound",
  ADVISED_NORM_HIGH: "IP advised norm — upper bound",
  T_STALE: "Stale lead age",
  ESTIMATE_SLA_H: "Estimate SLA",
  TAGGING_SLA_H: "Challenge-tagging SLA",
  AVG_REALISATION_L: "Avg revenue per admission",
  WONPCT_COACH_GAP: "SLM coaching-gap trigger",
};
function settingsTargetUnit(key) {
  if (/_SLA_H$/.test(key)) return "hours";
  if (key === "T_STALE" || key === "ESCALATION_AGE") return "days";
  if (key === "AVG_REALISATION_L" || key === "LEAK_RED_L") return "₹L";
  if (key === "MISSED_RED_N" || key === "ADMISSION_VOLUME_TARGET")
    return "count";
  if (/^COACH_|^WONPCT/.test(key)) return "×";
  return "%";
}
/* A threshold box checks itself as it is typed: its own min/max (a % is 0 to 100, stored as a
   fraction; hours, days, counts, ₹L and multiples are 0 or more), blank meaning not set. */
function octaCheckThreshold(inp) {
  if (!inp) return true;
  const text = String(inp.value ?? "").trim();
  const n = Number(text);
  const bound = (attr, fallback) =>
    attr === undefined || attr === null || attr === ""
      ? fallback
      : Number(attr);
  // Every threshold is 0 or more; a % one (data-pct) is at most 100.
  const min = bound(inp.min, 0);
  const max = bound(inp.max, inp.dataset?.pct === "1" ? 100 : Infinity);
  const bad =
    (text !== "" && (!Number.isFinite(n) || n < min || n > max)) ||
    inp.validity?.badInput === true;
  const msg = bad
    ? Number.isFinite(max)
      ? "Enter a number from " + min + " to " + max + "."
      : "Enter a number of " + min + " or more."
    : "";
  inp.setCustomValidity?.(msg);
  inp.setAttribute?.("aria-invalid", bad ? "true" : "false");
  if (inp.style) inp.style.borderColor = bad ? "var(--red)" : "";
  inp.title = msg;
  const note = inp.closest?.("tr")?.querySelector(".thr-msg");
  if (note) note.textContent = msg;
  return !bad;
}
function settingsThresholdRows(cfg) {
  const engine =
    (typeof OCTARules !== "undefined" && OCTARules.APPROVED_TARGET_KEYS) || [];
  return [...new Set([...Object.keys(SETTINGS_TARGET_LABELS), ...engine])].map(
    (key) => [
      key,
      SETTINGS_TARGET_LABELS[key] || "Rule threshold",
      settingsTargetUnit(key),
      cfg[key],
    ],
  );
}
// Two clusters (owner, 2026-12-05); units.ts CLUSTERS.
const OCTA_CLUSTER_KEYS = [
  ["hyderabad", "Hyderabad"],
  ["outside-hyderabad", "Outside Hyderabad"],
];
const OCTA_ROLES = [
  "admin",
  "cxo",
  "cluster-head",
  "unit-head",
  "ops-head",
  "opd-manager",
  "slm-head",
  "finance",
  "slm",
  "coordinator",
  "unit-user",
  "doctor",
];
const OCTA_PAGE_TICKS = [
  "command-center",
  "compliance",
  "conversion",
  "advised",
  "pipeline",
  "slm",
  "reports",
  "doctor",
  "settings",
];
const EMAIL_TEMPLATE_ACTIONS = [
  ["sendLeads", "Send leads"],
  ["followup", "Ask for follow-up"],
  ["nudge", "Follow-up reminder"],
  ["workNow", "Work now"],
  ["alertDepartment", "Alert department SLM"],
  ["alertCoordinator", "Alert coordinator SLM"],
  ["rowEmail", "Email from a row"],
  ["lostList", "Lost list"],
  ["reconList", "Reconciliation list"],
  ["hco", "Email HCO"],
  ["metricOwner", "Email metric owner"],
];
function addUserForm() {
  return (
    '<div class="tbl-wrap"><table class="form-tbl"><tbody>' +
    [
      ["au-id", "User ID * (lowercase, used to sign in)", "text"],
      ["au-name", "Display name *", "text"],
      ["au-mail", "Email", "email"],
      ["au-phone", "Phone (mobile; can be used to sign in)", "tel"],
      ["au-pass", "Temporary password * (12+ characters)", "password"],
    ]
      .map(
        ([id, label, type]) =>
          "<tr><td>" +
          label +
          '</td><td><input id="' +
          id +
          '" type="' +
          type +
          '" autocomplete="' +
          (type === "password" ? "new-password" : "off") +
          '"></td></tr>',
      )
      .join("") +
    '<tr><td>Role</td><td><select id="au-role" onchange="addUserRoleChanged()">' +
    OCTA_ROLES.map((r) => '<option value="' + r + '">' + r + "</option>").join(
      "",
    ) +
    '</select></td></tr><tr id="au-row-cluster" style="display:none"><td>Cluster *</td><td><select id="au-cluster"><option value="">Choose a cluster</option>' +
    OCTA_CLUSTER_KEYS.map(
      ([key, label]) => '<option value="' + key + '">' + label + "</option>",
    ).join("") +
    '</select></td></tr><tr id="au-row-doctor" style="display:none"><td>Doctor name *</td><td><input id="au-doctor" type="text" autocomplete="off"></td></tr><tr id="au-row-slm" style="display:none"><td>SLM name, as on leads *</td><td><input id="au-slm" type="text" autocomplete="off"></td></tr><tr id="au-row-unit"' +
    // The first role is Admin, which is not tied to a unit.
    (["admin", "cxo", "cluster-head"].includes(OCTA_ROLES[0])
      ? ' style="display:none"'
      : "") +
    '><td>Unit *</td><td><select id="au-unit">' +
    P.scope.units
      .map(
        (u) =>
          '<option value="' +
          octaText(u.unitId) +
          '">' +
          octaText(u.name) +
          "</option>",
      )
      .join("") +
    '</select></td></tr><tr><td>Pages (blank = role default)</td><td id="au-pages">' +
    OCTA_PAGE_TICKS.map(
      (page) =>
        '<label style="margin-right:10px"><input type="checkbox" value="' +
        page +
        '"> ' +
        page +
        "</label>",
    ).join("") +
    '</td></tr></tbody></table></div><button class="btn" style="margin-top:10px" type="button" onclick="addUserFromForm()">Add user</button> <span id="add-user-status" role="status"></span>'
  );
}
function settingsExtraSections() {
  const unitRows = (cell) =>
    P.scope.units
      .map(
        (u) =>
          '<tr><td style="text-align:left">' +
          octaText(u.name) +
          "</td>" +
          cell(u) +
          "</tr>",
      )
      .join("");
  const clusterOptions = (u) =>
    '<td><select id="cl-' +
    octaText(u.unitId) +
    '"><option value="">Outside any cluster</option>' +
    OCTA_CLUSTER_KEYS.map(
      ([key, label]) => '<option value="' + key + '">' + label + "</option>",
    ).join("") +
    "</select></td>";
  return (
    '<div class="sec-title"><h2>Automatic emails</h2><div class="rule"></div><span class="note">scheduled reports, follow-up reminders, the SLM Head copy, alerts, target-change notices and failure notices · off until go-live · emails from a button always wait for Send</span></div>' +
    '<div class="set-row"><label class="sf-check"><input type="checkbox" id="auto-mail-on"> Send automatic emails to configured recipients</label> <button class="btn" type="button" onclick="saveAutomaticEmails()">Save</button> <span id="auto-mail-status" role="status"></span></div>' +
    '<div class="sec-title"><h2>SLM access</h2><div class="rule"></div><span class="note">off: an SLM sees only SLM Performance, Pipeline and Advised, for the leads assigned to them · on: also the unit-wide Compliance, Conversion, Reports and Doctor pages · patient lists and the SLM table always stay their own</span></div>' +
    '<div class="set-row"><label class="sf-check"><input type="checkbox" id="slm-unit-totals"> Let SLMs see unit totals</label> <button class="btn" type="button" onclick="saveSlmAccess()">Save</button> <span id="slm-access-status" role="status"></span></div>' +
    '<div class="sec-title"><h2>Typed email addresses</h2><div class="rule"></div><span class="note">approved company domains, exact match · a subdomain must be listed itself · empty means nobody can type an address · staff-list picks are not affected</span></div>' +
    '<label class="sf">Approved domains <input type="text" id="typed-domains" class="gf-sel" style="min-width:320px" placeholder="example.org, example.com" aria-label="Approved email domains"></label> <button class="btn" type="button" onclick="saveTypedDomains()">Save domains</button> <span id="typed-domains-status" role="status"></span>' +
    '<div class="sec-title"><h2>Clusters</h2><div class="rule"></div><span class="note">unit assignment · not configured means outside any cluster</span></div>' +
    '<div class="tbl-wrap"><table><thead><tr><th style="text-align:left">Unit</th><th>Cluster</th></tr></thead><tbody>' +
    unitRows(clusterOptions) +
    '</tbody></table></div><button class="btn" style="margin-top:10px" type="button" onclick="saveClusters()">Save clusters</button> <span id="clusters-status" role="status"></span>' +
    '<div class="sec-title"><h2>PET and OPP capability</h2><div class="rule"></div><span class="note">no PET hides its cards · OPP counts the unit’s own conversion mark · LINAC follows the unit’s Radiation Oncology department unless set here</span></div>' +
    '<div class="tbl-wrap"><table><thead><tr><th style="text-align:left">Unit</th><th>PET</th><th>LINAC</th><th>OPP service IDs (one per line)</th></tr></thead><tbody>' +
    unitRows(
      (u) =>
        '<td><input type="checkbox" id="cap-pet-' +
        octaText(u.unitId) +
        '"></td><td><input type="checkbox" id="cap-linac-' +
        octaText(u.unitId) +
        '"></td><td><textarea id="cap-opp-' +
        octaText(u.unitId) +
        '" rows="2" style="width:100%"></textarea></td>',
    ) +
    '</tbody></table></div><button class="btn" style="margin-top:10px" type="button" onclick="saveCapabilities()">Save capability</button> <span id="capabilities-status" role="status"></span>' +
    '<div class="sec-title"><h2>ARPD</h2><div class="rule"></div><span class="note">per department per unit · sets the pipeline value for this unit · until set, pipeline value shows Not available</span></div>' +
    '<label class="sf">Unit<select id="arpd-unit">' +
    P.scope.units
      .map(
        (u) =>
          '<option value="' +
          octaText(u.unitId) +
          '">' +
          octaText(u.name) +
          "</option>",
      )
      .join("") +
    '</select></label><textarea id="arpd-lines" rows="4" style="width:100%;margin-top:8px" placeholder="Department = amount in rupees"></textarea><button class="btn" style="margin-top:10px" type="button" onclick="saveArpdFromForm()">Save ARPD</button> <span id="arpd-status" role="status"></span>' +
    '<div class="sec-title"><h2>SLM routing</h2><div class="rule"></div><span class="note">department to SLM email, per unit · exact source department names · an unmapped department is named and nothing sends</span></div>' +
    '<label class="sf">Unit<select id="routing-unit" onchange="showSlmRouting()">' +
    P.scope.units
      .map(
        (u) =>
          '<option value="' +
          octaText(u.unitId) +
          '">' +
          octaText(u.name) +
          "</option>",
      )
      .join("") +
    '</select></label><textarea id="routing-lines" rows="5" style="width:100%;margin-top:8px" placeholder="Department = slm@example.com"></textarea><button class="btn" style="margin-top:10px" type="button" onclick="saveSlmRoutingFromForm()">Save SLM routing</button> <span id="routing-status" role="status"></span><div id="routing-unmapped" class="note"></div>' +
    '<div class="sec-title"><h2>Recipient groups</h2><div class="rule"></div><span class="note">not configured blocks the email and names who is missing</span></div>' +
    '<textarea id="recipient-lines" rows="4" style="width:100%" placeholder="Group name: a@example.com, b@example.com"></textarea><button class="btn" style="margin-top:10px" type="button" onclick="saveRecipientsFromForm()">Save recipient groups</button> <span id="recipients-status" role="status"></span>' +
    '<div class="sec-title"><h2>Email templates</h2><div class="rule"></div><span class="note">sender reads [User Name] via Command Center · not configured uses the default, which is draft wording pending owner review</span></div>' +
    '<label class="sf">Action<select id="tpl-action" onchange="showEmailTemplate()">' +
    EMAIL_TEMPLATE_ACTIONS.map(
      ([key, label]) => '<option value="' + key + '">' + label + "</option>",
    ).join("") +
    '</select></label><input id="tpl-subject" placeholder="Subject" style="width:100%;margin-top:8px"><textarea id="tpl-body" rows="4" style="width:100%;margin-top:8px" placeholder="Body"></textarea><button class="btn" style="margin-top:10px" type="button" onclick="saveTemplateFromForm()">Save template</button> <span id="templates-status" role="status"></span>' +
    '<div class="sec-title"><h2>Change log</h2><div class="rule"></div><span class="note">who changed what and when</span></div>' +
    '<button class="btn" type="button" onclick="loadChangeLog()">Load change log</button><div id="change-log" role="region" aria-label="Change log"></div>'
  );
}
const settingNote = (id, text) => {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
};
/* These Settings saves run like ARPD's: the button waits, "Saving…" shows, and the row's
   own status line says how it went (a 409 included), never a page-level notice. */
async function writeAutomaticEmails() {
  requireLoaded("automaticEmails");
  const enabled = document.getElementById("auto-mail-on")?.checked === true;
  await window.OCTA.store.setItem("automaticEmails", { enabled });
  return enabled ? "Saved: on" : "Saved: off. Nothing sends on its own.";
}
function saveAutomaticEmails() {
  return reportSettingSave("auto-mail-status", writeAutomaticEmails);
}
async function writeSlmAccess() {
  requireLoaded("slmAccess");
  const unitTotals =
    document.getElementById("slm-unit-totals")?.checked === true;
  await window.OCTA.store.setItem("slmAccess", { unitTotals });
  return unitTotals
    ? "Saved: SLMs see unit totals too. They take effect at their next page load."
    : "Saved: SLMs see their own leads only.";
}
function saveSlmAccess() {
  return reportSettingSave("slm-access-status", writeSlmAccess);
}
async function writeTypedDomains() {
  requireLoaded("typedEmailDomains");
  const domains = (document.getElementById("typed-domains")?.value || "")
    .split(/[\s,;]+/)
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  try {
    await window.OCTA.store.setItem("typedEmailDomains", { domains });
  } catch (e) {
    if (e.status === 400)
      throw new Error(
        "Not saved: enter domains like example.org, separated by commas.",
        { cause: e },
      );
    throw e;
  }
  return domains.length
    ? "Saved. Addresses on these domains can be typed."
    : "Saved: empty. Nobody can type an address.";
}
function saveTypedDomains() {
  return reportSettingSave("typed-domains-status", writeTypedDomains);
}
async function writeClusters() {
  requireLoaded("clusters");
  const value = {};
  P.scope.units.forEach((u) => {
    // Blank is the explicit "Outside any cluster", or the unit's default would come back.
    value[u.unitId] =
      document.getElementById("cl-" + u.unitId)?.value || "none";
  });
  await window.OCTA.store.setItem("clusters", value);
  // Cluster pages read the assignment from the payload, so read it again now.
  await refreshForFilters();
  return "Saved";
}
function saveClusters() {
  return reportSettingSave("clusters-status", writeClusters);
}
async function writeCapabilities() {
  requireLoaded("capabilities");
  const value = {};
  P.scope.units.forEach((u) => {
    value[u.unitId] = {
      pet: !!document.getElementById("cap-pet-" + u.unitId)?.checked,
      linac: !!document.getElementById("cap-linac-" + u.unitId)?.checked,
      oppServiceIds: (
        document.getElementById("cap-opp-" + u.unitId)?.value || ""
      )
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean),
    };
  });
  await window.OCTA.store.setItem("capabilities", value);
  return "Saved";
}
function saveCapabilities() {
  return reportSettingSave("capabilities-status", writeCapabilities);
}
async function saveArpdLines(unitId, text) {
  const rows = {};
  String(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => {
      const at = line.lastIndexOf("=");
      const amount = Number(line.slice(at + 1).trim());
      if (at < 1 || !Number.isFinite(amount) || amount < 0)
        throw new Error("ARPD line needs Department = amount: " + line);
      rows[line.slice(0, at).trim()] = amount;
    });
  const stored = (await window.OCTA.store.getItem("arpd")) || {};
  await window.OCTA.store.setItem("arpd", { ...stored, [unitId]: rows });
}
async function saveRecipientLines(text) {
  const groups = {};
  String(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => {
      const at = line.indexOf(":");
      const addresses = line
        .slice(at + 1)
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      if (
        at < 1 ||
        !addresses.every((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a))
      )
        throw new Error("Recipient group needs valid addresses: " + line);
      groups[line.slice(0, at).trim()] = addresses;
    });
  await window.OCTA.store.setItem("recipientGroups", groups);
}
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function parseSlmRouting(text) {
  const rows = {};
  String(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => {
      const at = line.lastIndexOf("=");
      const email = line.slice(at + 1).trim();
      if (at < 1 || !EMAIL_PATTERN.test(email))
        throw new Error("SLM routing line needs Department = email: " + line);
      rows[line.slice(0, at).trim()] = email;
    });
  return rows;
}
async function saveSlmRoutingLines(unitId, text) {
  const rows = parseSlmRouting(text);
  const stored = (await window.OCTA.store.getItem("slmRouting")) || {};
  await window.OCTA.store.setItem("slmRouting", { ...stored, [unitId]: rows });
}
/* Departments on the current pages with no SLM: these would block a send. */
function unmappedDepartments(rows) {
  const known = [
    ...(DB.conversion?.depts || []).map((d) => d[0]),
    ...(DB.compliance?.depts || []).map((d) => d[0]),
  ];
  return [...new Set(known)].filter((d) => d && !Object.hasOwn(rows, d));
}
async function showSlmRouting() {
  const unit = document.getElementById("routing-unit")?.value;
  const lines = document.getElementById("routing-lines");
  if (!unit || !lines) return;
  const stored = (await window.OCTA.store.getItem("slmRouting")) || {};
  const rows = stored[unit] || {};
  lines.value = Object.entries(rows)
    .map(([department, email]) => department + " = " + email)
    .join("\n");
  const missing = unmappedDepartments(rows);
  settingNote(
    "routing-unmapped",
    missing.length ? "Unmapped: " + missing.join(", ") : "",
  );
}
function saveSlmRoutingFromForm() {
  return reportSettingSave("routing-status", async () => {
    await saveSlmRoutingLines(
      document.getElementById("routing-unit").value,
      document.getElementById("routing-lines").value,
    );
    await showSlmRouting();
  });
}
async function showEmailTemplate() {
  const action = document.getElementById("tpl-action")?.value;
  if (!action) return;
  const stored = (await window.OCTA.store.getItem("emailTemplates")) || {};
  const template = stored[action];
  document.getElementById("tpl-subject").value = template?.subject ?? "";
  document.getElementById("tpl-body").value = template?.body ?? "";
  settingNote(
    "templates-status",
    template ? "Saved template" : "Using the default — draft wording",
  );
}
const SETTINGS_LOADED = new Set();
/* Editors open on stored values, so a save can never wipe what it did not show. */
async function loadSettingsEditors() {
  const load = async (key, status, fill) => {
    try {
      fill((await window.OCTA.store.getItem(key)) || {});
      SETTINGS_LOADED.add(key);
    } catch (e) {
      settingNote(status, e.message);
    }
  };
  await load("automaticEmails", "auto-mail-status", (value) => {
    const el = document.getElementById("auto-mail-on");
    if (el) el.checked = value.enabled === true;
    settingNote("auto-mail-status", value.enabled === true ? "On" : "Off");
  });
  await load("slmAccess", "slm-access-status", (value) => {
    const el = document.getElementById("slm-unit-totals");
    if (el) el.checked = value.unitTotals === true;
    settingNote(
      "slm-access-status",
      value.unitTotals === true ? "On: unit totals" : "Off: own leads only",
    );
  });
  await load("typedEmailDomains", "typed-domains-status", (value) => {
    const el = document.getElementById("typed-domains");
    if (el) el.value = (value.domains || []).join(", ");
    settingNote(
      "typed-domains-status",
      value.domains?.length ? "" : "None yet. Nobody can type an address.",
    );
  });
  await load("clusters", "clusters-status", (value) => {
    P.scope.units.forEach((u) => {
      const el = document.getElementById("cl-" + u.unitId);
      if (!el) return;
      // Unsaved units show the assignment in force, so a save cannot silently move them.
      const inForce = P.scope.clusters.find((c) =>
        c.units.includes(u.name),
      )?.name;
      const saved = value[u.unitId];
      el.value =
        saved === "none"
          ? ""
          : (saved ??
            OCTA_CLUSTER_KEYS.find(([, label]) => label === inForce)?.[0] ??
            "");
    });
  });
  await load("capabilities", "capabilities-status", (value) => {
    P.scope.units.forEach((u) => {
      const row = value[u.unitId] || {};
      const pet = document.getElementById("cap-pet-" + u.unitId);
      const linac = document.getElementById("cap-linac-" + u.unitId);
      const opp = document.getElementById("cap-opp-" + u.unitId);
      if (pet) pet.checked = row.pet === true;
      if (linac) linac.checked = row.linac === true;
      if (opp) opp.value = (row.oppServiceIds || []).join("\n");
    });
  });
  await load("recipientGroups", "recipients-status", (value) => {
    const el = document.getElementById("recipient-lines");
    if (el)
      el.value = Object.entries(value)
        .map(([name, list]) => name + ": " + list.join(", "))
        .join("\n");
  });
  await load("slmRouting", "routing-status", () => {});
  await showSlmRouting().catch(() => {});
  await showEmailTemplate().catch(() => {});
}
function requireLoaded(key) {
  if (!SETTINGS_LOADED.has(key))
    throw new Error("Current settings not loaded; reload before saving");
}
/* A Settings save: the button waits while it runs, then the note says how it went, in colour.
   The action may return its own confirmation. */
async function reportSettingSave(id, action) {
  const note = document.getElementById(id);
  const active = document.activeElement;
  const button =
    active?.tagName === "BUTTON"
      ? active
      : note?.previousElementSibling?.tagName === "BUTTON"
        ? note.previousElementSibling
        : null;
  if (button?.disabled) return;
  if (button) button.disabled = true;
  note?.classList.remove("set-ok", "set-err");
  settingNote(id, "Saving…");
  try {
    const done = await action();
    settingNote(id, typeof done === "string" ? done : "Saved ✓");
    note?.classList.add("set-ok");
  } catch (e) {
    settingNote(id, e.message);
    note?.classList.add("set-err");
  } finally {
    if (button) button.disabled = false;
  }
}
function saveArpdFromForm() {
  return reportSettingSave("arpd-status", () =>
    saveArpdLines(
      document.getElementById("arpd-unit").value,
      document.getElementById("arpd-lines").value,
    ),
  );
}
function saveRecipientsFromForm() {
  return reportSettingSave("recipients-status", () =>
    saveRecipientLines(document.getElementById("recipient-lines").value),
  );
}
function saveTemplateFromForm() {
  return reportSettingSave("templates-status", async () => {
    const stored = (await window.OCTA.store.getItem("emailTemplates")) || {};
    await window.OCTA.store.setItem("emailTemplates", {
      ...stored,
      [document.getElementById("tpl-action").value]: {
        subject: document.getElementById("tpl-subject").value,
        body: document.getElementById("tpl-body").value,
      },
    });
  });
}
/* Same rule as the API's userIdSchema; checked here so the admin gets a plain reason, not a 400. */
const USER_ID_RULE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
async function submitAddUser(input) {
  if (!USER_ID_RULE.test(input.userId || ""))
    throw new Error(
      "User ID: use lowercase letters, numbers, dots, dashes or underscores, starting with a letter or number (no spaces)",
    );
  if (!input.password || input.password.length < 12)
    throw new Error("Password needs at least 12 characters");
  if (!input.displayName) throw new Error("Display name is required");
  const phone = input.phone
    ? (window.OCTA.phoneDigits?.(input.phone) ?? input.phone)
    : "";
  if (input.phone && !phone)
    throw new Error(
      "Phone: a 10-digit mobile number (+91, spaces and dashes are fine).",
    );
  if (input.role === "cluster-head" && !input.clusterKey)
    throw new Error("A Cluster Head needs a cluster");
  if (input.role === "doctor" && !input.doctorName)
    throw new Error("A Doctor needs the doctor name");
  if (input.role === "slm" && !input.slmName)
    throw new Error("An SLM needs the SLM name their leads are assigned to");
  const scopeless = ["admin", "cxo", "cluster-head"].includes(input.role);
  await window.OCTA.request("/api/octa/users", {
    method: "POST",
    body: JSON.stringify({
      userId: input.userId,
      password: input.password,
      user: {
        role: input.role,
        displayName: input.displayName,
        ...(input.email ? { email: input.email } : {}),
        ...(phone ? { phone } : {}),
        ...(input.unitKey && !scopeless ? { unitKeys: [input.unitKey] } : {}),
        ...(input.role === "cluster-head"
          ? { clusterKey: input.clusterKey }
          : {}),
        ...(input.role === "doctor" ? { doctorName: input.doctorName } : {}),
        ...(input.role === "slm" ? { slmName: input.slmName } : {}),
        ...(input.pages?.length ? { pages: input.pages } : {}),
      },
    }),
  });
}
function addUserFromForm() {
  const value = (id) => document.getElementById(id)?.value?.trim() || "";
  return reportSettingSave("add-user-status", async () => {
    /* Capitals are folded to lowercase in the field itself, so the admin sees the ID to sign in with. */
    const idField = document.getElementById("au-id");
    if (idField) idField.value = idField.value.trim().toLowerCase();
    const added = value("au-id");
    try {
      await submitAddUser({
        userId: value("au-id"),
        password: document.getElementById("au-pass")?.value || "",
        displayName: value("au-name"),
        email: value("au-mail"),
        phone: value("au-phone"),
        role: value("au-role"),
        unitKey: value("au-unit"),
        clusterKey: value("au-cluster"),
        doctorName: value("au-doctor"),
        slmName: value("au-slm"),
        pages: [...document.querySelectorAll("#au-pages input:checked")].map(
          (el) => el.value,
        ),
      });
    } catch (e) {
      // Email and phone each belong to one account: say which one clashed.
      const clash = window.OCTA.contactClash?.(e);
      if (clash) throw new Error(clash, { cause: e });
      if (e.status === 409)
        throw new Error(
          "User ID " + added + " already exists. Choose another User ID.",
          { cause: e },
        );
      // A save can be written and still answer late (a timeout or a dropped reply). The directory
      // is the record: when the account is there, it was added, so the form moves on as usual.
      if (!e.status || [400, 401, 403].includes(e.status)) throw e;
      const users = await Promise.resolve(window.OCTA.staffDirectory?.()).catch(
        () => null,
      );
      if (!users?.some?.((u) => u.userId === added)) throw e;
    }
    resetAddUserForm();
    await window.OCTA.staffDirectory?.({ highlight: added });
    return (
      "User " + added + " added ✓ They sign in with the temporary password."
    );
  });
}
/* After a user is added the form starts empty again, ready for the next one. */
function resetAddUserForm() {
  [
    "au-id",
    "au-name",
    "au-mail",
    "au-phone",
    "au-pass",
    "au-doctor",
    "au-slm",
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  ["au-role", "au-cluster", "au-unit"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.selectedIndex = 0;
  });
  document
    .querySelectorAll("#au-pages input")
    .forEach((el) => (el.checked = false));
  addUserRoleChanged();
}
/* Only the fields the chosen role uses are shown: a cluster for a Cluster Head, the doctor's
   name for a Doctor, the SLM name for an SLM, and a unit for every role tied to one. */
function addUserRoleChanged() {
  const role = document.getElementById("au-role")?.value || "";
  const show = (id, on) => {
    const row = document.getElementById(id);
    if (row) row.style.display = on ? "" : "none";
  };
  show("au-row-cluster", role === "cluster-head");
  show("au-row-doctor", role === "doctor");
  show("au-row-slm", role === "slm");
  show("au-row-unit", !["admin", "cxo", "cluster-head"].includes(role));
}
async function loadChangeLog() {
  const host = document.getElementById("change-log");
  if (!host) return;
  try {
    const { events } = await window.OCTA.request("/api/octa/audit?limit=50");
    host.innerHTML = events.length
      ? '<div class="tbl-wrap"><table><thead><tr><th style="text-align:left">When</th><th style="text-align:left">Who</th><th style="text-align:left">What</th></tr></thead><tbody>' +
        events
          .map(
            (e) =>
              '<tr><td style="text-align:left">' +
              octaText(octaDay(e.at)) +
              '</td><td style="text-align:left">' +
              octaText(e.actor) +
              '</td><td style="text-align:left">' +
              octaText(e.action) +
              "</td></tr>",
          )
          .join("") +
        "</tbody></table></div>"
      : '<div class="note">Nothing here</div>';
  } catch (e) {
    host.textContent = e.message;
  }
}
/* A range is worked out around the usual value, so its ends can pass what a percentage can be. */
function movementLine(line) {
  return String(line || "").replace(
    /range (-?[\d.]+)% to (-?[\d.]+)%/,
    (_, low, high) =>
      "range " +
      Math.max(0, Number(low)) +
      "% to " +
      Math.min(100, Number(high)) +
      "%",
  );
}
const MOVEMENT_WORDS = {
  unusual: "Would fire",
  noise: "Would not fire",
  "not-compared": "Not compared",
};
/* Shows what the movement rule finds per unit against current data. Never sends anything. */
async function octaTestAlert(key) {
  const host = document.getElementById("exc-test-" + key);
  if (!host) return;
  host.innerHTML = '<div class="note" style="padding:8px 12px">Reading…</div>';
  try {
    const body = await window.OCTA.request(
      "/api/octa/alerts/preview?rule=" + encodeURIComponent(key),
    );
    host.innerHTML =
      '<table class="mx-unit-tbl"><thead><tr><th style="text-align:left">Unit</th><th>Finding</th><th style="text-align:left">Why</th></tr></thead><tbody>' +
      (body.units || [])
        .map(
          (u) =>
            '<tr><td style="text-align:left">' +
            octaText(u.label) +
            "</td><td>" +
            octaText(MOVEMENT_WORDS[u.outcome] || "Not available") +
            '</td><td style="text-align:left">' +
            octaText(movementLine(u.line)) +
            "</td></tr>",
        )
        .join("") +
      "</tbody></table>";
  } catch {
    host.innerHTML =
      '<div class="note" style="padding:8px 12px">Test not available yet: it needs the server to read the last 12 complete weeks, and that read is not switched on.</div>';
  }
}
// Settings layout: each section in a card, grouped, with a sticky menu that jumps to it.
// It only moves the rendered nodes, so every id, field and handler stays as rendered.
const SETTINGS_GROUPS = [
  ["People & access", ["Access control", "Add user", "Clusters"]],
  [
    "Targets & rules",
    [
      "Rule Engine",
      "Target version history",
      "Service windows",
      "KPI status bands",
      "Insight diagnostics",
    ],
  ],
  [
    "Alerts & email",
    [
      "Exception Management",
      "Automatic emails",
      "Typed email addresses",
      "SLM routing",
      "Recipient groups",
      "Email templates",
    ],
  ],
  ["WhatsApp", ["WhatsApp"]],
  ["Units & owners", ["Metric Owners", "PET and OPP capability", "ARPD"]],
  ["Reference", ["Change log", "KPI Formula Directory"]],
];
function settingsLayout(v) {
  // Cosmetic only: a page without full DOM support (the tests' stand-in) keeps the plain layout.
  if (
    !v?.children ||
    typeof v.querySelector !== "function" ||
    typeof document.createElement("div").classList?.contains !== "function"
  )
    return;
  const titles = [...v.children].filter((e) =>
    e.classList?.contains?.("sec-title"),
  );
  if (!titles.length) return;
  const slug = (s) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  const cards = titles.map((t) => {
    const name = (t.querySelector("h2")?.textContent || "").trim();
    const card = document.createElement("section");
    card.className = "set-card";
    card.id = "set-" + slug(name);
    card.setAttribute("aria-label", name);
    card.dataset.title = name;
    let n = t.nextSibling;
    t.before(card);
    card.append(t);
    while (n && !(n.nodeType === 1 && n.classList.contains("sec-title"))) {
      const next = n.nextSibling;
      card.append(n);
      n = next;
    }
    return card;
  });
  const layout = document.createElement("div");
  layout.className = "set-layout";
  const nav = document.createElement("nav");
  nav.className = "set-nav";
  nav.setAttribute("aria-label", "Settings sections");
  const main = document.createElement("div");
  main.className = "set-main";
  const used = new Set();
  const groups = SETTINGS_GROUPS.map(([label, names]) => [
    label,
    names.map((n) => cards.find((c) => c.dataset.title === n)).filter(Boolean),
  ]);
  groups.forEach(([, list]) => list.forEach((c) => used.add(c)));
  const rest = cards.filter((c) => !used.has(c));
  if (rest.length) groups.push(["More", rest]);
  for (const [label, list] of groups) {
    if (!list.length) continue;
    const g = document.createElement("div");
    g.className = "set-group";
    const h = document.createElement("h3");
    h.className = "set-group-h";
    h.textContent = label;
    g.append(h, ...list);
    main.append(g);
    const nh = document.createElement("div");
    nh.className = "set-nav-h";
    nh.textContent = label;
    nav.append(nh);
    for (const c of list) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = c.dataset.title;
      b.dataset.target = c.id;
      b.addEventListener("click", () => {
        // The tab clicked stays lit while the page scrolls: a short section near the end
        // cannot reach the top, so scroll position alone would light a neighbour.
        nav.dataset.pinned = c.id;
        clearTimeout(nav._unpin);
        nav._unpin = setTimeout(() => delete nav.dataset.pinned, 1500);
        nav
          .querySelectorAll("button")
          .forEach((x) => x.classList.toggle("on", x === b));
        c.scrollIntoView({ behavior: "smooth", block: "start" });
        c.classList.add("set-flash");
        setTimeout(() => c.classList.remove("set-flash"), 1200);
      });
      nav.append(b);
    }
  }
  layout.append(nav, main);
  const banner = v.querySelector(":scope > .dq");
  if (banner) banner.after(layout);
  else v.prepend(layout);
  if ("IntersectionObserver" in window) {
    const mark = (id) =>
      nav.querySelectorAll("button").forEach((b) => {
        const on = b.dataset.target === id;
        b.classList.toggle("on", on);
        // On a phone the menu is one scrolling row: keep the current item in view.
        if (on && nav.scrollWidth > nav.clientWidth)
          nav.scrollLeft =
            b.offsetLeft - nav.clientWidth / 2 + b.offsetWidth / 2;
      });
    const seen = new Map();
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => seen.set(e.target.id, e.isIntersecting));
        if (nav.dataset.pinned) return;
        const first = cards.find((c) => seen.get(c.id));
        if (first) mark(first.id);
      },
      { rootMargin: "-90px 0px -55% 0px" },
    );
    cards.forEach((c) => io.observe(c));
  }
}
function renderSettings() {
  clearPageFilters();
  const v = document.getElementById("view-settings");
  const unitId = P.scope.units.find((u) => u.name === ACTIVE_UNIT)?.unitId;
  const targetConfig = P.config.effective?.[unitId]?.settings?.targets || {};
  const cfg = Object.fromEntries(
    Object.entries(targetConfig).map(([key, v]) => [key, v.value]),
  );
  const thresholds = settingsThresholdRows(cfg);
  v.innerHTML = `
  <div class="dq" style="background:#ecf3ff;border-color:#dae8ff;color:#354869;margin-top:16px"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4m0-4h.01"/></svg><div><b>Admin only.</b> Changes here alter what each role sees and how the rule engine computes insights across every unit. Saving targets approves that exact version with your identity and timestamp in the version history and audit log. Missing targets remain unconfigured.</div></div>

  <div class="sec-title"><h2>Access control</h2><div class="rule"></div></div>
  <div id="staff-directory" role="region" aria-label="Staff directory"><p role="status">Loading staff directory…</p></div>
  <div class="sec-title"><h2>Add user</h2><div class="rule"></div><span class="note">role, unit and per-page ticks · every change is logged</span></div>
  <div id="add-user-host">${addUserForm()}</div>

  <div class="sec-title"><h2>Rule Engine</h2><div class="rule"></div><span class="note">thresholds that drive the CarePro insight & priority engine</span></div>
  <div class="tbl-wrap"><table class="form-tbl form-tbl-cards"><thead><tr><th>Config key</th><th>Description</th><th>Unit</th><th>Value</th><th></th></tr></thead><tbody id="thr-body"></tbody></table></div>
  <button class="btn" style="margin-top:10px" onclick="applyThresholds()">Save & approve targets</button>
  <span id="thr-applied" style="margin-left:12px;font-size:12px;color:var(--green);font-weight:600;display:none">✓ Applied — priorities recomputed across all views.</span>
  <div class="sec-title"><h2>Target version history</h2><div class="rule"></div></div>
  <div id="target-history" role="region" aria-label="Target version history"><p role="status">Loading target history…</p></div>

  <div class="sec-title"><h2>Service windows</h2><div class="rule"></div></div>
  <p class="note">How many days after the advice a billed service counts as converted, per service and unit. Default 7 days (LINAC 15 days). Blank means no override at this scope; inherited values appear separately.</p>
  <label for="service-window-scope">Edit scope</label>
  <select id="service-window-scope" onchange="renderServiceWindows()"><option value="group">Group</option>${P.scope.units.map((u) => '<option value="' + octaText(u.unitId) + '">' + octaText(u.name) + "</option>").join("")}</select>
  <div class="tbl-wrap"><table><thead><tr><th scope="col">Service</th><th scope="col">Override (days)</th><th scope="col">Effective at selected unit</th></tr></thead><tbody id="service-window-body"></tbody></table></div>
  <button id="service-window-save" class="btn" type="button" onclick="saveServiceWindows()" disabled>Save service windows</button>
  <p id="service-window-status" role="status"></p>

  <div class="sec-title"><h2>KPI status bands</h2><div class="rule"></div><span class="note">what makes a KPI card read Off track / Watch / On track · shown when you tap the status chip</span></div>
  <div class="tbl-wrap"><table><thead><tr><th style="width:46%">Rule</th><th>Threshold</th><th>Applies to</th></tr></thead><tbody>
    <tr><td><b>On track</b> when the KPI reaches at least this share of its target</td><td><input type="number" min="0" step="any" oninput="octaCheckThreshold(this)" id="sb-on" value="${octaText(STATUS_BANDS.on == null ? "" : STATUS_BANDS.on * 100)}" style="width:70px;border:1px solid var(--line2);border-radius:4px;padding:5px 7px;font-family:var(--font-m);font-size:12px"> <span style="color:var(--slate2);font-size:11px">% of target</span></td><td style="font-size:12px;color:var(--slate2)">every KPI card, all personas</td></tr>
    <tr><td><b>Watch</b> when it reaches at least this share of its target</td><td><input type="number" min="0" step="any" oninput="octaCheckThreshold(this)" id="sb-watch" value="${octaText(STATUS_BANDS.watch == null ? "" : STATUS_BANDS.watch * 100)}" style="width:70px;border:1px solid var(--line2);border-radius:4px;padding:5px 7px;font-family:var(--font-m);font-size:12px"> <span style="color:var(--slate2);font-size:11px">% of target</span></td><td style="font-size:12px;color:var(--slate2)">below this, the card reads Off track</td></tr>
  </tbody></table></div>

  <div class="sec-title"><h2>Insight diagnostics</h2><div class="rule"></div><span class="note">thresholds behind the four monitored logics that explain a KPI move on each service page</span></div>
  <div class="tbl-wrap"><table><thead><tr><th style="width:46%">Logic</th><th>Threshold</th><th>Fires when</th></tr></thead><tbody>
    <tr><td><b>1 · Specialty volume</b> — minimum share of monthly volume for a specialty to count as material</td><td><input type="number" min="0" max="100" step="any" oninput="octaCheckThreshold(this)" id="dg-share" value="${octaText(DIAG_CFG.share)}" style="width:70px;border:1px solid var(--line2);border-radius:4px;padding:5px 7px;font-family:var(--font-m);font-size:12px"> <span style="color:var(--slate2);font-size:11px">% share</span></td><td style="font-size:12px;color:var(--slate2)">specialty is above this share <i>and</i> its own volume fell more than the drop below</td></tr>
    <tr><td><b>1 · Specialty volume</b> — month-on-month drop that triggers the flag</td><td><input type="number" min="0" max="100" step="any" oninput="octaCheckThreshold(this)" id="dg-drop" value="${octaText(DIAG_CFG.drop)}" style="width:70px;border:1px solid var(--line2);border-radius:4px;padding:5px 7px;font-family:var(--font-m);font-size:12px"> <span style="color:var(--slate2);font-size:11px">% fall</span></td><td style="font-size:12px;color:var(--slate2)">applied to that specialty's own volume</td></tr>
    <tr><td><b>4 · Stale pipeline</b> — follow-up-not-attempted level that breaks the normal band</td><td><input type="number" min="0" max="100" step="any" oninput="octaCheckThreshold(this)" id="dg-fuAlert" value="${octaText(DIAG_CFG.fuAlert)}" style="width:70px;border:1px solid var(--line2);border-radius:4px;padding:5px 7px;font-family:var(--font-m);font-size:12px"> <span style="color:var(--slate2);font-size:11px">%</span></td><td style="font-size:12px;color:var(--slate2)">crossing this routes to SLM performance</td></tr>
    <tr><td><b>4 · Stale pipeline</b> — rise in stale share of open leads that counts as disproportionate</td><td><input type="number" min="0" max="100" step="any" oninput="octaCheckThreshold(this)" id="dg-staleJump" value="${octaText(DIAG_CFG.staleJump)}" style="width:70px;border:1px solid var(--line2);border-radius:4px;padding:5px 7px;font-family:var(--font-m);font-size:12px"> <span style="color:var(--slate2);font-size:11px">% change</span></td><td style="font-size:12px;color:var(--slate2)">month-on-month change in stale share</td></tr>
  </tbody></table></div>
  <button class="btn" style="margin-top:10px" onclick="saveStatusBands()">Save status bands &amp; diagnostics</button>
  <span id="sb-applied" style="margin-left:12px;font-size:12px;color:var(--green);font-weight:600;display:none">✓ Saved — status chips and service-page insights recomputed.</span>

  <div class="sec-title"><h2>Exception Management</h2><div class="rule"></div><span class="note">fires on unusual movement either way · Test shows what the rule finds now, per unit</span></div>
  <p class="note">Each Monday, the week just closed is compared with the 12 complete weeks before it, for every unit with an approved target on that KPI. An alert fires when the week moves outside its usual range, up or down. Smaller moves are noise and send nothing. With fewer than 10 of those 12 weeks usable (Admin value below) it says insufficient history for trend, and sends nothing.</p>
  <div class="tbl-wrap"><table><thead><tr><th>KPI</th><th>Notify user</th><th>Alert</th><th></th></tr></thead><tbody id="exc-body"></tbody></table></div>
  <div class="tbl-wrap" style="margin-top:12px"><table class="metric-tbl"><thead><tr><th style="text-align:left">What counts as unusual</th><th>Value</th><th></th></tr></thead><tbody id="exc-movement"></tbody></table></div>
  <button class="btn" style="margin-top:10px" onclick="saveExceptions()">Save exception configuration</button>
  <span id="exc-error" role="alert" style="margin-left:12px;font-size:12px;color:var(--red)"></span>
  <span id="exc-applied" style="margin-left:12px;font-size:12px;color:var(--green);font-weight:600;display:none">Saved.</span>

  <div class="sec-title"><h2>Metric Owners</h2><div class="rule"></div><span class="note">who owns each KPI, per unit — shown as the owner tag on the Command Center &amp; the recipient when an insight is shared</span></div>
  <label class="sf">Unit<select id="own-unit" onchange="renderOwnerRows()">${P.scope.units.map((u) => '<option value="' + octaText(u.unitId) + '">' + octaText(u.name) + "</option>").join("")}</select></label>
  <div class="tbl-wrap"><table><thead><tr><th style="width:22%">KPI</th><th>Owner name</th><th>Role / title</th><th>Email</th></tr></thead><tbody id="owner-body"></tbody></table></div>
  <button class="btn" style="margin-top:10px" onclick="saveMetricOwners()">Save owners</button>
  <span id="owner-applied" style="margin-left:12px;font-size:12px;color:var(--green);font-weight:600;display:none">✓ Saved — owner tags updated across the Command Center.</span>

  ${settingsExtraSections()}

  ${window.OCTA_WA?.settingsSection?.() ?? ""}

  <div class="sec-title"><h2>KPI Formula Directory</h2><div class="rule"></div><span class="note">reference only · how every KPI on this dashboard is computed</span></div>
  <div class="tbl-wrap"><table><thead><tr><th style="width:34%">KPI</th><th>Formula</th></tr></thead><tbody id="formula-body">
    ${[
      ["Compliance %", "|Capture ∩ OPDBill| ÷ |OPDBill|"],
      ["IP Advised %", "|Advice(IP)| ÷ |Capture|"],
      ["Adv → IP Conversion %", "|Admission via Advice| ÷ |Advice(IP)|"],
      ["OP → IP %", "|Admission| ÷ |OPDBill| (with/without ER variants)"],
      ["OP → Pharmacy %", "|Pharmacy Bill ∩ OPD| ÷ |OPDBill|"],
      ["Funnel Attribution %", "|Admission via Advice| ÷ |Admission|"],
      ["Stale Share", "|open leads, age ≥ T_STALE| ÷ |open leads|"],
      ["Estimate Coverage", "|open leads, estimate=Y| ÷ |open leads|"],
      ["Lost %", "|lost leads| ÷ |Advice(IP)|"],
    ]
      .map(
        (f) =>
          `<tr><td><b>${f[0]}</b></td><td class="mono" style="font-size:11px">${f[1]}</td></tr>`,
      )
      .join("")}
  </tbody></table></div>`;

  window.OCTA?.staffDirectory?.();
  window.OCTA?.targetHistory?.();
  if (window.OCTA?.canAccessSettings?.()) {
    document.getElementById("service-window-scope").value = serviceWindowScope;
    loadServiceWindows();
    void loadSettingsEditors();
  }
  const thr = document.getElementById("thr-body");
  thr.innerHTML = thresholds
    .map((t) => {
      const isPct = t[2] === "%";
      const shown = t[3] == null ? "" : isPct ? t[3] * 100 : t[3];
      return `<tr><td class="mono" style="font-size:11px">${t[0]}</td><td>${t[1]}</td><td>${octaText(targetConfig[t[0]]?.scope || "group")}</td><td><input type="number" min="0"${isPct ? ' max="100"' : ""} step="any" oninput="octaCheckThreshold(this)" id="thr-${t[0]}" data-scope="${octaText(targetConfig[t[0]]?.scope || "group")}" data-pct="${isPct ? 1 : 0}" value="${octaText(shown)}" style="width:80px;border:1px solid var(--line2);border-radius:4px;padding:5px 7px;font-family:var(--font-m);font-size:12px"> <span style="color:var(--slate2);font-size:11px">${t[2]}</span></td><td><span class="note thr-msg" role="status"></span></td></tr>`;
    })
    .join("");
  renderExceptionRows();
  renderOwnerRows();
  settingsLayout(v);
  window.OCTA_WA?.afterRender?.();
}
async function saveStatusBands() {
  const boxes = ["on", "watch", "share", "drop", "fuAlert", "staleJump"]
    .map((k) =>
      document.getElementById((/^(on|watch)$/.test(k) ? "sb-" : "dg-") + k),
    )
    .filter(Boolean);
  if (!boxes.map(octaCheckThreshold).every(Boolean))
    throw new Error("Invalid threshold");
  const on = parseFloat((document.getElementById("sb-on") || {}).value);
  const watch = parseFloat((document.getElementById("sb-watch") || {}).value);
  if (
    !Number.isFinite(on) ||
    !Number.isFinite(watch) ||
    on < 0 ||
    watch < 0 ||
    watch > on
  )
    throw new Error("Invalid status bands");
  ["share", "drop", "fuAlert", "staleJump"].forEach(function (k) {
    const el = document.getElementById("dg-" + k);
    if (!el) return;
    const v = parseFloat(el.value);
    if (!isNaN(v)) DIAG_CFG[k] = v;
  });
  await octaStore.setItem("octaStatusBands", JSON.stringify({ on, watch }));
  await octaStore.setItem("octaDiagCfg", JSON.stringify(DIAG_CFG));
  await OCTA_RENDER.refetch();
  [
    "command",
    "compliance",
    "conversion",
    "advised",
    "cluster",
    "group",
    "slm",
    "pipeline",
  ].forEach((v) => {
    rendered[v] = false;
  });
  const note = document.getElementById("sb-applied");
  if (note) {
    note.style.display = "";
    setTimeout(() => (note.style.display = "none"), 3500);
  }
}
async function applyThresholds() {
  const value = structuredClone(
    (await window.OCTA.store.getItem("targets")) || {},
  );
  document.querySelectorAll('[id^="thr-"]').forEach((inp) => {
    if (inp.tagName !== "INPUT") return;
    if (!octaCheckThreshold(inp)) throw new Error("Invalid threshold");
    const key = inp.id.slice(4),
      scope = inp.dataset.scope || "group";
    const scoped =
      typeof value[key] === "object" && value[key] !== null
        ? value[key]
        : { ...(value[key] === undefined ? {} : { group: value[key] }) };
    if (!inp.value.trim()) delete scoped[scope];
    else {
      const v = Number(inp.value);
      if (!Number.isFinite(v) || v < 0 || (inp.dataset.pct === "1" && v > 100))
        throw new Error("Invalid threshold");
      scoped[scope] = inp.dataset.pct === "1" ? v / 100 : v;
    }
    if (Object.keys(scoped).length) value[key] = scoped;
    else delete value[key];
  });
  const unitId = P.scope.units.find((u) => u.name === ACTIVE_UNIT)?.unitId;
  const expectedVersion =
    P.config.effective?.[unitId]?.settings?.versions.targets ??
    P.config.effective?.[unitId]?.["command-center"]?.versions.targets ??
    0;
  await window.OCTA.store.setItem("targets", value, expectedVersion);
  await OCTA_RENDER.refetch();
}

/* ================= SHARED: KPI MATRIX (per Matrix_Table.xlsx) ================= */
/* KPI rows × [Budget MTD/YTD, Actuals MTD/YTD, Landing, Shortfall]. Service-aware. */
/* Each row carries both readings. `adv` is the default; `op` is the OPD-billed view.
   Budgets come only from approved targets. */
let MATRIX_KPIS_DEF = [
  {
    key: "compliance",
    label: "Compliance",
    advLabel: "Compliance",
    goodDir: "up",
    sameBoth: true,
  },
  {
    key: "advised",
    label: "Advised %",
    advLabel: "Advised %",
    goodDir: "up",
    sameBoth: true,
  },
  { key: "opip", label: "OP To IP", advLabel: "Advised To IP", goodDir: "up" },
  {
    key: "erip",
    label: "ER To IP",
    advLabel: "ER To IP",
    goodDir: "up",
    sameBoth: true,
  },
  { key: "opct", label: "OP To CT", advLabel: "Advised To CT", goodDir: "up" },
  {
    key: "opmri",
    label: "OP To MRI",
    advLabel: "Advised To MRI",
    goodDir: "up",
  },
  {
    key: "oppet",
    label: "OP To PET-CT",
    advLabel: "Advised To PET-CT",
    goodDir: "up",
  },
  {
    key: "oplinac",
    label: "OP To LINAC",
    advLabel: "Advised To LINAC",
    goodDir: "up",
  },
  {
    key: "oppharm",
    label: "OP To Pharmacy",
    advLabel: "Advised To Pharmacy",
    goodDir: "up",
  },
  {
    key: "oplab",
    label: "OP To Lab",
    advLabel: "Advised To Lab",
    goodDir: "up",
  },
].map((k) => ({
  ...k,
  budget:
    P.config.targetApproved === true &&
    P.config.matrixBudgets[k.key]?.targetApproved === true
      ? P.config.matrixBudgets[k.key].op
      : null,
  advBudget:
    P.config.targetApproved === true &&
    P.config.matrixBudgets[k.key]?.targetApproved === true
      ? P.config.matrixBudgets[k.key].adv
      : null,
}));
/* resolved against the basis in force */
Object.defineProperty(window, "MATRIX_KPIS", {
  get: function () {
    const adv = typeof BASIS !== "undefined" && BASIS === "adv";
    return MATRIX_KPIS_DEF.map((k) => ({
      key: k.key,
      label: adv ? k.advLabel : k.label,
      goodDir: k.goodDir,
      budget: adv ? k.advBudget : k.budget,
      sameBoth: k.sameBoth,
    }));
  },
});
// derive a KPI actual for a unit's data (illustrative; wired to real fields where available)
function matrixActual(u, key) {
  return P.units[u.name]?.matrix?.[key]?.[BASIS] ?? null;
}

function pctStr(x) {
  return x == null || !Number.isFinite(x)
    ? "Not available"
    : octaFixed(x * 100, 2) + "%";
}
/* Opened rows survive a re-render with the new numbers (D-43). */
const MX_OPEN = {};
const MX_CLUSTER_OPEN = {};
function toggleMxCluster(key, name, i, ev) {
  ev?.stopPropagation();
  const id = "mxcu-" + key + "-" + i;
  const row = document.getElementById(id);
  if (!row) return;
  const open = row.style.display === "none";
  row.style.display = open ? "" : "none";
  MX_CLUSTER_OPEN[key + "|" + name] = open;
  const cx = document.getElementById(id + "-cx");
  if (cx) cx.textContent = open ? "▾" : "▸";
}
function toggleMatrixDrill(key, wanted = "units") {
  const row = document.getElementById("mrow-" + key);
  const cx = document.getElementById("cx-" + key);
  if (!row) return;
  const open = row.style.display === "none" || MX_OPEN[key] !== wanted;
  row.style.display = open ? "" : "none";
  if (cx) cx.textContent = open ? "▾" : "▸";
  MX_OPEN[key] = open ? wanted : null;
  const units = document.getElementById("mxu-" + key);
  const clusters = document.getElementById("mxc-" + key);
  if (units) units.style.display = wanted === "clusters" ? "none" : "";
  if (clusters) clusters.style.display = wanted === "clusters" ? "" : "none";
}
/* ================= SHARED: LEAGUE MATRIX with SERVICE TABS + STALE DRILL ================= */
const LEAGUE_SERVICES = [
  "Admission",
  "PET-CT",
  "CT",
  "MRI",
  "USG",
  "LAB",
  "Pharmacy",
];
MATRIX_KPIS_DEF = MATRIX_KPIS_DEF.filter((k) => serviceShown(k.key));
let ACTIVE_LEAGUE_SERVICE = "Admission";
let ACTIVE_LEAGUE_SCOPE = null; // {units, label}
// Stale lead rows are supplied by the scoped payload; age begins at advice.
function staleLeadsFor(u, service) {
  return (P.units[u.name]?.staleLeads || []).filter(
    (r) => !r.service || r.service === service,
  );
}
function setLeagueService(s) {
  ACTIVE_LEAGUE_SERVICE = s;
  document
    .querySelectorAll(".league-tabs button")
    .forEach((b) => b.classList.toggle("on", b.textContent === s));
  const body = document.getElementById("league-body");
  if (body && ACTIVE_LEAGUE_SCOPE)
    body.innerHTML = leagueBody(
      ACTIVE_LEAGUE_SCOPE.units,
      ACTIVE_LEAGUE_SCOPE.label,
    );
}
/* league column sort state (Power-BI style: click header to sort asc/desc) */
let LEAGUE_SORT = { key: "rank", dir: "desc" };
function setLeagueSort(key) {
  if (LEAGUE_SORT.key === key) {
    LEAGUE_SORT.dir = LEAGUE_SORT.dir === "desc" ? "asc" : "desc";
  } else {
    LEAGUE_SORT = { key, dir: "desc" };
  }
  const body = document.getElementById("league-body");
  if (body && ACTIVE_LEAGUE_SCOPE)
    body.innerHTML = leagueBody(
      ACTIVE_LEAGUE_SCOPE.units,
      ACTIVE_LEAGUE_SCOPE.label,
    );
}
/* Colour only against an approved target and configured bands; grey otherwise. A cell opens that unit's metric. */
function heatTd(unit, targetName, value, matrixKey) {
  const target = targetName ? approvedRuleConfig(unit)[targetName] : null;
  const bands =
    P.units[unit]?.cmdKpis?.find((c) => c.statusBands)?.statusBands ??
    P.config.statusBands;
  const band =
    Number.isFinite(target) && Number.isFinite(value)
      ? {
          on: "band-OK",
          watch: "band-WARN",
          off: "band-CRITICAL",
        }[kpiStatusOf(value * 100, target * 100, "up", bands).key] || ""
      : "";
  return (
    '<td class="' +
    band +
    '" style="cursor:pointer" onclick="drillUnitMetric(\'' +
    octaArg(unit) +
    "','" +
    matrixKey +
    "',event)\">"
  );
}
/* Each service tab reads that service's own conversion rate per unit (the Performance Matrix row). */
const LEAGUE_MATRIX = {
  Admission: "opip",
  "PET-CT": "oppet",
  CT: "opct",
  MRI: "opmri",
  USG: "opusg",
  LAB: "oplab",
  Pharmacy: "oppharm",
};
function leagueBody(unitList) {
  const svc = ACTIVE_LEAGUE_SERVICE;
  const isAdm = svc === LEAGUE_SERVICES[0];
  const adv = typeof BASIS !== "undefined" && BASIS === "adv";
  const svcKey = LEAGUE_MATRIX[svc] || "opip";
  const svcName = svc === "LAB" ? "Lab" : svc;
  const opipOf = (u) => P.units[u.name]?.matrix?.[svcKey]?.op ?? null;
  const advIpOf = (u) => P.units[u.name]?.matrix?.[svcKey]?.adv ?? null;
  const rateWord = (adv ? "Advised to " : "OP to ") + (isAdm ? "IP" : svcName);
  const bestOf = (f) => {
    const values = unitList.map(f).filter(Number.isFinite);
    return values.length ? Math.max(...values) : null;
  };
  const bestOpip = bestOf(opipOf);
  const bestAdvIp = bestOf(advIpOf);
  const bestBasis = adv ? bestAdvIp : bestOpip;
  // build sortable row objects
  const rows = unitList.map((u) => {
    const m = u.metrics,
      d = u.data;
    const admPct = advIpOf(u);
    const opip = opipOf(u);
    const stale = staleLeadsFor(u, svc);
    const staleVal = stale.length ? stale.reduce((a, x) => a + x.est, 0) : null;
    return {
      u,
      name: u.name,
      live: u.live,
      score: u.score,
      billed: d.billed,
      captured: d.captured,
      capPct: m.compliancePct,
      advisedN: d.advisedN,
      advPct: m.advisedPct,
      admitted: d.trackedAdmits,
      admPct,
      hisAdmits: d.hisAdmits,
      opip,
      basisVal: adv ? admPct : opip,
      // D-26 ranks Admission on OP to IP; a service tab ranks on that service's own rate.
      rank: isAdm ? (P.units[u.name]?.leagueOpip ?? null) : adv ? admPct : opip,
      bicGap:
        bestBasis == null || (adv ? admPct : opip) == null
          ? null
          : bestBasis - (adv ? admPct : opip),
      // The undated pipeline's stale count, read for admission leads; a list that never loaded is no count.
      staleN:
        !P.meta.unavailable?.pipelineEstimates && stale.length
          ? stale.length
          : svc === LEAGUE_SERVICES[0]
            ? (P.units[u.name]?.ruleInput?.staleN ?? null)
            : null,
      staleVal,
      // Against the approved Advised to IP target only; the server's own conversion ratio.
      admAch: (() => {
        if (!isAdm) return null;
        const target = approvedRuleConfig(u.name).ADVISED_TO_IP_TARGET;
        const conv = admPct ?? d.convPct;
        return Number.isFinite(target) && target > 0 && Number.isFinite(conv)
          ? (conv / target) * 100
          : null;
      })(),
    };
  });
  // column definitions: label + sort key + numeric extractor
  const COLS = [
    { key: "name", label: "Unit", val: (r) => r.name },
    { key: "billed", label: "OPD Billed", val: (r) => r.billed },
    { key: "capPct", label: "Captured", val: (r) => r.capPct },
    { key: "advPct", label: "Advised", val: (r) => r.advPct },
    { key: "admitted", label: "Admitted to IP", val: (r) => r.admitted },
    {
      key: "basisVal",
      label: rateWord,
      val: (r) => r.basisVal,
    },
    {
      key: "bicGap",
      label: "BIC " + rateWord,
      val: (r) => r.bicGap,
    },
    {
      key: "staleVal",
      label: "Stale Pipeline (as on today)",
      val: (r) => r.staleVal ?? r.staleN,
    },
    { key: "admAch", label: "Target", val: (r) => r.admAch },
  ].filter((c) => isAdm || !["admitted", "admAch"].includes(c.key));
  // sort: D-26 ranks on OP to IP whatever the Base; D-44 ties go to the higher admission volume.
  const RANK_COL = { key: "rank", val: (r) => r.rank };
  const sc =
    COLS.find((c) => c.key === LEAGUE_SORT.key) ||
    (LEAGUE_SORT.key === "rank" ? RANK_COL : COLS[0]);
  const admissionsOf = (r) => r.hisAdmits ?? r.admitted ?? -1;
  const dirMul = LEAGUE_SORT.dir === "asc" ? 1 : -1;
  rows.sort((a, b) => {
    const av = sc.val(a),
      bv = sc.val(b);
    if (av == null && bv == null) return admissionsOf(b) - admissionsOf(a);
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === "string") return dirMul * av.localeCompare(bv);
    return dirMul * (av - bv) || admissionsOf(b) - admissionsOf(a);
  });
  // header with sort affordance
  const arrow = (key) =>
    LEAGUE_SORT.key === key
      ? LEAGUE_SORT.dir === "asc"
        ? '<span class="sort-ar on">▲</span>'
        : '<span class="sort-ar on">▼</span>'
      : '<span class="sort-ar">⇅</span>';
  let h =
    '<div class="tbl-wrap heat"><table><thead><tr>' +
    COLS.map(
      (c) =>
        '<th class="sortable' +
        (LEAGUE_SORT.key === c.key ? " sorted" : "") +
        '" onclick="setLeagueSort(\'' +
        c.key +
        "')\">" +
        c.label +
        " " +
        arrow(c.key) +
        "</th>",
    ).join("") +
    "</tr></thead><tbody>";
  rows.forEach((r) => {
    const isBestOpip = r.bicGap != null && Math.abs(r.bicGap) < 0.0001;
    h +=
      '<tr class="' +
      (r.live ? "live-row" : "sample-row") +
      '">' +
      '<td><span class="unit-link" onclick="drillUnit(\'' +
      octaArg(r.name) +
      "')\">" +
      r.name +
      "</span></td>" +
      "<td>" +
      fmtIN(r.billed) +
      "</td>" +
      heatTd(r.name, "COMPLIANCE_TARGET", r.capPct, "compliance") +
      fmtIN(r.captured) +
      ' <span class="sub-pct">(' +
      pctStr(r.capPct) +
      ")</span></td>" +
      heatTd(r.name, "ADVISED_TARGET", r.advPct, "advised") +
      fmtIN(r.advisedN) +
      ' <span class="sub-pct">(' +
      pctStr(r.advPct) +
      ")</span></td>" +
      (isAdm ? "<td>" + fmtIN(r.admitted) + "</td>" : "") +
      heatTd(
        r.name,
        adv && isAdm ? "ADVISED_TO_IP_TARGET" : null,
        r.basisVal,
        svcKey,
      ) +
      pctStr(r.basisVal) +
      (adv || !isAdm
        ? ""
        : ' <span class="sub-pct">' +
          fmtIN(r.hisAdmits) +
          "</span>" +
          octaCaveat(opipNoteOf(r.name))) +
      "</td>" +
      "<td>" +
      (isBestOpip
        ? '<span class="pill green">▲ best ' + rateWord + "</span>"
        : r.bicGap == null
          ? '<span class="sub-pct">Not available</span>'
          : '<span class="sub-pct">' +
            octaPpText(r.bicGap * 100) +
            " behind " +
            pctStr(bestBasis) +
            "</span>") +
      "</td>" +
      '<td><span class="stale-link" onclick="openStaleDrill(\'' +
      octaArg(r.name) +
      "')\">" +
      fmtIN(r.staleN) +
      (r.staleVal == null ? "" : " · ₹" + octaFixed(r.staleVal, 1) + "L") +
      (r.staleN == null ? "" : " →") +
      "</span></td>" +
      (isAdm ? "<td>" + achBar(r.admAch) + "</td>" : "") +
      "</tr>";
  });
  h += "</tbody></table></div>";
  // action bar: email all HCOs + stale drill note
  h +=
    '<div class="league-actions">' +
    '<button class="btn-primary" onclick="octaEmailAllHcos()">✉ Email HCOs — performance gaps (' +
    svc +
    ")</button>" +
    '<span class="league-note">Service: <b>' +
    svc +
    "</b> · " +
    (isAdm
      ? "Ranked on OP to IP, ties to higher admissions"
      : "Ranked on " + rateWord + ", the unit's own " + svcName + " rate") +
    " · Stale = open leads aged 14 days or more · click a stale count to drill to UHID level</span></div>";
  return h;
}
/* stale-lead UHID drill modal with filters + select+email */
let STALE_DRILL = {
  unit: null,
  rows: [],
  filters: { dept: "", doctor: "", payor: "", challenge: "", age: "" },
};
function openStaleDrill(unit) {
  const u = (ACTIVE_LEAGUE_SCOPE.units || []).find((x) => x.name === unit);
  if (!u) return;
  STALE_DRILL = {
    unit,
    rows: staleLeadsFor(u, ACTIVE_LEAGUE_SERVICE),
    filters: { dept: "", doctor: "", payor: "", challenge: "", age: "" },
  };
  renderStaleModal();
  document.getElementById("modal-veil").classList.add("on");
}
function staleFilterOpts(rows, key) {
  return [...new Set(rows.map((r) => r[key]))].sort();
}
function renderStaleModal() {
  const d = STALE_DRILL;
  const f = d.filters;
  let rows = d.rows.filter(
    (r) =>
      (!f.dept || r.dept === f.dept) &&
      (!f.doctor || r.doctor === f.doctor) &&
      (!f.payor || r.payor === f.payor) &&
      (!f.challenge || r.challenge === f.challenge) &&
      (!f.age || ageBucketOf(r.age) === f.age),
  );
  const sel = (id, label, opts, val) =>
    '<label class="sf">' +
    label +
    "<select onchange=\"setStaleFilter('" +
    id +
    '\',this.value)"><option value="">All</option>' +
    opts
      .map(
        (o) =>
          "<option" +
          (o === val ? " selected" : "") +
          ">" +
          octaText(o) +
          "</option>",
      )
      .join("") +
    "</select></label>";
  document.getElementById("m-title").textContent =
    "Stale CTI leads — " + d.unit + " · " + ACTIVE_LEAGUE_SERVICE;
  document.getElementById("m-sub").textContent =
    "Open leads aged 14 days or more · filter, select and email to HCO";
  let h =
    '<div class="stale-filters">' +
    sel("dept", "Dept", staleFilterOpts(d.rows, "dept"), f.dept) +
    sel("doctor", "Doctor", staleFilterOpts(d.rows, "doctor"), f.doctor) +
    sel("payor", "Payor", staleFilterOpts(d.rows, "payor"), f.payor) +
    sel(
      "challenge",
      "Challenge",
      staleFilterOpts(d.rows, "challenge"),
      f.challenge,
    ) +
    '<label class="sf">Lead Age<select onchange="setStaleFilter(\'age\',this.value)"><option value="">All</option>' +
    PIPE_AGE_BUCKETS.map(
      (o) =>
        "<option" +
        (o === f.age ? " selected" : "") +
        ">" +
        octaText(o) +
        "</option>",
    ).join("") +
    "</select></label>" +
    '<button class="btn-primary" onclick="emailStaleList()">✉ Email selected list to HCO</button></div>';
  h +=
    '<div class="tbl-wrap"><table class="stale-tbl"><thead><tr>' +
    "<th>Date</th><th>Dept</th><th>Doctor</th><th>UHID</th><th>Adm Type</th><th>Estimate</th><th>Payor</th><th>Lead Age</th><th>Challenge</th><th>Last Notes</th><th>Last Activity</th></tr></thead><tbody>";
  rows.forEach((r) => {
    h +=
      "<tr><td>" +
      r.date +
      "</td><td>" +
      r.dept +
      "</td><td>" +
      r.doctor +
      "</td><td>" +
      r.uhid +
      "</td><td>" +
      r.admType +
      "</td><td>₹" +
      r.est +
      "L</td><td>" +
      r.payor +
      "</td><td>" +
      r.age +
      " d</td><td>" +
      r.challenge +
      "</td><td>" +
      r.lastNote +
      "</td><td>" +
      r.lastAct +
      "</td></tr>";
  });
  h +=
    '</tbody></table></div><div class="stale-foot">' +
    rows.length +
    " leads · ₹" +
    octaFixed(
      rows.reduce((a, r) => a + r.est, 0),
      1,
    ) +
    "L total estimate</div>";
  document.getElementById("m-body").innerHTML = h;
}
function setStaleFilter(k, v) {
  STALE_DRILL.filters[k] = v;
  renderStaleModal();
}
function emailStaleList() {
  return window.OCTA.compose("", "CarePro action", "");
}
function emailAllHco() {
  return window.OCTA.compose("", "CarePro action", "");
}
/* One personalised draft per unit in this league, each to its own HCO. */
function octaEmailAllHcos() {
  return window.emailAllHco(
    (ACTIVE_LEAGUE_SCOPE?.units || []).map((u) => u.name),
  );
}

/* ================= CLUSTER HEAD VIEW ================= */
function clusterUnits(clusterName) {
  const def = CLUSTER_DEFS.find((c) => c.name === clusterName);
  if (!def) return [];
  const G = getGroup();
  return G.units.filter((u) => def.units.includes(u.name));
}
function setActiveCluster(name) {
  ACTIVE_CLUSTER = name;
  rendered.cluster = false;
  renderCluster();
  rendered.cluster = true;
  document
    .querySelectorAll(".view")
    .forEach((s) => s.classList.toggle("on", s.id === "view-cluster"));
}
function renderCluster() {
  if (!CLUSTER_DEFS.length) {
    document.getElementById("view-cluster").textContent =
      "No cluster configured";
    return;
  }
  clearPageFilters();
  const units = clusterUnits(ACTIVE_CLUSTER);
  const picker =
    '<div class="cluster-picker">' +
    CLUSTER_DEFS.map(
      (c) =>
        '<button class="' +
        (c.name === ACTIVE_CLUSTER ? "on" : "") +
        '" onclick="setActiveCluster(\'' +
        octaArg(c.name) +
        "')\">" +
        c.name +
        "</button>",
    ).join("") +
    "</div>";

  document.getElementById("view-cluster").innerHTML =
    (CLUSTER_DEFS.length > 1 ? picker : "") +
    homeCardBar() +
    '<div class="kgrid kgrid-4">' +
    scopedKpiCards("cluster", ACTIVE_CLUSTER, units) +
    "</div>" +
    homeOverviewTables("cluster");
}
/* quick HCO flag from cluster low-unit card */
function emailHcoDirect() {
  return window.OCTA.compose("", "CarePro action", "");
}

/* ================= ADVISED PAGE ================= */
/* ================= ADVISED PAGE (service-level advisory) ================= */
const ADVISED_STATE = { service: "opip" };

/* Service-level cards — mirror the Unit-Head command-center service metrics */
let ADVISED_SERVICES = P.advised.services;

/* Per-service detail. deptDoc rows: [dept, doctor, OPD captured, advised, advised%, admitted-from-advised%,
   department BIC advised%, admitted, department BIC doctor]. BIC: 20 or more captured (sections.ts). */
let ADVISED_DETAIL = P.advised.detail;

const ADV_ACCENT = {
  opip: "var(--red)",
  opp: "var(--amber2)",
  pet: "#0566ff",
  ct: "var(--amber2)",
  mri: "var(--amber2)",
  pharm: "var(--amber2)",
  lab: "var(--red)",
  linac: "#0566ff",
};

/* Constant top-5 medical-management diagnoses (unit-wide) — independent of the
   selected service card; only the top-of-page filters change this. */
let ADVISED_DX_CONSTANT = P.advised.dxConstant;

/* BIC UNIT (by Advised %) for each department, across the CARE group */
let ADV_DEPT_BEST_UNIT = P.advised.deptBestUnit;

/* ---- Compare Doctors: directory + comparison ----
   Directory scoped by persona (unit / cluster / group).
   Each doctor: {name, dept, billed (OPD billed vol), cap (OPD captured),
   adv (IP advised count), adm (admitted-from-advised %), rx (pharmacy capture %)}.
   Advised % is computed on OPD BILLED volume: adv / billed. */

function advTopList(rows, accent, unitLbl, clickable, emptyReason) {
  if (!rows?.length)
    return (
      '<div class="note">Not available: ' +
      octaText(emptyReason || "no source rows") +
      "</div>"
    );
  return (
    '<div class="top-list">' +
    rows
      .map((r, i) => {
        const vol = r[r.length - 1];
        const name = r[0],
          sub = r.length >= 4 ? r[1] + " · " + r[2] : r[1];
        return (
          '<div class="top-row"' +
          (clickable
            ? " style=\"cursor:pointer\" onclick=\"octaList('advised',{service:'" +
              octaText(octaArg(name)) +
              "',title:'" +
              octaText(octaArg(name)) +
              "'})\""
            : "") +
          '><span class="top-rank">' +
          (i + 1) +
          "</span>" +
          '<span class="top-main"><span class="top-name">' +
          name +
          '</span><span class="top-sub">' +
          sub +
          "</span></span>" +
          '<span class="top-vol">' +
          vol +
          " <small>" +
          unitLbl +
          "</small></span></div>"
        );
      })
      .join("") +
    "</div>"
  );
}

/* ---- Department & Doctor Advices Report: matrix with drill-down ---- */
function advBicText(value, unit) {
  return value == null || unit === "—"
    ? "Not available"
    : octaPctText(value) + " · " + octaText(unit);
}
let advDeptExpanded = {};
let advDoctorExpanded = {};
function toggleAdvDoctor(key) {
  advDoctorExpanded[key] = !advDoctorExpanded[key];
  fillAdvDeptTable(ADVISED_STATE.service);
}
const ADV_FLAG = { ct: 1, mri: 1, pet: 1, pharm: 1, lab: 1 };
/* Below Doctor: Payor, then the patients advised for this service. */
function advPatients(dept, doctor, payor) {
  const service = ADVISED_STATE.service;
  return window.octaList?.("advised", {
    deptLabel: dept,
    doctorLabel: doctor,
    payor,
    ...(ADV_FLAG[service] ? { adviceFlag: service } : {}),
    title: [doctor, payor === "All" ? "" : payor].filter(Boolean).join(" · "),
  });
}
function advDeptGroups(id) {
  const g = {};
  ADVISED_DETAIL[id].deptDoc.forEach((r) => {
    (g[r[0]] = g[r[0]] || []).push(r);
  });
  return g;
}
function toggleAdvDept(dept) {
  advDeptExpanded[dept] = !advDeptExpanded[dept];
  fillAdvDeptTable(ADVISED_STATE.service);
}
function fillAdvDeptTable(id) {
  const tb = document.querySelector("#tbl-adv-dept tbody");
  if (!tb) return;
  const g = advDeptGroups(id);
  let html = "";
  Object.keys(g).forEach((dept) => {
    const docs = g[dept];
    const cap = docs.reduce((a, r) => a + r[2], 0);
    const adv = docs.reduce((a, r) => a + r[3], 0);
    const advPct = cap ? (adv / cap) * 100 : null;
    const admPct =
      adv && docs.every((r) => r[7] != null || r[3] === 0 || r[5] != null)
        ? docs.reduce(
            (a, r) => a + (r[7] != null ? r[7] * 100 : r[3] * r[5]),
            0,
          ) / adv
        : null;
    const bestValues = docs.map((r) => r[6]).filter(Number.isFinite);
    // A service's rows carry no BIC column: the best doctor is worked out by the stated rule,
    // the highest advised share of their own captured among doctors with 20 or more captured.
    const eligible = docs.filter((r) => (r[2] ?? 0) >= 20 && r[3] != null);
    const top = eligible.length
      ? eligible.reduce((a, r) => (r[3] / r[2] > a[3] / a[2] ? r : a))
      : null;
    const best = bestValues.length
      ? Math.max(...bestValues)
      : top
        ? (top[3] / top[2]) * 100
        : null;
    const showPct = (n, d = 2) =>
      n == null ? "Not available" : octaFixed(n, d) + "%";
    // Column 8: the department's best doctor, from the page read; otherwise a best unit if one is sent.
    const bestUnit =
      (bestValues.length
        ? docs.find((r) => r[6] === best && typeof r[8] === "string")?.[8]
        : top?.[1]) ||
      ADV_DEPT_BEST_UNIT[dept] ||
      "—";
    const open = !!advDeptExpanded[dept];
    const dk = octaArg(dept);
    const caret =
      '<span class="mx-caret" onclick="event.stopPropagation();toggleAdvDept(\'' +
      dk +
      "')\">" +
      (open ? "▾" : "▸") +
      "</span> ";
    html +=
      '<tr class="matrix-row" onclick="toggleAdvDept(\'' +
      dk +
      "')\">" +
      '<td style="text-align:left">' +
      caret +
      octaText(dept) +
      "</td>" +
      "<td>" +
      fmtIN(cap) +
      "</td>" +
      "<td>" +
      adv +
      "</td>" +
      "<td>" +
      showPct(advPct) +
      "</td>" +
      "<td>" +
      showPct(admPct) +
      "</td>" +
      '<td><span class="adv-bic">' +
      advBicText(best, bestUnit) +
      "</span></td>" +
      "</tr>";
    if (open) {
      html += docs
        .map(
          (r) =>
            '<tr class="matrix-drill" style="cursor:pointer" onclick="toggleAdvDoctor(\'' +
            octaText(octaArg(dept + "\u0000" + r[1])) +
            '\')"><td style="text-align:left;padding-left:38px"><span class="mx-caret">' +
            (advDoctorExpanded[dept + "\u0000" + r[1]] ? "▾" : "▸") +
            '</span> <span onclick="event.stopPropagation()">' +
            octaDoctorLink(r[1]) +
            "</span></td>" +
            "<td>" +
            fmtIN(r[2]) +
            "</td><td>" +
            r[3] +
            "</td><td>" +
            showPct(r[4]) +
            "</td><td>" +
            showPct(r[5]) +
            "</td>" +
            '<td><span class="adv-bic" style="background:#ecf3ff;color:var(--navy3)">' +
            advBicText(r[6], r[8] || bestUnit) +
            "</span></td></tr>" +
            (advDoctorExpanded[dept + "\u0000" + r[1]]
              ? '<tr class="matrix-drill"><td colspan="6" style="text-align:left;padding-left:60px">' +
                ["All", "CTI", "Non-CTI"]
                  .map(
                    (payor) =>
                      '<button class="mx-action"' +
                      payorLock(payor) +
                      " onclick=\"advPatients('" +
                      octaText(octaArg(dept)) +
                      "','" +
                      octaText(octaArg(r[1])) +
                      "','" +
                      payor +
                      "')\">" +
                      payor +
                      " patients →</button>",
                  )
                  .join(" ") +
                "</td></tr>"
              : ""),
        )
        .join("");
    }
  });
  tb.innerHTML = html;
}

/* service labels read "OP to X" or "Advised to X" depending on the basis in force */
function svcLabel(id, fallback) {
  const k = CMD_KPIS.find((x) => x.key === id);
  if (!k) return fallback;
  const lbl =
    typeof BASIS !== "undefined" && BASIS === "adv" && k.adv
      ? k.adv.label
      : k.label;
  return lbl.replace(/\s*%$/, "");
}
function renderAdvisedDetail(id) {
  if (!ADVISED_DETAIL[id]) {
    const box = document.getElementById("adv-detail");
    if (box)
      box.innerHTML =
        '<div class="note" style="margin-top:16px">Not available: this service has no advisory rows from the source.</div>';
    return;
  }
  const s = Object.assign(
    {},
    ADVISED_SERVICES.find((x) => x.id === id),
  );
  s.label = svcLabel(id, s.label);
  const d = ADVISED_DETAIL[id];
  const b = d.breakup;
  const accent = ADV_ACCENT[id];
  const shown = (v) => octaPctText(v);
  // A service's trend is its KPI series; the opip detail carries its own.
  const trendSeries = d.trend ?? s.series ?? [];
  const trendLabels = d.trendLabels ?? P.meta.monthLabels;
  const chartTitle =
    "font-size:11px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--slate2);margin-bottom:10px";

  const dg = document.getElementById("adv-diag");
  if (dg) dg.innerHTML = diagPanel(id);
  const html =
    '<div class="sec-title" style="margin-top:24px"><h2>' +
    s.label +
    ' · Advisory Overview</h2><div class="rule"></div><span class="note">Selected unit and reporting window</span></div>' +
    '<div class="adv-charts">' +
    '  <div class="card" style="padding:16px 18px"><div style="' +
    chartTitle +
    '">' +
    s.label +
    ' Advised % — Monthly Trend</div><div style="height:150px"><canvas id="adv-trend"></canvas></div></div>' +
    '  <div class="card" style="padding:16px 18px"><div style="' +
    chartTitle +
    '">' +
    b.title +
    "</div>" +
    '    <div class="adv-split-wrap">' +
    '      <div class="adv-donut"><canvas id="adv-split"></canvas><div class="adv-donut-c"><div class="adv-donut-big">' +
    shown(b.aVal) +
    '</div><div class="adv-donut-lbl">' +
    b.centerLbl +
    "</div></div></div>" +
    '      <div class="adv-legend">' +
    '        <div class="al-row"><span class="al-k"><i style="background:' +
    accent +
    '"></i>' +
    b.aLbl +
    '</span><span class="al-v">' +
    shown(b.aVal) +
    "</span></div>" +
    '        <div class="al-row"><span class="al-k"><i style="background:#C7CEDC"></i>' +
    b.bLbl +
    '</span><span class="al-v">' +
    shown(b.bVal) +
    "</span></div>" +
    '        <div class="al-row"><span class="al-k">' +
    b.bestLbl +
    '</span><span class="adv-bic">' +
    shown(b.bestVal) +
    (/not available/i.test(b.bestName || "") ? "" : " · " + b.bestName) +
    "</span></div>" +
    "      </div>" +
    "    </div>" +
    "  </div>" +
    "</div>" +
    '<div class="sec-title" style="margin-top:22px"><h2>Department &amp; Doctor Advices Report</h2><div class="rule"></div></div>' +
    '<div class="kpi-matrix-wrap"><table class="matrix-tbl" id="tbl-adv-dept"><thead><tr>' +
    '<th style="text-align:left">Department</th><th>OPD Captured</th><th>Advised from Captured</th><th>Advised %</th><th>Admitted from Advised %</th><th>BIC <span class="info" tabindex="0" data-tip="Best in class: the doctor in this department with the highest advised share of their own OPD captured, among doctors with 20 or more captured in the selected window, so a handful of captures cannot reach the top by chance.">i</span></th>' +
    "</tr></thead><tbody></tbody></table></div>";

  document.getElementById("adv-detail").innerHTML = html;
  fillAdvDeptTable(id);
  // update the side-by-side "Top 5 Procedures" column (lives in the static grid below)
  const pt = document.getElementById("adv-proc-title");
  if (pt) pt.textContent = "Top 5 Advised Procedures & Surgeries — " + s.label;
  const pl = document.getElementById("adv-proc-list");
  if (pl)
    pl.innerHTML = advTopList(
      d.topProc,
      accent,
      "adv",
      true,
      "procedures are read for admission advice only",
    );

  // charts
  makeChart("adv-trend", {
    type: "line",
    data: {
      labels: trendLabels,
      datasets: [
        {
          data: trendSeries,
          borderColor: accent,
          backgroundColor: "rgba(40,57,95,.06)",
          fill: true,
          tension: 0.35,
          pointRadius: 2,
        },
      ],
    },
    options: {
      plugins: { legend: { display: false } },
      scales: {
        y: {
          beginAtZero: true,
          ticks: { font: { size: 9 }, callback: (v) => v + "%" },
        },
        x: { grid: { display: false }, ticks: { font: { size: 10 } } },
      },
      maintainAspectRatio: false,
    },
  });
  makeChart("adv-split", {
    type: "doughnut",
    data: {
      labels: [b.aLbl, b.bLbl],
      datasets: [
        {
          data: [b.aVal, b.bVal],
          backgroundColor: [accent, "#C7CEDC"],
          borderWidth: 0,
        },
      ],
    },
    options: {
      cutout: "70%",
      plugins: { legend: { display: false }, tooltip: { enabled: true } },
      maintainAspectRatio: false,
    },
  });
}

function selectAdvisedService(id) {
  ADVISED_STATE.service = id;
  advDeptExpanded = {};
  document
    .querySelectorAll("#adv-service-cards .adv-svc")
    .forEach((el) => el.classList.toggle("on", el.dataset.svc === id));
  renderAdvisedDetail(id);
  const detail = document.getElementById("adv-detail");
  if (detail?.scrollIntoView) detail.scrollIntoView({ block: "start" });
}

/* Owner decision 2026-12-02: the Advised page is emptied until Phase 2; its nav entry stays. The
   page's earlier drawing is kept below as renderAdvisedPage, unused, with its server reads intact. */
function renderAdvised() {
  clearPageFilters();
  document.getElementById("view-advised").innerHTML =
    '<div class="phase2-card"><div class="phase2-k">Advised</div><h2>Advised — coming in Phase 2</h2><p class="note">This page is being redesigned. Advice figures stay on the Command Center and Conversion pages.</p></div>';
}
function renderAdvisedPage() {
  clearPageFilters();
  if (!ADVISED_SERVICES.length) {
    const root = document.getElementById("view-advised");
    if (ADVISED_DETAIL.opip?.status !== "available") {
      root.innerHTML =
        '<div class="note">No advised-service data available</div>';
      return;
    }
    root.innerHTML =
      '<div class="sec-title"><h2>Department &amp; Doctor Advices Report</h2></div><p class="note">Admission advice aggregates only; service/procedure summaries and approved benchmarks remain unavailable.</p><div class="kpi-matrix-wrap"><table class="matrix-tbl" id="tbl-adv-dept"><thead><tr><th>Department</th><th>OPD Captured</th><th>Advised from Captured</th><th>Advised %</th><th>Admitted from Advised %</th><th>BIC</th></tr></thead><tbody></tbody></table></div>';
    ADVISED_STATE.service = "opip";
    fillAdvDeptTable("opip");
    return;
  }
  const advTrendCards = [
    {
      id: "advrate",
      label: "Advised %",
      series: CMD_KPIS.find((k) => k.key === "advrate")?.series,
    },
    ...ADVISED_SERVICES,
  ];
  const cards = ADVISED_SERVICES.map(
    (s) =>
      '<div class="adv-svc' +
      (s.id === ADVISED_STATE.service ? " on" : "") +
      '" data-svc="' +
      octaText(s.id) +
      '" onclick="selectAdvisedService(\'' +
      octaArg(s.id) +
      "')\">" +
      (function () {
        const k = CMD_KPIS.find((x) => x.key === s.id);
        const v =
          typeof BASIS !== "undefined" && BASIS === "adv" && k && k.adv
            ? Object.assign({}, k, k.adv)
            : k || s;
        // The resolved card carries the approved target and bands, so colour matches Command.
        const live = activeKpis().find((x) => x.key === s.id) || {};
        return kpiCard({
          label: v.label || s.label,
          unit: s.unit,
          // The unit's own 13-month series, as Command Center shows it; the service row's own series
          // holds only the months its later read has reached.
          series:
            (Array.isArray(live.series) && live.series.some((x) => x != null)
              ? live.series
              : null) ||
            v.series ||
            s.series,
          goodDir: "up",
          target: live.target ?? null,
          targetApproved: live.targetApproved === true,
          statusBands: live.statusBands,
          illustrative: illustrativeTarget(s.id),
          ...(live.currentValue !== undefined
            ? {
                currentValue: live.currentValue,
                previousValue: live.previousValue,
                comparisonLabel: live.comparisonLabel,
              }
            : {}),
          targetLabel: v.targetLabel,
          bestName: scopeBest({ key: s.id }, getGroup().units).name,
          bestValue: scopeBest({ key: s.id }, getGroup().units).val,
          status: s.status,
          accent: s.accent,
          info:
            (live.info || v.info || s.sub) +
            (ADV_FLAG[s.id] ? " Counts patient-date pairs." : ""),
        });
      })() +
      "</div>",
  ).join("");
  document.getElementById("view-advised").innerHTML =
    '<div id="adv-diag"></div>' +
    '<div class="sec-title"><h2>Service-Level Advisory</h2><div class="rule"></div><span class="note">Selected reporting window · click a service to drill into its trend, breakup, departments &amp; procedures</span></div>' +
    '<div class="kgrid kgrid-4" id="adv-service-cards">' +
    cards +
    "</div>" +
    // Trendline mode (spec D.4): a monthly chart per service, from the same series as its card.
    '<div class="comp-trend-grid trend-panel" style="display:none;margin-top:14px">' +
    advTrendCards
      .map(
        (c) =>
          '<div class="ucard"><div class="u-lbl">' +
          octaText(c.label) +
          '</div><div class="tcard-box"><canvas id="adv-t-' +
          octaText(c.id) +
          '"></canvas></div><div class="u-sub">monthly</div></div>',
      )
      .join("") +
    "</div>" +
    '<div id="adv-detail"></div>' +
    // Top 5 Procedures (per-service, filled by renderAdvisedDetail) + Top 5 Diagnosis (constant) side by side
    '<div class="adv-two-col">' +
    '  <div class="adv-col">' +
    '    <div class="sec-title"><h2 id="adv-proc-title">Top 5 Advised Procedures &amp; Surgeries</h2><div class="rule"></div></div>' +
    '    <div class="card" style="padding:8px 18px"><div id="adv-proc-list"></div></div>' +
    "  </div>" +
    '  <div class="adv-col">' +
    '    <div class="sec-title"><h2>Top 5 Diagnosis — Medical Management</h2><div class="rule"></div></div>' +
    '    <div class="card" style="padding:8px 18px">' +
    advTopList(
      ADVISED_DX_CONSTANT,
      "var(--navy3)",
      "adv",
      false,
      // Redshift 2026-11-19: care.emr diagnosis holds the text 'None' on every row; its provisional
      // diagnosis is uncoded free text on about one in ten Medical Management advised leads.
      "the EMR's diagnosis field is empty on every record, so diagnoses can't be ranked",
    ) +
    "</div>" +
    "  </div>" +
    "</div>";
  renderAdvisedDetail(ADVISED_STATE.service);
  advTrendCards.forEach((c) =>
    makeChart("adv-t-" + c.id, {
      unavailableReason: c.sub || "no monthly history for this service",
      type: "line",
      data: {
        labels: P.meta.monthLabels,
        datasets: [
          {
            data: c.series || [],
            borderColor: ADV_ACCENT[c.id] || C.navy2,
            backgroundColor: "rgba(40,57,95,.06)",
            fill: true,
            tension: 0.35,
            pointRadius: 2,
          },
        ],
      },
      options: {
        plugins: { legend: { display: false }, tooltip: { enabled: true } },
        scales: {
          y: { ticks: { font: { size: 9 }, callback: (v) => v + "%" } },
          x: { grid: { display: false }, ticks: { font: { size: 8 } } },
        },
        maintainAspectRatio: false,
      },
    }),
  );
}

/* ================= OPP CONVERSION (OP → outpatient procedure, spec D.9) ================= */
/* OPP counts when the unit marks the procedure converted after advice (D-06), read from the
   captured rows' opp flags with every other service (sections.ts conversionServicesSql). */
function renderOpp() {
  renderServiceTab("OPP");
}
function renderLinac() {
  renderServiceTab("LINAC");
}
function renderSvcOther(tab) {
  renderServiceTab(tab);
}
/* The two leakage tiles: every advised OPP not marked converted, and those a week past advice. */
function oppTiles(left, advised) {
  const aged = ADVISED_DETAIL?.opp?.funnel?.agedOver7;
  const tile = (label, value, sub, onclick) =>
    '<div class="ucard red clickable" onclick="' +
    onclick +
    '"><div class="u-lbl">' +
    octaText(label) +
    '</div><div class="u-val">' +
    fmtIN(value) +
    '</div><div class="u-sub">' +
    octaText(sub) +
    "</div></div>";
  return (
    '<div class="grid g-2" style="margin-top:14px">' +
    tile(
      "Advised, not converted",
      left,
      octaPctText(pctOf(left, advised)) + " of advised · view patients →",
      "openModal('oppleak')",
    ) +
    tile(
      "Not converted a week after advice",
      aged,
      "advised more than 7 days ago · view patients →",
      "openOppAged()",
    ) +
    "</div>"
  );
}
function openOppAged() {
  return window.octaList?.("opp", {
    listStatus: "Not converted",
    leadAge: "over7",
    title: "OPP not converted a week after advice",
    sub: "Advised more than 7 days ago, not marked converted by the unit",
  });
}
function oppTopFive() {
  return (
    '<div class="sec-title"><h2>Top 5 Opportunities — Advised vs Converted</h2><div class="rule"></div><span class="note">by procedure · tap a row for its patients</span></div>' +
    '<div class="tbl-actionbar"><button class="mx-action lg" onclick="downloadOppReport()">⬇ Download report</button>' +
    '<span class="note" style="margin-left:6px">The procedure is the CarePro service ID on the prescription: no catalogue names it in the source yet.</span></div>' +
    '<div class="tbl-wrap"><table id="tbl-opp-top5"><thead><tr><th style="text-align:left">Opportunity</th><th>Advised</th><th>Converted</th><th>Conversion %</th></tr></thead><tbody id="opp-top5-body"></tbody></table></div>'
  );
}
function openOppProcedure(procedure) {
  return window.OCTA.drill("opp", {
    procedure,
    title: "OPP — " + procedure,
  });
}
function fillOppTable() {
  const tb = document.getElementById("opp-top5-body");
  if (!tb) return;
  const rows = Array.isArray(ADVISED_DETAIL?.opp?.procedures)
    ? ADVISED_DETAIL.opp.procedures
    : null;
  tb.innerHTML = !rows
    ? '<tr><td colspan="4" class="note">Not available: the procedures couldn’t be read. Try again shortly.</td></tr>'
    : !rows.length
      ? '<tr><td colspan="4" class="note">Nothing here: no OPP advice in these dates.</td></tr>'
      : rows
          .slice(0, 5)
          .map(
            ([name, advised, converted]) =>
              '<tr class="matrix-row" style="cursor:pointer" onclick="openOppProcedure(\'' +
              octaText(octaArg(name)) +
              '\')"><td style="text-align:left">' +
              octaText(name) +
              "</td><td>" +
              fmtIN(advised) +
              "</td><td>" +
              fmtIN(converted) +
              "</td><td>" +
              octaPctText(pctOf(converted, advised)) +
              "</td></tr>",
          )
          .join("");
}
function downloadOppReport() {
  return window.OCTA.exportView("opp");
}

/* ==========================================================================
   PERFORMANCE DIAGNOSIS ENGINE
   Explains WHY a service KPI moved, using the four monitored logics:
     1. a specialty carrying >= SHARE% of monthly volume whose own volume fell >= DROP%
     2. OPD billed fell, dragging advised % and therefore the downstream conversion
     3. advise % fell inside the largest-contributing specialty  -> name the doctor
     4. a disproportionately large / ageing stale pipeline with follow-up not attempted
        breaking out of its normal band -> route to SLM-level performance
   Thresholds are editable in Settings > Insight diagnostics.
   ========================================================================== */
let DIAG_CFG = P.config.diagCfg;

/* ---------------------------------------------------------------------------
   Diagnosis data. Rows in `specs` are the service's own volume ledger:
     [specialty, share of that service's monthly volume %, MoM change %, volume now, volume prev]
   Compliance runs off `capGaps` instead: the biggest OPD-Billed contributors
   and how much of what they billed was actually captured.
   --------------------------------------------------------------------------- */
let DIAG_DATA = P.diag;
const DIAG_TITLE_OP = {
  compliance: "Capture compliance",
  advrate: "Advised %",
  opip: "OP to IP",
  opp: "OP to OPP",
  pet: "OP to PET-CT",
  ct: "OP to CT",
  mri: "OP to MRI",
  linac: "OP to LINAC",
  pharm: "OP to Pharmacy",
  lab: "OP to Lab",
};
const DIAG_TITLE_ADV = {
  compliance: "Capture compliance",
  advrate: "Advised %",
  opip: "Advised to IP",
  opp: "Advised to OPP",
  pet: "Advised to PET-CT",
  ct: "Advised to CT",
  mri: "Advised to MRI",
  linac: "Advised to LINAC",
  pharm: "Advised to Pharmacy",
  lab: "Advised to Lab",
};
const DIAG_TITLE = new Proxy(
  {},
  {
    get: (_, k) =>
      (typeof BASIS !== "undefined" && BASIS === "adv"
        ? DIAG_TITLE_ADV
        : DIAG_TITLE_OP)[k],
  },
);

/* Which logics can causally explain each metric.
   Compliance is measured at capture, upstream of advice, conversion and the lead pipeline,
   so only the contributor logic applies to it. Every other metric runs all four. */
const DIAG_APPLIES = {
  compliance: [1],
  advrate: [1, 2, 3],
  opip: [1, 2, 3, 4],
  opp: [1, 2, 3, 4],
  pet: [1, 2, 3, 4],
  ct: [1, 2, 3, 4],
  mri: [1, 2, 3, 4],
  linac: [1, 2, 3, 4],
  pharm: [1, 2, 3, 4],
  lab: [1, 2, 3, 4],
};

function pctSigned(v) {
  return v == null
    ? "Not available"
    : (v > 0 ? "+" : "") + octaFixed(v, 2) + "%";
}

function diagMoney(l) {
  return l >= 100
    ? "\u20B9" + octaFixed(l / 100, l >= 1000 ? 0 : 1) + " Cr"
    : "\u20B9" + (l >= 10 ? Math.round(l) : octaFixed(l, 1)) + " L";
}

/* Compliance headroom, priced against the capture benchmark: for each department short
   of the benchmark, how many prescriptions it would add there and what that alone is worth
   in unit compliance points. Ranked by points on offer, not by raw size. */
function complianceHeadroom(d) {
  const bm = d.benchmark,
    B = d.billedTotal;
  const rows = d.capGaps
    .filter((x) => x[2] <= bm - 5)
    .map(function (x) {
      const add = Math.round((x[3] * (bm - x[2])) / 100);
      return {
        dept: x[0],
        share: x[1],
        cap: x[2],
        billed: x[3],
        captured: x[4],
        gapBm: bm - x[2],
        add: add,
        pts: (add / B) * 100,
      };
    })
    .sort((a, b) => b.pts - a.pts);
  return {
    rows: rows,
    totalPts: rows.reduce((a, x) => a + x.pts, 0),
    bm: bm,
    target: d.target,
  };
}

/* Each finding is written as the answer a Unit Head gives the MD: the specialty or
   the doctor or the queue that moved, what it did, and what that cost in volume.
   {rule, sev, head, ev, cta, short, action{label,fn}} */
function diagFindings(key) {
  if (
    P.config.targetApproved !== true ||
    !DIAG_DATA[key] ||
    !Object.keys(DIAG_CFG || {}).length
  )
    return [];
  const d = DIAG_DATA[key];
  if (!d) return [];
  const C = DIAG_CFG,
    use = DIAG_APPLIES[key] || [1, 2, 3, 4],
    out = [];
  const on = (k) => use.indexOf(k) > -1;

  // ---- 1a. COMPLIANCE: biggest OPD-Billed contributors that are capturing badly ----
  if (on(1) && key === "compliance") {
    const gaps = d.capGaps.filter((x) => x[2] <= d.benchmark - 5);
    if (gaps.length) {
      const H = complianceHeadroom(d);
      const lead = H.rows[0];
      const others = H.rows.slice(1, 4);
      out.push({
        rule: "Largest OPD Billed contributor, furthest from benchmark",
        sev: "bad",
        head:
          "<b>" +
          lead.dept +
          " bills " +
          octaFixed(lead.share, 1) +
          "% of the unit\u2019s " +
          fmtIN(d.billedTotal) +
          " consults and captures " +
          lead.cap +
          "% \u2014 " +
          octaPpText(lead.gapBm) +
          " short of the " +
          H.bm +
          "% benchmark.</b> That single department is holding " +
          fmtIN(lead.add) +
          " capturable prescriptions. Close it to benchmark and unit compliance moves " +
          d.now +
          "% \u2192 " +
          octaPctText(d.now + lead.pts) +
          ", +" +
          octaPpText(lead.pts) +
          " of the " +
          octaPpText(H.bm - d.now) +
          " gap, from one department.",
        ev:
          lead.dept +
          " billed " +
          fmtIN(lead.billed) +
          ", captured " +
          fmtIN(lead.captured) +
          " (" +
          lead.cap +
          "%, " +
          octaPpText(lead.gapBm) +
          " from benchmark, +" +
          octaPpText(lead.pts) +
          " on the unit)" +
          (others.length
            ? " \u00B7 next: " +
              others
                .map(
                  (x) =>
                    x.dept +
                    " " +
                    x.cap +
                    "% (" +
                    octaFixed(x.share, 1) +
                    "% of billed, " +
                    octaPpText(x.gapBm) +
                    " short, +" +
                    octaPpText(x.pts) +
                    ")",
                )
                .join(", ")
            : ""),
        cta: "Capture gap by doctor \u2014 " + lead.dept,
        dept: lead.dept,
        short:
          lead.dept +
          " \u2014 " +
          octaFixed(lead.share, 1) +
          "% of OPD Billed at " +
          lead.cap +
          "%, " +
          octaPpText(lead.gapBm) +
          " short of benchmark; worth +" +
          octaPpText(lead.pts) +
          " on the unit.",
        action: { label: "Department view", fn: "go('compliance')" },
      });
    }
  }

  // ---- 1b. every other metric: material specialties whose own service volume fell ----
  if (on(1) && key !== "compliance") {
    const big = d.specs
      .filter((x) => x[1] >= C.share && x[2] <= -C.drop)
      .sort((a, b) => a[3] - a[4] - (b[3] - b[4]));
    if (big.length) {
      const lead = big[0];
      const lost = big.reduce((a, x) => a + (x[4] - x[3]), 0);
      const total = d.specs.reduce((a, x) => a + Math.max(0, x[4] - x[3]), 0);
      const held = d.specs.filter((x) => x[1] >= C.share && x[2] > -C.drop);
      const sentences = big
        .slice(0, 2)
        .map(
          (x) =>
            x[0] +
            " contributes " +
            octaFixed(x[1], 1) +
            "% of monthly " +
            d.volNoun +
            " and its " +
            d.volNoun +
            " fell " +
            octaFixed(Math.abs(x[2]), 1) +
            "% (" +
            fmtIN(x[4]) +
            " \u2192 " +
            fmtIN(x[3]) +
            ")",
        );
      out.push({
        rule:
          "Specialty above the " +
          C.share +
          "% share line, volume down " +
          C.drop +
          "%+",
        sev: "bad",
        head:
          "<b>" +
          sentences.join(".</b> <b>") +
          ".</b> Between them that is " +
          fmtIN(lost) +
          " of the " +
          fmtIN(total) +
          " " +
          d.outNoun +
          " the unit is down against last month.",
        ev:
          (big.length > 2
            ? "Also flagged: " +
              big
                .slice(2)
                .map((x) => x[0] + " " + pctSigned(x[2]))
                .join(", ") +
              " \u00B7 "
            : "") +
          (held.length
            ? "Above the share line but within band: " +
              held.map((x) => x[0] + " " + pctSigned(x[2])).join(", ")
            : "No other specialty above the share line"),
        cta: "Doctor-level split \u2014 " + lead[0],
        dept: lead[0],
        short:
          lead[0] +
          " \u2014 " +
          octaFixed(lead[1], 1) +
          "% of " +
          d.volNoun +
          ", down " +
          octaFixed(Math.abs(lead[2]), 1) +
          "% (" +
          fmtIN(lost) +
          " of " +
          fmtIN(total) +
          " " +
          d.outNoun +
          " lost).",
        action: { label: "Department view", fn: "go('conversion')" },
      });
    }
  }

  // ---- 2. OPD Billed fell, dragging advised % and therefore this service's conversion ----
  if (on(2)) {
    const od = ((d.opd.now - d.opd.prev) / d.opd.prev) * 100;
    const ad = d.adv.now - d.adv.prev;
    const leadsPrev = Math.round((d.opd.prev * d.adv.prev) / 100),
      leadsNow = Math.round((d.opd.now * d.adv.now) / 100);
    if (od < 0 && ad < 0) {
      out.push({
        rule: "OPD Billed down, advised % down with it",
        sev: "bad",
        head:
          "<b>OPD Billed fell " +
          octaFixed(Math.abs(od), 1) +
          "%, " +
          fmtIN(d.opd.prev) +
          " \u2192 " +
          fmtIN(d.opd.now) +
          "</b>, and advised % for " +
          d.service +
          " fell on that smaller base as well, " +
          octaFixed(d.adv.prev, 1) +
          "% \u2192 " +
          octaFixed(d.adv.now, 1) +
          "%. Advised leads therefore went " +
          fmtIN(leadsPrev) +
          " \u2192 " +
          fmtIN(leadsNow) +
          " \u2014 " +
          fmtIN(leadsPrev - leadsNow) +
          " fewer leads ever reached " +
          d.service +
          " conversion. This part of the fall happened before the SLM team touched anything.",
        ev:
          "OPD Billed " +
          fmtIN(d.opd.prev) +
          " \u2192 " +
          fmtIN(d.opd.now) +
          " (" +
          pctSigned(od) +
          ") \u00B7 advised % " +
          octaFixed(d.adv.prev, 1) +
          " \u2192 " +
          octaFixed(d.adv.now, 1) +
          " \u00B7 advised leads " +
          fmtIN(leadsPrev) +
          " \u2192 " +
          fmtIN(leadsNow),
        cta: "Where OPD Billed fell",
        short:
          "OPD Billed " +
          pctSigned(od) +
          " and advised % " +
          octaFixed(d.adv.prev, 1) +
          " \u2192 " +
          octaFixed(d.adv.now, 1) +
          " \u2014 " +
          fmtIN(leadsPrev - leadsNow) +
          " fewer leads into " +
          d.service +
          ".",
        action: { label: "Compliance funnel", fn: "go('compliance')" },
      });
    } else if (od < 0) {
      out.push({
        rule: "OPD Billed down, advised % held",
        sev: "warn",
        head:
          "<b>OPD Billed fell " +
          octaFixed(Math.abs(od), 1) +
          "%, " +
          fmtIN(d.opd.prev) +
          " \u2192 " +
          fmtIN(d.opd.now) +
          "</b>, but advised % for " +
          d.service +
          " held at " +
          octaFixed(d.adv.now, 1) +
          "%. The team advised the same share of the patients it saw \u2014 there were simply fewer patients to see, so " +
          fmtIN(Math.max(0, leadsPrev - leadsNow)) +
          " fewer leads reached conversion.",
        ev:
          "OPD Billed " +
          fmtIN(d.opd.prev) +
          " \u2192 " +
          fmtIN(d.opd.now) +
          " (" +
          pctSigned(od) +
          ") \u00B7 advised % held at " +
          octaFixed(d.adv.now, 1) +
          "%",
        cta: "Where OPD Billed fell",
        short:
          "OPD Billed " +
          pctSigned(od) +
          " with advised % held \u2014 footfall, not advisory.",
        action: { label: "Compliance funnel", fn: "go('compliance')" },
      });
    }
  }

  // ---- 3. advise % fell in the biggest contributor, traced to a doctor ----
  if (on(3)) {
    const a = d.adviseDrop;
    if (a && a.now < a.prev) {
      const gapLeads = Math.round((a.dCaptured * (a.bestPct - a.dNow)) / 100);
      out.push({
        rule: "Advise % down in the top contributor \u2014 doctor level",
        sev: "bad",
        head:
          "<b>" +
          a.dept +
          " contributes the most to monthly " +
          d.service +
          " conversion (" +
          octaFixed(a.share, 1) +
          "% of volume), and its advise % fell " +
          octaFixed(a.prev, 1) +
          "% \u2192 " +
          octaFixed(a.now, 1) +
          "%.</b> Inside that department it is one doctor: <b>" +
          a.doctor +
          "</b>, down " +
          octaFixed(a.dPrev, 1) +
          "% \u2192 " +
          octaFixed(a.dNow, 1) +
          "% against " +
          octaFixed(a.bestPct, 1) +
          "% for " +
          a.bestDoc +
          " on comparable case mix. On his " +
          fmtIN(a.dCaptured) +
          " captured OPD that is roughly " +
          fmtIN(gapLeads) +
          " patients who were never advised.",
        ev:
          a.dept +
          " advise % " +
          octaFixed(a.prev, 1) +
          " \u2192 " +
          octaFixed(a.now, 1) +
          " \u00B7 " +
          a.doctor +
          " " +
          octaFixed(a.dPrev, 1) +
          " \u2192 " +
          octaFixed(a.dNow, 1) +
          " on " +
          fmtIN(a.dCaptured) +
          " captured \u00B7 unit best " +
          octaFixed(a.bestPct, 1) +
          " (" +
          a.bestDoc +
          ")",
        cta: "Advise % by doctor \u2014 " + a.dept,
        dept: a.dept,
        short:
          a.doctor +
          " (" +
          a.dept +
          ") advise % " +
          octaFixed(a.dPrev, 1) +
          " \u2192 " +
          octaFixed(a.dNow, 1) +
          " vs " +
          octaFixed(a.bestPct, 1) +
          " unit best \u2014 ~" +
          fmtIN(gapLeads) +
          " leads.",
        action: { label: "Doctor advices", fn: "goAdvisedDeptTable()" },
      });
    }
  }

  // ---- 4. stale pipeline growing with no work on it ----
  if (on(4)) {
    const p = d.pipe;
    const lo = Math.min.apply(null, p.fuNaBand),
      hi = Math.max.apply(null, p.fuNaBand);
    const jump = p.staleNow - p.stalePrev;
    if (p.fuNaNow >= C.fuAlert || jump >= C.staleJump) {
      out.push({
        rule: "Stale " + d.service + " pipeline, no work on it",
        sev: p.fuNaNow >= C.fuAlert ? "bad" : "warn",
        head:
          "<b>Follow-up not attempted on " +
          d.service +
          " leads has run at " +
          lo +
          "\u2013" +
          hi +
          "% all year; last month it went to " +
          octaFixed(p.fuNaNow, 1) +
          "%.</b> Over the same month the stale pipeline grew " +
          p.stalePrev +
          "% \u2192 " +
          p.staleNow +
          "% of the open book, " +
          diagMoney(p.staleValL) +
          " of advised leads ageing with no activity logged against them. The leads exist \u2014 they are not being worked.",
        ev:
          "Follow-up not attempted " +
          octaFixed(p.fuNaNow, 1) +
          "% (band " +
          lo +
          "\u2013" +
          hi +
          "%) \u00B7 stale " +
          p.stalePrev +
          "% \u2192 " +
          p.staleNow +
          "% \u00B7 " +
          diagMoney(p.staleValL) +
          " held \u00B7 " +
          p.worstSlm +
          " " +
          octaFixed(p.worstSlmFu, 1) +
          "% never attempted vs " +
          p.bestSlm +
          " " +
          octaFixed(p.bestSlmFu, 1) +
          "%",
        cta: "See SLM-level performance",
        short:
          "Follow-up not attempted " +
          octaFixed(p.fuNaNow, 1) +
          "% against a " +
          lo +
          "\u2013" +
          hi +
          "% band; stale pipeline " +
          p.stalePrev +
          "% \u2192 " +
          p.staleNow +
          "%.",
        action: { label: "SLM performance", fn: "go('slm')" },
      });
    }
  }

  const rank = { bad: 0, warn: 1, good: 2 };
  return out.sort((x, y) => rank[x.sev] - rank[y.sev]);
}

/* ---------------------------------------------------------------------------
   Compliance insight, drawn rather than written.
   Chart 1 — bridge: where the unit stands, what each department is worth if taken
             to benchmark, and what is left in the long tail.
   Chart 2 — per department: capture % against the benchmark, with the share of
             OPD Billed it carries and the unit points on offer.
   --------------------------------------------------------------------------- */
function complianceVisual(d) {
  const H = complianceHeadroom(d);
  const bm = H.bm,
    tgt = H.target,
    now = d.now;
  const rows = H.rows.slice(0, 5);
  const gap = bm - now;
  const named = rows.reduce((a, x) => a + x.pts, 0);
  const tail = Math.max(0, gap - named);
  /* Drawn in HTML, not a scaled SVG: labels keep the page's own type sizes and bars keep one
     thickness at every screen width, as the other charts do. Positions are percentages of 0-100%. */
  const at = (v) => octaFixed(Math.max(0, Math.min(100, v)), 2) + "%";
  // Blue and grey tones (review 2026-12-01): no red, amber or green on this chart.
  const GREENS = ["#1f5fbf", "#3d7bd6", "#6a9be3", "#97bbee", "#c3d8f6"];

  // ---------- chart 1: bridge to benchmark ----------
  let cursor = now;
  const segs = rows
    .map(function (r, i) {
      const left = cursor;
      cursor += r.pts;
      return (
        '<span class="cvz-seg" style="left:' +
        at(left) +
        ";width:" +
        at(r.pts) +
        ";background:" +
        GREENS[i] +
        '" title="' +
        octaText(r.dept) +
        ": +" +
        octaPpText(r.pts) +
        " at " +
        octaPctText(bm) +
        ' capture">' +
        (r.pts >= 6 ? "+" + octaFixed(r.pts, 1) + "%" : "") +
        "</span>"
      );
    })
    .join("");
  const tailSeg =
    tail > 0.05
      ? '<span class="cvz-seg cvz-tail" style="left:' +
        at(cursor) +
        ";width:" +
        at(Math.max(0, bm - cursor)) +
        '" title="Long tail: +' +
        octaPpText(tail) +
        ' across every other department"></span>'
      : "";
  const c1 =
    '<div class="cvz-bridge">' +
    '<div class="cvz-marks"><span class="cvz-mark-bm" style="left:' +
    at(bm) +
    '">Benchmark ' +
    bm +
    "%</span></div>" +
    '<div class="cvz-track">' +
    '<span class="cvz-seg cvz-now" style="left:0;width:' +
    at(now) +
    '">Today ' +
    now +
    "%</span>" +
    segs +
    tailSeg +
    '<i class="cvz-rule cvz-rule-tgt" style="left:' +
    at(tgt) +
    '"></i><i class="cvz-rule cvz-rule-bm" style="left:' +
    at(bm) +
    '"></i></div>' +
    '<div class="cvz-marks cvz-marks-under"><span class="cvz-mark-tgt" style="left:' +
    at(tgt) +
    '">Target ' +
    tgt +
    "%</span></div>" +
    "</div>";

  // No legend: the department bars below name each department and what it is worth.
  const legend = "";

  // ---------- chart 2: departments against the benchmark ----------
  const fill = () => "#3d7bd6";
  const c2 =
    '<div class="cvz-rows">' +
    '<div class="cvz-row cvz-axis" aria-hidden="true"><span></span><span class="cvz-bar-axis"><span style="left:0">0%</span><span class="cvz-axis-bm" style="left:' +
    at(bm) +
    '">' +
    bm +
    "% benchmark</span></span><span></span></div>" +
    rows
      .map(
        (r) =>
          '<div class="cvz-row" role="button" tabindex="0" onclick="drillComplianceDept(\'' +
          octaText(octaArg(r.name || r.dept || "")) +
          "')\" onkeydown=\"if(event.key==='Enter')this.click()\">" +
          '<span class="cvz-lbl"><b>' +
          r.dept +
          "</b><small>" +
          octaFixed(r.share, 1) +
          "% of OPD Billed \u00b7 " +
          fmtIN(r.billed) +
          " consults</small></span>" +
          '<span class="cvz-bar"><span class="cvz-fill" style="width:' +
          at(r.cap) +
          ";background:" +
          fill(r.cap) +
          '" title="' +
          octaText(r.dept) +
          ": captured " +
          fmtIN(r.captured) +
          " of " +
          fmtIN(r.billed) +
          " (" +
          octaPctText(r.cap) +
          ')"></span><span class="cvz-hatch" style="left:' +
          at(r.cap) +
          ";width:" +
          at(Math.max(0, bm - r.cap)) +
          '" title="' +
          fmtIN(r.add) +
          " capturable prescriptions to reach " +
          octaPctText(bm) +
          '"></span><i class="cvz-rule cvz-rule-bm" style="left:' +
          at(bm) +
          '"></i><span class="cvz-cap-v' +
          (r.cap < 12 ? " out" : "") +
          '" style="left:' +
          at(r.cap) +
          '">' +
          r.cap +
          "%</span></span>" +
          '<span class="cvz-val"><b>+' +
          octaPpText(r.pts) +
          "</b><small>" +
          fmtIN(r.add) +
          " Rx to capture</small></span></div>",
      )
      .join("") +
    "</div>";

  return (
    '<div class="cvz">' +
    '<div class="cvz-cap">' +
    (gap > 0
      ? octaPpText(gap) + " to benchmark"
      : octaPpText(-gap) + " above benchmark") +
    "<span>\u00b7 " +
    fmtIN(d.billedTotal - d.capturedTotal) +
    " of " +
    fmtIN(d.billedTotal) +
    " billed prescriptions not captured</span></div>" +
    c1 +
    legend +
    '<div style="margin-top:18px"></div>' +
    c2 +
    "</div>"
  );
}
function drillComplianceDept(dept) {
  octaOpenDepartment("compliance", dept || worstDepartment("compliance"));
}

/* The panel opens with the answer, then the causes that back it. */
function diagPanel(key) {
  // Only Compliance has a server diagnosis so far; the others show nothing rather than a placeholder.
  if (!DIAG_DATA[key]) return "";
  const d = DIAG_DATA[key];
  if (!d) return "";
  const f = diagFindings(key);
  const rose = d.now >= d.prev;
  const T = DIAG_TITLE[key] || d.metric;
  const move =
    "<b>" +
    T +
    " " +
    (rose ? "rose" : "fell") +
    " " +
    d.prev +
    d.unit +
    " \u2192 " +
    d.now +
    d.unit +
    "</b>";

  let lede;
  if (key === "compliance") {
    // compliance is shown, not described — see complianceVisual()
    return (
      '<div class="diag"><div class="diag-hd"><h3>Top 5 specialties to focus on</h3></div>' +
      complianceVisual(d) +
      "</div>"
    );
  } else {
    const lost = d.specs.reduce((a, x) => a + Math.max(0, x[4] - x[3]), 0);
    const worth = lost * (d.valPerL || 0);
    lede = rose
      ? move +
        (lost
          ? ", but " +
            fmtIN(lost) +
            " " +
            d.outNoun +
            " were still lost against last month" +
            (worth >= 1 ? ", about " + diagMoney(worth) : "")
          : "") +
        "."
      : move +
        (lost
          ? " \u2014 " +
            fmtIN(lost) +
            " " +
            d.outNoun +
            " below last month" +
            (worth >= 1 ? ", about " + diagMoney(worth) : "")
          : "") +
        ".";
    if (!f.length)
      lede +=
        " Nothing we monitor moved out of band: no specialty above the " +
        DIAG_CFG.share +
        "% share line gave way, OPD Billed held, advise % held at doctor level, and the pipeline was worked. Normal variation.";
    else {
      const r1 = f.find((x) =>
        /share line|contributor, capturing/.test(x.rule),
      );
      const r2 = f.find((x) => /OPD Billed/.test(x.rule));
      if (r1) lede += " Most of that sits in one or two specialties.";
      if (r2)
        lede +=
          " OPD Billed itself fell " +
          octaFixed(
            Math.abs(((d.opd.now - d.opd.prev) / d.opd.prev) * 100),
            1,
          ) +
          "%.";
    }
  }

  const head =
    '<div class="diag"><div class="diag-hd"><h3>Why ' +
    T +
    " " +
    (rose ? "rose" : "fell") +
    "</h3></div>" +
    '<div class="diag-lede">' +
    lede +
    "</div>";
  if (!f.length) return head + "</div>";
  return (
    head +
    f
      .map(function (x, i) {
        return (
          '<div class="diag-f ' +
          x.sev +
          '"><div class="diag-n">' +
          (i + 1) +
          "</div>" +
          '<div class="diag-b"><b class="diag-rule">' +
          x.rule +
          '</b><div class="diag-h">' +
          x.head +
          "</div>" +
          '<div class="diag-ev">' +
          x.ev +
          "</div></div>" +
          '<button class="mx-action" onclick="' +
          x.action.fn +
          '">' +
          x.action.label +
          " \u2192</button></div>"
        );
      })
      .join("") +
    "</div>"
  );
}

/* ================= COMMAND CENTRE: KPI set, MoM table, insights ================= */
let CMD_KPIS = P.cmdKpis;

/* card click -> that service's own page, diagnosis first */
function goService(key) {
  if (key === "compliance") return go("compliance");
  if (key === "advrate") return go("advised");
  if (key === "opip") return goAdmissionService();
  if (key === "opp") return goOppService();
  if (key === "linac") return goLinacService();
  if (key === "usg") {
    // USG has no Advised card; its conversion lives on the Conversion page's USG tab.
    go("conversion");
    const t = [...document.querySelectorAll("#svc-tabs button")].find((b) =>
      /USG$/.test(b.textContent),
    );
    if (t) svcTab(t, "USG");
    return;
  }
  return goAdvisedService(key);
}
/* OP to IP belongs on Conversion – Admission, not the Advised page */
function goAdmissionService() {
  go("conversion");
  const tabs = document.querySelectorAll("#svc-tabs button");
  const t = [...tabs].find((b) => /Admission/.test(b.textContent));
  if (t) svcTab(t, "Admission");
}
function goAdvisedService(id) {
  ADVISED_STATE.service = id;
  rendered.advised = false;
  go("advised");
}

/* ---------------------------------------------------------------------------
   The same eight KPI cards, rolled up for whichever scope is being viewed.
   Unit Head sees their unit, Cluster Head the cluster, Group CEO the group.
   Targets and the BIC reference are identical across all three; only the
   actuals and the trend roll up.
   --------------------------------------------------------------------------- */
function scopeBest(k, allUnits) {
  const key = SERVICE_TO_MATRIX[k.key];
  const values = (allUnits || [])
    .map((u) => ({ name: u.name, val: matrixActual(u, key) }))
    .filter((u) => Number.isFinite(u.val))
    .sort((a, b) => b.val - a.val);
  return values.length
    ? { name: values[0].name, val: Number((values[0].val * 100).toFixed(1)) }
    : { name: null, val: null };
}
const SERVICE_TO_MATRIX = {
  compliance: "compliance",
  advrate: "advised",
  opip: "opip",
  ct: "opct",
  mri: "opmri",
  pet: "oppet",
  linac: "oplinac",
  pharm: "oppharm",
  lab: "oplab",
  opp: "opopp",
};

/* scope: 'unit' | 'cluster' | 'group' · label: what the scope is called · units: units in scope */
function scopedKpiCards(scope, label, units) {
  const all = getGroup().units;
  const scorecard = scope === "unit" ? P.units[ACTIVE_UNIT] : P.scopes[label];
  const definitions = P.scope.units.filter((u) =>
    units.some((unit) => unit.name === u.name),
  );
  // One card per KPI, the metric's own page behind it, on every level.
  return (
    activeKpis(scope === "unit" ? scorecard : scorecard || {}, definitions)
      .map((k) => {
        const best = scopeBest(k, all);
        // A service not yet released: its card stays, with words for a figure (owner, 2026-12-05).
        const card = (view) =>
          k.nextRelease
            ? '<div class="kcard neutral next-release-card"><div class="k-top"><div class="k-lbl">' +
              octaText(view.label) +
              '</div></div><div class="k-val"><span class="next-release">' +
              NEXT_RELEASE +
              '</span></div><div class="k-foot"></div></div>'
            : kpiCard(view);
        return card(
          homeCardView(
            {
              label: k.label,
              unit: "%",
              series: k.series,
              currentValue: k.currentValue,
              previousValue: k.previousValue,
              comparisonLabel: k.comparisonLabel,
              goodDir: "up",
              statusBands: k.statusBands,
              targetApproved: k.targetApproved,
              target: k.target,
              targetLabel: k.targetLabel,
              illustrative: illustrativeTarget(k.key),
              bestName: best.name,
              bestValue: best.val,
              accent: k.accent,
              onclick: k.nav,
              info: k.info,
              ownerKey: scope === "unit" ? OWNER_OF_CARD[k.key] : undefined,
              note: k.note,
              reason: k.reason,
            },
            k,
            scorecard,
          ),
        );
      })
      .join("") + configurationReferences(definitions)
  );
}

/* ---- unit + metric routing out of the cluster / group matrix ---- */
let ACTIVE_UNIT = P.scope.homeUnit;

/* ---------------------------------------------------------------------------
   BASIS — every conversion metric can be read two ways:
     'adv' (default) : service volume ÷ advised   → "Advised to IP %"
     'op'            : service volume ÷ OPD billed → "OP to IP %"
   Capture compliance is a capture metric and reads the same either way.
   --------------------------------------------------------------------------- */
let BASIS = "adv";

async function setBasis(b, el) {
  if (!["adv", "op"].includes(b)) throw new Error("Invalid basis");
  if (BASIS === b) return;
  BASIS = b;
  if (el) {
    el.parentNode
      .querySelectorAll("button")
      .forEach((x) => x.classList.remove("on"));
    el.classList.add("on");
  }
  Object.keys(rendered).forEach((k) => {
    rendered[k] = false;
  });
  return refreshForFilters();
}
/* the eight cards, resolved for the basis in force */
/* D-31: design benchmarks stay visible until an Admin saves a target. Never colour. */
const ILLUSTRATIVE_TARGETS = { compliance: 95, advrate: 9 };
function illustrativeTarget(key) {
  if (key === "opip") return BASIS === "adv" ? 80 : null;
  return ILLUSTRATIVE_TARGETS[key] ?? null;
}
function cardTargetFromSettings(key, units) {
  const name =
    key === "advrate"
      ? "ADVISED_TARGET"
      : key === "opip" && BASIS === "adv"
        ? "ADVISED_TO_IP_TARGET"
        : key === "opip"
          ? "OPIP_TARGET"
          : null;
  const value = name ? approvedRuleConfig(ACTIVE_UNIT, units)[name] : null;
  return Number.isFinite(value) ? value * 100 : null;
}
const CARD_DONE = {
  opp: "OPP procedures the unit marked converted after advice",
  linac:
    "Radiotherapy billed within the LINAC window after a Radiation Oncology prescription (consultation bills don't count)",
  pet: "PET-CT done",
  ct: "CT done",
  mri: "MRI done",
  pharm: "In-house pharmacy fills",
  lab: "In-house lab orders",
};
function cardInfo(key) {
  if (key === "compliance")
    return "OPD prescriptions captured via Vision AI plus EMR \u00F7 OPD billed in HIS. Benchmark 95%.";
  if (key === "advrate")
    return BASIS === "adv"
      ? "Prescriptions with admission advised \u00F7 OPD captured. Benchmark 9%."
      : "Prescriptions with admission advised \u00F7 OPD billed.";
  if (key === "opip")
    return BASIS === "adv"
      ? "HIS admissions \u00F7 IP-advised patients. Benchmark 80%."
      : "HIS admissions \u00F7 OPD billed.";
  return CARD_DONE[key]
    ? CARD_DONE[key] +
        (BASIS === "adv" ? " \u00F7 advised." : " \u00F7 OPD billed.")
    : "";
}
function activeKpis(
  scorecard = P.units[ACTIVE_UNIT],
  listed = P.scope.units.filter((u) => u.name === ACTIVE_UNIT),
) {
  // "All units" is not a listed unit: it means every unit in this user's scope.
  const units = listed.length ? listed : P.scope.units;
  const cards =
    scorecard?.cmdKpis ??
    (scorecard === P.units[P.scope.homeUnit] ? CMD_KPIS : []);
  const runs = (key) =>
    units.some((u) =>
      (u.services || []).some((s) =>
        s
          .toUpperCase()
          .replace(/[^A-Z]/g, "")
          .startsWith(key.toUpperCase()),
      ),
    );
  // LINAC launches visibly unavailable, hidden only where a unit is set to not run it.
  const linacOff = () =>
    units.every(
      (u) =>
        P.config.effective?.[u.unitId]?.["command-center"]?.capabilities?.linac
          ?.value === false,
    );
  return cards
    .map((k) => (serviceShown(k.key) ? k : nextReleaseCard(k)))
    .filter((k) =>
      // Spec E: LINAC is hidden where the unit has no Radiation Oncology department.
      k.key === "linac"
        ? !linacOff() && k.reason !== "Unit has no LINAC"
        : k.key !== "pet" || runs(k.key),
    )
    .map((k) => {
      const merged =
        BASIS === "adv" && k.adv
          ? { ...k, ...k.adv, targetApproved: k.adv.targetApproved === true }
          : k;
      const saved =
        merged.targetApproved === true
          ? null
          : cardTargetFromSettings(k.key, units);
      const resolved =
        saved == null
          ? merged
          : {
              ...merged,
              target: saved,
              targetApproved: true,
              statusBands: merged.statusBands ?? P.config.statusBands,
            };
      const series =
        BASIS === "adv" && k.adv
          ? k.adv.series
          : (scorecard?.kpiSeries?.[k.key] ?? k.series);
      return {
        ...resolved,
        info: resolved.info || cardInfo(k.key),
        series: series ?? [],
        target:
          resolved.targetApproved === true ? (resolved.target ?? null) : null,
      };
    });
}
const MATRIX_TO_SERVICE = {
  compliance: "compliance",
  advised: "advrate",
  opip: "opip",
  erip: "opip",
  opct: "ct",
  opmri: "mri",
  oppet: "pet",
  oplinac: "linac",
  oppharm: "pharm",
  oplab: "lab",
  opusg: "usg",
};
function setActiveUnit(name) {
  if (name !== renderPayload.selectedUnit) gstate.member = "";
  renderPayload.selectedUnit = name;
  ACTIVE_UNIT = name;
  const sel = document.getElementById("f-unit");
  if (sel && sel.value !== name) {
    if (![...sel.options].some((o) => o.value === name))
      populateUnitFilter(name);
    sel.value = name;
  }
  document.querySelectorAll(".unit-scope-name").forEach((e) => {
    e.textContent = name;
  });
}
/* Every unit and cluster this user may pick, kept from the last All-units load. */
let AUTHORIZED_SCOPE = null;
function rememberAuthorizedScope(scope) {
  const all = renderPayload.selectedUnit;
  if (!AUTHORIZED_SCOPE || !all || ["All", "All units"].includes(all))
    AUTHORIZED_SCOPE = { units: scope.units, clusters: scope.clusters };
}
/* Unit dropdown: All units by default, listing the units in the persona's scope */
function populateUnitFilter(selected) {
  const sel = document.getElementById("f-unit");
  if (!sel) return;
  // The list is the user's whole scope, from the All-units load: a one-unit load narrows
  // P.scope to that unit, and the dropdown must still offer every other unit.
  const scope = AUTHORIZED_SCOPE || P.scope;
  let units;
  if (gstate.persona === "cluster")
    units = (
      scope.clusters.find((c) => c.name === ACTIVE_CLUSTER)?.units ||
      clusterUnits(ACTIVE_CLUSTER).map((u) => u.name)
    ).slice();
  else if (gstate.persona === "group" || octaLeaderHome())
    // A leader drilled into a unit still picks among every unit they may see.
    units = scope.units.map((u) => u.name);
  else units = [ACTIVE_UNIT];
  const withAll =
    gstate.persona === "unit" && !octaLeaderHome()
      ? units
      : ["All units"].concat(units);
  const keep =
    renderPayload.selectedUnit ||
    selected ||
    (withAll.indexOf(sel.value) > -1 ? sel.value : withAll[0]);
  sel.innerHTML = withAll
    .map(
      (u) =>
        "<option" +
        (u === keep ? " selected" : "") +
        ">" +
        octaText(u) +
        "</option>",
    )
    .join("");
}
async function onUnitFilterChange(v) {
  renderPayload.selectedUnit = v;
  gstate.member = "";
  // A leader inside one unit: another unit stays at unit level; All units returns them home.
  const home = octaLeaderHome();
  if (home && gstate.persona === "unit") {
    if (["All", "All units"].includes(v)) {
      gstate.persona = home;
      if (state.view === "command") state.view = home;
    } else ACTIVE_UNIT = v;
  }
  return refreshForFilters();
}
/* The leader level of the signed-in role (cluster head → cluster, CEO → group), else null.
   It is the role's, not the view's: drilling into a unit does not change it. */
function octaLeaderHome() {
  return (
    { "cluster-head": "cluster", cxo: "group", admin: "group" }[
      window.OCTA_PROFILE?.role
    ] || null
  );
}
/* clicking a metric inside the drill opens that unit, on that metric's own page */
async function drillUnitMetric(unit, kpiKey, ev) {
  const from = navSnapshot();
  renderPayload.selectedUnit = unit;
  ev?.stopPropagation();
  ACTIVE_UNIT = unit;
  gstate.persona = "unit";
  state.view = "command";
  await refreshForFilters();
  NAV_STACK.push(from);
  // One Back returns to the matrix, not through the unit's Command Center.
  const depth = NAV_STACK.length;
  goService(MATRIX_TO_SERVICE[kpiKey] || "compliance");
  NAV_STACK.length = depth;
  syncBackBtn();
}

/* ---------------------------------------------------------------------------
   Top 3 specialties to focus on, for the three metrics a Unit Head owns:
   Compliance, Admission and Advise. Each specialty opens to the two doctors
   inside it carrying most of the gap.
   Ranked by unit points on offer \u2014 share of the base x distance from benchmark.
   --------------------------------------------------------------------------- */

/* keep the Unit filter out of the Unit-Head view — that user only ever sees their own unit */
function syncPersonaFilters() {
  const gu = document.getElementById("gf-unit");
  if (gu)
    // Visibility follows the signed-in role: leaders keep it after drilling into a unit.
    gu.style.display =
      typeof gstate !== "undefined" &&
      gstate.persona === "unit" &&
      !octaLeaderHome()
        ? "none"
        : "";
  populateUnitFilter();
  syncMemberFilter();
}
/* Owner decision 2026-12-04: rules that changed on 1 Dec 2026 (compliance %, pipeline, Flash/MoM) are
   named on every page that shows them, whenever the dates reach December. Earlier months keep the
   earlier rule (review 2026-12-03), so the note says their figures are unchanged. */
const DEC_RULES_FROM = "2026-12-01";
/* Command Center levels: Period and Base sit on their hero cards, not in the filter bar. */
const HOME_PERIOD_VIEWS = ["command", "group", "cluster"];
// Pipeline is not named (owner, 2026-12-05): no lead is aged out, so its rule is the same either side.
const DEC_NOTE_METRICS = {
  command: ["Compliance %"],
  group: ["Compliance %"],
  cluster: ["Compliance %"],
  overview: ["Compliance %"],
  insights: ["Compliance %"],
  compliance: ["Compliance %"],
  reports: ["Flash Report", "MOM Detailed Report"],
};
/* What the updated compliance rule is, under the note (owner, 2026-12-05). */
const DEC_COMPLIANCE_RULE =
  "From 1 Dec, Compliance % = OPD billed visits that have a prescription capture for the same patient, date and doctor ÷ OPD billed, so it never passes 100%. Before 1 Dec it is prescriptions captured ÷ OPD billed.";
/* What a Payor or Specialty choice counts, in a line under the filters (owner, 2026-12-05). The words
   come from the server (/me filterNotes, data/filter-notes.ts), built from the rules the queries use. */
function syncFilterExplain(view) {
  const gf = document.getElementById("gfilters");
  if (
    typeof gf?.parentNode?.insertBefore !== "function" ||
    typeof document.createElement !== "function"
  )
    return;
  const v = view || state.view;
  const shown = (id) => {
    const el = document.getElementById(id);
    return !el || el.style.display !== "none";
  };
  const notes = window.OCTA?.filterNotes?.() || {};
  const lines = [];
  // The payor rules sit collapsed under one line (owner 2026-12-07); the other notes show as they are.
  const payorNote =
    payorGroupsOn(v) && gstate.payor && gstate.payor !== "All"
      ? notes[gstate.payor] || ""
      : "";
  if (v !== "settings" && shown("gf-specialty")) {
    if (CONV_SPEC.congo) lines.push(notes.CONGO);
    if (CONV_SPEC.adm !== "All") lines.push(notes[CONV_SPEC.adm]);
  }
  let box = document.getElementById("filter-explain");
  const text = lines.filter(Boolean);
  if (!text.length && !payorNote) {
    if (box) box.hidden = true;
    return;
  }
  if (!box) {
    box = document.createElement("div");
    box.id = "filter-explain";
    box.className = "filter-explain";
    box.setAttribute("role", "note");
    gf.parentNode.insertBefore(box, gf.nextSibling);
  }
  box.hidden = false;
  // A note may hold several lines: one row each.
  const rows = (t) =>
    String(t)
      .split("\n")
      .map((l) => "<div>" + octaText(l) + "</div>")
      .join("");
  const wasOpen = !!box.querySelector?.("details.payor-how[open]");
  box.innerHTML =
    (payorNote
      ? '<details class="payor-how"' +
        (wasOpen ? " open" : "") +
        "><summary>See how CTI &amp; Non-CTI is classified</summary>" +
        rows(payorNote) +
        "</details>"
      : "") + text.map(rows).join("");
}
function syncDecNote(view) {
  const gf = document.getElementById("gfilters");
  if (
    typeof gf?.parentNode?.insertBefore !== "function" ||
    typeof document.createElement !== "function"
  )
    return;
  let note = document.getElementById("dec-note");
  const metrics = DEC_NOTE_METRICS[view];
  // Reports read the current month (MTD vs LMTD) whatever the page dates say.
  const to =
    view === "reports"
      ? new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
      : gstate.dateTo || "";
  const show = !!metrics && to >= DEC_RULES_FROM;
  if (!show) {
    if (note) note.hidden = true;
    return;
  }
  if (!note) {
    note = document.createElement("div");
    note.id = "dec-note";
    note.className = "dec-note";
    note.setAttribute("role", "note");
    gf.parentNode.insertBefore(note, gf.nextSibling);
  }
  note.hidden = false;
  note.innerHTML =
    "<b>" +
    octaText(metrics.join(", ")) +
    ":</b> From 1 Dec 2026 this figure uses the updated rule; figures before 1 Dec use the earlier rule and are unchanged." +
    (metrics.includes("Compliance %")
      ? '<span class="dec-rule">' + octaText(DEC_COMPLIANCE_RULE) + "</span>"
      : "");
}
/* Combined units (owner decision 2026-12-03): Banjara Hills is Banjara Hills (IP) and COPC, Vizag is
   Health City and Ramnagar. Picking one offers Both (the default) or either member, beside Unit. */
function syncMemberFilter() {
  const unitBox = document.getElementById("gf-unit");
  if (!unitBox?.parentNode) return;
  const name = renderPayload.selectedUnit ?? ACTIVE_UNIT;
  const group = (window.OCTA?.unitGroups?.() || []).find(
    (g) => g.label === name,
  );
  let box = document.getElementById("gf-member");
  if (!group) {
    if (box) box.style.display = "none";
    if (gstate.member) gstate.member = "";
    return;
  }
  if (!box) {
    box = document.createElement("div");
    box.className = "gfilter";
    box.id = "gf-member";
    unitBox.parentNode.insertBefore(box, unitBox.nextSibling);
  }
  box.style.display = "";
  const options = [{ key: "", label: "Both" }].concat(group.members);
  box.innerHTML =
    '<span class="gf-lbl">' +
    octaText(group.label) +
    '</span><div class="seg" id="seg-member">' +
    options
      .map(
        (o) =>
          '<button type="button" data-member="' +
          octaText(o.key) +
          '"' +
          (o.key === (gstate.member || "") ? ' class="on"' : "") +
          ">" +
          octaText(o.label) +
          "</button>",
      )
      .join("") +
    "</div>";
  box.querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      const key = b.dataset.member || "";
      if (key === (gstate.member || "")) return;
      gstate.member = key;
      syncMemberFilter();
      return refreshForFilters();
    };
  });
}

/* ===================== COMMAND CENTER (review 2026-11-25) =====================
   The hero cards, then the KPI table and the CONGO tables; nothing else. The same page on every level:
   a unit head's unit, a cluster head's cluster, the group. Everything below the cards reads the
   overview section. */
const HOME_UI = {
  // The cards as numbers rather than per cent; the Compliance card's source; the KPI table's service;
  // the group page's cluster.
  num: false,
  src: "all",
  service: "admission",
  cluster: "",
};
function homeCard(title, sub, body, opts) {
  opts = opts || {};
  return (
    '<div class="hcard' +
    (opts.cls ? " " + opts.cls : "") +
    '"><div class="hcard-hd"><div class="hcard-t"><h3>' +
    title +
    "</h3>" +
    (sub ? '<div class="hsub">' + sub + "</div>" : "") +
    "</div>" +
    (opts.right ? '<div class="hcard-r">' + opts.right + "</div>" : "") +
    "</div>" +
    body +
    (opts.how
      ? '<details class="hm-how"><summary>How this is calculated</summary><p>' +
        opts.how +
        "</p></details>"
      : "") +
    "</div>"
  );
}
/* The hero cards' own controls: per cent or numbers, and, on Compliance, the source: all captures,
   Vision AI's or EMR's. Both read the counts behind the same rates. */
function homeCardBar() {
  const b = (on, num, label) =>
    '<button type="button" class="' +
    (on ? "on" : "") +
    '" aria-pressed="' +
    on +
    '" onclick="setHomeNumbers(' +
    num +
    ')">' +
    label +
    "</button>";
  return (
    '<div class="home-bar"><span class="mtd-tag" title="Unless a different date range is selected, all figures are Month-to-Date">MTD by default</span><span class="gf-lbl">Show</span><div class="seg" role="group" aria-label="Cards show">' +
    b(!HOME_UI.num, false, "%") +
    b(HOME_UI.num, true, "Numbers") +
    "</div>" +
    homeBasisSeg() +
    homePeriodSeg() +
    "</div>"
  );
}
/* Base on the Command Center (owner, 2026-12-05): the hero cards only; the tables do not read it. */
function homeBasisSeg() {
  return (
    '<span class="gf-lbl">Base</span><div class="seg" role="group" aria-label="Cards base">' +
    [
      ["adv", "Advised"],
      ["op", "OP"],
    ]
      .map(
        ([k, label]) =>
          '<button type="button" class="' +
          (BASIS === k ? "on" : "") +
          '" aria-pressed="' +
          (BASIS === k) +
          '" onclick="setHomeBasis(\'' +
          k +
          "')\">" +
          label +
          "</button>",
      )
      .join("") +
    "</div>"
  );
}
function setHomeBasis(key) {
  if (!["adv", "op"].includes(key)) return;
  const top = document.querySelector(`[onclick="setBasis('${key}',this)"]`);
  return setBasis(key, top);
}
/* Period on the Command Center (owner, 2026-12-05): only the hero cards' comparison (last month,
   quarter or year, same days) and their trend lines. It does not move the dates, so the tables keep
   the Date filter. */
function homePeriodSeg() {
  const on = gstate.period && gstate.period !== "off" ? gstate.period : "MoM";
  return (
    '<span class="gf-lbl">Period</span><div class="seg" role="group" aria-label="Cards compare with">' +
    ["MoM", "QoQ", "YoY"]
      .map(
        (p) =>
          '<button type="button" class="' +
          (on === p ? "on" : "") +
          '" aria-pressed="' +
          (on === p) +
          '" onclick="setHomePeriod(\'' +
          p +
          "')\">" +
          p +
          "</button>",
      )
      .join("") +
    "</div>"
  );
}
function setHomePeriod(val) {
  if (!["MoM", "QoQ", "YoY"].includes(val)) return;
  gstate.period = val;
  document
    .querySelectorAll("#seg-period button")
    .forEach((b) => b.classList.toggle("on", b.textContent.trim() === val));
  refreshForFilters();
}
function redrawHome() {
  rendered[state.view] = false;
  go(state.view, { noPush: true, keepScroll: true });
}
function setHomeNumbers(on) {
  HOME_UI.num = !!on;
  redrawHome();
}
function setHomeSource(src, event) {
  event?.stopPropagation?.();
  HOME_UI.src = ["emr", "vision"].includes(src) ? src : "all";
  redrawHome();
}
function homeSourceSeg() {
  return (
    '<div class="seg k-src" role="group" aria-label="Captured by">' +
    [
      ["all", "All"],
      ["vision", "Vision AI"],
      ["emr", "EMR"],
    ]
      .map(
        ([key, label]) =>
          '<button type="button" class="' +
          (HOME_UI.src === key ? "on" : "") +
          '" aria-pressed="' +
          (HOME_UI.src === key) +
          '" onclick="setHomeSource(\'' +
          key +
          "',event)\">" +
          label +
          "</button>",
      )
      .join("") +
    "</div>"
  );
}
/* A card as the controls ask for it: cfg is its per cent form, k its data, scorecard its scope's. */
function homeCardView(cfg, k, scorecard) {
  const counts = scorecard?.kpiCounts || {};
  const own = counts[k.key] || {};
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  let n = num(k.numerator),
    d = num(k.denominator),
    pn = num(k.previousNumerator),
    pd = num(k.previousDenominator),
    sn = (own.n || []).map(num);
  const sd = (own.d || []).map(num);
  let out = { ...cfg, trendCounts: { n: sn, d: sd } };
  if (k.key === "compliance") {
    out.extra = homeSourceSeg();
    if (HOME_UI.src !== "all") {
      const pick = (all, emr) =>
        all == null || emr == null
          ? null
          : HOME_UI.src === "emr"
            ? emr
            : all - emr;
      const emr = (counts.emr?.n || []).map(num);
      n = pick(n, num(k.emrNow));
      pn = pick(pn, num(k.emrPrevious));
      sn = sn.map((v, i) => pick(v, emr[i]));
      const rate = (a, b) => (a == null ? null : ratioPct(a, b));
      out = {
        ...out,
        label: cfg.label + (HOME_UI.src === "emr" ? " · EMR" : " · Vision AI"),
        currentValue: rate(n, d),
        previousValue: rate(pn, pd),
        series: sn.map((v, i) => rate(v, sd[i])),
        trendCounts: { n: sn, d: sd },
        // The target and the best hospital are the whole rate's, not one source's.
        targetApproved: false,
        target: null,
        illustrative: null,
        bestName: null,
        bestValue: null,
      };
    }
  }
  if (!HOME_UI.num) return out;
  // Numbers: the count, of what it is a share of; a target becomes the count it asks for.
  const goal = (rate) =>
    Number.isFinite(rate) && d != null ? Math.round((rate / 100) * d) : null;
  return {
    ...out,
    count: true,
    unit: "",
    label: String(out.label).replace(/ %/, ""),
    currentValue: n,
    previousValue: pn,
    series: sn,
    trendCounts: { n: sn },
    target: goal(out.target),
    targetApproved: out.targetApproved === true && d != null,
    illustrative: goal(out.illustrative),
    bestName: null,
    bestValue: null,
    displayValue:
      n == null
        ? null
        : fmtIN(n) +
          (d == null ? "" : ' <small class="k-of">of ' + fmtIN(d) + "</small>"),
  };
}
/* The KPI table's service: Admission's five KPIs, or one service's own. */
const OV_SERVICES = [
  ["admission", "Admission"],
  ["pet", "PET-CT"],
  ["ct", "CT"],
  ["mri", "MRI"],
  ["usg", "USG"],
  ["lab", "Lab"],
  ["pharm", "Pharmacy"],
].filter(([k]) => serviceShown(k));
function setOvService(key) {
  HOME_UI.service = OV_SERVICES.some(([k]) => k === key) ? key : "admission";
  redrawHome();
}
function ovServiceTabs() {
  // One service left (the first release): no picker.
  if (OV_SERVICES.length < 2) return "";
  return (
    '<div class="league-tabs ov-svc" role="group" aria-label="Service">' +
    OV_SERVICES.map(
      ([k, label]) =>
        '<button type="button" class="' +
        (HOME_UI.service === k ? "on" : "") +
        '" aria-pressed="' +
        (HOME_UI.service === k) +
        '" onclick="setOvService(\'' +
        k +
        "')\">" +
        label +
        "</button>",
    ).join("") +
    "</div>"
  );
}
/* A service's KPIs, from the counts behind its card: advised for it, and done after advice. They are
   the Advised base's; on the OP base the card counts visits, so only its own rate stands. */
function ovServiceMetrics(service) {
  const name = OV_SERVICES.find(([k]) => k === service)?.[1] || "";
  const capture = OV_METRICS[0];
  const rate = {
    key: "svcRate",
    label: (BASIS === "op" ? "OP to " : "Advised to ") + name + " conversion",
    how: name + (BASIS === "op" ? " done ÷ OPD billed" : " done ÷ advised"),
    page: "conversion",
  };
  return BASIS === "op"
    ? [capture, rate]
    : [
        capture,
        {
          key: "svcAdvice",
          label: name + " advice of captured prescriptions",
          how: name + " advised ÷ OPD captured",
          page: "advised",
        },
        rate,
        {
          key: "svcOp",
          label: "OP to " + name + " % (after advice)",
          how: name + " done after advice ÷ OPD billed",
          page: "conversion",
        },
      ];
}
function ovServiceRates(unit, metric, service) {
  const scorecard = P.units[unit.name] || {};
  const counts = scorecard.kpiCounts || {};
  const card = (key) => (scorecard.cmdKpis || []).find((c) => c.key === key);
  const own = counts[service] || {},
    cap = counts.compliance || {};
  const base = card("compliance");
  // USG has no card: its month to date is the last point of its months, when the dates are one.
  const month =
    String(P.meta.window.from).slice(0, 8) ===
      String(P.meta.window.to).slice(0, 8) &&
    String(P.meta.window.from).endsWith("-01");
  const now =
    service === "usg"
      ? month
        ? { numerator: own.n?.[12], denominator: own.d?.[12] }
        : {}
      : card(service) || {};
  const rate = (n, d, caps, bills) => {
    const [a, b] =
      metric.key === "svcAdvice"
        ? [d, caps]
        : metric.key === "svcOp"
          ? [n, bills]
          : [n, d];
    return a == null || b == null ? null : ratioPct(a, b);
  };
  return {
    now: rate(
      now.numerator,
      now.denominator,
      base?.numerator,
      base?.denominator,
    ),
    lm: rate(own.lm?.n, own.lm?.d, cap.lm?.n, cap.lm?.d),
    months: Array.from({ length: 12 }, (_, i) =>
      rate(own.n?.[11 - i], own.d?.[11 - i], cap.n?.[11 - i], cap.d?.[11 - i]),
    ),
  };
}
/* ---- Overview: the month-on-month and specialty tables (owner request 2026-11-23, from the CARE
   weekly sheets). A cluster head, the Group CEO and the MD see every hospital in their scope; a unit
   head only their own: the server sends no other. Every figure comes with the
   overview section, whose full months are one read for any date picked in the month. */
const OV_METRICS = [
  {
    key: "compliance",
    label: "Prescription capture compliance",
    how: "OPD billed visits captured ÷ OPD billed",
    benchmark: 95,
    target: "COMPLIANCE_TARGET",
    page: "compliance",
  },
  {
    key: "advice",
    label: "Admission advice of captured prescriptions",
    how: "Admission advised ÷ OPD captured",
    benchmark: 9,
    target: "ADVISED_TARGET",
    page: "advised",
  },
  {
    key: "conversion",
    label: "Advice to IP conversion",
    how: "Admitted out of advice ÷ advised",
    benchmark: 80,
    target: "ADVISED_TO_IP_TARGET",
    page: "conversion",
  },
  {
    key: "opipEr",
    label: "OP to IP % with ER",
    how: "HIS admissions (dialysis excluded) ÷ OPD billed",
    benchmark: 11,
    target: "OPIP_TARGET",
    page: "conversion",
  },
  {
    key: "opipAdmitting",
    label: "OP to IP % without non-admitting specialties",
    how: "Admissions in admitting specialties, ER kept (dialysis and OPP out) ÷ OPD billed less non-admitting specialties",
    benchmark: null,
    target: null,
    page: "conversion",
  },
  {
    key: "opipNoEr",
    label: "OP to IP % without ER",
    how: "Admissions in admitting specialties, less ER admissions (those with an ER number) not advised in OPD in the same department in the 45 days before (dialysis and OPP out) ÷ OPD billed less non-admitting specialties",
    benchmark: 8,
    target: null,
    page: "conversion",
  },
];
/* Against a metric's target (owner, 2026-12-05): at or above it green, up to 10% below it (at least
   90% of the target) amber, further below red. No target, or no figure: no colour. */
function ovBand(v, target) {
  if (v == null || !Number.isFinite(v) || target == null) return "";
  return v >= target ? " ov-ok" : v >= target * 0.9 ? " ov-amber" : " ov-red";
}
const OV_PCT = (v) =>
  v == null || !Number.isFinite(v)
    ? '<span class="ov-na" title="Not available">—</span>'
    : octaPctText(v);
/* A date range as a column head: "1–22 Nov", "Oct" for a whole month; a year the page's dates are not
   in is named. */
function ovRange(from, to) {
  const a = dpParse(from),
    b = dpParse(to);
  const year = Number(String(P.meta.window.to).slice(0, 4));
  const month = (d) =>
    MON3[d.getMonth()] +
    (d.getFullYear() === year ? "" : " " + String(d.getFullYear()).slice(2));
  const last = new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate();
  if (from === to) return b.getDate() + " " + month(b);
  if (a.getMonth() !== b.getMonth() || a.getFullYear() !== b.getFullYear())
    return a.getDate() + " " + month(a) + " – " + b.getDate() + " " + month(b);
  return a.getDate() === 1 && b.getDate() === last
    ? month(b)
    : a.getDate() + "–" + b.getDate() + " " + month(b);
}
/* The picked dates are this month to date (review 2026-12-02): columns read MTD and LMTD. */
function ovIsMtd(from, to) {
  if (!from || !to) return false;
  const end = new Date(
    Number(to.slice(0, 4)),
    Number(to.slice(5, 7)),
    0,
  ).getDate();
  return (
    from === to.slice(0, 8) + "01" &&
    Number(to.slice(8, 10)) < end &&
    String(DP_TODAY || "").slice(0, 7) === to.slice(0, 7)
  );
}
/* A column head: MTD / LMTD for this month to date, else the dates. */
function ovHead(from, to, key) {
  const w = P.meta.window;
  if (ovIsMtd(w.from, w.to)) return key === "cur" ? "MTD" : "LMTD";
  return ovRange(from, to);
}
/* The same date a month before, as the server shifts it (engine.ts shiftMonth). */
function ovMonthBefore(iso) {
  const d = dpParse(iso);
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const t = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  const tEnd = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  const day = d.getDate() === end ? tEnd : Math.min(d.getDate(), tEnd);
  const two = (n) => String(n).padStart(2, "0");
  return t.getFullYear() + "-" + two(t.getMonth() + 1) + "-" + two(day);
}
/* The hospitals a Home level shows: the hospital, the cluster's (or the one picked), or every one the
   user holds, narrowed by the group page's cluster choice. */
function ovUnits(view) {
  const all = P.scope.units;
  if (view === "command") {
    const own = all.filter((u) => u.name === ACTIVE_UNIT);
    return own.length ? own : all;
  }
  const cluster = view === "cluster" ? ACTIVE_CLUSTER : HOME_UI.cluster;
  if (!cluster) return all;
  const def = (CLUSTER_DEFS || []).find((c) => c.name === cluster);
  const inCluster = all.filter((u) => def?.units?.includes(u.name));
  return inCluster.length || view === "cluster" ? inCluster : all;
}
/* COPC's admissions are Banjara Hills': only its own prescription capture is a row of its own. */
const OV_PARENT = { copc: "banjara" };
function ovKeys(units) {
  return new Set(units.map((u) => u.unitId));
}
function ovRolled(unit, keys) {
  return !!OV_PARENT[unit.unitId] && keys.has(OV_PARENT[unit.unitId]);
}
/* Capture's rows: Banjara Hills' own page shows COPC beside it, when its own capture may be read. */
function ovCaptureUnits(units, keys) {
  const own = P.overview?.rates?.compliance || {};
  return units.flatMap((u) => [
    u,
    ...Object.entries(OV_PARENT)
      .filter(
        ([kid, parent]) => parent === u.unitId && !keys.has(kid) && own[kid],
      )
      .map(([kid]) => ({ unitId: kid, name: "COPC Banjara" })),
  ]);
}
function ovTarget(metric, units) {
  const saved = metric.target
    ? approvedRuleConfig("", units)[metric.target]
    : null;
  return Number.isFinite(saved)
    ? { value: saved * 100, approved: true }
    : { value: metric.benchmark, approved: false };
}
/* A hospital's rates for one metric: now, the same days last month, then 12 months newest first. COPC
   has its own capture; everything else of it is Banjara Hills'. The OP to IP rates without ER and
   without non-admitting specialties follow the Conversion page's rules (owner, 2026-12-02). */
function ovRates(unit, metric) {
  const r = P.overview?.rates?.[metric.key]?.[unit.unitId] || {};
  return {
    now: r.cur ?? null,
    lm: r.lm ?? null,
    months: Array.from({ length: 12 }, (_, i) => r["m" + i] ?? null),
  };
}
const OV_READS = {
  specialties: "overviewSpecialties",
  rates: "overviewRates",
  capture: "overviewCapture",
};
function ovState(key) {
  const u = P.meta.unavailable || {};
  const why = u[OV_READS[key]];
  // The whole read ran out of time: the route answers under "overview" (data-routes.ts), and the
  // tables are not ready however much of an older answer is held (CTI showed dashes, 2026-12-07).
  const whole = u.overview || u["section:overview"];
  if (
    P.overview &&
    !why &&
    !whole &&
    (key !== "specialties" || P.overview.specialties)
  )
    return { ready: true };
  if (P.meta.sourceStatus === "source_unavailable")
    return { reason: "The figures could not be read." };
  if (why?.reason && why.reason !== "Not available")
    return { reason: why.reason };
  // Being asked again while the server reads it in the background (runtime.js fillUntil): loading.
  if ((why || whole) && window.OCTA?.filling?.("section:overview"))
    return { loading: true };
  if (why || whole || window.OCTA?.hasProblem?.("section:overview"))
    return { reason: "did not load", retry: true };
  return { loading: true };
}
function ovRetry() {
  for (const key of [
    "overview",
    "section:overview",
    ...Object.values(OV_READS),
  ])
    if (P.meta.unavailable) delete P.meta.unavailable[key];
  if (!window.OCTA?.retryProblem?.("section:overview"))
    window.OCTA?.loadSection?.("overview");
  redrawHome();
}
function setOvCluster(name) {
  HOME_UI.cluster = name;
  redrawHome();
}
/* The group page's cluster choice, over both tables. */
function ovClusterPick(view) {
  if (view !== "group" || (CLUSTER_DEFS || []).length < 2) return "";
  const on = HOME_UI.cluster || "";
  const btn = (name, label) =>
    '<button type="button" class="' +
    (on === name ? "on" : "") +
    '" aria-pressed="' +
    (on === name) +
    '" onclick="setOvCluster(\'' +
    octaText(octaArg(name)) +
    "')\">" +
    octaText(label) +
    "</button>";
  return (
    '<div class="seg ov-cl" role="group" aria-label="Cluster">' +
    btn("", "All hospitals") +
    CLUSTER_DEFS.map((c) => btn(c.name, c.name)).join("") +
    "</div>"
  );
}
/* A hospital's name opens its own scorecard where the page holds several. */
function ovUnitName(unit, many) {
  return many && window.OCTA?.permitted?.("command") !== false
    ? '<button type="button" class="lnk" onclick="drillUnit(\'' +
        octaText(octaArg(unit.name)) +
        "')\">" +
        octaText(unit.label || unit.name) +
        "</button>"
    : octaText(unit.label || unit.name);
}
/* A capture row's name: Banjara IP and Banjara COPC where both rows show, else the hospital's own. */
const OV_SPLIT_NAMES = { banjara: "Banjara IP", copc: "Banjara COPC" };
function ovCaptureName(unit, rows, link) {
  const parent = OV_PARENT[unit.unitId] || unit.unitId;
  const split =
    OV_SPLIT_NAMES[unit.unitId] &&
    rows.some((r) => r.unitId === parent) &&
    rows.some((r) => OV_PARENT[r.unitId] === parent);
  if (!split) return ovUnitName(unit, link);
  const home = P.scope.units.find((x) => x.unitId === parent) || unit;
  return ovUnitName({ ...home, label: OV_SPLIT_NAMES[unit.unitId] }, link);
}
/* Table 1: each main KPI by hospital, month on month. */
function homeMomCard(view) {
  const units = ovUnits(view);
  const keys = ovKeys(units);
  const many = units.length > 1;
  const link = many || view !== "command";
  const w = P.meta.window;
  const labels = (P.meta.monthLabels || []).slice(0, 12).reverse();
  const heads = [
    ovHead(w.from, w.to, "cur"),
    ovHead(ovMonthBefore(w.from), ovMonthBefore(w.to), "prev"),
    ...labels,
  ];
  const headTips = [
    ovRange(w.from, w.to),
    ovRange(ovMonthBefore(w.from), ovMonthBefore(w.to)),
  ];
  const service = HOME_UI.service;
  const metrics =
    service === "admission" ? OV_METRICS : ovServiceMetrics(service);
  const body = metrics
    .map((m) => {
      // COPC is a hospital row only where it stands alone: capture.
      const rows =
        m.key === "compliance"
          ? ovCaptureUnits(units, keys)
          : units.filter((u) => !ovRolled(u, keys));
      const t = m.benchmark == null ? { value: null } : ovTarget(m, units);
      // Each hospital row opens its specialties, each specialty its doctors (owner 2026-12-07).
      const drills = rows.map((u) => ovKpiDrill(m, u, t));
      const span = drills.reduce((n, d) => n + d.rows.length, rows.length);
      return rows
        .map((u, i) => {
          const r = m.key.startsWith("svc")
            ? ovServiceRates(u, m, service)
            : ovRates(u, m);
          // Banjara Hills is one name, COPC in it; capture alone is split, as Banjara IP and
          // Banjara COPC, both opening Banjara Hills (owner 2026-12-07).
          const name =
            m.key === "compliance"
              ? ovCaptureName(u, rows, link)
              : ovUnitName(u, link);
          const cell = (v, cls) =>
            '<td class="num' +
            (cls || "") +
            ovBand(v, t.value) +
            '">' +
            OV_PCT(v) +
            "</td>";
          return (
            "<tr" +
            (i === 0 ? ' class="ov-first"' : "") +
            ">" +
            (i === 0
              ? '<th scope="rowgroup" class="ov-m" rowspan="' +
                span +
                '"><button type="button" class="lnk" onclick="navTo(\'' +
                m.page +
                "')\">" +
                octaText(m.label) +
                "</button>" +
                (t.value == null
                  ? ""
                  : '<span class="ov-t">' +
                    (t.approved ? "Target " : "Benchmark ") +
                    octaPctText(t.value) +
                    " and above</span>") +
                '<span class="hsub">' +
                octaText(m.how) +
                "</span></th>"
              : "") +
            '<th scope="row" class="ov-u">' +
            drills[i].button +
            name +
            "</th>" +
            cell(r.now, " ov-now") +
            cell(r.lm, " ov-lm") +
            r.months.map((v) => cell(v)).join("") +
            "</tr>" +
            drills[i].rows.join("")
          );
        })
        .join("");
    })
    .join("");
  const states = [
    ["Advice, conversion and OP to IP", ovState("rates")],
    ["Prescription capture", ovState("capture")],
  ];
  const loading = states.every(([, st]) => st.loading);
  // A read that is not in yet, or failed, says so under the table, never as a figure.
  const waiting = loading
    ? '<div class="hm-empty">Loading the figures…</div>'
    : states
        .filter(([, st]) => !st.ready)
        .map(
          ([name, st]) =>
            '<div class="hm-empty">' +
            name +
            (st.retry
              ? ': some figures did not load. <button type="button" class="lnk" onclick="ovRetry()">Retry</button>'
              : ": " + (st.loading ? "loading…" : octaText(st.reason))) +
            "</div>",
        )
        .join("");
  const hasPair = units.some((u) =>
    Object.values(OV_PARENT).includes(u.unitId),
  );
  return homeCard(
    many
      ? "Main KPIs by hospital, month on month"
      : "Main KPIs, month on month",
    "green = at or above target · amber = up to 10% below · red = more than 10% below · earlier months as on today",
    '<div class="tbl-wrap ov-wrap"><table class="tbl no-sort ov-mom"><thead><tr><th scope="col">Metric</th><th scope="col">Unit</th>' +
      heads
        .map(
          (h, i) =>
            '<th scope="col" class="num' +
            (i === 0 ? " ov-now" : i === 1 ? " ov-lm" : "") +
            '"' +
            (headTips[i] && headTips[i] !== h
              ? ' title="' + octaText(headTips[i]) + '"'
              : "") +
            ">" +
            octaText(h) +
            "</th>",
        )
        .join("") +
      "</tr></thead><tbody>" +
      body +
      "</tbody></table></div>" +
      waiting,
    {
      cls: "ov-card",
      right: ovExcelButton() + ovClusterPick(view),
      how:
        (service === "admission"
          ? ""
          : "A service's advice and conversion are patients advised it on a captured prescription, and billed for it inside the saved window. ") +
        "The first column is the dates picked at the top; the second the same dates a month before; then each full month. Rates are counted as on today, so a recent month's conversion still rises as advised patients are admitted. A target approved in Settings is used; until one is, the benchmark on the CARE sheet." +
        (hasPair
          ? " Banjara Hills includes COPC, whose admissions are Banjara's: only prescription capture is split, as Banjara IP and Banjara COPC."
          : "") +
        " A dash means the hospital has no captured or HIS data for those dates, and a hospital's first month is part of a month: OP to IP counts it from the first day it has both OPD bills and admissions. The non-admitting specialties are anaesthesiology, clinical psychology, dental, dermatology, dietetics, endocrinology, interventional radiology, nuclear medicine, physiotherapy and psychiatry: their OPD bills and admissions are left out of both rates below OP to IP with ER. Without ER also leaves out an ER admission (one with an ER number, whatever its admission type) unless the same patient was advised admission in OPD by a doctor of the same department in the 45 days before, as on the Conversion page and in Power BI." +
        (service === "admission"
          ? " ▸ before a hospital opens its specialties, and ▸ before a specialty its doctors, each read when opened. Specialty and doctor are the doctor master's (care.doc), as on the department tables: an OPD bill counts under its billing doctor, a capture and its advice under the consulting doctor, an admission under the admitting doctor; doctors the master does not map are on (unmapped). Each row's rate is its own counts divided, so the counts of the rows under a hospital add up to the hospital's, never the rates. A dash on a specialty or doctor means there is nothing to divide by there: a doctor who admits but has no OPD bills of his own has no OP to IP, and one with no captures has no advice. Every metric splits this way; the ER rule of OP to IP without ER is the hospital's (same patient and department), applied before the admission is put under its doctor."
          : ""),
    },
  );
}
/* Table 2: OP billed to admission by specialty and hospital, the last full month against the dates picked. */
const OV_LISTS = {
  billed: ["billedVisits", "OPD billed", {}],
  captured: ["captured", "OPD captured", { pageCohort: "all" }],
  advised: ["advised", "Advised", { pageCohort: "all" }],
  admitted: ["admitted", "Admitted out of advice", {}],
};
let OV_SCOPES = [];
function ovOpen(i) {
  const s = OV_SCOPES[i];
  if (!s) return;
  const [kind, title, extra] = OV_LISTS[s.what];
  return window.octaList?.(kind, {
    ...extra,
    ...s.scope,
    title: title + " · " + s.scope.deptLabel + " · " + s.scope.unit,
    sub: ovRange(s.scope.from, s.scope.to),
  });
}
const OV_COUNTS = [
  "billed",
  "captured",
  "advised",
  "admitted",
  "his",
  "matched",
];
const ovBlank = () => ({
  billed: 0,
  captured: 0,
  advised: 0,
  admitted: 0,
  his: 0,
  matched: 0,
});
function ovAdd(a, b) {
  for (const k of OV_COUNTS)
    a[k] = a[k] == null || b[k] == null ? null : a[k] + b[k];
  return a;
}
/* unit key → line key → {prev, cur} counts and the source department names each came from. */
function ovIndex() {
  const out = {};
  for (const r of P.overview.specialties.rows || []) {
    const [
      unit,
      line,
      department,
      p,
      billed,
      captured,
      advised,
      admitted,
      his,
      // Billed visits with a matching capture: Capture % = matched ÷ billed (review 2026-12-01).
      matched,
    ] = r;
    const cell = ((out[unit] = out[unit] || {})[line] = out[unit][line] || {
      prev: ovBlank(),
      cur: ovBlank(),
      departments: [],
    });
    ovAdd(cell[p], {
      billed,
      captured,
      advised,
      admitted,
      his,
      matched: matched ?? null,
    });
    if (!cell.departments.includes(department))
      cell.departments.push(department);
  }
  return out;
}
/* One table row's cells: each measure for the last full month, then for the dates picked. */
/* The CONGO table's rates against the same targets as the month-on-month table (owner, 2026-12-05):
   capture, advice, conversion, and OP to IP with ER (admitted in HIS ÷ billed). Set per draw. */
let OV_SPEC_TARGETS = {};
const OV_SPEC_RATES = {
  "matched/billed": "compliance",
  "advised/captured": "advice",
  "admitted/advised": "conversion",
  "his/billed": "opipEr",
};
function ovSpecTargets(units) {
  OV_SPEC_TARGETS = {};
  for (const [rate, key] of Object.entries(OV_SPEC_RATES)) {
    const m = OV_METRICS.find((x) => x.key === key);
    if (m) OV_SPEC_TARGETS[rate] = ovTarget(m, units).value;
  }
}
function ovCells(v, scope, flags) {
  const mark = (html, why) =>
    why
      ? html
          .replace('class="num', 'class="num ov-flagged')
          .replace(
            "</td>",
            ' <span class="ov-flag" aria-hidden="true">▼</span></td>',
          )
          .replace("<td ", '<td title="' + octaText(why) + '" ')
      : html;
  const wins = P.overview.specialties.windows;
  const win = (p) => wins.find((x) => x.key === p) || {};
  const count = (k, p) => {
    const n = v[p][k];
    const cls = '<td class="num' + (p === "cur" ? " ov-now" : "") + '">';
    if (n == null) return cls + OV_PCT(null) + "</td>";
    if (
      !n ||
      !scope ||
      !OV_LISTS[k] ||
      window.OCTA_PROFILE?.patientDetail === false
    )
      return cls + fmtIN(n) + "</td>";
    OV_SCOPES.push({
      what: k,
      scope: { ...scope, from: win(p).from, to: win(p).to },
    });
    return (
      cls +
      '<button type="button" class="lv-num" onclick="ovOpen(' +
      (OV_SCOPES.length - 1) +
      ')" title="Open the patients behind this figure">' +
      fmtIN(n) +
      "</button></td>"
    );
  };
  const rate = (a, b, p) =>
    '<td class="num ov-r' +
    (p === "cur" ? " ov-now" : "") +
    ovBand(ratioPct(v[p][a], v[p][b]), OV_SPEC_TARGETS[a + "/" + b]) +
    '">' +
    OV_PCT(ratioPct(v[p][a], v[p][b])) +
    "</td>";
  const both = (f) => f("prev") + f("cur");
  // Only a hospital's or specialty's own row is marked, never a total.
  const flagged = (html, p, kind, a, b) =>
    p === "cur" && flags ? mark(html, ovFlag(v, kind, a, b, flags.avg)) : html;
  const c = (k) => both((p) => flagged(count(k, p), p, "count", k));
  const r = (a, b) => both((p) => flagged(rate(a, b, p), p, "rate", a, b));
  return (
    c("billed") +
    c("captured") +
    r("matched", "billed") +
    c("advised") +
    r("advised", "captured") +
    c("admitted") +
    r("admitted", "advised") +
    c("his") +
    r("his", "billed")
  );
}
const OV_HEADS = [
  "OP billed",
  "OP captured",
  "Capture %",
  "Advice",
  "Advice %",
  "Admitted out of advice",
  "Converted %",
  "Admitted in HIS",
  "OP to IP %",
];
function ovTable(first, second, body) {
  const wins = P.overview.specialties.windows;
  const name = (p) => {
    const x = wins.find((y) => y.key === p);
    return x ? ovHead(x.from, x.to, p) : "";
  };
  return (
    '<div class="tbl-wrap ov-wrap"><table class="tbl no-sort ov-spec"><thead><tr><th scope="col" rowspan="2">' +
    first +
    '</th><th scope="col" rowspan="2">' +
    second +
    "</th>" +
    OV_HEADS.map(
      (h) => '<th scope="colgroup" colspan="2" class="ov-g">' + h + "</th>",
    ).join("") +
    "</tr><tr>" +
    OV_HEADS.map(
      () =>
        '<th scope="col" class="num">' +
        octaText(name("prev")) +
        '</th><th scope="col" class="num ov-now">' +
        octaText(name("cur")) +
        "</th>",
    ).join("") +
    "</tr></thead><tbody>" +
    body +
    "</tbody></table></div>" +
    '<div class="ov-legend"><span class="ov-flag">▼</span> Red: more than 20% below the hospitals\' average for that specialty (its total row), or down more than 15% on the previous column. Rows with fewer than ' +
    OV_FLAG_MIN_BILLED +
    " OPD billed are not marked.</div>"
  );
}
/* Highlight rules (review 2026-12-02): a cell for the picked dates is red when it is more than 20%
   (relative) below the block's pooled average, or down more than 15% on the previous column. A row
   with fewer than 30 OPD billed is too small to mark. Counts are compared with the previous column only
   when both are like for like (MTD against LMTD, or whole months). */
const OV_FLAG_MIN_BILLED = 30;
const OV_FLAG_BELOW_AVG = 0.2;
const OV_FLAG_DROP = 0.15;
function ovFlag(v, kind, a, b, avg) {
  const wins = P.overview.specialties.windows || [];
  const cur = wins.find((x) => x.key === "cur"),
    prev = wins.find((x) => x.key === "prev");
  const rate = (p) => ratioPct(v[p][a], v[p][b]);
  const value = kind === "rate" ? rate("cur") : v.cur[a];
  if (!Number.isFinite(value)) return null;
  if (!((v.cur.billed ?? 0) >= OV_FLAG_MIN_BILLED)) return null;
  const why = [];
  if (kind === "rate" && avg) {
    const mean = ratioPct(avg[a], avg[b]);
    if (
      Number.isFinite(mean) &&
      mean > 0 &&
      value < mean * (1 - OV_FLAG_BELOW_AVG)
    )
      why.push("more than 20% below the average " + octaPctText(mean));
  }
  const whole = (w) => {
    if (!w) return false;
    const end = new Date(
      Number(w.to.slice(0, 4)),
      Number(w.to.slice(5, 7)),
      0,
    ).getDate();
    return w.from.slice(8) === "01" && Number(w.to.slice(8)) === end;
  };
  const alike = ovIsMtdLike(cur, prev) || (whole(cur) && whole(prev));
  const before = kind === "rate" ? rate("prev") : v.prev[a];
  if (
    (kind === "rate" || alike) &&
    (v.prev.billed ?? 0) >= OV_FLAG_MIN_BILLED &&
    Number.isFinite(before) &&
    before > 0 &&
    value < before * (1 - OV_FLAG_DROP)
  )
    why.push(
      "down more than 15% on " +
        (kind === "rate" ? octaPctText(before) : fmtIN(before)),
    );
  return why.length ? why.join("; ") : null;
}
/* The server compares a month to date with the same dates a month before. */
function ovIsMtdLike(cur, prev) {
  return (
    !!cur &&
    !!prev &&
    cur.from.slice(8) === "01" &&
    prev.from === ovMonthBefore(cur.from) &&
    prev.to === ovMonthBefore(cur.to)
  );
}
/* A block: its name over its rows, then its total when it has several rows. With peers (a row per
   hospital), the total is the average a row is held against. */
function ovBlock(name, rows, totalLabel, peers) {
  const total = rows.reduce(
    (t, r) => ({ prev: ovAdd(t.prev, r.v.prev), cur: ovAdd(t.cur, r.v.cur) }),
    { prev: ovBlank(), cur: ovBlank() },
  );
  const avg = peers && rows.length > 1 ? total.cur : null;
  // A hospital's specialty row opens its doctors (owner 2026-12-07); they sit inside the block.
  const drills = rows.map((r) =>
    r.drill ? ovSpecDrill(r) : { button: "", rows: [] },
  );
  const span = drills.reduce((n, d) => n + d.rows.length, rows.length);
  return (
    rows
      .map(
        (r, i) =>
          "<tr" +
          (i === 0 ? ' class="ov-first"' : "") +
          ">" +
          (i === 0
            ? '<th scope="rowgroup" class="ov-m" rowspan="' +
              span +
              '">' +
              name +
              "</th>"
            : "") +
          '<th scope="row" class="ov-u">' +
          drills[i].button +
          r.name +
          "</th>" +
          ovCells(r.v, r.scope, { avg }) +
          "</tr>" +
          drills[i].rows.join(""),
      )
      .join("") +
    (rows.length > 1
      ? '<tr class="ov-total"><th scope="row" colspan="2">' +
        octaText(totalLabel || "Total") +
        "</th>" +
        ovCells(total, null) +
        "</tr>"
      : "")
  );
}
function homeSpecialtyCards(view) {
  const st = ovState("specialties");
  const title = "CONGO specialties by hospital";
  if (!st.ready) {
    if (st.loading) window.OCTA?.loadSection?.("overview");
    return homeCard(
      title,
      "",
      '<div class="hm-empty">' +
        (st.loading
          ? "Loading the specialty figures…"
          : st.retry
            ? 'The specialty figures did not load. <button type="button" class="lnk" onclick="ovRetry()">Retry</button>'
            : octaText(st.reason)) +
        "</div>",
      { cls: "ov-card" },
    );
  }
  const sp = P.overview.specialties;
  const index = ovIndex();
  const scoped = ovKeys(ovUnits(view));
  const units = sp.units
    .filter((u) => scoped.has(u.key))
    .map((u) => ({
      key: u.key,
      unitId: u.key,
      name: P.scope.units.find((x) => x.unitId === u.key)?.name || u.label,
    }));
  const many = units.length > 1;
  ovSpecTargets(ovUnits(view));
  const none = { prev: ovBlank(), cur: ovBlank(), departments: [] };
  const of = (u, l) => index[u.key]?.[l.key] || none;
  const scopeOf = (u, l) => {
    const d = of(u, l).departments;
    // A list narrows by one source department: a line holding two names opens none.
    return d.length === 1 ? { unit: u.name, deptLabel: d[0] } : null;
  };
  const row = (u, l, name) => ({
    name,
    v: of(u, l),
    scope: scopeOf(u, l),
    drill: { hospital: u.key, line: l.key, unit: u.name },
  });
  const congo = sp.lines.filter((l) => l.group === "congo");
  const other = sp.lines.filter((l) => l.group === "other");
  const byUnit = (lines) =>
    lines
      .map((l) =>
        ovBlock(
          octaText(l.label),
          units.map((u) => row(u, l, ovUnitName(u, true))),
          l.label + " total",
          true,
        ),
      )
      .join("");
  const held = (u, l) =>
    OV_COUNTS.some((k) => of(u, l).prev[k] || of(u, l).cur[k]);
  const congoBody = many
    ? byUnit(congo)
    : units
        .map((u) =>
          ovBlock(
            ovUnitName(u, view !== "command"),
            congo.map((l) => row(u, l, octaText(l.label))),
            "CONGO total",
          ),
        )
        .join("");
  // Obstetrics & gynaecology ranks hospitals as the CONGO lines do; surgery is a block per hospital,
  // whose specialties differ. One hospital: every other specialty it has, in one block.
  const blocks = (lines) =>
    units
      .map((u) => {
        const kept = lines.filter((l) => held(u, l));
        return kept.length
          ? ovBlock(
              ovUnitName(u, many || view !== "command"),
              kept.map((l) => row(u, l, octaText(l.label))),
              many ? u.name + " total" : "Other specialties total",
            )
          : "";
      })
      .join("");
  const how =
    "OP billed, captured and admitted in HIS count each doctor's department from the doctor master (care.doc), as the department tables do; dialysis admissions are left out. Capture % = billed visits with a capture for the same patient, date and doctor ÷ billed, so it never passes 100%. Advice % = advised ÷ captured. Converted % = admitted out of advice ÷ advised. OP to IP % = admitted in HIS ÷ OP billed. OP to IP % can pass 100% when a patient is admitted without an OPD bill in that department and window. Click a count for its patients; admitted in HIS has no patient list. ▸ before a hospital's specialty opens its doctors, read when opened: the same counts by doctor (care.doc names), so they add up to the specialty's row; (unmapped) holds the doctors the master does not name." +
    (units.some((u) => Object.values(OV_PARENT).includes(u.key))
      ? " COPC is counted with Banjara Hills."
      : "");
  const masked = (sp.rows || []).some((r) => r[4] === null);
  const bands =
    " Rates are green at or above target (the same targets as the month-on-month table; OP to IP % uses OP to IP with ER), amber up to 10% below it, red further below.";
  const card = (name, sub, first, second, body, right) =>
    body
      ? homeCard(
          name,
          sub +
            (masked
              ? " · OP billed and captured are not shown: they include COPC, which isn't among your units"
              : ""),
          ovTable(first, second, body),
          { cls: "ov-card", right: ovExcelButton() + right, how: how + bands },
        )
      : "";
  const click = "click a count for its patients";
  return many
    ? card(title, click, "Specialty", "Unit", congoBody, ovClusterPick(view)) +
        card(
          "Obstetrics & gynaecology by hospital",
          click,
          "Specialty",
          "Unit",
          byUnit(other.filter((l) => l.by === "unit")),
          "",
        ) +
        card(
          "General and GI surgery by hospital",
          click,
          "Unit",
          "Specialty",
          blocks(other.filter((l) => l.by === "specialty")),
          "",
        )
    : card("CONGO specialties", click, "Unit", "Specialty", congoBody, "") +
        card(
          "Other specialties",
          click,
          "Unit",
          "Specialty",
          blocks(other),
          "",
        );
}
/* ---- Excel download of a Command Center table (owner request 2026-12-07: Main KPI and CONGO tables).
   The file holds what the table shows, with the page's filters on top: the rows open on screen (a
   hospital's specialties or a specialty's doctors only when opened), numbers as numbers, per cents as
   per cents. Made in the browser by runtime.js; aggregate figures only, no patient rows. */
function ovExcelButton() {
  return window.OCTA?.canExport?.()
    ? '<button type="button" class="mx-action ov-xls" onclick="ovExcel(this)" title="Download this table as an Excel file">⬇ Excel</button>'
    : "";
}
function ovExcelValue(text) {
  const t = String(text || "")
    .split("\n")
    .map((l) => l.replace(/^[\s▸▾►▼]+/, "").trim())
    .filter(Boolean)
    .join(" · ");
  if (t === "" || t === "—" || t === "-") return null;
  let m = t.match(/^(-?[\d,]+(?:\.\d+)?)\s?%$/);
  if (m) return { pct: Number(m[1].replace(/,/g, "")) / 100 };
  m = t.match(/^₹?\s?(-?[\d,]+(?:\.\d+)?)$/);
  if (m) return Number(m[1].replace(/,/g, ""));
  return t;
}
/* A table's rows as a grid, a header cell spanning rows or columns written once and merged. */
function ovExcelGrid(table) {
  const grid = [],
    merges = [];
  const taken = new Set();
  const trs = [...table.querySelectorAll("tr")].filter(
    (tr) => tr.offsetParent !== null || !tr.closest("tbody"),
  );
  trs.forEach((tr, r) => {
    grid[r] = grid[r] || [];
    let c = 0;
    for (const cell of tr.cells) {
      while (taken.has(r + ":" + c)) c++;
      const rs = Math.max(1, cell.rowSpan || 1),
        cs = Math.max(1, cell.colSpan || 1);
      grid[r][c] = ovExcelValue(cell.innerText);
      if (rs > 1 || cs > 1) merges.push([r, c, r + rs - 1, c + cs - 1]);
      for (let i = 0; i < rs; i++)
        for (let j = 0; j < cs; j++) taken.add(r + i + ":" + (c + j));
      c += cs;
    }
  });
  const headRows = table.tHead ? table.tHead.rows.length : 1;
  return { grid, merges, headRows };
}
function ovExcel(btn) {
  const card = btn?.closest?.(".hcard");
  const table = card?.querySelector("table");
  if (!table) return;
  const title = card.querySelector("h3")?.textContent?.trim() || "Table";
  const { grid, merges, headRows } = ovExcelGrid(table);
  const filters = [
    document.getElementById("dp-trigger")?.textContent?.trim(),
    "Unit: " +
      (document
        .getElementById("f-unit")
        ?.selectedOptions?.[0]?.textContent?.trim() || "All units"),
    payorGroupsOn(state.view) ? "Payor: " + (gstate.payor || "All") : "",
    state.view === "payorwise"
      ? "Payor: " + PW_SHOW.map((i) => PW_SIDES[i]).join(", ")
      : "",
    state.view === "payorwise" && pwDepts().length
      ? "Department: " + pwDepts().join(", ")
      : "",
    state.view === "payorwise" && pwDocs().length
      ? "Doctor: " + pwDocs().join(", ")
      : "",
    "Specialty: " + (CONV_SPEC.congo ? "CONGO" : "All"),
    CONV_SPEC.adm && CONV_SPEC.adm !== "All" ? CONV_SPEC.adm : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const top = [[title], [filters], []];
  const today = new Date().toLocaleDateString("en-CA", {
    timeZone: "Asia/Kolkata",
  });
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  try {
    window.OCTA.saveTableXlsx("octa-" + slug + "-" + today + ".xlsx", {
      sheet: title,
      rows: [...top, ...grid],
      headRows: top.length + headRows,
      merges: merges.map(([r0, c0, r1, c1]) => [
        r0 + top.length,
        c0,
        r1 + top.length,
        c1,
      ]),
    });
  } catch (e) {
    btn.textContent = "⬇ Excel (failed)";
    btn.title = String(e?.message || e);
  }
}
/* ---- Doctor drill-down (owner request 2026-12-07). A Main KPIs hospital row opens its specialties,
   and a specialty its doctors; a CONGO table row opens its doctors. Each level is read only when it is
   opened, with the page's filters, for a hospital the page already shows (the server checks the
   viewer's hospitals). Doctor and specialty names are the doctor master's (care.doc), as on the
   department tables. A rate is its counts added, then divided, never an average of rates. */
let OV_DRILL_P = null;
let OV_DRILL = new Map();
let OV_DRILL_OPEN = new Set();
let OV_DRILL_IDS = [];
function ovDrillFresh() {
  if (OV_DRILL_P === P) return;
  OV_DRILL_P = P;
  OV_DRILL = new Map();
  OV_DRILL_OPEN = new Set();
}
/* A drill read that ran out of time is handed to the backfill on the server, so asking again a little
   later finds more of it: asked again this many times, this far apart, as a page's own tables are
   (runtime.js fillUntil), saying "still loading" meanwhile; "did not load" only after the last. */
const ovDrillTries = () =>
  typeof window.OCTA_FILL_TRIES === "number" ? window.OCTA_FILL_TRIES : 18;
const ovDrillWait = () =>
  typeof window.OCTA_FILL_MS === "number" ? window.OCTA_FILL_MS : 10000;
/* One read per row and level, kept for the payload on screen. */
function ovDrillRead(params) {
  ovDrillFresh();
  const key = JSON.stringify(params);
  const seen = OV_DRILL.get(key);
  if (seen) return seen;
  const e = { key, loading: true, tries: 0 };
  OV_DRILL.set(key, e);
  const p = P;
  const mine = () => p === P && OV_DRILL.get(key) === e;
  const ask = () =>
    Promise.resolve()
      .then(() => window.OCTA.overviewDrill(params))
      .then(
        (res) => {
          const d = res?.patch?.overviewDrill;
          const why = res?.unavailable?.overviewDrill;
          // Rows of the first part (the picked dates, last month) show; the months are asked again.
          if (d) e.data = d;
          if (d && !d.partial) return "done";
          if (!d && why && why !== "Not available") {
            e.reason = why;
            return "done";
          }
          return "again";
        },
        () => "again",
      )
      .then((next) => {
        if (!mine()) return;
        e.tries++;
        const more = next === "again" && e.tries <= ovDrillTries();
        e.loading = more && !e.data;
        e.still = more;
        e.retry = next === "again" && !more && !e.data;
        if (more) setTimeout(() => mine() && ask(), ovDrillWait());
        if (document.querySelector("[data-ovd]")) redrawHome();
        else for (const k of Object.keys(rendered)) rendered[k] = false;
      });
  ask();
  return e;
}
function ovDrillToggle(i) {
  const id = OV_DRILL_IDS[i];
  if (!id) return;
  ovDrillFresh();
  if (OV_DRILL_OPEN.has(id)) OV_DRILL_OPEN.delete(id);
  else OV_DRILL_OPEN.add(id);
  redrawHome();
}
function ovDrillRetry(i) {
  const key = OV_DRILL_IDS[i];
  if (key) OV_DRILL.delete(key);
  redrawHome();
}
/* The expand control before a row's name. */
function ovDrillButton(id, what) {
  OV_DRILL_IDS.push(id);
  const open = OV_DRILL_OPEN.has(id);
  return (
    '<button type="button" class="lnk ov-x" data-ovd="1" aria-expanded="' +
    open +
    '" title="' +
    (open ? "Hide " : "Show ") +
    what +
    '" onclick="ovDrillToggle(' +
    (OV_DRILL_IDS.length - 1) +
    ')">' +
    (open ? "▾" : "▸") +
    "</button> "
  );
}
/* A row in place of figures: loading, the reason, or a retry. */
function ovDrillNote(e, depth, cols, what) {
  let text;
  if (e.loading) text = (e.still ? "Still loading " : "Loading ") + what + "…";
  else if (e.retry) {
    OV_DRILL_IDS.push(e.key);
    text =
      octaText(what[0].toUpperCase() + what.slice(1)) +
      ' did not load. <button type="button" class="lnk" onclick="ovDrillRetry(' +
      (OV_DRILL_IDS.length - 1) +
      ')">Retry</button>';
  } else text = octaText(e.reason || "No " + what + " for these dates");
  return (
    '<tr class="ov-d' +
    depth +
    '"><th scope="row" class="ov-u" style="padding-left:' +
    depth * 14 +
    'px;font-weight:400"><span class="hsub">' +
    text +
    '</span></th><td colspan="' +
    cols +
    '"></td></tr>'
  );
}
/* Main KPIs: a hospital row's control and the rows under it, for one metric. */
function ovKpiDrill(m, u, t) {
  if (!OV_METRICS.includes(m)) return { button: "", rows: [] };
  const part = m.key === "compliance" ? "capture" : "rates";
  const base = { drill: "kpi", hospital: u.unitId, drillPart: part };
  const id = "kpi|" + m.key + "|" + u.unitId;
  const button = ovDrillButton(id, "specialties");
  if (!OV_DRILL_OPEN.has(id)) return { button, rows: [] };
  const cols = 14;
  const cell = (v) =>
    '<td class="num' + ovBand(v, t.value) + '">' + OV_PCT(v) + "</td>";
  const line = (name, r, depth, control) => {
    const x = r || {};
    return (
      '<tr class="ov-d' +
      depth +
      '"><th scope="row" class="ov-u" style="padding-left:' +
      depth * 14 +
      "px;font-weight:" +
      (depth > 1 ? 400 : 600) +
      '">' +
      (control || "") +
      octaText(name) +
      "</th>" +
      cell(x.cur ?? null).replace('class="num', 'class="num ov-now') +
      cell(x.lm ?? null).replace('class="num', 'class="num ov-lm') +
      Array.from({ length: 12 }, (_, i) => cell(x["m" + i] ?? null)).join("") +
      "</tr>"
    );
  };
  // A row with no figure in any column for this metric says nothing: left out.
  const shown = (rows) =>
    rows.filter((r) =>
      Object.values(r.rates?.[m.key] || {}).some((v) => v != null),
    );
  const e = ovDrillRead(base);
  if (!e.data)
    return { button, rows: [ovDrillNote(e, 1, cols, "specialties")] };
  const specs = shown(e.data.rows || []);
  if (!specs.length)
    return { button, rows: [ovDrillNote({}, 1, cols, "specialties")] };
  const rows = [];
  for (const s of specs) {
    const sid = id + "|" + s.name;
    rows.push(line(s.name, s.rates[m.key], 1, ovDrillButton(sid, "doctors")));
    if (!OV_DRILL_OPEN.has(sid)) continue;
    const d = ovDrillRead({ ...base, drillDepartment: s.name });
    const docs = d.data ? shown(d.data.rows || []) : [];
    if (!d.data || !docs.length) rows.push(ovDrillNote(d, 2, cols, "doctors"));
    else for (const doc of docs) rows.push(line(doc.name, doc.rates[m.key], 2));
  }
  return { button, rows };
}
/* CONGO table: a hospital's specialty row's control and its doctors, the row's own columns. */
function ovSpecDrill(r) {
  const id = "congo|" + r.drill.hospital + "|" + r.drill.line;
  const button = ovDrillButton(id, "doctors");
  if (!OV_DRILL_OPEN.has(id)) return { button, rows: [] };
  const e = ovDrillRead({
    drill: "congo",
    hospital: r.drill.hospital,
    line: r.drill.line,
  });
  const cols = OV_HEADS.length * 2;
  if (!e.data) return { button, rows: [ovDrillNote(e, 1, cols, "doctors")] };
  // Doctor → {prev, cur} counts, added as the specialty row adds its departments.
  const masked = (e.data.rows || []).some((x) => x[3] === null);
  const blank = () => {
    const b = ovBlank();
    if (masked) b.billed = b.captured = b.matched = null;
    return b;
  };
  const docs = new Map();
  for (const x of e.data.rows || []) {
    const [
      doctor,
      department,
      p,
      billed,
      captured,
      advised,
      admitted,
      his,
      matched,
    ] = x;
    const k = doctor + "|" + department;
    const d =
      docs.get(k) ||
      docs
        .set(k, { doctor, department, v: { prev: blank(), cur: blank() } })
        .get(k);
    if (d.v[p])
      ovAdd(d.v[p], {
        billed,
        captured,
        advised,
        admitted,
        his,
        matched: matched ?? null,
      });
  }
  const list = [...docs.values()].sort(
    (a, b) =>
      (a.doctor === "(unmapped)") - (b.doctor === "(unmapped)") ||
      (b.v.cur.billed ?? 0) - (a.v.cur.billed ?? 0) ||
      (b.v.cur.captured ?? 0) - (a.v.cur.captured ?? 0) ||
      a.doctor.localeCompare(b.doctor),
  );
  if (!list.length)
    return { button, rows: [ovDrillNote({}, 1, cols, "doctors")] };
  const several = new Set(list.map((d) => d.department)).size > 1;
  return {
    button,
    rows: list.map(
      (d) =>
        '<tr class="ov-d1"><th scope="row" class="ov-u" style="padding-left:14px;font-weight:400">' +
        octaText(d.doctor) +
        (several
          ? '<span class="hsub">' + octaText(d.department) + "</span>"
          : "") +
        "</th>" +
        ovCells(
          d.v,
          d.doctor === "(unmapped)" || !r.drill.unit
            ? null
            : {
                unit: r.drill.unit,
                deptLabel: d.department,
                doctorLabel: d.doctor,
              },
        ) +
        "</tr>",
    ),
  };
}
/* The tables under the cards, the same on every level. */
function homeOverviewTables(view) {
  OV_SCOPES = [];
  OV_DRILL_IDS = [];
  ovDrillFresh();
  return (
    '<div class="home-tables">' +
    '<div class="pw-link" style="display:flex;justify-content:flex-end">' +
    payorwiseLink() +
    "</div>" +
    ovServiceTabs() +
    homeMomCard(view) +
    homeSpecialtyCards(view) +
    "</div>"
  );
}
/* ===================== INSIGHTS (review 2026-11-25) =====================
   Top 3 specialties to focus on, in the order a unit works: capture, advise, admit. Admitting
   specialties only, two doctors each; the unit impact of closing the gap and what closing it is worth. */
const INS_TABS = [
  ["compliance", "Compliance", "insightCompliance"],
  ["advice", "Advice", "insightAdvice"],
  ["admission", "Admission", "insightAdmission"],
];
let INS_TAB = "compliance";
function setInsightTab(key) {
  INS_TAB = INS_TABS.some(([k]) => k === key) ? key : "compliance";
  redrawHome();
}
/* The level Insights is about: the one the user's Command Center shows. */
function insightsLevel() {
  return gstate.persona === "group"
    ? "group"
    : gstate.persona === "cluster"
      ? "cluster"
      : "command";
}
function insightsRetry() {
  for (const key of ["section:insights", ...INS_TABS.map((t) => t[2])])
    if (P.meta.unavailable) delete P.meta.unavailable[key];
  if (!window.OCTA?.retryProblem?.("section:insights"))
    window.OCTA?.loadSection?.("insights");
  redrawHome();
}
const insRupees = (v) =>
  v >= 1e7 ? fmtOppCr(v / 1e7) : "₹" + octaFixed(v / 1e5, 1) + " L";
/* The revenue opportunity's own arithmetic, in words: shown under the row's amount. */
function insSteps(tab, x) {
  const s = x.steps;
  if (!s) return "";
  const n = (v, dp = 0) =>
    v == null ? "not available" : fmtIN(Number(Number(v).toFixed(dp)));
  const p = (v) => (v == null ? "not available" : octaPctText(v * 100));
  const tail =
    " → " +
    n(s.advised) +
    " more advised × " +
    p(s.conv) +
    " conversion = " +
    n(s.admissions, 1) +
    " admissions × " +
    (s.arpd == null
      ? "no ARPD"
      : "₹" + fmtIN(Math.round(s.arpd)) + " ARPD, over 90 days");
  return tab === "compliance"
    ? "Gap " +
        p(s.gap) +
        " × " +
        n(s.opd) +
        " OPD billed in 90 days = " +
        n(s.captures) +
        " more captured × " +
        p(s.adv) +
        " advised" +
        tail
    : "Gap " + p(s.gap) + " × " + n(s.captured) + " captured in 90 days" + tail;
}
const INS_TEXT = {
  compliance: {
    of: "OPD billed",
    short: "prescriptions",
    how: "Admitting specialties only: the three that cost this scope's compliance most. Unit impact = the captures short of the target ÷ the scope's OPD billed. Revenue opportunity = (target − the specialty's compliance) × its OPD billed in the 90 days to the last date × its advised rate × its conversion rate × its ARPD.",
  },
  advice: {
    of: "OPD captured",
    short: "advices",
    how: "Admitting specialties only. Each hospital is held against the organization's average advice rate for the specialty, over every hospital in these dates; a hospital above it owes nothing. Unit impact = the advices short ÷ the scope's captured. Revenue opportunity = that gap × prescriptions captured in 90 days × the specialty's conversion rate × its ARPD. Only the pooled average is shown, never another hospital's figure.",
  },
  admission: {
    of: "surgical advice",
    short: "admissions",
    how: "Advice for surgery or a procedure only: medical management, and specialties without procedures, are left out. Unit impact = the admissions short of the target ÷ the scope's surgical advice. How these three are chosen, and what they are worth, is still to be confirmed; until then they are ranked by unit impact.",
  },
};
function insAction(tab, x, i) {
  const profile = window.OCTA_PROFILE;
  if (profile && profile.exportAndEmail === false) return "";
  const label = INS_TABS.find(([k]) => k === tab)[1];
  const line =
    label +
    " · " +
    x.dept +
    ": " +
    octaPctText(x.val) +
    " against " +
    octaPctText(x.bench) +
    ", short by " +
    fmtIN(x.gapN) +
    " " +
    INS_TEXT[tab].short +
    (x.docs.length
      ? "; " + x.docs.map((d) => d.name + " " + fmtIN(d.gapN)).join(", ")
      : "");
  const units = ovUnits(insightsLevel());
  return units.length === 1
    ? hcoButton("✉ Inform HCO", units[0].name, line)
    : '<button type="button" class="email-hco" onclick="informHcos(' +
        i +
        ')" title="One draft for each hospital, to its own HCO; you review each before it is sent">✉ Inform HCOs</button>';
}
/* Each hospital's own HCO hears which specialty to work on, never another hospital's figures or doctors. */
function informHcos(i) {
  const x = P.insights?.[INS_TAB]?.rows?.[i];
  if (!x) return;
  const label = INS_TABS.find(([k]) => k === INS_TAB)[1];
  return window.emailAllHco?.(
    ovUnits(insightsLevel()).map((u) => u.name),
    "Focus specialty for " + label.toLowerCase() + ": " + x.dept,
  );
}
function insightRow(x, i, t) {
  const words = INS_TEXT[INS_TAB];
  const against =
    INS_TAB === "advice" ? "org. average" : t.approved ? "target" : "benchmark";
  const steps = insSteps(INS_TAB, x);
  return (
    "<tr><td>" +
    (i + 1) +
    '</td><td class="ins-dept"><b>' +
    octaText(x.dept) +
    '</b><div class="hsub">' +
    fmtIN(x.base) +
    " " +
    words.of +
    " · " +
    octaPctText(x.share) +
    ' of the total</div></td><td class="num">' +
    octaPctText(x.val) +
    '<div class="hsub">' +
    against +
    " " +
    octaPctText(x.bench) +
    '</div></td><td class="num ins-pts">+' +
    octaPctText(x.pts) +
    '<div class="hsub">short by ' +
    fmtIN(x.gapN) +
    " " +
    words.short +
    '</div></td><td class="ins-opp">' +
    (x.opp == null
      ? '<span class="hsub">' +
        octaText(x.oppWhy || "Not available") +
        "</span>"
      : "<b>" + insRupees(x.opp) + "</b>") +
    (steps ? '<div class="hsub">' + octaText(steps) + "</div>" : "") +
    "</td><td>" +
    (x.docs.length
      ? x.docs
          .map(
            (d) =>
              '<div class="ins-doc"><b>' +
              octaDoctorLink(d.name) +
              '</b> <span class="hsub">' +
              octaPctText(d.val) +
              " · short by " +
              fmtIN(d.gapN) +
              "</span></div>",
          )
          .join("")
      : '<span class="hsub">No one doctor carries it</span>') +
    "</td><td>" +
    insAction(INS_TAB, x, i) +
    "</td></tr>"
  );
}
function insightsTop() {
  const t = P.insights?.[INS_TAB];
  const u = P.meta.unavailable || {};
  const why = u[INS_TABS.find(([k]) => k === INS_TAB)[2]];
  const failed =
    why ||
    u["section:insights"] ||
    window.OCTA?.hasProblem?.("section:insights");
  const tabs =
    '<div class="league-tabs ins-tabs" role="group" aria-label="Top specialties by">' +
    INS_TABS.map(
      ([k, label]) =>
        '<button type="button" aria-pressed="' +
        (k === INS_TAB) +
        '" class="' +
        (k === INS_TAB ? "on" : "") +
        '" onclick="setInsightTab(\'' +
        k +
        "')\">" +
        label +
        "</button>",
    ).join("") +
    "</div>";
  const body = !t
    ? '<div class="hm-empty">' +
      (!failed
        ? "Loading the top specialties…"
        : why?.reason && why.reason !== "Not available"
          ? octaText(why.reason)
          : 'This did not load. <button type="button" class="lnk" onclick="insightsRetry()">Retry</button>') +
      "</div>"
    : !t.rows.length
      ? '<div class="hm-empty">No admitting specialty is short of the ' +
        (INS_TAB === "advice" ? "organization's average" : "target") +
        " in these dates.</div>"
      : '<div class="tbl-wrap"><table class="no-sort ins-tbl"><thead><tr><th>#</th><th>Specialty</th><th class="num">Now</th><th class="num">Unit impact</th><th>Revenue opportunity</th><th>Top 2 doctors</th><th>Take action</th></tr></thead><tbody>' +
        t.rows.map((x, i) => insightRow(x, i, t)).join("") +
        "</tbody></table></div>";
  const picked = insightsPickedUnit();
  return homeCard(
    "Top 3 specialties to focus on",
    t
      ? (picked ? octaText(picked) + " · " : "") +
          "now " +
          octaPctText(t.now) +
          (t.target == null
            ? // A unit picked is held against every hospital's average, never its own (owner 2026-12-07).
              picked
              ? " · against the organization's average over every hospital, specialty by specialty"
              : " · against the organization's average, specialty by specialty"
            : " · " +
              (t.approved ? "target " : "benchmark ") +
              octaPctText(t.target))
      : "",
    tabs + body,
    { cls: "ins-top", how: INS_TEXT[INS_TAB].how },
  );
}
/* Insights shows Date and Unit (owner 2026-12-07), with a combined unit's Both / member sub-filter.
   Its figures follow the level the user's Command Center shows, narrowed to the unit picked, which is
   only ever one of the user's own (the list and the server both hold to the role's units). A Payor or
   Specialty picked on another page, no longer on screen, is put back to All here rather than
   narrowing the figures out of sight; the Unit is kept, as it is shown. Leaving Insights shows the bar
   as before. */
function syncInsightsFilters(v, gf) {
  const on = v === "insights";
  gf?.classList?.toggle?.("dates-only", on);
  if (!on) return false;
  const narrowed =
    gstate.payor !== "All" ||
    (gstate.specialty || "All") !== "All" ||
    CONV_SPEC.congo ||
    CONV_SPEC.adm !== "All";
  if (!narrowed) return false;
  gstate.payor = "All";
  gstate.specialty = "All";
  CONV_SPEC.congo = false;
  CONV_SPEC.adm = "All";
  document
    .querySelectorAll("#seg-payor button, #seg-specialty button")
    .forEach((b) => b.classList.toggle("on", b.textContent.trim() === "All"));
  syncConvSpecialty(v);
  syncFilterExplain(v);
  refreshForFilters();
  return true;
}
/* The unit picked in the Unit filter, with a combined unit's member, in words; "" for All units. */
function insightsPickedUnit() {
  const name = renderPayload.selectedUnit;
  if (!name || ["All", "All units"].includes(name)) return "";
  const group = (window.OCTA?.unitGroups?.() || []).find(
    (g) => g.label === name,
  );
  const member = group?.members?.find((m) => m.key === gstate.member);
  return member ? name + " · " + member.label : name;
}
function renderInsights() {
  clearPageFilters();
  const level = insightsLevel();
  const units =
    level === "group"
      ? getGroup().units
      : level === "cluster"
        ? clusterUnits(ACTIVE_CLUSTER)
        : [];
  document.getElementById("view-insights").innerHTML =
    // WhatsApp in-app alerts (trg-alerts): a strip for the units on screen, filled by wa-alerts.js.
    (window.OCTA_WA_ALERTS?.strip?.(
      "insights",
      level === "command" ? [ACTIVE_UNIT] : units.map((u) => u.name),
    ) ?? "") +
    '<div class="home-tables">' +
    insightsTop() +
    // The Performance Matrix and Unit wise performance tables are gone from Insights (owner 2026-12-07).
    '<div class="hcard ins-next"><h3>More insights are on the way</h3><div class="hsub">Doctor impact, follow-up effort, and what hospitals doing better do differently.</div></div></div>';
  window.OCTA_WA_ALERTS?.afterRender?.("insights");
}
/* ===================== PAYOR WISE CONVERSION (owner decision 2026-12-07) =====================
   The conversion funnel with All, CTI and Non-CTI side by side, every count by its own payor (the rules
   are the server's, shown collapsed on the page from filter notes). Hero cards are the total of the unit
   rows; the table's unit rows open their departments, and a department its doctors, each read when
   opened, as Command Center's drill-down. The page has no Payor filter; its own picker shows All, CTI
   or Non-CTI, or several side by side (owner 2026-12-08). */
const PW_MEASURES = [
  ["billed", "OPD billed", "n"],
  ["advised", "Advised", "n"],
  ["admitted", "Admitted from advised", "n"],
  ["his_all", "HIS admissions (as per HIS)", "n"],
  ["his", "HIS admissions (our logic)", "n"],
  ["opipEr", "OP to IP %", "p"],
  ["opipAdmitting", "OP to IP % without non-admitting", "p"],
  ["opipNoEr", "OP to IP % without ER and non-admitting", "p"],
  ["advice", "Advised ratio %", "p"],
  ["conversion", "Advised → admitted %", "p"],
];
/* The hero cards: HIS admissions are the app's admission base (dialysis excluded). */
const PW_HERO = [
  ["billed", "OPD billed", "OPD bills, by the bill's payor"],
  ["advised", "Advised", "advised leads, by the OPD bill's payor"],
  ["admitted", "Admitted from advised", "by the admission payor on the lead"],
  ["his", "HIS admissions", "dialysis excluded, by the admission's company"],
  ["opipEr", "OP to IP %", "HIS admissions ÷ OPD billed, ER included"],
  [
    "opipAdmitting",
    "OP to IP % without non-admitting",
    "admitting specialties' admissions ÷ their OPD billed",
  ],
  [
    "opipNoEr",
    "OP to IP % without ER and non-admitting",
    "as above, ER-only admissions left out",
  ],
  ["advice", "Advised ratio %", "advised ÷ OPD billed"],
  ["conversion", "Advised → admitted %", "admitted from advised ÷ advised"],
];
const PW_SIDES = ["All", "CTI", "Non-CTI"];
let PW_P = null;
let PW_READS = new Map();
let PW_OPEN = new Set();
let PW_IDS = [];
function pwFresh() {
  if (PW_P === P) return;
  PW_P = P;
  PW_READS = new Map();
  PW_OPEN = new Set();
}
function pwCell(m, v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return m[2] === "p" ? octaPctText(v) : fmtIN(v);
}
/* The page's Department and Doctor filters, one or several of each, as the server's page filter keys. */
let PW_DEPTS = [];
let PW_DOCS = [];
const pwDepts = () => listOr(PW_DEPTS, "pw-dept");
const pwDocs = () => listOr(PW_DOCS, "pw-doctor");
function pwNarrow() {
  return onlySet({
    departments: pwDepts().length ? JSON.stringify(pwDepts()) : "",
    doctors: pwDocs().length ? JSON.stringify(pwDocs()) : "",
  });
}
const pwDeptNames = () =>
  [...new Set((DB.conversion.depts || []).map((d) => d[0]))].sort();
/* The doctor list follows the departments chosen. */
function pwDoctorNames() {
  const depts = pwDepts();
  const names = new Set();
  Object.entries(DB.conversion.deptDoctors || {}).forEach(([d, rows]) => {
    if (depts.length && !depts.includes(d)) return;
    rows.forEach((x) => names.add(x[0]));
  });
  return [...names].sort();
}
function setPwList(which, list) {
  if (which === "dept") {
    PW_DEPTS = [...new Set(list)];
    setMultiList("pw-dept", PW_DEPTS);
    // A doctor outside the departments now chosen no longer applies.
    const keep = new Set(pwDoctorNames());
    PW_DOCS = pwDocs().filter((n) => keep.has(n));
  } else PW_DOCS = [...new Set(list)];
  setMultiList("pw-doctor", PW_DOCS);
  syncPwFilters();
  applyFilters();
}
/* Which of All, CTI and Non-CTI the page shows (indexes into PW_SIDES); one at least, All to start. */
let PW_SHOW = [0];
function pwSide(i) {
  const on = PW_SHOW.includes(i);
  if (on && PW_SHOW.length === 1) return;
  PW_SHOW = (on ? PW_SHOW.filter((x) => x !== i) : [...PW_SHOW, i]).sort();
  syncPwFilters();
  redrawHome();
}
function syncPwFilters() {
  const seg = document.getElementById("pw-sides");
  if (seg)
    seg.innerHTML = PW_SIDES.map(
      (s, i) =>
        '<button type="button" class="' +
        (PW_SHOW.includes(i) ? "on" : "") +
        '" aria-pressed="' +
        PW_SHOW.includes(i) +
        '" onclick="pwSide(' +
        i +
        ')">' +
        s +
        "</button>",
    ).join("");
  const d = document.getElementById("pw-depts-btn");
  if (d) d.textContent = msButtonText(PW_DEPTS, pf("pw-dept"), "departments");
  const o = document.getElementById("pw-docs-btn");
  if (o) o.textContent = msButtonText(PW_DOCS, pf("pw-doctor"), "doctors");
}
/* The unit rows with no page filter are the section read (warmed); anything else is read when asked. */
function pwState() {
  const u = P.meta.unavailable || {};
  const why = u.payorwise;
  const whole = u["section:payorwise"];
  if (P.payorwise && !why && !whole) return { ready: true, data: P.payorwise };
  if (P.meta.sourceStatus === "source_unavailable")
    return { reason: "The figures could not be read." };
  if (why?.reason && why.reason !== "Not available")
    return { reason: why.reason };
  if ((why || whole) && window.OCTA?.filling?.("section:payorwise"))
    return { loading: true };
  if (why || whole || window.OCTA?.hasProblem?.("section:payorwise"))
    return { retry: true };
  return { loading: true };
}
function pwRetry() {
  for (const key of ["payorwise", "section:payorwise"])
    if (P.meta.unavailable) delete P.meta.unavailable[key];
  if (!window.OCTA?.retryProblem?.("section:payorwise"))
    window.OCTA?.loadSection?.("payorwise");
  redrawHome();
}
/* One read per row, level and page filter, kept for the payload on screen; asked again while the
   server fills it in the background, as the overview drill-down is (ovDrillTries, ovDrillWait). */
function pwRead(params) {
  pwFresh();
  const key = JSON.stringify(params);
  const seen = PW_READS.get(key);
  if (seen) return seen;
  const e = { key, loading: true, tries: 0 };
  PW_READS.set(key, e);
  const p = P;
  const mine = () => p === P && PW_READS.get(key) === e;
  const ask = () =>
    Promise.resolve()
      .then(() => window.OCTA.payorwise(params))
      .then(
        (res) => {
          const d = res?.patch?.payorwise;
          const why = res?.unavailable?.payorwise;
          if (d) {
            e.data = d;
            return "done";
          }
          if (why && why !== "Not available") {
            e.reason = why;
            return "done";
          }
          return "again";
        },
        () => "again",
      )
      .then((next) => {
        if (!mine()) return;
        e.tries++;
        const more = next === "again" && e.tries <= ovDrillTries();
        e.loading = more;
        e.still = more && e.tries > 0;
        e.retry = next === "again" && !more;
        if (more) setTimeout(() => mine() && ask(), ovDrillWait());
        if (state.view === "payorwise") redrawHome();
        else rendered.payorwise = false;
      });
  ask();
  return e;
}
function pwRetryRead(i) {
  const key = PW_IDS[i];
  if (key) PW_READS.delete(key);
  redrawHome();
}
function pwToggle(i) {
  const id = PW_IDS[i];
  if (!id) return;
  pwFresh();
  if (PW_OPEN.has(id)) PW_OPEN.delete(id);
  else PW_OPEN.add(id);
  redrawHome();
}
/* The unit rows: the section's, or a read with the page's Department or Doctor filter. */
function pwUnits() {
  const narrow = pwNarrow();
  if (!Object.keys(narrow).length) return pwState();
  const e = pwRead(narrow);
  if (e.data) return { ready: true, data: e.data };
  if (e.loading) return { loading: true };
  if (e.retry) return { retry: true, read: e.key };
  return { reason: e.reason || "Not available" };
}
function pwRetryUnits() {
  const narrow = pwNarrow();
  if (Object.keys(narrow).length) {
    PW_READS.delete(JSON.stringify(narrow));
    redrawHome();
  } else pwRetry();
}
function pwRow(name, cells, depth, control) {
  return (
    '<tr class="ov-d' +
    depth +
    '"><th scope="row" class="ov-u" style="padding-left:' +
    (depth * 14 + 4) +
    "px;font-weight:" +
    (depth > 1 ? 400 : 600) +
    '">' +
    (control || "") +
    octaText(name) +
    "</th>" +
    PW_MEASURES.map((m) =>
      PW_SHOW.map(
        (i) =>
          '<td class="num pw-s' +
          i +
          '">' +
          pwCell(m, cells?.[m[0]]?.[i]) +
          "</td>",
      ).join(""),
    ).join("") +
    "</tr>"
  );
}
function pwControl(id, what) {
  PW_IDS.push(id);
  const open = PW_OPEN.has(id);
  return (
    '<button type="button" class="lnk ov-x" aria-expanded="' +
    open +
    '" title="' +
    (open ? "Hide " : "Show ") +
    what +
    '" onclick="pwToggle(' +
    (PW_IDS.length - 1) +
    ')">' +
    (open ? "▾" : "▸") +
    "</button> "
  );
}
function pwNote(e, depth, what) {
  let text;
  if (e.loading) text = (e.still ? "Still loading " : "Loading ") + what + "…";
  else if (e.retry) {
    PW_IDS.push(e.key);
    text =
      octaText(what[0].toUpperCase() + what.slice(1)) +
      ' did not load. <button type="button" class="lnk" onclick="pwRetryRead(' +
      (PW_IDS.length - 1) +
      ')">Retry</button>';
  } else text = octaText(e.reason || "No " + what + " for these dates");
  return (
    '<tr class="ov-d' +
    depth +
    '"><th scope="row" class="ov-u" style="padding-left:' +
    (depth * 14 + 4) +
    'px;font-weight:400"><span class="hsub">' +
    text +
    '</span></th><td colspan="' +
    PW_MEASURES.length * PW_SHOW.length +
    '"></td></tr>'
  );
}
/* A level's rows under a parent row: departments of a hospital, doctors of a department. */
function pwChildren(params, depth, what, childOf) {
  const e = pwRead({ ...pwNarrow(), ...params });
  if (!e.data) return pwNote(e, depth, what);
  const rows = e.data.rows || [];
  if (!rows.length)
    return pwNote({ reason: "No " + what + " for these dates" }, depth, what);
  return rows
    .map((r) => {
      const id = childOf ? childOf(r) : null;
      return (
        pwRow(r.name, r.cells, depth, id ? pwControl(id, "doctors") : "") +
        (id && PW_OPEN.has(id)
          ? pwChildren(
              { ...params, drillDepartment: r.key },
              depth + 1,
              "doctors",
              null,
            )
          : "")
      );
    })
    .join("");
}
/* The hero cards' trendline (owner 2026-12-08), as Command Center's (kpiTrend): MoM the last three
   completed months, QoQ the last three calendar quarters (the one in progress by its completed months),
   YoY the last twelve completed months; none without a Period. One line per payor group shown, each
   on its own scale, from one month-by-month read of whole past months (kept for the day). */
const PW_RATE_PARTS = {
  opipEr: ["his", "billed"],
  opipAdmitting: ["admitting_er", "admitting"],
  opipNoEr: ["no_er", "admitting"],
  advice: ["advised", "billed"],
  conversion: ["admitted", "advised"],
};
const PW_SIDE_COLORS = ["#0b3d91", "#0566ff", "#3fa3ff"];
const PW_MON = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
function pwTrendSpan() {
  const period = typeof gstate !== "undefined" ? gstate.period : "MoM";
  if (!["MoM", "QoQ", "YoY"].includes(period)) return null;
  const d = dpParse(P.meta.window?.to || P.meta.today);
  // The month the dates end in counts once it is over; a running month is no point (kpiTrend).
  const last = new Date(
    d.getFullYear(),
    d.getMonth() - (monthRunning() ? 1 : 0),
    1,
  );
  const back =
    period === "YoY" ? 11 : period === "QoQ" ? (last.getMonth() % 3) + 6 : 2;
  const first = new Date(last.getFullYear(), last.getMonth() - back, 1);
  const iso = (x) =>
    x.getFullYear() +
    "-" +
    String(x.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(x.getDate()).padStart(2, "0");
  return {
    period,
    from: iso(first),
    to: iso(new Date(last.getFullYear(), last.getMonth() + 1, 0)),
  };
}
function pwTrendRead() {
  const span = pwTrendSpan();
  if (!span) return null;
  return pwRead({ ...pwNarrow(), byMonth: "1", from: span.from, to: span.to });
}
/* One measure's points and labels for one payor group (side i), from the months read. */
function pwTrend(months, key, i, period) {
  const parts = PW_RATE_PARTS[key];
  const list = (k) =>
    months.map((m) => {
      const v = m.cells?.[k]?.[i];
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    });
  const counts = parts
    ? { n: list(parts[0]), d: list(parts[1]) }
    : { n: list(key) };
  const label = (m) => {
    const [y, mo] = m.key.split("-");
    return {
      mon: PW_MON[Number(mo) - 1],
      y,
      q: Math.floor((Number(mo) - 1) / 3) + 1,
    };
  };
  let points, labels;
  if (period === "QoQ") {
    const quarters = new Map();
    months.forEach((m, j) => {
      const l = label(m);
      const k = "Q" + l.q + " " + l.y;
      quarters.set(k, [...(quarters.get(k) || []), j]);
    });
    const named = [...quarters.entries()].map(([k, idx]) => {
      const used = trendMonthsWith(idx, counts);
      const name =
        used.length === 3 || !used.length
          ? k
          : k.split(" ")[0] +
            " (" +
            label(months[used[0]]).mon +
            (used.length > 1 ? "–" + label(months[used.at(-1)]).mon : "") +
            ")";
      return [name, trendRollup(idx, counts)];
    });
    points = named.map(([, v]) => v);
    labels = named.map(([n]) => n);
  } else {
    points = months.map((_, j) => trendRollup([j], counts));
    labels = months.map((m) => label(m).mon);
  }
  // Periods before the data begins are no points.
  while (points.length > 2 && points[0] == null) {
    points = points.slice(1);
    labels = labels.slice(1);
  }
  return { points, labels };
}
function pwHero(total) {
  const t = pwTrendRead();
  const span = pwTrendSpan();
  const months = t?.data?.months || null;
  const trendNote = !span
    ? ""
    : t?.data
      ? ""
      : t?.loading
        ? "Loading the trendline…"
        : "Trendline not available";
  const many = PW_SHOW.length > 1;
  return (
    '<div class="pw-hero">' +
    PW_HERO.map(([key, label, how]) => {
      const m = PW_MEASURES.find((x) => x[0] === key);
      return (
        '<div class="kcard pw-card"><div class="k-top"><div class="k-lbl">' +
        octaText(label) +
        '</div></div><div class="pw-sides" style="grid-template-columns:repeat(' +
        PW_SHOW.length +
        ',minmax(0,1fr))">' +
        PW_SHOW.map((i) => {
          const tr = months ? pwTrend(months, key, i, span.period) : null;
          const ok =
            tr && tr.points.length > 1 && tr.points.every((v) => v != null);
          return (
            '<div class="pw-side pw-side-' +
            i +
            '">' +
            (many ? '<div class="pw-side-lbl">' + PW_SIDES[i] + "</div>" : "") +
            '<div class="k-val">' +
            (total ? pwCell(m, total[key]?.[i]) : "…") +
            "</div>" +
            (ok
              ? sparkline(tr.points, {
                  color: PW_SIDE_COLORS[i],
                  labels: tr.labels,
                  suffix: m[2] === "p" ? "%" : "",
                  labelPoints: !many,
                }) +
                '<div class="k-months">' +
                tr.labels
                  .map(
                    (l, j) =>
                      "<span>" +
                      (tr.labels.length <= 6 ||
                      j === 0 ||
                      j === tr.labels.length - 1
                        ? octaText(l)
                        : "") +
                      "</span>",
                  )
                  .join("") +
                "</div>"
              : trendNote
                ? '<div class="hsub">' + octaText(trendNote) + "</div>"
                : "") +
            "</div>"
          );
        }).join("") +
        '</div><div class="k-foot"><div class="hsub">' +
        octaText(how) +
        "</div></div></div>"
      );
    }).join("") +
    "</div>"
  );
}
/* The rules in plain words, from the server (filter-notes.ts PAYOR_RULES); collapsed. */
function pwRulesNote() {
  const note = window.OCTA?.filterNotes?.()?.CTI || "";
  if (!note) return "";
  return (
    '<details class="payor-how pw-how" style="margin:0 0 12px"><summary>How CTI &amp; Non-CTI are counted</summary>' +
    String(note)
      .split("\n")
      .map((l) => "<div>" + octaText(l) + "</div>")
      .join("") +
    "</details>"
  );
}
/* The button on Command Center and the Conversion page that opens this page. */
function payorwiseLink() {
  return window.OCTA?.permitted?.("payorwise") === false
    ? ""
    : '<button type="button" class="btn-primary pw-open" onclick="go(\'payorwise\')">Payor Wise Conversion →</button>';
}
function renderPayorwise() {
  PW_IDS = [];
  pwFresh();
  const st = pwUnits();
  const d = st.ready ? st.data : null;
  const rows = d?.rows || [];
  const waiting = st.ready
    ? rows.length
      ? ""
      : '<div class="hm-empty">No figures for these dates.</div>'
    : st.loading
      ? '<div class="hm-empty">Loading the figures…</div>'
      : st.retry
        ? '<div class="hm-empty">The figures did not load. <button type="button" class="lnk" onclick="pwRetryUnits()">Retry</button></div>'
        : '<div class="hm-empty">' +
          octaText(st.reason || "Not available") +
          "</div>";
  // One payor group: a column per measure. More than one: each measure's groups side by side.
  const many = PW_SHOW.length > 1;
  const head =
    '<thead><tr><th scope="col"' +
    (many ? ' rowspan="2"' : "") +
    ">Unit / Department / Doctor</th>" +
    PW_MEASURES.map(
      (m) =>
        (many
          ? '<th scope="colgroup" colspan="' +
            PW_SHOW.length +
            '" class="num pw-grp">'
          : '<th scope="col" class="num pw-s' + PW_SHOW[0] + '">') +
        octaText(m[1]) +
        (many ? "" : " · " + PW_SIDES[PW_SHOW[0]]) +
        "</th>",
    ).join("") +
    (many
      ? "</tr><tr>" +
        PW_MEASURES.map(() =>
          PW_SHOW.map(
            (i) =>
              '<th scope="col" class="num pw-s' +
              i +
              '">' +
              PW_SIDES[i] +
              "</th>",
          ).join(""),
        ).join("")
      : "") +
    "</tr></thead>";
  const body = rows
    .map((r) => {
      const id = "u|" + r.key;
      return (
        pwRow(r.name, r.cells, 1, pwControl(id, "departments")) +
        (PW_OPEN.has(id)
          ? pwChildren(
              { drill: "payor", hospital: r.key },
              2,
              "departments",
              (x) =>
                x.key === "(unmapped)" ? null : "d|" + r.key + "|" + x.key,
            )
          : "")
      );
    })
    .join("");
  const total =
    d && rows.length > 1 && d.total ? pwRow("Total", d.total, 1, "") : "";
  document.getElementById("view-payorwise").innerHTML =
    '<div class="sec-title"><h2>Payor Wise Conversion</h2><div class="rule"></div><span class="note">' +
    octaText(PW_SHOW.map((i) => PW_SIDES[i]).join(" · ")) +
    (PW_SHOW.length > 1 ? ", side by side" : "") +
    " · pick All, CTI or Non-CTI in the filters</span></div>" +
    pwRulesNote() +
    pwHero(d ? d.total : null) +
    '<div class="home-tables">' +
    homeCard(
      "Payor wise conversion by unit",
      "▸ opens a unit's departments, and a department's doctors, each read when opened",
      (rows.length
        ? '<div class="tbl-wrap ov-wrap"><table class="tbl no-sort ov-mom pw-tbl">' +
          head +
          "<tbody>" +
          body +
          total +
          "</tbody></table></div>"
        : "") + waiting,
      {
        cls: "ov-card",
        right: rows.length ? ovExcelButton() : "",
        how: "Each count goes by its own payor: OPD billed and advised by the OPD bill's payor, admitted from advised by the admission payor recorded on the lead (the OPD bill's payor when that is blank), HIS admissions by the admission's company. All is CTI plus Non-CTI. HIS admissions as per HIS keep dialysis; our logic leaves dialysis out, as every other page. OP to IP % is HIS admissions (our logic) over OPD billed; without non-admitting leaves out the ten non-admitting specialties' OPD bills and admissions; without ER also leaves out an ER admission with no advice in OPD in the 45 days before, as on Command Center. Department and doctor are the doctor master's (care.doc): an OPD bill under its billing doctor, a lead under its consulting doctor, an admission under its admitting doctor. A rate is its own counts divided, so a small group's advised → admitted can pass 100%.",
      },
    ) +
    "</div>";
}
/* ===== My views: a page's filters, saved under a name (review 2026-11-25) =====
   Everything the page's filters hold, dates apart: a page always opens on this month. Kept on the
   server for the signed-in user alone. */
const FILTER_VIEW_PAGES = {
  command: "command",
  cluster: "command",
  group: "command",
  insights: "insights",
  compliance: "compliance",
  conversion: "conversion",
  advised: "advised",
  pipeline: "pipeline",
  slm: "slm",
  reports: "reports",
};
const FILTER_VIEWS = {};
const FILTER_VIEW_UI = { naming: false, note: "" };
function syncFilterViews(v) {
  const box = document.getElementById("gf-views");
  if (!box?.style) return;
  box.style.display = FILTER_VIEW_PAGES[v] ? "" : "none";
  closeFilterViews();
}
function closeFilterViews() {
  const panel = document.getElementById("fv-panel");
  if (panel?.style) panel.style.display = "none";
  document.getElementById("fv-btn")?.setAttribute?.("aria-expanded", "false");
}
async function toggleFilterViews() {
  const panel = document.getElementById("fv-panel");
  if (!panel) return;
  if (panel.style.display !== "none") return closeFilterViews();
  panel.style.display = "";
  document.getElementById("fv-btn")?.setAttribute?.("aria-expanded", "true");
  FILTER_VIEW_UI.naming = false;
  FILTER_VIEW_UI.note = "";
  renderFilterViews();
  const page = FILTER_VIEW_PAGES[state.view];
  if (FILTER_VIEWS[page] === undefined) {
    await loadFilterViews(page);
    renderFilterViews();
  }
}
async function loadFilterViews(page) {
  try {
    const r = await window.OCTA.request(
      "/api/octa/my-views?kind=filters&page=" + encodeURIComponent(page),
    );
    FILTER_VIEWS[page] = Array.isArray(r?.views) ? r.views : [];
  } catch {
    FILTER_VIEW_UI.note = "Saved views could not be read. Try again.";
  }
}
/* What the page's filters hold now. */
function filterViewNow() {
  const v = state.view;
  const selects = {};
  document.querySelectorAll("#page-filters-slot select").forEach((el) => {
    if (el.id && el.value) selects[el.id] = el.value;
  });
  const departments =
    v === "conversion"
      ? CONV_DEPTS
      : v === "compliance"
        ? COMP_DEPTS
        : v === "slm"
          ? SLM_DEPTS
          : [];
  const doctors =
    v === "compliance"
      ? COMP_DOCS
      : v === "conversion"
        ? CONV_DOCS
        : v === "slm"
          ? SLM_DOCS
          : [];
  return {
    payor: gstate.payor,
    specialty: gstate.specialty || "All",
    base: BASIS === "op" ? "op" : "adv",
    ...(["conversion", "advised", "pipeline", "slm"].includes(v)
      ? { casemix: gstate.casemix }
      : {}),
    ...(departments.length ? { departments: [...departments] } : {}),
    ...(doctors.length ? { doctors: [...doctors] } : {}),
    ...(Object.keys(selects).length ? { selects } : {}),
  };
}
function filterViewText(f) {
  return (
    [
      f.payor && f.payor !== "All" ? f.payor : "",
      f.specialty && f.specialty !== "All" ? f.specialty : "",
      f.casemix && f.casemix !== "All" ? f.casemix : "",
      f.base === "op" ? "OP base" : "",
      f.departments?.length
        ? f.departments.length +
          " department" +
          (f.departments.length === 1 ? "" : "s")
        : "",
      ...Object.values(f.selects || {}),
    ]
      .filter(Boolean)
      .join(" · ") || "every filter at its default"
  );
}
function renderFilterViews() {
  const panel = document.getElementById("fv-panel");
  if (!panel) return;
  const views = FILTER_VIEWS[FILTER_VIEW_PAGES[state.view]];
  panel.innerHTML =
    '<div class="fv-hd"><b>My views</b><span class="note">this page\'s filters, saved for you alone</span></div>' +
    (views === undefined
      ? FILTER_VIEW_UI.note
        ? ""
        : '<div class="note">Loading…</div>'
      : views.length
        ? views
            .map(
              (x, i) =>
                '<div class="fv-row"><button type="button" class="fv-pick" onclick="filterViewPick(' +
                i +
                ')"><b>' +
                octaText(x.name) +
                '</b><span class="note">' +
                octaText(filterViewText(x.filters || {})) +
                '</span></button><button type="button" class="fv-x" onclick="filterViewDelete(' +
                i +
                ')" aria-label="' +
                octaText("Delete view " + x.name) +
                '">✕</button></div>',
            )
            .join("")
        : '<div class="note">None saved on this page yet.</div>') +
    (FILTER_VIEW_UI.naming
      ? '<div class="fv-name"><input id="fv-name" class="gf-sel" maxlength="80" placeholder="Name this view" aria-label="View name" onkeydown="if(event.key===\'Enter\'){event.preventDefault();filterViewSave()}"><button type="button" class="btn" onclick="filterViewSave()">Save</button></div>'
      : '<button type="button" class="mx-action" onclick="filterViewNaming()">＋ Save these filters as a view</button>') +
    (FILTER_VIEW_UI.note
      ? '<div class="note" role="status">' +
        octaText(FILTER_VIEW_UI.note) +
        "</div>"
      : "");
}
function filterViewNaming() {
  FILTER_VIEW_UI.naming = true;
  FILTER_VIEW_UI.note = "";
  renderFilterViews();
  document.getElementById("fv-name")?.focus?.();
}
async function filterViewSave() {
  const page = FILTER_VIEW_PAGES[state.view];
  const name = document.getElementById("fv-name")?.value.trim() || "";
  if (!name || name.includes("#")) {
    FILTER_VIEW_UI.note = name
      ? "A view name can't contain #."
      : "Name the view first.";
    return renderFilterViews();
  }
  try {
    await window.OCTA.request("/api/octa/my-views", {
      method: "PUT",
      body: JSON.stringify({
        page,
        kind: "filters",
        name,
        filters: filterViewNow(),
      }),
    });
    await loadFilterViews(page);
    FILTER_VIEW_UI.naming = false;
    FILTER_VIEW_UI.note = "Saved “" + name + "”.";
  } catch (e) {
    FILTER_VIEW_UI.note =
      "Not saved: " +
      (e.body?.error === "too_many_views"
        ? "50 views are the most a page keeps; delete one first."
        : "try again.");
  }
  renderFilterViews();
}
async function filterViewDelete(i) {
  const page = FILTER_VIEW_PAGES[state.view];
  const view = (FILTER_VIEWS[page] || [])[i];
  if (!view) return;
  try {
    await window.OCTA.request(
      "/api/octa/my-views?kind=filters&page=" +
        encodeURIComponent(page) +
        "&name=" +
        encodeURIComponent(view.name),
      { method: "DELETE" },
    );
    await loadFilterViews(page);
    FILTER_VIEW_UI.note = "Deleted “" + view.name + "”.";
  } catch {
    FILTER_VIEW_UI.note = "Not deleted: try again.";
  }
  renderFilterViews();
}
/* Puts a saved view's filters back, then reads the page once with all of them. */
async function filterViewPick(i) {
  const v = state.view;
  const f = (FILTER_VIEWS[FILTER_VIEW_PAGES[v]] || [])[i]?.filters;
  if (!f) return;
  closeFilterViews();
  gstate.payor = f.payor && payorGroupsOn(v) ? f.payor : "All";
  gstate.specialty = f.specialty || "All";
  // A saved view's Case Mix is not applied: the filter is off (owner, 2026-12-07).
  gstate.casemix = "All";
  BASIS = f.base === "op" ? "op" : "adv";
  syncFilterButtons();
  COMP_DEPTS = [];
  COMP_DOCS = [];
  CONV_DEPTS = [];
  CONV_DOCS = [];
  SLM_DEPTS = [];
  SLM_DOCS = [];
  PAGE_FILTER_STATE[v] = { ...(f.selects || {}) };
  if (v === "compliance") COMP_DEPTS = [...(f.departments || [])];
  if (v === "compliance") COMP_DOCS = [...(f.doctors || [])];
  if (v === "conversion") CONV_DEPTS = [...(f.departments || [])];
  if (v === "conversion") CONV_DOCS = [...(f.doctors || [])];
  if (v === "slm") SLM_DEPTS = [...(f.departments || [])];
  if (v === "slm") SLM_DOCS = [...(f.doctors || [])];
  return refreshForFilters();
}
/* The top filters' buttons, as the filters stand. */
function syncFilterButtons() {
  for (const [group, value] of [
    ["payor", gstate.payor],
    ["specialty", gstate.specialty || "All"],
    ["casemix", gstate.casemix],
    ["basis", BASIS],
  ])
    document
      .querySelectorAll("#seg-" + group + " button")
      .forEach((b) =>
        b.classList.toggle(
          "on",
          (b.getAttribute?.("onclick") || "").includes("'" + value + "'"),
        ),
      );
}
/* ---------------- BOOT ---------------- */
const RENDER = {
  command: renderCommand,
  insights: renderInsights,
  payorwise: renderPayorwise,
  compliance: renderCompliance,
  conversion: renderConversion,
  advised: renderAdvised,
  pipeline: renderPipeline,
  slm: renderSlm,
  cluster: renderCluster,
  group: renderGroup,
  reports: renderReports,
  settings: renderSettings,
};

// Cache is hydrated from the account store; never browser-local persistence.
const octaStoreCache = new Map();
const octaStore = {
  getItem(key) {
    return octaStoreCache.get(key) ?? null;
  },
  async setItem(key, value) {
    if (!window.OCTA?.store?.setItem)
      throw new Error("Account store unavailable");
    await window.OCTA.store.setItem(key, value);
    octaStoreCache.set(key, value);
    return value;
  },
};
let octaRequest = 0;
let octaRenderGeneration = 0;
let octaLoading = false;
async function renderPayload(payload = window.OCTA_PAYLOAD, options = {}) {
  if (
    !payload ||
    payload.meta?.schemaVersion !== "v21.1" ||
    !payload.db ||
    !payload.scope?.units ||
    !payload.units
  )
    throw new Error("Invalid OCTA v21.1 payload");
  const generation = ++octaRenderGeneration;
  octaLoading = true;
  octaClearViews();
  P = payload;
  window.OCTA_PAYLOAD = payload;
  DB = P.db;
  GROUP_UNIT_DEFS = P.scope.units;

  METRIC_OWNERS = P.metricOwners;

  DP_TODAY = P.meta.today;
  UNIT_SPOC = Object.fromEntries(P.scope.units.map((u) => [u.name, u.spoc]));

  CLUSTER_DEFS = P.scope.clusters;

  MOM_HEADERS = P.reports.momHeaders;
  MOM_DATA = P.reports.momData;
  MOM_NOTES = P.reports.momNotes || {};
  REPORT_DATA = P.reports.flash;
  SETTINGS_STATE = P.settings;
  EXC_STATE = P.settings.exceptions;
  ADVISED_SERVICES = P.advised.services;
  ADVISED_DETAIL = P.advised.detail;
  ADVISED_DX_CONSTANT = P.advised.dxConstant;
  ADV_DEPT_BEST_UNIT = P.advised.deptBestUnit;
  DIAG_CFG = P.config.diagCfg;
  DIAG_DATA = P.diag;
  CMD_KPIS = P.cmdKpis;
  STATUS_BANDS = P.config.statusBands;

  MATRIX_KPIS_DEF = MATRIX_KPIS_DEF.map((k) => ({
    ...k,
    budget:
      P.config.targetApproved === true &&
      P.config.matrixBudgets[k.key]?.targetApproved === true
        ? P.config.matrixBudgets[k.key].op
        : null,
    advBudget:
      P.config.targetApproved === true &&
      P.config.matrixBudgets[k.key]?.targetApproved === true
        ? P.config.matrixBudgets[k.key].adv
        : null,
  }));
  window.OCTA_CONFIG = P.config.engine;
  ACTIVE_UNIT =
    !options.refetch && P.units[renderPayload.selectedUnit]
      ? renderPayload.selectedUnit
      : P.scope.homeUnit;
  ACTIVE_CLUSTER = P.scope.homeCluster || "";
  gstate.dateFrom = P.meta.window.from;
  gstate.dateTo = P.meta.window.to;
  if (options.refetch && ["MoM", "QoQ", "YoY"].includes(P.meta.period))
    gstate.period = P.meta.period;
  // The default window is a period's: name it as the picker does ("This month"), not Custom range.
  if (gstate.datePreset === "Custom range" && PERIOD_PRESET[gstate.period]) {
    const r = dpRangeFor(PERIOD_PRESET[gstate.period]);
    if (r && r[0] === gstate.dateFrom && r[1] === gstate.dateTo)
      gstate.datePreset = PERIOD_PRESET[gstate.period];
  }
  document
    .querySelectorAll("#seg-period button")
    .forEach((b) =>
      b.classList.toggle(
        "on",
        b.textContent.trim().toUpperCase() === gstate.period.toUpperCase(),
      ),
    );
  if (options.persona) gstate.persona = options.persona;
  if (options.refetch) {
    renderPayload.fetcher = options.refetch;
    renderPayload.selectedUnit =
      P.scope.units.length > 1 ? "All units" : P.scope.homeUnit;
  }
  if (options.refetch) renderPayload.appliedCaseMix = "All";
  const settingKeys = [
    "octaConvViews",
    "octaExceptions",
    "octaMetricOwners",
    "octaStatusBands",
    "octaDiagCfg",
  ];
  const settingFallbacks = {
    octaConvViews: P.settings.octaConvViews,
    octaExceptions: P.settings.exceptions,
    octaMetricOwners: P.metricOwners,
    octaStatusBands: P.config.statusBands,
    octaDiagCfg: P.config.diagCfg,
  };
  // Asked together, not one after another: five round trips before the first draw were about 0.5 s.
  const settingValues = await Promise.all(
    settingKeys.map((key) => {
      const canRead =
        key === "octaConvViews" ||
        (window.OCTA_PROFILE?.admin === true &&
          window.OCTA?.canAccessSettings?.());
      return canRead && window.OCTA?.store?.getItem
        ? window.OCTA.store.getItem(key)
        : settingFallbacks[key];
    }),
  );
  if (generation !== octaRenderGeneration) return;
  for (const [index, key] of settingKeys.entries()) {
    const fallback = settingFallbacks[key];
    const value = settingValues[index];
    octaStoreCache.set(
      key,
      typeof value === "string"
        ? value
        : JSON.stringify(value ?? fallback ?? null),
    );
  }
  for (const [key, meta] of Object.entries(VIEWMETA))
    meta.w = octaText(
      octaWindowText(
        P.meta.viewWindows?.[key] ||
          (key === "slm" ? P.meta.slmWindow.label : P.meta.window.label),
      ),
    );
  VIEWMETA.pipeline.w = octaText(pipelineAsOn());
  for (const key of Object.keys(charts)) {
    charts[key]?.destroy();
    delete charts[key];
  }
  GROUP_CACHE = RECON_ROWS = LOSTLEAD_ROWS = null;
  Object.keys(rendered).forEach((k) => (rendered[k] = false));
  state.dept = "";
  state.slm = "";
  const fromInput = document.getElementById("date-from"),
    toInput = document.getElementById("date-to");
  if (fromInput) fromInput.value = gstate.dateFrom;
  if (toInput) toInput.value = gstate.dateTo;
  syncDateLabel();
  syncDateBounds();
  rememberAuthorizedScope(P.scope);
  syncPayorAvailability();
  populateUnitFilter(ACTIVE_UNIT);
  syncMemberFilter();
  syncDecNote(state.view);
  octaLoading = false;
  if (options.render !== false)
    go(options.view || state.view, { noPush: true });
  document.dispatchEvent(
    new CustomEvent("octa:rendered", {
      detail: { view: state.view, meta: P.meta },
    }),
  );
  return { view: state.view, unit: ACTIVE_UNIT };
}
renderPayload.refetch = async function () {
  const fetcher = renderPayload.fetcher || window.OCTA?.refetch;
  if (typeof fetcher !== "function")
    throw new Error("OCTA payload refetch hook not configured");
  const request = ++octaRequest;
  octaLoading = true;
  ++octaRenderGeneration;
  octaClearViews();
  const filters = {
    unit: renderPayload.selectedUnit ?? ACTIVE_UNIT,
    basis: BASIS,
    from: gstate.dateFrom,
    to: gstate.dateTo,
    payor: gstate.payor,
    specialty: gstate.specialty,
    // A combined unit's sub-filter (Banjara Hills, Vizag): the hero cards read the member picked.
    member: gstate.member,
    casemix: ["conversion", "advised", "pipeline", "slm"].includes(state.view)
      ? gstate.casemix
      : "All",
    period: gstate.period || "off",
  };
  const payload = await fetcher(filters);
  if (request !== octaRequest) return;
  renderPayload.appliedCaseMix = filters.casemix;
  return renderPayload(payload, { view: state.view });
};
renderPayload.filters = () => ({
  ...gstate,
  unit: renderPayload.selectedUnit ?? ACTIVE_UNIT,
  basis: BASIS,
});
renderPayload.currentView = () => state.view;
// Pending server predicates must never turn a selected subset into the full cohort.
renderPayload.actionFilters = (kind) => {
  const filters = kind === "pipeline" ? { ...PIPE_PRESET } : {};
  if (kind === "lost")
    for (const [key, value] of Object.entries(LOST_FILTERS)) {
      if (value) filters[key === "payor" ? "payorDetail" : key] = value;
    }
  if (kind === "lost" && LOST_SELECTED.size)
    filters.selectedUhids = [...LOST_SELECTED];
  // The tables' own labels, narrowed by the server. Page filters reach only the lists they fit:
  // a coordinator has no patient-list column, and an OPP list has no such rows yet.
  const LABELS = !["opp", "opportunity"].includes(kind);
  const SLM_LISTS = [
    "pipeline",
    "olderOpen",
    "lost",
    "captured",
    "advised",
    "admitted",
  ];
  const ids = {
    ...(LABELS
      ? {
          "cf-dept": "deptLabel",
          "cf-doctor": "doctorLabel",
          "conv-dept": "deptLabel",
          "conv-doctor": "doctorLabel",
          "pipe-dept": "deptLabel",
          "pipe-doctor": "doctorLabel",
          "slm-dept": "deptLabel",
          "slm-doctor": "doctorLabel",
          "rep-dept": "deptLabel",
          "rep-doctor": "doctorLabel",
        }
      : {}),
    ...(kind === "pipeline" ? { "pipe-age": "age" } : {}),
    ...(["pipeline", "olderOpen"].includes(kind)
      ? { "pipe-chal": "challenge" }
      : {}),
    ...(SLM_LISTS.includes(kind) ? { "slm-slm": "slm" } : {}),
    // The older popup's own selects; what they cannot narrow still refuses a broader list.
    ...(kind === "pipeline"
      ? {
          "pf-age": "age",
          "pf-payor": "payorDetail",
          "pf-est": "estimate",
          "pf-chal": "challenge",
        }
      : {}),
  };
  for (const [id, key] of Object.entries(ids)) {
    const value = document.getElementById(id)?.value;
    if (value) filters[key] = value;
  }
  const chosen =
    state.view === "compliance"
      ? [compDeptsChosen(), compDocsChosen()]
      : state.view === "conversion"
        ? [convDeptsChosen(), convDocsChosen()]
        : state.view === "slm"
          ? [slmDeptsChosen(), slmDocsChosen()]
          : null;
  if (LABELS && chosen) {
    const [depts, docs] = chosen;
    if (depts.length > 1) {
      delete filters.deptLabel;
      filters.deptLabels = JSON.stringify(depts);
    } else if (depts.length === 1) filters.deptLabel = depts[0];
    if (docs.length > 1) {
      delete filters.doctorLabel;
      filters.doctorLabels = JSON.stringify(docs);
    } else if (docs.length === 1) filters.doctorLabel = docs[0];
  }
  return filters;
};
// The custom builder's columns once generated; the file then matches the preview.
renderPayload.customColumns = () =>
  document.getElementById("custom-report")?.style?.display === "none" ||
  !document.getElementById("custom-head")?.children?.length
    ? null
    : customVisibleIdx().map((i) => MOM_HEADERS[i]);
/* A saved report brings back its chosen columns: the builder opens with them and shows them. */
renderPayload.restoreCustomColumns = (names) => {
  const chosen = names
    .map((name) => MOM_HEADERS.indexOf(name))
    .filter((i) => i >= 0);
  if (!chosen.length) return;
  CUSTOM_COLS = new Set(chosen);
  const builder = document.getElementById("custom-builder");
  if (builder?.style.display === "none") toggleCustomReport();
  else buildCustomColPanel();
  generateCustomReport();
};
renderPayload.selectView = selectView;
renderPayload.go = (view) => go(view);
window.OCTA_RENDER = renderPayload;

/* One wording for the cards' footer and the lists. */
function octaLeadStamp(leads) {
  return leads && leads.kind === "summary"
    ? "Lead figures refreshed " +
        (octaDay(leads.refreshedAt) || "at an unknown time") +
        (leads.stale ? " (refresh overdue)" : "")
    : "";
}
function octaPercent(value, digits = 0) {
  return value == null || !Number.isFinite(Number(value))
    ? "Not available"
    : Number(value).toFixed(digits) + "%";
}
function octaFixed(value, digits = 0) {
  return value == null || !Number.isFinite(Number(value))
    ? "Not available"
    : Number(value).toFixed(digits);
}

// Keep missing source values explicit in legacy text templates.
function go(view, options) {
  // The Conversion page reads the Advised base only; arriving on the OP base switches it back.
  if (view === "conversion" && BASIS === "op") {
    const adv = document.querySelector(`[onclick="setBasis('adv',this)"]`);
    void setBasis("adv", adv);
  }
  const result = octaGoCore(view, options);
  const root = document.getElementById("view-" + view);
  if (root) {
    root
      .querySelectorAll(".kcard.neutral .k-status,.fbar i.neutral")
      .forEach((el) => {
        el.style.background = "var(--line)";
        el.style.color = "var(--slate2)";
      });
    root.querySelectorAll(".kcard.neutral").forEach((el) => {
      el.style.borderColor = "var(--line)";
    });
    // A missing figure reads as a calm note, never as a headline number.
    root
      .querySelectorAll(".u-val,.k-val,.oc-v,.mk .v,.bic-val,.bic-avg,.pl-big")
      .forEach((el) =>
        el.classList.toggle(
          "octa-na",
          el.textContent.trim() === "Not available",
        ),
      );
  }
  return result;
}

/* Every table sorts on its headings; a sort resets on leaving the page (spec D.2, section K).
   Tables with their own sort, and metric-by-month tables read across, are left alone. */
const TABLE_SORT = new Map();
const sortKeyOf = (table) =>
  table.id ||
  [...document.querySelectorAll("table")].indexOf(table) +
    ":" +
    table.rows[0]?.textContent;
const sortableTable = (table) =>
  table.tHead &&
  table.tBodies[0] &&
  !table.classList.contains("metric-tbl") &&
  !table.classList.contains("no-sort") &&
  table.tHead.rows.length < 2 &&
  !table.querySelector("th[onclick]") &&
  !table.tBodies[0].querySelector("input,select,textarea");
function cellSortValue(cell) {
  const text = (cell?.textContent || "").trim();
  if (!text || /^(—|--|-|Not available)/.test(text)) return null;
  const number = text.replace(/[₹,\s▲▼]/g, "").match(/^-?\d+(\.\d+)?/);
  return number ? Number(number[0]) : text.toLowerCase();
}
function applyTableSort(table, { idx, dir }) {
  const body = table.tBodies[0];
  const groups = [];
  const pinned = [];
  // The Reports matrices: a department's total heads its doctors; the grand total stays last.
  const nested = ["tbl-report", "tbl-mom", "tbl-custom"].includes(table.id);
  for (const row of [...body.rows]) {
    const child = row.matches(".drill-row,.matrix-drill,.comp-drill");
    if (
      row.classList.contains("grand-total") ||
      (row.classList.contains("total-row") && !nested)
    )
      pinned.push(row);
    else if (
      (child || (nested && !row.classList.contains("total-row"))) &&
      groups.length
    )
      groups.at(-1).push(row);
    else groups.push([row]);
  }
  const order = (a, b) => {
    const x = cellSortValue(a.cells[idx]),
      y = cellSortValue(b.cells[idx]);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    if (typeof x !== typeof y) return typeof x === "number" ? -1 : 1;
    return (x < y ? -1 : x > y ? 1 : 0) * dir;
  };
  groups.sort((a, b) => order(a[0], b[0]));
  if (nested)
    groups.forEach((g) => g.splice(1, g.length, ...g.slice(1).sort(order)));
  body.append(...groups.flat(), ...pinned);
}
function decorateSortHeads(table, sort) {
  [...table.tHead.rows[0].cells].forEach((th, i) => {
    th.classList.add("sortable");
    th.classList.toggle("sorted", sort?.idx === i);
    th.dataset.sortCol = String(i);
    const mark = sort?.idx === i ? (sort.dir > 0 ? "▲" : "▼") : "⇅";
    const ar = th.querySelector(".sort-ar");
    if (!ar)
      th.insertAdjacentHTML(
        "beforeend",
        ' <span class="sort-ar">' + mark + "</span>",
      );
    else if (ar.textContent !== mark) ar.textContent = mark;
  });
}
let sortObserver;
function refreshTableSorts() {
  sortObserver?.disconnect();
  document.querySelectorAll("table").forEach((table) => {
    const body = table.tBodies[0];
    if (table.tHead && body && !body.rows.length && table.id)
      body.innerHTML =
        '<tr class="no-records"><td class="note" style="text-align:left" colspan="' +
        (table.tHead.rows[0]?.cells.length || 1) +
        '">No records for this selection.</td></tr>';
    if (!sortableTable(table)) return;
    const sort = TABLE_SORT.get(sortKeyOf(table));
    decorateSortHeads(table, sort);
    if (sort) applyTableSort(table, sort);
  });
  sortObserver?.observe(document.body, { childList: true, subtree: true });
}
document.addEventListener("click", (event) => {
  const th = event.target?.closest?.("th");
  const table = th?.closest("table");
  if (!table || !th.dataset.sortCol || !sortableTable(table)) return;
  const key = sortKeyOf(table);
  const idx = Number(th.dataset.sortCol);
  const was = TABLE_SORT.get(key);
  TABLE_SORT.set(key, { idx, dir: was?.idx === idx ? -was.dir : -1 });
  refreshTableSorts();
});
if (typeof MutationObserver !== "undefined") {
  let queued = false;
  sortObserver = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      refreshTableSorts();
      frameWideTables();
      roundShownRates();
    });
  });
  sortObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
}

/* A rate reads to one decimal wherever it is drawn: "36.36363636363637%" is never shown, from any table. */
function roundShownRates() {
  if (typeof document.createTreeWalker !== "function") return;
  document.querySelectorAll?.(".view.on").forEach((root) => {
    const walker = document.createTreeWalker(root, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      if (/\d\.\d{3,}\s*%/.test(node.nodeValue))
        node.nodeValue = node.nodeValue.replace(
          /(\d+\.\d{3,})(\s*%)/g,
          (_, n, mark) => pct2(Number(n)) + mark,
        );
  });
}
/* On a phone, a table wider than the screen scrolls inside its own frame, never the page. */
function frameWideTables() {
  if (window.innerWidth > 760) return;
  document.querySelectorAll(".view.on table").forEach((t) => {
    if (t.getBoundingClientRect().width <= window.innerWidth) return;
    for (let p = t.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === "auto" || o === "scroll") return;
    }
    t.parentElement.style.overflowX = "auto";
  });
}
/* Browser or phone Back: one step inside the app while there is one to take, then it leaves. */
if (window.history?.pushState && window.addEventListener) {
  history.pushState({ octa: true }, "");
  window.addEventListener("popstate", (event) => {
    if (window.OCTA_POPUP_BACK?.(event)) return;
    const inside =
      NAV_STACK.length ||
      document.querySelector("dialog[open]") ||
      document.getElementById("modal-veil")?.classList.contains("on");
    if (!inside) return history.back();
    history.pushState({ octa: true }, "");
    goBack();
  });
}
// Explicit classic-script entrypoints used by HTML, runtime hooks and renderer contracts.
Object.assign(window, {
  toggleMatrixDrill,
  // Conversion: several departments and the user's saved views of them (inline handlers).
  toggleConvDepts,
  clearConvDepts,
  tickAllConvDepts,
  octaLeadSourceRows: () => LEAD_SOURCE_SHOWN,
  applyConvDeptsPanel,
  // Compliance: several departments and doctors, chips, sorting, the patient list (inline handlers).
  toggleCompDocs,
  clearCompDocs,
  toggleConvDocs,
  clearConvDocs,
  toggleSlmDepts,
  toggleSlmDocs,
  clearSlmDepts,
  clearSlmDocs,
  msSearch,
  msTickAll,
  msApply,
  msToggle,
  removeFilterChip,
  compSortBy,
  openCompPatientList,
  standardLeakage,
  toggleCompDepts,
  clearCompDepts,
  tickAllCompDepts,
  applyCompDeptsPanel,
  pickConvView,
  saveConvView,
  deleteConvView,
  octaLeadStamp,
  // Command Center and Insights (inline handlers).
  setHomeNumbers,
  setHomePeriod,
  setHomeBasis,
  setHomeSource,
  setOvService,
  setOvCluster,
  ovOpen,
  ovRetry,
  ovExcel,
  ovDrillToggle,
  ovDrillRetry,
  setInsightTab,
  insightsRetry,
  pwToggle,
  pwSide,
  pwRetry,
  pwRetryRead,
  pwRetryUnits,
  informHcos,
  toggleFilterViews,
  filterViewPick,
  filterViewSave,
  filterViewNaming,
  filterViewDelete,
  openSourceSplit,
  shareConvTemplate,
  navTo,
  jumpCrumb,
  goBack,
  setMode,
  applyFilters,
  openOwnerModal,
  emailOwner,
  octaOpenDepartment,
  ruleRowOpen,
  toggleMxCluster,
  toggleCompDept,
  emailComplianceSLM,
  openComplianceAction,
  setConvSort,
  downloadConvReport,
  toggleConvCols,
  toggleConvCol,
  saveConvTemplate,
  renderServiceWindows,
  saveServiceWindows,
  applyConvTemplate,
  toggleSlmLevel,
  toggleCoord,
  openMissedPrescriptions,
  alertToggle,
  alertSelectAll,
  alertPrepare,
  funnelStage,
  setPagePayor,
  applyReportDates,
  flashCell,
  toggleAdvDoctor,
  advPatients,
  octaEmailAllHcos,
  renderOwnerRows,
  downloadPipeUhid,
  pfTrack,
  pfDepth,
  pfAge,
  pfChal,
  pfOpen,
  pfClose,
  pfDownload,
  clearPipePreset,
  workNowStale,
  octaWorkNow,
  octaCheckThreshold,
  workNowFilter,
  workNowToggle,
  workNowSelectAll,
  workNowPrepare,
  askFollowUp,
  openDoctor,
  toggleConvDept,
  toggleConvDoctor,
  convPatients,
  openOppProcedure,
  openOppAged,
  renderSvcOther,
  renderOpp,
  renderLinac,
  renderServiceTab,
  svcPatients,
  toggleSvcDept,
  toggleSvcDoctor,
  saveClusters,
  saveAutomaticEmails,
  saveSlmAccess,
  saveTypedDomains,
  saveCapabilities,
  saveArpdFromForm,
  saveRecipientsFromForm,
  saveTemplateFromForm,
  saveSlmRoutingFromForm,
  showSlmRouting,
  showEmailTemplate,
  addUserFromForm,
  loadChangeLog,
  octaTestAlert,
  setReconFilter,
  emailReconList,
  setLostFilter,
  toggleLostSel,
  toggleLostAll,
  emailLostList,
  downloadLostList,
  goAdvisedDeptTable,
  sendLeads,
  setSeg,
  toggleDatePicker,
  pickDatePreset,
  applyCustomDate,
  emailSpoc,
  sendMail,
  emailMissedCaptures,
  emailAdvDoctor,
  emailNeverCalled,
  setNcFilter,
  drillUnit,
  toggleFlashCols,
  toggleFlashCol,
  toggleCustomReport,
  toggleCustomCol,
  generateCustomReport,
  downloadCustomReport,
  closeCustomReport,
  downloadCustomPDF,
  exportReportXLS,
  exportMomXLS,
  saveExceptions,
  testException,
  saveMetricOwners,
  saveStatusBands,
  resetFilters,
  applyThresholds,
  setLeagueService,
  setLeagueSort,
  openStaleDrill,
  setStaleFilter,
  emailStaleList,
  emailAllHco,
  setActiveCluster,
  emailHcoDirect,
  toggleAdvDept,
  selectAdvisedService,
  downloadOppReport,
  drillComplianceDept,
  setBasis,
  onUnitFilterChange,
  drillUnitMetric,
  openConvTrend,
  setConvTrend,
  setConvChartMode,
  convPeriodList,
  setConvSpecialty,
  renderAdvisedPage,
});
