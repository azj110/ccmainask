/*
 * Settings → WhatsApp → Triggers (docs/whatsapp/PRD-phase2.md T1–T7). Lane trg-builder-ui owns
 * this file. Sub-views: the list, the builder (WHEN / IF / FOR / THEN / LIMITS in plain
 * sentences), one trigger's detail (approval, lifecycle, Test now, Backtest), the firing log and
 * the settings (WhatsApp groups of users, quiet hours, daily cap, digest time).
 * The builder's draft is a TriggerBody (triggers/schema.ts) with every default filled in, so a
 * saved trigger re-opens and saves back unchanged. The server decides who may do what; this
 * screen only hides what it would refuse. Admins only. Every value shown goes through esc();
 * HTML is built by concatenation, and data keys reach handlers through value attributes.
 */
(function () {
  "use strict";
  if (!window.OCTA_WA) return;
  const esc = window.OCTA_WA.esc;
  const API = "/api/octa/whatsapp";
  const H = "OCTA_WA_TRIGGERS";

  /* ---------- words ---------- */

  const STATUS = {
    draft: "Draft",
    awaiting_admin: "Waiting for approval",
    rejected_by_admin: "Rejected by admin",
    approved: "Approved, not switched on",
    active: "Active",
    paused: "Paused",
    retired: "Retired",
  };
  const TRAIL = {
    created: "Created",
    edited: "Edited",
    new_version: "New version started",
    submitted: "Sent for approval",
    approved: "Approved",
    rejected: "Rejected",
    activated: "Switched on",
    paused: "Paused",
    resumed: "Resumed",
    retired: "Retired",
    superseded: "Replaced by a newer version",
  };
  const ACTED = {
    submit: "Sent for approval.",
    activate: "Switched on.",
    pause: "Paused.",
    resume: "Resumed.",
    retire: "Retired.",
    versions: "New draft version started from the live one.",
  };
  const PRIORITY = [
    ["high", "High (sends in quiet hours)"],
    ["normal", "Normal (held in quiet hours)"],
    ["low", "Low (dropped in quiet hours, goes to the digest)"],
  ];
  const LEVEL = {
    group: "group",
    cluster: "cluster",
    unit: "hospital",
    department: "specialty",
    doctor: "doctor",
  };
  const LEVELS = ["group", "cluster", "unit", "department", "doctor"];
  const PLURAL = {
    cluster: "clusters",
    unit: "hospitals",
    department: "specialties",
    doctor: "doctors",
  };
  const MIN_BASE = {
    group: 20,
    cluster: 20,
    unit: 20,
    department: 20,
    doctor: 10,
  };
  const KPI = {
    compliance: "Compliance",
    advice: "Admission advice",
    advip: "Advised → IP",
    opip: "OP → IP",
    opp: "OPP",
    petct: "PET-CT conversion",
    ct: "CT conversion",
    mri: "MRI conversion",
    lab: "Lab conversion",
    pharmacy: "Pharmacy conversion",
    linac: "LINAC conversion",
    opd_billed: "OPD billed",
    captured: "OPD captured",
    advised: "Advised",
    admitted: "Admitted",
    pipeline: "Open pipeline",
    stale: "Stale leads",
    lost: "Lost leads",
  };
  const COUNT_ONLY = [
    "opd_billed",
    "captured",
    "advised",
    "admitted",
    "pipeline",
    "stale",
    "lost",
  ];
  const PERIODS = [
    ["yesterday", "yesterday"],
    ["week_to_date", "this week so far"],
    ["last_week", "last closed week"],
    ["month_to_date", "this month so far"],
    ["last_month", "last closed month"],
    ["quarter_to_date", "this quarter so far"],
    ["last_quarter", "last closed quarter"],
    ["rolling", "the last N days"],
    ["custom", "chosen dates"],
  ];
  const COMPARES = [
    ["none", "nothing (the value itself)"],
    ["target", "the approved target"],
    ["band", "the status band"],
    ["previous", "the period before"],
    ["same_last_year", "the same period last year"],
    ["custom_period", "chosen dates"],
    ["group_average", "the group average"],
    ["cluster_average", "the cluster average"],
  ];
  const OPERATORS = [
    ["above", "is above"],
    ["below", "is below"],
    ["between", "is between"],
    ["fell_by", "fell by at least"],
    ["rose_by", "rose by at least"],
    ["changed_by", "moved either way by at least"],
    ["crossed", "crossed it"],
    ["entered_band", "entered the band"],
    ["left_band", "left the band"],
    ["top_n", "is in the top"],
    ["bottom_n", "is in the bottom"],
    ["no_data", "has no data"],
  ];
  const CHANGE_OPS = ["rose_by", "fell_by", "changed_by"];
  const BAND_OPS = ["entered_band", "left_band"];
  const BANDS = [
    ["on", "On track"],
    ["watch", "Watch"],
    ["off", "Off track"],
  ];
  const ROLES = [
    ["unit_head", "Unit head"],
    ["cluster_head", "Cluster head"],
    ["ops_head", "Ops head"],
    ["slm_head", "SLM head"],
    ["cxo", "CXO"],
    ["dept_slm", "Department SLM / HCO"],
  ];
  const STEP_ROLES = ["cluster_head", "ops_head", "cxo"];
  const SOURCES = [
    ["scope_name", "Name of what fired (hospital, specialty, doctor)"],
    ["unit", "Hospital"],
    ["cluster", "Cluster"],
    ["kpi_name", "KPI name"],
    ["kpi_value", "KPI value"],
    ["compare_value", "Compared value (target, previous…)"],
    ["change", "Change"],
    ["period", "Period"],
    ["date", "Date"],
    ["cc_link", "Command Center link"],
    ["first_name", "Recipient's first name"],
    ["match_list", "List of matches"],
    ["match_count", "Number of matches"],
  ];
  const LIST_SOURCES = ["match_list", "match_count"];
  const FIELD_DEFAULT = { target: "compare_value", link: "cc_link" };
  const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const EVENTS = [
    ["data_late", "a data feed is late"],
    ["message_failed", "a WhatsApp message failed"],
    ["template_problem", "Meta rejected, paused or disabled a template"],
  ];
  const WHENS = [
    ["data_refreshed", "after each data refresh (recommended for KPIs)"],
    ["once", "once, at"],
    ["daily", "every day at"],
    ["weekly", "on chosen weekdays at"],
    ["monthly", "every month on"],
    ["every_hours", "every few hours"],
    ["system", "when a system event happens"],
  ];
  const REASONS = {
    stale_data: "data not fresh",
    no_data: "no data",
    below_min_base: "below the minimum base",
    unmapped_doctor: "doctor not mapped in the doctor master",
  };
  const VERDICT = {
    fired: "Fired",
    clear: "Clear",
    not_checked: "Not checked",
  };
  /** Saved-report datasets that are totals only (platform/datasets.ts shape "report"). */
  const AGGREGATE_DATASETS = ["flash", "mom", "opportunity"];

  /* ---------- state ---------- */

  const s = {
    panel: null,
    view: "list",
    filter: "",
    list: null,
    listError: "",
    opts: null,
    optsError: "",
    scopes: {},
    users: null,
    groups: null,
    groupsMsg: "",
    limitsSet: null,
    limitsMsg: "",
    reports: null,
    templates: null,
    tplFields: {},
    current: null,
    rev: null,
    draft: null,
    errors: {},
    summary: null,
    checking: false,
    slots: [],
    msg: "",
    busy: false,
    search: {},
    test: null,
    job: null,
    btDays: 30,
    log: {
      from: "",
      to: "",
      triggerId: "",
      verdict: "",
      runs: null,
      msg: "",
      run: null,
    },
    seq: 0,
  };
  const byId = (id) => document.getElementById(id);
  const req = (path, options) => window.OCTA.request(API + path, options);
  const post = (path, body) =>
    req(path, { method: "POST", body: JSON.stringify(body) });
  const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const admin = () =>
    !!(
      window.OCTA &&
      window.OCTA.canAccessSettings &&
      window.OCTA.canAccessSettings()
    );
  const later = (fn, ms) =>
    typeof window.setTimeout === "function" ? window.setTimeout(fn, ms) : null;
  const IST = 330 * 60000;
  // Stored times are UTC; staff read IST, as on the other WhatsApp tabs.
  const when = (iso) => {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return "";
    return (
      new Date(t + IST).toISOString().slice(0, 16).replace("T", " ") + " IST"
    );
  };
  const istDay = (offsetDays) =>
    new Date(Date.now() + IST + (offsetDays || 0) * 86400000)
      .toISOString()
      .slice(0, 10);
  const istLocal = (iso) => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? "" : new Date(t + IST).toISOString().slice(0, 16);
  };
  const fromIstLocal = (v) => {
    const t = Date.parse(String(v) + ":00+05:30");
    return Number.isNaN(t) ? String(v) : new Date(t).toISOString();
  };
  const num = (v) =>
    v === "" || v === null || v === undefined ? null : Number(v);
  const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");
  const cap = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
  const kpiLabel = (k) => {
    const o = s.opts && (s.opts.kpis || []).find((x) => x.key === k);
    return (o && o.label) || KPI[k] || k;
  };
  const labelOf = (list, key) => {
    const hit = list.find((x) => x[0] === key);
    return hit ? hit[1] : key;
  };
  const slug = (p) => String(p).replace(/[^a-z0-9]+/gi, "-");

  /* ---------- small HTML helpers ---------- */

  const option = (value, text, selected, disabled) =>
    '<option value="' +
    esc(value) +
    '"' +
    (selected ? " selected" : "") +
    (disabled ? " disabled" : "") +
    ">" +
    esc(text) +
    "</option>";
  const select = (id, aria, value, options, onchange) =>
    '<select id="' +
    id +
    '" aria-label="' +
    esc(aria) +
    '" onchange="' +
    onchange +
    '">' +
    options
      .map((o) => option(o[0], o[1], String(o[0]) === String(value), o[2]))
      .join("") +
    "</select>";
  const input = (id, aria, value, handler, extra) =>
    '<input id="' +
    id +
    '" aria-label="' +
    esc(aria) +
    '" value="' +
    esc(value === null || value === undefined ? "" : value) +
    '"' +
    (handler ? ' oninput="' + handler + '"' : "") +
    (extra || "") +
    ">";
  const check = (id, aria, checked, handler, value) =>
    '<input type="checkbox" id="' +
    id +
    '" aria-label="' +
    esc(aria) +
    '"' +
    (value !== undefined ? ' value="' + esc(value) + '"' : "") +
    (checked ? " checked" : "") +
    ' onchange="' +
    handler +
    '">';
  const button = (text, handler, cls, extra) =>
    '<button type="button" class="btn' +
    (cls ? " " + cls : "") +
    '" onclick="' +
    handler +
    '"' +
    (extra || "") +
    ">" +
    esc(text) +
    "</button>";
  /** An error slot next to an input; the live check fills it without redrawing the form. */
  const slot = (path) => {
    s.slots.push(path);
    return (
      '<div class="wa-trg-err" id="wa-trg-err-' +
      slug(path) +
      '">' +
      esc(s.errors[path] || "") +
      "</div>"
    );
  };
  const table = (head, rows, cls) =>
    '<div class="wa-trg-scroll"><table class="wa-trg-table' +
    (cls ? " " + cls : "") +
    '"><thead><tr>' +
    head.map((x) => "<th>" + esc(x) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows.join("") +
    "</tbody></table></div>";
  const chip = (status) =>
    '<span class="wa-trg-chip wa-trg-' +
    esc(status) +
    '">' +
    esc(STATUS[status] || status || "") +
    "</span>";

  /* ---------- loads ---------- */

  async function loadOnce(key, fn) {
    if (s[key] !== null) return;
    try {
      s[key] = await fn();
    } catch (e) {
      s[key] = null;
      if (key === "opts")
        s.optsError = (e && e.message) || "could not be loaded";
      return;
    }
    if (["builder", "settings", "detail"].includes(s.view)) paint();
  }
  const loadOptions = () => loadOnce("opts", () => req("/trigger-options"));
  const loadUsers = () =>
    loadOnce("users", async () => {
      const r = await req("/recipients");
      return (r.recipients || []).map((u) => ({
        key: u.userId,
        label: u.displayName || u.userId,
      }));
    });
  const loadGroups = () => loadOnce("groups", () => req("/trigger-groups"));
  const loadLimits = () => loadOnce("limitsSet", () => req("/trigger-limits"));
  const loadTemplates = () =>
    loadOnce(
      "templates",
      async () => (await req("/test-send/templates")).templates || [],
    );
  /** What started a run, in plain words. */
  function causeText(cause) {
    const c = String(cause || "");
    if (c === "data_refreshed") return "after a data refresh";
    if (c === "schedule") return "on schedule";
    if (c === "test") return "Test now";
    if (c === "backtest") return "backtest";
    if (c.startsWith("system:"))
      return "system: " + c.slice(7).replace(/_/g, " ");
    return c.replace(/_/g, " ");
  }
  /** The template's Meta name once the list has loaded (it loads on first use and repaints). */
  function templateName(id) {
    if (s.templates === null) {
      void loadTemplates();
      return "…";
    }
    const t = (s.templates || []).find((x) => x.templateId === id);
    return t ? t.metaName : "(no longer approved)";
  }
  const loadReports = () =>
    loadOnce("reports", async () => {
      // The report builder's own read (runtime.js), used read-only.
      const r = await window.OCTA.request("/api/octa/reports");
      return r.reports || [];
    });
  const scopeKey = (level, units) =>
    level + "|" + (units === "all" ? "all" : units.join(","));
  async function loadScopes(level, units) {
    const key = scopeKey(level, units);
    if (s.scopes[key]) return;
    s.scopes[key] = { loading: true, items: [] };
    try {
      const r = await req(
        "/trigger-scopes?level=" +
          encodeURIComponent(level) +
          "&units=" +
          encodeURIComponent(units === "all" ? "all" : units.join(",")),
      );
      s.scopes[key] = { items: r.scopes || [] };
    } catch (e) {
      s.scopes[key] = {
        items: [],
        error: (e && e.message) || "could not be loaded",
      };
    }
    if (s.view === "builder") paint();
  }
  async function loadTemplateFields(id) {
    if (!id || s.tplFields[id]) return s.tplFields[id];
    try {
      const r = await req(
        "/test-send/template?templateId=" + encodeURIComponent(id),
      );
      s.tplFields[id] = { fields: r.fields || [], samples: r.samples || {} };
    } catch {
      s.tplFields[id] = { fields: [], samples: {}, error: true };
    }
    return s.tplFields[id];
  }

  /* ---------- KPI × level (T4.6) ---------- */

  function kpiAt(kpi, level) {
    const list = s.opts && s.opts.kpis;
    if (!Array.isArray(list)) return { ok: true };
    const o = list.find((x) => x.key === kpi);
    if (!o) return { ok: false, reason: "not offered by the engine" };
    if ((o.levels || []).includes(level)) return { ok: true };
    const why =
      (o.unavailable && o.unavailable[level]) ||
      (o.reasons && o.reasons[level]) ||
      (o.why && o.why[level]);
    return {
      ok: false,
      reason:
        why ||
        "the app cannot compute it honestly at the " + LEVEL[level] + " level",
    };
  }
  function formsOf(kpi) {
    const list = s.opts && s.opts.kpis;
    const o = Array.isArray(list) && list.find((x) => x.key === kpi);
    if (o && Array.isArray(o.forms) && o.forms.length) return o.forms;
    return COUNT_ONLY.includes(kpi) ? ["count"] : ["pct", "count"];
  }

  /* ---------- the draft: a TriggerBody with defaults filled (mirrors schema.ts) ---------- */

  function fillCondition(c) {
    // Count-only KPIs are always sent as counts (the API refuses pct for them).
    c.form = COUNT_ONLY.includes(c.kpi) ? "count" : c.form || "pct";
    c.filters = Object.assign(
      { specialtyGroup: "All", payor: "All", basis: "op" },
      c.filters || {},
    );
    if (
      c.compare &&
      c.compare.kind === "period" &&
      c.compare.likeForLike === undefined
    )
      c.compare.likeForLike = true;
    return c;
  }
  const fillRecipients = (r) =>
    Object.assign({ users: [], roles: [], groups: [] }, r || {});
  function fill(b) {
    const d = {
      name: b.name || "",
      description: b.description || "",
      priority: b.priority || "normal",
      when: clone(b.when) || { kind: "data_refreshed" },
      conditions: clone(b.conditions) || { join: "and", items: [] },
      persistence: clone(b.persistence) || { kind: "now" },
      minBase: b.minBase === undefined ? null : b.minBase,
      scope: Object.assign(
        { units: "all", mode: "each", message: "per_scope" },
        clone(b.scope) || { level: "unit", ids: "all" },
      ),
      actions: (clone(b.actions) || []).map((a) =>
        a.kind === "email" && a.fallbackOnly === undefined
          ? Object.assign({}, a, { fallbackOnly: false })
          : a,
      ),
      recipients: fillRecipients(clone(b.recipients)),
      escalation: { steps: [] },
      limits: Object.assign(
        {
          cooldownHours: 24,
          rearm: { kind: "after_clear" },
          quietHours: "follow",
        },
        clone(b.limits) || {},
      ),
    };
    d.conditions.items.forEach((it) =>
      it.items ? it.items.forEach(fillCondition) : fillCondition(it),
    );
    d.escalation.steps = ((b.escalation && b.escalation.steps) || []).map(
      (st) => ({
        afterHours: st.afterHours,
        recipients: fillRecipients(clone(st.recipients)),
      }),
    );
    return d;
  }
  /** What the API receives: the draft without empty optional values. */
  function bodyOf(d) {
    const b = clone(d);
    b.actions.forEach((a) => {
      if (a.kind === "email" && !String(a.subject || "").trim())
        delete a.subject;
    });
    const tidy = (c) => {
      const o = c.operator;
      if (
        (o.op === "above" || o.op === "below") &&
        (o.value === null || o.value === undefined)
      )
        delete o.value;
    };
    b.conditions.items.forEach((it) =>
      it.items ? it.items.forEach(tidy) : tidy(it),
    );
    if (!b.limits.activeFrom) delete b.limits.activeFrom;
    if (!b.limits.activeTo) delete b.limits.activeTo;
    return b;
  }
  function nextId() {
    let max = 0;
    for (const it of s.draft.conditions.items)
      for (const c of it.items || [it])
        max = Math.max(max, Number(String(c.id).slice(1)) || 0);
    return "c" + (max + 1);
  }
  function newCondition() {
    const level = s.draft ? s.draft.scope.level : "unit";
    const kpi =
      ["advip", "compliance"].find((k) => kpiAt(k, level).ok) || "advip";
    return fillCondition({
      id: s.draft ? nextId() : "c1",
      kpi,
      form: "pct",
      period: { kind: "month_to_date" },
      compare: { kind: "period", which: "previous", likeForLike: true },
      operator: { op: "fell_by", amount: 5, unit: "points" },
    });
  }
  function blank() {
    s.draft = null;
    const d = fill({
      name: "",
      when: { kind: "data_refreshed" },
      conditions: { join: "and", items: [] },
      scope: { level: "unit", ids: "all" },
      actions: [],
      recipients: { roles: ["unit_head"] },
    });
    d.conditions.items.push(newCondition());
    s.draft = d;
  }
  const BODY_KEYS = [
    "name",
    "description",
    "priority",
    "when",
    "conditions",
    "persistence",
    "minBase",
    "scope",
    "actions",
    "recipients",
    "escalation",
    "limits",
  ];
  const strip = (v) => {
    const b = {};
    for (const k of BODY_KEYS) if (v[k] !== undefined) b[k] = v[k];
    return b;
  };

  // A condition by its path: "2" (top level) or "1.0" (inside group 1).
  function condAt(path) {
    const [a, b] = String(path).split(".").map(Number);
    const top = s.draft && s.draft.conditions.items[a];
    if (!top) return null;
    if (b === undefined || Number.isNaN(b)) return top.items ? null : top;
    return top.items ? top.items[b] || null : null;
  }
  const condPath = (path) => {
    const [a, b] = String(path).split(".");
    return "conditions.items." + a + (b !== undefined ? ".items." + b : "");
  };

  /* ---------- views ---------- */

  function paint() {
    if (!s.panel) return;
    if (!admin()) {
      s.panel.innerHTML = "";
      return;
    }
    s.slots = [];
    const body =
      s.view === "builder"
        ? builder()
        : s.view === "detail"
          ? detail()
          : s.view === "log"
            ? logView()
            : s.view === "settings"
              ? settingsView()
              : listView();
    s.panel.innerHTML = '<div class="wa-trg">' + nav() + body + "</div>";
  }
  function nav() {
    const on = (key) =>
      s.view === key ||
      (key === "list" && (s.view === "builder" || s.view === "detail"));
    const item = (key, text) =>
      '<button type="button" class="wa-trg-nav-btn" aria-pressed="' +
      on(key) +
      '" onclick="' +
      H +
      ".go('" +
      key +
      "')\">" +
      esc(text) +
      "</button>";
    return (
      '<nav class="wa-trg-nav" aria-label="Triggers">' +
      item("list", "Triggers") +
      item("log", "Firing log") +
      item("settings", "Groups and limits") +
      "</nav>"
    );
  }
  function fail(e) {
    const body = (e && e.body) || {};
    s.errors = body.fields || {};
    s.msg =
      body.error === "version_conflict"
        ? "Someone else changed this trigger. Go back and open it again."
        : body.error === "not_approved"
          ? "Test and backtest use an approved version; this trigger has none yet."
          : body.message || (e && e.message) || "That didn't work.";
  }
  async function run(fn) {
    if (s.busy) return;
    s.busy = true;
    s.msg = "";
    s.errors = {};
    try {
      await fn();
    } catch (e) {
      fail(e);
    }
    s.busy = false;
    paint();
  }

  /* ---------- list (T1.4) ---------- */

  async function loadList() {
    s.listError = "";
    try {
      const r = await req(
        "/triggers" +
          (s.filter ? "?status=" + encodeURIComponent(s.filter) : ""),
      );
      s.list = r.triggers || [];
    } catch (e) {
      s.list = null;
      s.listError = (e && e.message) || "The triggers could not be loaded.";
    }
    if (s.view === "list" || s.view === "log") paint();
  }
  const dash = (v) => (v === null || v === undefined ? "—" : v);
  function listView() {
    const filter =
      '<div class="wa-trg-bar">' +
      select(
        "wa-trg-filter",
        "Status",
        s.filter,
        [["", "All statuses"]].concat(
          Object.keys(STATUS).map((k) => [k, STATUS[k]]),
        ),
        H + ".filter(this.value)",
      ) +
      " " +
      button("New trigger", H + ".create()") +
      "</div>";
    if (s.list === null)
      return (
        filter +
        (s.listError
          ? '<p class="note" role="alert">' + esc(s.listError) + "</p>"
          : '<p class="note">Loading triggers…</p>')
      );
    if (!s.list.length)
      return (
        filter +
        '<p class="note">' +
        (s.filter ? "No trigger has this status." : "No triggers yet.") +
        "</p>"
      );
    return (
      filter +
      table(
        [
          "Name",
          "Version",
          "Status",
          "Priority",
          "When",
          "Level",
          "Last fired",
          "Fires 7d",
          "Messages 7d",
          "Owner",
          "Last change",
        ],
        s.list.map(
          (t) =>
            '<tr><td><button type="button" class="wa-trg-link" value="' +
            esc(t.id) +
            '" onclick="' +
            H +
            '.open(this.value)">' +
            esc(t.name) +
            "</button></td><td>v" +
            esc(t.version) +
            (t.pending && t.pending.version
              ? ' <span class="note">(v' +
                esc(t.pending.version) +
                " " +
                esc(STATUS[t.pending.status] || t.pending.status || "") +
                ")</span>"
              : "") +
            "</td><td>" +
            chip(t.status) +
            "</td><td>" +
            esc(cap(t.priority || "")) +
            "</td><td>" +
            esc(t.whenSummary || "") +
            "</td><td>" +
            esc(cap(LEVEL[t.level] || t.level || "")) +
            "</td><td>" +
            esc(t.lastFiredAt ? when(t.lastFiredAt) : "never") +
            '</td><td class="num">' +
            esc(dash(t.fires7d)) +
            '</td><td class="num">' +
            esc(dash(t.messages7d)) +
            "</td><td>" +
            esc(t.owner || "") +
            "</td><td>" +
            esc(when(t.updatedAt)) +
            (t.updatedBy ? " · " + esc(t.updatedBy) : "") +
            "</td></tr>",
        ),
      )
    );
  }

  /* ---------- builder (T2–T6) ---------- */

  function builder() {
    const d = s.draft;
    const isNew = !s.current;
    return (
      '<div class="wa-trg-head">' +
      button("← Back", H + ".back()", "ghost") +
      " <h3>" +
      (isNew ? "New trigger" : "Edit " + esc(d.name)) +
      "</h3></div>" +
      (s.optsError
        ? '<p class="note" role="alert">The builder options could not be loaded (' +
          esc(s.optsError) +
          "); the server still checks every choice when you save.</p>"
        : "") +
      '<div class="wa-trg-builder"><div class="wa-trg-form">' +
      '<div class="wa-trg-line"><label class="wa-trg-grow">Name ' +
      input(
        "wa-trg-name",
        "Name",
        d.name,
        H + ".set('name',this.value)",
        ' maxlength="120"',
      ) +
      "</label></div>" +
      slot("name") +
      '<div class="wa-trg-line"><label class="wa-trg-grow">Description ' +
      input(
        "wa-trg-desc",
        "Description",
        d.description,
        H + ".set('description',this.value)",
        ' maxlength="500"',
      ) +
      "</label></div>" +
      slot("description") +
      whenSection(d) +
      ifSection(d) +
      forSection(d) +
      thenSection(d) +
      limitsSection(d) +
      '<div class="wa-trg-actions">' +
      button(
        isNew ? "Save draft" : "Update draft",
        H + ".save()",
        "",
        s.busy ? " disabled" : "",
      ) +
      ' <span class="note" role="alert" id="wa-trg-msg">' +
      esc(s.msg) +
      "</span></div></div>" +
      '<aside class="wa-trg-summary" aria-label="What this trigger does"><h4>In plain words</h4><div id="wa-trg-summary" aria-live="polite">' +
      summaryHtml() +
      "</div></aside></div>"
    );
  }
  function summaryHtml() {
    const errs = Object.keys(s.errors || {});
    return (
      (s.checking ? '<p class="note">Checking…</p>' : "") +
      (s.summary && s.summary.length
        ? "<ul>" +
          s.summary.map((x) => "<li>" + esc(x) + "</li>").join("") +
          "</ul>"
        : '<p class="note">The summary appears here as you build.</p>') +
      (errs.length
        ? '<div class="wa-trg-errs"><strong>To fix before it can be saved or sent for approval:</strong><ul>' +
          errs.map((k) => "<li>" + esc(s.errors[k]) + "</li>").join("") +
          "</ul></div>"
        : "")
    );
  }
  function showCheck() {
    const box = byId("wa-trg-summary");
    if (box) box.innerHTML = summaryHtml();
    for (const p of s.slots) {
      const el = byId("wa-trg-err-" + slug(p));
      if (el) el.textContent = s.errors[p] || "";
    }
  }
  let timer = null;
  function changed() {
    if (timer !== null && typeof window.clearTimeout === "function")
      window.clearTimeout(timer);
    timer = later(() => {
      timer = null;
      void validate();
    }, 400);
  }
  async function validate() {
    if (!s.draft) return;
    const mine = ++s.seq;
    s.checking = true;
    showCheck();
    let r;
    try {
      r = await post("/triggers/validate", bodyOf(s.draft));
    } catch (e) {
      r = {
        ok: false,
        fields: (e && e.body && e.body.fields) || {},
        summary: s.summary || [],
      };
    }
    if (mine !== s.seq) return;
    s.checking = false;
    s.errors = (r && r.fields) || {};
    s.summary = (r && r.summary) || [];
    showCheck();
  }

  /* WHEN */
  function whenSection(d) {
    const w = d.when;
    let extra = "";
    const time = (v) =>
      input(
        "wa-trg-when-time",
        "Time (IST)",
        v,
        H + ".whenField('time',this.value)",
        ' type="time"',
      ) + " IST";
    if (w.kind === "once")
      extra =
        input(
          "wa-trg-when-at",
          "Date and time (IST)",
          istLocal(w.at),
          H + ".whenField('at',this.value)",
          ' type="datetime-local"',
        ) + " IST";
    else if (w.kind === "daily") extra = time(w.time);
    else if (w.kind === "weekly")
      extra =
        '<span class="wa-trg-days" role="group" aria-label="Weekdays">' +
        WEEKDAYS.map(
          (name, i) =>
            '<label class="wa-trg-check">' +
            check(
              "wa-trg-when-day-" + (i + 1),
              name,
              (w.days || []).includes(i + 1),
              H + ".toggleDay(" + (i + 1) + ",this.checked)",
            ) +
            esc(name) +
            "</label>",
        ).join("") +
        "</span> at " +
        time(w.time);
    else if (w.kind === "monthly")
      extra =
        select(
          "wa-trg-when-mday",
          "Day of the month",
          w.day,
          Array.from({ length: 28 }, (_x, i) => [
            String(i + 1),
            "day " + (i + 1),
          ]).concat([
            ["last_day", "the last day"],
            ["first_working_day", "the first working day"],
          ]),
          H + ".whenField('day',this.value)",
        ) +
        " at " +
        time(w.time);
    else if (w.kind === "every_hours")
      extra =
        "every " +
        input(
          "wa-trg-when-hours",
          "Hours between checks",
          w.hours,
          H + ".whenField('hours',this.value)",
          ' type="number" min="1" max="24"',
        ) +
        " hours";
    else if (w.kind === "system")
      extra = select(
        "wa-trg-when-event",
        "System event",
        w.event,
        EVENTS,
        H + ".whenField('event',this.value)",
      );
    return (
      '<fieldset class="wa-trg-sec"><legend>When</legend><div class="wa-trg-line">Check ' +
      select(
        "wa-trg-when",
        "When to check",
        w.kind,
        WHENS,
        H + ".setWhen(this.value)",
      ) +
      " " +
      extra +
      "</div>" +
      slot("when") +
      (w.kind === "data_refreshed"
        ? '<p class="note">Runs once after each new data load, so nothing is checked on half-loaded data.</p>'
        : '<p class="note">All times are IST. The engine wakes every 15 minutes.</p>') +
      "</fieldset>"
    );
  }

  /* IF */
  function ifSection(d) {
    const items = d.conditions.items
      .map((it, i) => {
        if (!it.items) return condRow(String(i), it);
        return (
          '<div class="wa-trg-group" role="group" aria-label="Group ' +
          (i + 1) +
          '"><div class="wa-trg-line">' +
          select(
            "wa-trg-join-" + i,
            "Join inside group " + (i + 1),
            it.join,
            [
              ["and", "All"],
              ["or", "Any"],
            ],
            H + ".setJoin('" + i + "',this.value)",
          ) +
          " of these: " +
          button("Remove group", H + ".removeItem('" + i + "')", "ghost") +
          "</div>" +
          it.items.map((c, j) => condRow(i + "." + j, c)).join("") +
          button(
            "+ Condition in this group",
            H + ".addCondition('" + i + "')",
            "ghost",
          ) +
          "</div>"
        );
      })
      .join("");
    const p = d.persistence;
    const def = MIN_BASE[d.scope.level] || 20;
    return (
      '<fieldset class="wa-trg-sec"><legend>If</legend><div class="wa-trg-line">Fire when ' +
      select(
        "wa-trg-join",
        "Join of the conditions",
        d.conditions.join,
        [
          ["and", "all"],
          ["or", "any"],
        ],
        H + ".setJoin('',this.value)",
      ) +
      " of these are true:</div>" +
      slot("conditions") +
      items +
      '<div class="wa-trg-line">' +
      button("+ Condition", H + ".addCondition()", "ghost") +
      " " +
      button("+ Group (AND / OR)", H + ".addGroup()", "ghost") +
      "</div>" +
      '<div class="wa-trg-line">and it is true ' +
      select(
        "wa-trg-persist",
        "How long it must be true",
        p.kind,
        [
          ["now", "now"],
          ["runs", "N runs in a row"],
          ["n_of_m", "on N of the last M days"],
        ],
        H + ".setPersistence(this.value)",
      ) +
      (p.kind === "runs"
        ? " N " +
          input(
            "wa-trg-persist-n",
            "Runs in a row",
            p.n,
            H + ".set('persistence.n',this.value)",
            ' type="number" min="2" max="30"',
          )
        : "") +
      (p.kind === "n_of_m"
        ? " N " +
          input(
            "wa-trg-persist-n",
            "Days true",
            p.n,
            H + ".set('persistence.n',this.value)",
            ' type="number" min="1" max="30"',
          ) +
          " of M " +
          input(
            "wa-trg-persist-m",
            "Of the last days",
            p.m,
            H + ".set('persistence.m',this.value)",
            ' type="number" min="2" max="60"',
          )
        : "") +
      "</div>" +
      slot("persistence") +
      '<div class="wa-trg-line"><label>Minimum base ' +
      input(
        "wa-trg-minbase",
        "Minimum base",
        d.minBase,
        H + ".set('minBase',this.value)",
        ' type="number" min="0" placeholder="' + def + '"',
      ) +
      '</label> <span class="note">Skip a ' +
      esc(LEVEL[d.scope.level]) +
      " whose base count is under this; empty = the level default (default " +
      def +
      ").</span></div>" +
      slot("minBase") +
      "</fieldset>"
    );
  }
  function condRow(path, c) {
    const id = "wa-trg-c-" + slug(path);
    const call = (field) =>
      H + ".cond('" + path + "','" + field + "',this.value)";
    const level = s.draft.scope.level;
    const here = kpiAt(c.kpi, level);
    const kpis = Object.keys(KPI).map((k) => {
      const ok = kpiAt(k, level);
      return [
        k,
        ok.ok
          ? kpiLabel(k)
          : kpiLabel(k) + " — not at " + LEVEL[level] + " level: " + ok.reason,
        !ok.ok,
      ];
    });
    const forms = formsOf(c.kpi).map((f) => [f, f === "pct" ? "%" : "count"]);
    const compareKey =
      c.compare.kind === "period" ? c.compare.which : c.compare.kind;
    const pre = (name, text) =>
      '<button type="button" class="wa-trg-preset" onclick="' +
      H +
      ".preset('" +
      path +
      "','" +
      name +
      "')\">" +
      esc(text) +
      "</button>";
    const base = condPath(path);
    return (
      '<div class="wa-trg-cond" role="group" aria-label="Condition ' +
      esc(c.id) +
      '"><div class="wa-trg-presets"><span class="note">One click:</span> ' +
      pre("quarter", "This quarter vs last quarter") +
      pre("month", "This month vs last month") +
      pre("closed_month", "Last closed month vs the month before") +
      pre("last_year", "Same period last year") +
      "</div>" +
      '<div class="wa-trg-line">' +
      select(id + "-kpi", "KPI", c.kpi, kpis, call("kpi")) +
      " as " +
      select(id + "-form", "Rate or count", c.form, forms, call("form")) +
      " for " +
      select(
        id + "-sg",
        "Specialty group",
        c.filters.specialtyGroup,
        [
          ["All", "all specialties"],
          ["CONGO", "CONGO"],
          ["Admitting", "admitting"],
          ["Non-admitting", "non-admitting"],
        ],
        call("specialtyGroup"),
      ) +
      " " +
      select(
        id + "-payor",
        "CTI or Non-CTI",
        c.filters.payor,
        [
          ["All", "CTI and Non-CTI"],
          ["CTI", "CTI only"],
          ["Non-CTI", "Non-CTI only"],
        ],
        call("payor"),
      ) +
      " on " +
      select(
        id + "-basis",
        "Basis",
        c.filters.basis,
        [
          ["op", "OP basis"],
          ["advised", "advised basis"],
        ],
        call("basis"),
      ) +
      "</div>" +
      (here.ok
        ? ""
        : '<p class="wa-trg-warn" role="alert">' +
          esc(kpiLabel(c.kpi)) +
          " is not available at the " +
          esc(LEVEL[level]) +
          " level: " +
          esc(here.reason) +
          ".</p>") +
      '<div class="wa-trg-line">over ' +
      select(id + "-period", "Period", c.period.kind, PERIODS, call("period")) +
      (c.period.kind === "rolling"
        ? " " +
          input(
            id + "-days",
            "Days",
            c.period.days,
            call("days"),
            ' type="number" min="1" max="90"',
          ) +
          " days"
        : "") +
      (c.period.kind === "custom"
        ? " from " +
          input(
            id + "-from",
            "Period from",
            c.period.from,
            call("from"),
            ' type="date"',
          ) +
          " to " +
          input(
            id + "-to",
            "Period to",
            c.period.to,
            call("to"),
            ' type="date"',
          )
        : "") +
      "</div>" +
      slot(base + ".period") +
      '<div class="wa-trg-line">compared with ' +
      select(
        id + "-compare",
        "Compared with",
        compareKey,
        COMPARES,
        call("compare"),
      ) +
      (c.compare.kind === "period"
        ? ' <label class="wa-trg-check">' +
          check(
            id + "-lfl",
            "Like for like",
            c.compare.likeForLike !== false,
            H + ".cond('" + path + "','likeForLike',this.checked)",
          ) +
          "like for like (same number of days)</label>"
        : "") +
      (c.compare.kind === "custom_period"
        ? " from " +
          input(
            id + "-cfrom",
            "Compare from",
            c.compare.from,
            call("compareFrom"),
            ' type="date"',
          ) +
          " to " +
          input(
            id + "-cto",
            "Compare to",
            c.compare.to,
            call("compareTo"),
            ' type="date"',
          )
        : "") +
      "</div>" +
      slot(base + ".compare") +
      '<div class="wa-trg-line">and it ' +
      select(
        id + "-op",
        "Test",
        c.operator.op,
        OPERATORS.map((o) =>
          BAND_OPS.includes(o[0]) && c.form !== "pct"
            ? [o[0], o[1] + " (rates only)", true]
            : o,
        ),
        call("op"),
      ) +
      " " +
      operatorInputs(path, id, c) +
      " " +
      button(
        "Remove",
        H + ".removeItem('" + path + "')",
        "ghost",
        ' aria-label="Remove condition ' + esc(c.id) + '"',
      ) +
      "</div>" +
      slot(base + ".operator") +
      (CHANGE_OPS.includes(c.operator.op)
        ? slot(base + ".operator.amount")
        : "") +
      slot(base + ".kpi") +
      "</div>"
    );
  }
  function operatorInputs(path, id, c) {
    const o = c.operator;
    const call = (field) =>
      H + ".cond('" + path + "','" + field + "',this.value)";
    const unit = c.form === "pct" ? "%" : "";
    if (o.op === "above" || o.op === "below")
      return (
        input(
          id + "-value",
          "Value",
          o.value,
          call("value"),
          ' type="number" placeholder="' +
            (c.compare.kind === "none" ? "a value" : "the compared value") +
            '"',
        ) + esc(unit)
      );
    if (o.op === "between")
      return (
        input(id + "-low", "Low", o.low, call("low"), ' type="number"') +
        esc(unit) +
        " and " +
        input(id + "-high", "High", o.high, call("high"), ' type="number"') +
        esc(unit)
      );
    if (CHANGE_OPS.includes(o.op))
      return (
        input(
          id + "-amount",
          "Threshold",
          o.amount,
          call("amount"),
          ' type="number" min="0"',
        ) +
        " " +
        select(
          id + "-unit",
          "Threshold unit",
          o.unit,
          c.form === "pct"
            ? [
                ["points", "points"],
                ["percent", "% change"],
              ]
            : [
                ["percent", "% change"],
                ["count", "count"],
              ],
          call("unit"),
        )
      );
    if (o.op === "crossed")
      return select(
        id + "-dir",
        "Direction",
        o.direction,
        [
          ["up", "going up"],
          ["down", "going down"],
          ["either", "either way"],
        ],
        call("direction"),
      );
    if (o.op === "entered_band" || o.op === "left_band")
      return select(id + "-band", "Band", o.band, BANDS, call("band"));
    if (o.op === "top_n" || o.op === "bottom_n")
      return input(
        id + "-n",
        "How many",
        o.n,
        call("n"),
        ' type="number" min="1" max="50"',
      );
    return "";
  }

  /* FOR */
  function forSection(d) {
    const sc = d.scope;
    const level = sc.level;
    const narrows = level === "department" || level === "doctor";
    let html =
      '<fieldset class="wa-trg-sec"><legend>For</legend><div class="wa-trg-line">Check at the ' +
      select(
        "wa-trg-level",
        "Level",
        level,
        LEVELS.map((l) => [l, LEVEL[l]]),
        H + ".scope('level',this.value)",
      ) +
      " level</div>";
    if (narrows)
      html +=
        '<div class="wa-trg-line">in ' +
        select(
          "wa-trg-units-mode",
          "Hospitals",
          sc.units === "all" ? "all" : "chosen",
          [
            ["all", "all hospitals"],
            ["chosen", "chosen hospitals"],
          ],
          H + ".scope('unitsMode',this.value)",
        ) +
        "</div>" +
        (sc.units === "all" ? "" : picker("units")) +
        slot("scope.units");
    if (level !== "group")
      html +=
        '<div class="wa-trg-line">' +
        select(
          "wa-trg-ids-mode",
          "Which " + PLURAL[level],
          sc.ids === "all" ? "all" : "chosen",
          [
            ["all", "every " + LEVEL[level]],
            ["chosen", "chosen " + PLURAL[level]],
          ],
          H + ".scope('idsMode',this.value)",
        ) +
        "</div>" +
        (sc.ids === "all" ? "" : picker("ids")) +
        slot("scope.ids") +
        '<div class="wa-trg-line">' +
        select(
          "wa-trg-mode",
          "Each or combined",
          sc.mode,
          [
            ["each", "check each one separately"],
            ["combined", "add the chosen ones up and check them as one"],
          ],
          H + ".scope('mode',this.value)",
        ) +
        "</div>" +
        '<div class="wa-trg-line">and send ' +
        select(
          "wa-trg-message",
          "Messages",
          sc.message,
          [
            ["per_scope", "one message per match"],
            ["one_list", "one message listing all matches"],
          ],
          H + ".scope('message',this.value)",
        ) +
        "</div>";
    return html + slot("scope") + "</fieldset>";
  }
  /** Which scope list a picker shows: hospitals, or the level's ids inside the chosen hospitals. */
  function pickerSource(list) {
    const sc = s.draft.scope;
    if (list === "units") return { level: "unit", units: "all" };
    const narrows = sc.level === "department" || sc.level === "doctor";
    return { level: sc.level, units: narrows ? sc.units : "all" };
  }
  function pickerItems(list) {
    const src = pickerSource(list);
    if (Array.isArray(src.units) && !src.units.length) return { items: [] };
    return s.scopes[scopeKey(src.level, src.units)] || null;
  }
  function picker(list) {
    const src = pickerSource(list);
    if (!pickerItems(list)) void loadScopes(src.level, src.units);
    return (
      '<div class="wa-trg-picker"><label>Search ' +
      input(
        "wa-trg-search-" + list,
        "Search " + (list === "units" ? "hospitals" : PLURAL[src.level]),
        s.search[list] || "",
        H + ".search('" + list + "',this.value)",
        ' type="search"',
      ) +
      '</label><div id="wa-trg-pick-' +
      list +
      '">' +
      pickerBody(list) +
      "</div></div>"
    );
  }
  function pickerBody(list) {
    const chosen = s.draft.scope[list];
    const got = pickerItems(list);
    const items = (got && got.items) || [];
    const q = String(s.search[list] || "").toLowerCase();
    const chosenArr = Array.isArray(chosen) ? chosen : [];
    const labelFor = (key) => {
      const hit = items.find((x) => x.key === key);
      return hit ? hit.label : key;
    };
    const matches = items.filter(
      (x) =>
        !q ||
        String(x.label).toLowerCase().includes(q) ||
        String(x.key).toLowerCase().includes(q),
    );
    const shown = matches.slice(0, 100);
    return (
      '<div class="wa-trg-chips">' +
      (chosenArr.length
        ? chosenArr
            .map(
              (k) =>
                '<button type="button" class="wa-trg-chipbtn" value="' +
                esc(k) +
                '" aria-label="Remove ' +
                esc(labelFor(k)) +
                '" onclick="' +
                H +
                ".pick('" +
                list +
                "',this.value,false)\">" +
                esc(labelFor(k)) +
                " ×</button>",
            )
            .join("")
        : '<span class="note">None chosen yet.</span>') +
      "</div>" +
      (got && got.loading ? '<p class="note">Loading…</p>' : "") +
      (got && got.error
        ? '<p class="note" role="alert">' + esc(got.error) + "</p>"
        : "") +
      '<div class="wa-trg-options">' +
      shown
        .map(
          (x) =>
            '<label class="wa-trg-check">' +
            check(
              "wa-trg-opt-" + list + "-" + slug(x.key),
              x.label,
              chosenArr.includes(x.key),
              H + ".pick('" + list + "',this.value,this.checked)",
              x.key,
            ) +
            esc(x.label) +
            "</label>",
        )
        .join("") +
      "</div>" +
      (matches.length > shown.length
        ? '<p class="note">Showing ' +
          shown.length +
          " of " +
          matches.length +
          "; type to narrow.</p>"
        : "")
    );
  }

  /* THEN */
  const actionOf = (kind) =>
    (s.draft && s.draft.actions.find((a) => a.kind === kind)) || null;
  const datasetOf = (reportId) => {
    const r = (s.reports || []).find((x) => x.id === reportId);
    return r ? (r.definition && r.definition.dataset) || "" : null;
  };
  function thenSection(d) {
    const wa = actionOf("whatsapp");
    const em = actionOf("email");
    const rp = actionOf("report");
    let html =
      '<fieldset class="wa-trg-sec"><legend>Then</legend><p class="note">Every firing also writes an in-app alert. WhatsApp carries totals and rates only.</p>' +
      '<div class="wa-trg-line"><label class="wa-trg-check">' +
      check(
        "wa-trg-wa-on",
        "Send a WhatsApp message",
        !!wa,
        H + ".action('whatsapp','on',this.checked)",
      ) +
      "Send a WhatsApp message</label></div>";
    if (wa) {
      const tpls = s.templates || [];
      html +=
        '<div class="wa-trg-line">using ' +
        select(
          "wa-trg-wa-template",
          "WhatsApp template",
          wa.templateId,
          [
            [
              "",
              tpls.length
                ? "Choose an approved template"
                : "No template is approved by an admin and Meta yet",
            ],
          ].concat(
            tpls.map((t) => [
              t.templateId,
              t.metaName + " v" + t.version + " · " + t.language,
            ]),
          ),
          H + ".action('whatsapp','templateId',this.value)",
        ) +
        "</div>" +
        mappingTable(wa);
    }
    html +=
      '<div class="wa-trg-line">Email: ' +
      select(
        "wa-trg-email",
        "Email",
        em ? (em.fallbackOnly ? "fallback" : "always") : "off",
        [
          ["off", "no email"],
          ["always", "always, as well"],
          ["fallback", "only when WhatsApp is refused or fails"],
        ],
        H + ".action('email','mode',this.value)",
      ) +
      (em
        ? " <label>Subject " +
          input(
            "wa-trg-email-subject",
            "Email subject",
            em.subject || "",
            H + ".action('email','subject',this.value)",
            ' maxlength="150"',
          ) +
          "</label>"
        : "") +
      "</div>" +
      '<div class="wa-trg-line"><label class="wa-trg-check">' +
      check(
        "wa-trg-report-on",
        "Attach a saved report",
        !!rp,
        H + ".action('report','on',this.checked)",
      ) +
      "Attach a saved report</label></div>";
    if (rp) {
      const reports = s.reports || [];
      const dataset = datasetOf(rp.reportId);
      const aggregate = !!dataset && AGGREGATE_DATASETS.includes(dataset);
      html +=
        '<div class="wa-trg-line">' +
        select(
          "wa-trg-report",
          "Saved report",
          rp.reportId,
          [
            ["", reports.length ? "Choose a report" : "No saved reports"],
          ].concat(reports.map((x) => [x.id, x.name])),
          H + ".action('report','reportId',this.value)",
        ) +
        " sent as " +
        select(
          "wa-trg-report-via",
          "Report delivery",
          rp.via,
          [
            ["email", "Excel by email"],
            ["whatsapp_pdf", "PDF on WhatsApp", !aggregate],
          ],
          H + ".action('report','via',this.value)",
        ) +
        "</div>" +
        (rp.reportId && !aggregate
          ? '<p class="note">' +
            (dataset !== null
              ? "This report lists patients, so it goes by email to authorised staff only."
              : "This report could not be checked, so it goes by email only.") +
            " A WhatsApp PDF is only for reports of totals.</p>"
          : "");
    }
    html +=
      slot("actions") +
      "<h4>Who receives it</h4>" +
      recipientsEditor("recipients", "rcp") +
      slot("recipients");
    const steps = d.escalation.steps;
    html +=
      '<h4>Escalation</h4><div class="wa-trg-steps">' +
      steps
        .map(
          (st, i) =>
            '<div class="wa-trg-step" role="group" aria-label="Escalation step ' +
            (i + 1) +
            '"><div class="wa-trg-line">Step ' +
            (i + 1) +
            ": if nobody acknowledges within " +
            input(
              "wa-trg-step-" + i + "-hours",
              "Hours before step " + (i + 1),
              st.afterHours,
              H + ".stepHours(" + i + ",this.value)",
              ' type="number" min="1" max="168"',
            ) +
            " hours, also send to: " +
            button("Remove step", H + ".removeStep(" + i + ")", "ghost") +
            "</div>" +
            recipientsEditor(
              "escalation.steps." + i + ".recipients",
              "st" + i,
            ) +
            slot("escalation.steps." + i) +
            "</div>",
        )
        .join("") +
      (steps.length < 3
        ? button("+ Escalation step", H + ".addStep()", "ghost")
        : "") +
      '</div><p class="note">Escalation stops as soon as someone acknowledges the alert in the app.</p></fieldset>';
    return html;
  }
  /** Template values in a stable order: the template's own, then any already mapped. */
  function templateFields(wa) {
    const info = s.tplFields[wa.templateId];
    return Array.from(
      new Set(((info && info.fields) || []).concat(Object.keys(wa.fields))),
    );
  }
  function mappingTable(wa) {
    if (!wa.templateId) return "";
    const info = s.tplFields[wa.templateId];
    const fields = templateFields(wa);
    if (!fields.length)
      return (
        '<p class="note">' +
        (info
          ? "This template has no values to fill."
          : "Loading the template…") +
        "</p>"
      );
    return table(
      ["Template value", "Filled with", "Sample"],
      fields.map(
        (f, i) =>
          "<tr><td>" +
          esc(f) +
          "</td><td>" +
          select(
            "wa-trg-map-" + i,
            "Value for " + f,
            wa.fields[f] || "",
            [["", "Choose…"]].concat(
              SOURCES.map((x) =>
                LIST_SOURCES.includes(x[0]) &&
                s.draft.scope.message !== "one_list"
                  ? [x[0], x[1] + " (one-list messages only)", true]
                  : x,
              ),
            ),
            H + ".mapFieldAt(" + i + ",this.value)",
          ) +
          "</td><td>" +
          esc((info && info.samples && info.samples[f]) || "") +
          "</td></tr>",
      ),
      "wa-trg-map",
    );
  }
  function recipientsEditor(prefix, key) {
    const r = getAt(s.draft, prefix);
    const p = "'" + prefix + "'";
    const users = s.users || [];
    const groups = (s.groups && s.groups.value && s.groups.value.groups) || [];
    const q = String(s.search["u:" + prefix] || "").toLowerCase();
    const shown = users
      .filter(
        (u) => !q || u.label.toLowerCase().includes(q) || u.key.includes(q),
      )
      .slice(0, 50)
      .concat(
        r.users
          .filter((k) => !users.some((u) => u.key === k))
          .map((k) => ({ key: k, label: k })),
      );
    return (
      '<div class="wa-trg-recip"><div class="wa-trg-line" role="group" aria-label="Roles">Roles for what fired: ' +
      ROLES.map(
        (x) =>
          '<label class="wa-trg-check">' +
          check(
            "wa-trg-" + key + "-role-" + x[0],
            x[1],
            r.roles.includes(x[0]),
            H + ".recip(" + p + ",'roles','" + x[0] + "',this.checked)",
          ) +
          esc(x[1]) +
          "</label>",
      ).join("") +
      "</div>" +
      (groups.length
        ? '<div class="wa-trg-line" role="group" aria-label="WhatsApp groups">Groups: ' +
          groups
            .map(
              (g) =>
                '<label class="wa-trg-check">' +
                check(
                  "wa-trg-" + key + "-group-" + slug(g.id),
                  g.name,
                  r.groups.includes(g.id),
                  H + ".recip(" + p + ",'groups',this.value,this.checked)",
                  g.id,
                ) +
                esc(g.name) +
                "</label>",
            )
            .join("") +
          "</div>"
        : "") +
      '<details class="wa-trg-users"' +
      (q ? " open" : "") +
      "><summary>People (" +
      r.users.length +
      " chosen)</summary><label>Search " +
      input(
        "wa-trg-" + key + "-usearch",
        "Search people",
        s.search["u:" + prefix] || "",
        H + ".searchUsers(" + p + ",'" + key + "',this.value)",
        ' type="search"',
      ) +
      '</label><div class="wa-trg-options">' +
      shown
        .map(
          (u) =>
            '<label class="wa-trg-check">' +
            check(
              "wa-trg-" + key + "-user-" + slug(u.key),
              u.label,
              r.users.includes(u.key),
              H + ".recip(" + p + ",'users',this.value,this.checked)",
              u.key,
            ) +
            esc(u.label) +
            "</label>",
        )
        .join("") +
      "</div></details></div>"
    );
  }

  /* LIMITS */
  function limitsSection(d) {
    const l = d.limits;
    return (
      '<fieldset class="wa-trg-sec"><legend>Limits</legend>' +
      '<div class="wa-trg-line">Priority ' +
      select(
        "wa-trg-priority",
        "Priority",
        d.priority,
        PRIORITY,
        H + ".set('priority',this.value)",
      ) +
      "</div>" +
      '<div class="wa-trg-line">Do not fire again for the same ' +
      esc(LEVEL[d.scope.level]) +
      " within " +
      input(
        "wa-trg-cooldown",
        "Cooldown hours",
        l.cooldownHours,
        H + ".set('limits.cooldownHours',this.value)",
        ' type="number" min="0" max="2160"',
      ) +
      " hours</div>" +
      slot("limits.cooldownHours") +
      '<div class="wa-trg-line">Fire again ' +
      select(
        "wa-trg-rearm",
        "Re-arm",
        l.rearm.kind,
        [
          ["after_clear", "only after the condition has cleared"],
          ["repeat_days", "every N days while it stays true"],
        ],
        H + ".setRearm(this.value)",
      ) +
      (l.rearm.kind === "repeat_days"
        ? " every " +
          input(
            "wa-trg-rearm-days",
            "Repeat every days",
            l.rearm.days,
            H + ".set('limits.rearm.days',this.value)",
            ' type="number" min="1" max="90"',
          ) +
          " days"
        : "") +
      "</div>" +
      slot("limits.rearm") +
      '<div class="wa-trg-line">Quiet hours: ' +
      select(
        "wa-trg-quiet",
        "Quiet hours",
        l.quietHours,
        [
          ["follow", "follow them"],
          ["ignore", "send anyway"],
        ],
        H + ".set('limits.quietHours',this.value)",
      ) +
      "</div>" +
      '<div class="wa-trg-line">Active from ' +
      input(
        "wa-trg-from",
        "Active from",
        l.activeFrom || "",
        H + ".set('limits.activeFrom',this.value)",
        ' type="date"',
      ) +
      " to " +
      input(
        "wa-trg-to",
        "Active to",
        l.activeTo || "",
        H + ".set('limits.activeTo',this.value)",
        ' type="date"',
      ) +
      '</div><p class="note">Leave the dates empty to run until paused or retired.</p>' +
      slot("limits") +
      "</fieldset>"
    );
  }

  /* ---------- describing a version (detail view) ---------- */

  function describeWhen(w) {
    if (w.kind === "data_refreshed") return "After each data refresh";
    if (w.kind === "once") return "Once at " + when(w.at);
    if (w.kind === "daily") return "Every day at " + w.time + " IST";
    if (w.kind === "weekly")
      return (
        "On " +
        (w.days || []).map((n) => WEEKDAYS[n - 1]).join(", ") +
        " at " +
        w.time +
        " IST"
      );
    if (w.kind === "monthly")
      return (
        "Monthly on " +
        (typeof w.day === "number"
          ? "day " + w.day
          : String(w.day).replace(/_/g, " ")) +
        " at " +
        w.time +
        " IST"
      );
    if (w.kind === "every_hours") return "Every " + w.hours + " hours";
    return "When " + labelOf(EVENTS, w.event);
  }
  /** "the same days of last quarter" reads better than "the period before" for a running period. */
  const UNIT_OF = {
    week_to_date: "week",
    last_week: "week",
    month_to_date: "month",
    last_month: "month",
    quarter_to_date: "quarter",
    last_quarter: "quarter",
  };
  function compareText(c) {
    const unit = UNIT_OF[c.period.kind];
    if (c.compare.kind !== "period" || c.compare.which !== "previous" || !unit)
      return labelOf(
        COMPARES,
        c.compare.kind === "period" ? c.compare.which : c.compare.kind,
      );
    const running = /_to_date$/.test(c.period.kind);
    if (running && c.compare.likeForLike !== false)
      return "the same days of last " + unit;
    return running ? "all of last " + unit : "the " + unit + " before";
  }
  function describeCond(c) {
    const o = c.operator || {};
    const cmp = c.compare.kind === "period" ? c.compare.which : c.compare.kind;
    return (
      kpiLabel(c.kpi) +
      (c.form === "count" && !COUNT_ONLY.includes(c.kpi) ? " (count)" : "") +
      ", " +
      labelOf(PERIODS, c.period.kind) +
      (cmp === "none" ? "" : " vs " + compareText(c)) +
      ": " +
      labelOf(OPERATORS, o.op) +
      (o.amount !== undefined ? " " + o.amount + " " + o.unit : "") +
      (o.value !== undefined ? " " + o.value : "") +
      (o.band ? " " + labelOf(BANDS, o.band) : "") +
      (o.n ? " " + o.n : "")
    );
  }
  function describe(v) {
    const cs = v.conditions || { join: "and", items: [] };
    const items = cs.items.map((it) =>
      it.items
        ? "(" +
          it.items.map(describeCond).join(it.join === "or" ? " OR " : " AND ") +
          ")"
        : describeCond(it),
    );
    const sc = v.scope || {};
    const scope =
      cap(LEVEL[sc.level] || "") +
      (sc.ids === "all" || !sc.ids ? ": every one" : ": " + sc.ids.join(", ")) +
      (sc.units && sc.units !== "all" ? " in " + sc.units.join(", ") : "") +
      (sc.mode === "combined" ? ", combined" : "") +
      (sc.message === "one_list" ? ", one message listing all matches" : "");
    const then = (v.actions || [])
      .map((a) =>
        a.kind === "whatsapp"
          ? "WhatsApp template " + templateName(a.templateId)
          : a.kind === "email"
            ? a.fallbackOnly
              ? "email if WhatsApp fails"
              : "email"
            : "report " +
              a.reportId +
              " by " +
              (a.via === "email" ? "email" : "WhatsApp PDF"),
      )
      .join(", ");
    const r = v.recipients || {};
    const to = (r.roles || [])
      .map((x) => labelOf(ROLES, x))
      .concat(
        r.users || [],
        (r.groups || []).map((g) => "group " + g),
      );
    const steps = ((v.escalation && v.escalation.steps) || []).length;
    const l = v.limits || {};
    return [
      ["When", describeWhen(v.when || {})],
      ["If", items.join(cs.join === "or" ? " OR " : " AND ")],
      ["For", scope],
      [
        "Then",
        then +
          (to.length ? " to " + to.join(", ") : "") +
          (steps ? "; " + plural(steps, "escalation step") : ""),
      ],
      [
        "Limits",
        cap(v.priority || "normal") +
          " priority, cooldown " +
          (l.cooldownHours === undefined ? 24 : l.cooldownHours) +
          " h, " +
          (l.rearm && l.rearm.kind === "repeat_days"
            ? "repeat every " + l.rearm.days + " days"
            : "fires again after clearing") +
          ", quiet hours " +
          (l.quietHours === "ignore" ? "ignored" : "followed"),
      ],
    ];
  }

  /* ---------- detail (T1.2, T1.3, T7.1, T7.2) ---------- */

  // The optimistic version every write sends back. The contract's POST answer carries it as
  // "version"; a TriggerView may carry it at the top; otherwise the trigger version stands in.
  const revOf = (v) =>
    v && v.version !== undefined && v.version !== null
      ? v.version
      : v && v.current
        ? v.current.version
        : null;
  function setCurrent(view, rev) {
    s.current = view;
    s.rev = rev !== undefined && rev !== null ? rev : revOf(view);
  }
  function detail() {
    const c = s.current;
    if (!c || !c.current) return '<p class="note">Loading…</p>';
    const v = c.current;
    const can = c.can || {};
    const a = [];
    const act = (key, text, path, cls) => {
      if (can[key]) a.push(button(text, H + ".act('" + path + "')", cls || ""));
    };
    if (can.edit) a.push(button("Edit", H + ".edit()"));
    act("submit", "Send for approval", "submit");
    act("activate", "Activate", "activate");
    act("pause", "Pause", "pause", "ghost");
    act("resume", "Resume", "resume");
    act("newVersion", "New version", "versions", "ghost");
    act("retire", "Retire", "retire", "ghost");
    if (can.test) a.push(button("Test now", H + ".testNow()", "ghost"));
    let approval = "";
    if (v.status === "awaiting_admin")
      approval = can.decide
        ? '<div class="wa-trg-approval" id="wa-trg-approval"><h4>Approval</h4><label>Comment (needed to reject) <textarea id="wa-trg-comment" aria-label="Comment" rows="2" maxlength="500"></textarea></label>' +
          slot("comment") +
          button("Approve", H + ".decide('approve')") +
          " " +
          button("Reject", H + ".decide('reject')", "ghost") +
          "</div>"
        : '<p class="note" id="wa-trg-approval">Waiting for another admin: the maker of a version can\'t approve it.</p>';
    if (v.decisionComment || v.decidedBy)
      approval +=
        '<p class="note">' +
        esc(v.decidedBy ? "Decided by " + v.decidedBy : "Decision") +
        (v.decisionComment ? ": " + esc(v.decisionComment) : "") +
        "</p>";
    const mine = describe(v);
    const live =
      c.live && c.live.version !== v.version ? describe(c.live) : null;
    const compare = table(
      ["", "This version (v" + v.version + ")"].concat(
        live ? ["Live (v" + c.live.version + ")"] : [],
      ),
      mine.map(
        (row, i) =>
          '<tr><th scope="row">' +
          esc(row[0]) +
          "</th><td>" +
          esc(row[1]) +
          "</td>" +
          (live
            ? "<td" +
              (live[i][1] !== row[1] ? ' class="wa-trg-diff"' : "") +
              ">" +
              esc(live[i][1]) +
              "</td>"
            : "") +
          "</tr>",
      ),
      "wa-trg-compare",
    );
    const versions = table(
      ["Version", "Status", "Made by", "Decided by"],
      (c.versions || [])
        .slice()
        .reverse()
        .map(
          (x) =>
            "<tr><td>v" +
            esc(x.version) +
            "</td><td>" +
            chip(x.status) +
            "</td><td>" +
            esc(x.madeBy || "") +
            (x.madeAt ? " · " + esc(when(x.madeAt)) : "") +
            "</td><td>" +
            esc(x.decidedBy || "—") +
            (x.decisionComment ? ": " + esc(x.decisionComment) : "") +
            "</td></tr>",
        ),
    );
    const trail = (c.trail || [])
      .slice()
      .reverse()
      .map(
        (e) =>
          "<li>" +
          esc(when(e.at)) +
          " · " +
          esc(e.by) +
          " · " +
          esc(TRAIL[e.action] || e.action) +
          (e.version !== undefined ? " (v" + esc(e.version) + ")" : "") +
          (e.status ? " → " + esc(STATUS[e.status] || e.status) : "") +
          (e.comment ? ": " + esc(e.comment) : "") +
          "</li>",
      )
      .join("");
    return (
      '<div class="wa-trg-head">' +
      button("← Back", H + ".back()", "ghost") +
      " <h3>" +
      esc(v.name) +
      "</h3> " +
      chip(v.status) +
      "</div>" +
      (v.description ? "<p>" + esc(v.description) + "</p>" : "") +
      '<div class="wa-trg-actions">' +
      a.join(" ") +
      ' <span class="note" role="alert" id="wa-trg-msg">' +
      esc(s.msg) +
      "</span></div>" +
      approval +
      compare +
      testHtml() +
      (can.backtest ? backtestHtml() : "") +
      "<h4>Versions</h4>" +
      versions +
      '<h4>Trail</h4><ul class="wa-trg-trail">' +
      trail +
      "</ul>"
    );
  }
  function verdictTable(r) {
    const value = (x) => (x === null || x === undefined ? "no value" : x);
    const rows = (r.verdicts || []).map((v) => {
      const conds = (v.conditions || [])
        .map(
          (c) =>
            esc(kpiLabel(c.kpi)) +
            " " +
            esc(value(c.value)) +
            (c.compared !== null && c.compared !== undefined
              ? " vs " + esc(c.compared)
              : "") +
            (c.change !== null && c.change !== undefined
              ? " (" + esc(c.change > 0 ? "+" + c.change : c.change) + ")"
              : "") +
            (c.passed === null
              ? " · not checked"
              : c.passed
                ? " · true"
                : " · false") +
            (c.reason ? " · " + esc(REASONS[c.reason] || c.reason) : ""),
        )
        .join("<br>");
      return (
        "<tr><td>" +
        esc(v.scope && v.scope.label) +
        '</td><td><span class="wa-trg-v wa-trg-v-' +
        esc(v.verdict) +
        '">' +
        esc(VERDICT[v.verdict] || v.verdict) +
        "</span>" +
        (v.reason ? " · " + esc(REASONS[v.reason] || v.reason) : "") +
        "</td><td>" +
        conds +
        "</td></tr>"
      );
    });
    return (
      '<p class="note">' +
      esc(when(r.at)) +
      " · " +
      esc(r.periodLabel || "") +
      (r.dataStamp ? " · data " + esc(r.dataStamp) : "") +
      " · cause: " +
      esc(causeText(r.cause)) +
      "</p>" +
      (rows.length
        ? table(["Scope", "Verdict", "Values"], rows)
        : '<p class="note">No scope was checked.</p>')
    );
  }
  function testHtml() {
    if (!s.test) return "";
    const sent = s.test.sent || {};
    return (
      '<div class="wa-trg-box"><h4>Test now</h4><p><strong>Sent to you: ' +
      esc(plural(Number(sent.messages) || 0, "message")) +
      " · " +
      esc(plural(Number(sent.alerts) || 0, "alert")) +
      " · " +
      esc(Number(sent.held) || 0) +
      " held</strong> (nobody else was messaged)</p>" +
      verdictTable(s.test.run || {}) +
      "</div>"
    );
  }
  function backtestHtml() {
    const j = s.job;
    const pct = j ? Math.round((Number(j.progress) || 0) * 100) : 0;
    let body = "";
    if (j && j.status === "running")
      body =
        '<p><progress id="wa-trg-bt-progress" max="100" value="' +
        pct +
        '" aria-label="Backtest progress"></progress> ' +
        pct +
        "%</p>";
    else if (j && j.status === "failed")
      body =
        '<p class="note" role="alert">The backtest failed' +
        (j.error ? ": " + esc(j.error) : "") +
        ".</p>";
    else if (j && j.status === "done" && j.result)
      body = backtestResult(j.result);
    return (
      '<div class="wa-trg-box"><h4>Backtest</h4><div class="wa-trg-line"><label>Days ' +
      input(
        "wa-trg-bt-days",
        "Backtest days",
        s.btDays,
        H + ".btDays(this.value)",
        ' type="number" min="7" max="90"',
      ) +
      "</label> " +
      button(
        "Backtest",
        H + ".backtest()",
        "ghost",
        j && j.status === "running" ? " disabled" : "",
      ) +
      ' <span class="note">7 to 90 days. Nothing is sent.</span></div>' +
      body +
      "</div>"
    );
  }
  function backtestResult(r) {
    const points = r.points || [];
    const days = points.map((p) => p.day);
    const scopes = [];
    const cell = {};
    for (const p of points)
      for (const v of (p.run && p.run.verdicts) || []) {
        const key = v.scope.key;
        if (!scopes.some((x) => x.key === key))
          scopes.push({ key, label: v.scope.label });
        cell[key + "|" + p.day] = v.verdict;
      }
    const mark = { fired: "●", clear: "·", not_checked: "–" };
    const grid = table(
      ["Scope"].concat(days),
      scopes.map(
        (sc) =>
          '<tr><th scope="row">' +
          esc(sc.label) +
          "</th>" +
          days
            .map((d) => {
              const v = cell[sc.key + "|" + d];
              const word = VERDICT[v] || "not run";
              return (
                '<td class="wa-trg-cell wa-trg-v-' +
                esc(v || "none") +
                '" title="' +
                esc(d + ": " + word) +
                '">' +
                esc(mark[v] || "") +
                '<span class="wa-trg-sr">' +
                esc(word) +
                "</span></td>"
              );
            })
            .join("") +
          "</tr>",
      ),
      "wa-trg-grid",
    );
    const users = s.users || [];
    const per = Object.keys(r.messagesByUser || {}).map((k) => {
      const u = users.find((x) => x.key === k);
      return (
        "<tr><td>" +
        esc(u ? u.label : k) +
        '</td><td class="num">' +
        esc(r.messagesByUser[k]) +
        "</td></tr>"
      );
    });
    return (
      "<p>" +
      esc(r.from) +
      " to " +
      esc(r.to) +
      ": would have fired " +
      esc(plural(Number(r.firings) || 0, "time")) +
      ". <strong>Nothing was sent.</strong></p>" +
      '<p class="note">● fired · · clear · – not checked</p>' +
      grid +
      "<h4>Messages each person would have received</h4>" +
      (per.length
        ? table(["Person", "Messages"], per)
        : '<p class="note">Nobody would have been messaged.</p>')
    );
  }

  /* ---------- firing log (T7.3) ---------- */

  function logView() {
    const L = s.log;
    const triggers = s.list || [];
    const filters =
      '<div class="wa-trg-bar wa-trg-line"><label>From ' +
      input(
        "wa-trg-log-from",
        "From",
        L.from,
        H + ".logFilter('from',this.value)",
        ' type="date"',
      ) +
      "</label> <label>To " +
      input(
        "wa-trg-log-to",
        "To",
        L.to,
        H + ".logFilter('to',this.value)",
        ' type="date"',
      ) +
      "</label> " +
      select(
        "wa-trg-log-trigger",
        "Trigger",
        L.triggerId,
        [["", "All triggers"]].concat(triggers.map((t) => [t.id, t.name])),
        H + ".logFilter('triggerId',this.value)",
      ) +
      " " +
      select(
        "wa-trg-log-verdict",
        "Verdict",
        L.verdict,
        [
          ["", "Any verdict"],
          ["fired", "Fired"],
          ["clear", "Clear"],
          ["not_checked", "Not checked"],
        ],
        H + ".logFilter('verdict',this.value)",
      ) +
      " " +
      button("Show", H + ".loadLog()") +
      ' <span class="note" role="alert">' +
      esc(L.msg) +
      "</span></div>";
    if (L.run) {
      const m = (L.run.messages || []).map(
        (x) =>
          "<tr><td>" +
          esc(x.name || x.userId) +
          "</td><td>" +
          esc(x.channel) +
          "</td><td>" +
          esc(x.status) +
          "</td><td>" +
          esc(x.deliveryId || "—") +
          "</td><td>" +
          esc(x.heldReason || "") +
          "</td></tr>",
      );
      return (
        filters +
        '<div class="wa-trg-head">' +
        button("← All runs", H + ".closeRun()", "ghost") +
        " <h3>Run " +
        esc(L.run.run && L.run.run.runId) +
        "</h3></div>" +
        verdictTable(L.run.run || {}) +
        "<h4>Messages</h4>" +
        (m.length
          ? table(
              ["Person", "Channel", "Status", "Delivery", "Held because"],
              m,
            )
          : '<p class="note">No messages.</p>')
      );
    }
    if (L.runs === null)
      return filters + '<p class="note">Choose dates and press Show.</p>';
    if (!L.runs.length)
      return filters + '<p class="note">No runs in these dates.</p>';
    const count = (x) => (Array.isArray(x) ? x.length : dash(x));
    return (
      filters +
      table(
        [
          "Time",
          "Trigger",
          "Cause",
          "Fired",
          "Not checked",
          "Messages",
          "Held",
          "",
        ],
        L.runs.map(
          (r) =>
            "<tr><td>" +
            esc(when(r.at)) +
            "</td><td>" +
            esc(r.name) +
            " v" +
            esc(r.version) +
            "</td><td>" +
            esc(causeText(r.cause)) +
            '</td><td class="num">' +
            esc(count(r.fired)) +
            '</td><td class="num">' +
            esc(count(r.notChecked)) +
            '</td><td class="num">' +
            esc(count(r.messages)) +
            '</td><td class="num">' +
            esc(count(r.held)) +
            '</td><td><button type="button" class="btn ghost" value="' +
            esc(r.runId) +
            '" onclick="' +
            H +
            '.openRun(this.value)">Details</button></td></tr>',
        ),
      )
    );
  }

  /* ---------- settings: groups and limits ---------- */

  function groupRow(grp, i, users) {
    const q = String(s.search["g" + i] || "").toLowerCase();
    return (
      '<div class="wa-trg-grp" role="group" aria-label="Group ' +
      esc(grp.name) +
      '"><div class="wa-trg-line"><label>Name ' +
      input(
        "wa-trg-grp-" + i + "-name",
        "Group name",
        grp.name,
        H + ".groupRename(" + i + ",this.value)",
        ' maxlength="80"',
      ) +
      "</label> " +
      button("Remove group", H + ".groupRemove(" + i + ")", "ghost") +
      ' <span class="note">' +
      esc(grp.users.length === 1 ? "1 person" : grp.users.length + " people") +
      "</span></div><details" +
      (q ? " open" : "") +
      "><summary>Choose people</summary><label>Search " +
      input(
        "wa-trg-grp-" + i + "-search",
        "Search people",
        s.search["g" + i] || "",
        H + ".searchGroup(" + i + ",this.value)",
        ' type="search"',
      ) +
      '</label><div class="wa-trg-options">' +
      users
        .filter((u) => !q || u.label.toLowerCase().includes(q))
        .map(
          (u) =>
            '<label class="wa-trg-check">' +
            check(
              "wa-trg-grp-" + i + "-u-" + slug(u.key),
              u.label,
              grp.users.includes(u.key),
              H + ".groupUser(" + i + ",this.value,this.checked)",
              u.key,
            ) +
            esc(u.label) +
            "</label>",
        )
        .join("") +
      "</div></details></div>"
    );
  }
  function settingsView() {
    const g = s.groups;
    const users = s.users || [];
    const groupHtml = !g
      ? '<p class="note">Loading groups…</p>'
      : g.value.groups.map((grp, i) => groupRow(grp, i, users)).join("") +
        '<div class="wa-trg-line"><label>New group ' +
        input("wa-trg-grp-new", "New group name", "", "", ' maxlength="80"') +
        "</label> " +
        button(
          "Add group",
          H + ".groupAdd(document.getElementById('wa-trg-grp-new').value)",
          "ghost",
        ) +
        "</div>" +
        button("Save groups", H + ".saveGroups()") +
        ' <span class="note" role="alert">' +
        esc(s.groupsMsg) +
        "</span>";
    const L = s.limitsSet;
    const v = (L && L.value) || {};
    const limitHtml = !L
      ? '<p class="note">Loading limits…</p>'
      : '<div class="wa-trg-line"><label>Quiet hours from ' +
        input(
          "wa-trg-l-from",
          "Quiet hours from",
          v.quietFrom,
          H + ".limit('quietFrom',this.value)",
          ' type="time"',
        ) +
        "</label> <label>to " +
        input(
          "wa-trg-l-to",
          "Quiet hours to",
          v.quietTo,
          H + ".limit('quietTo',this.value)",
          ' type="time"',
        ) +
        '</label> IST</div><p class="note">In quiet hours High priority sends, Normal waits until they end, Low goes to the digest.</p>' +
        '<div class="wa-trg-line"><label>Daily cap per person ' +
        input(
          "wa-trg-l-cap",
          "Daily cap per person",
          v.dailyCap,
          H + ".limit('dailyCap',this.value)",
          ' type="number" min="1"',
        ) +
        "</label> messages (over the cap goes to the digest)</div>" +
        '<div class="wa-trg-line"><label>Digest at ' +
        input(
          "wa-trg-l-digest",
          "Digest time",
          v.digestAt,
          H + ".limit('digestAt',this.value)",
          ' type="time"',
        ) +
        "</label> IST</div>" +
        button("Save limits", H + ".saveLimits()") +
        ' <span class="note" role="alert">' +
        esc(s.limitsMsg) +
        "</span>";
    return (
      '<fieldset class="wa-trg-sec"><legend>WhatsApp groups of users</legend><p class="note">Consent and numbers come from each user; a group is only a list of people.</p>' +
      groupHtml +
      '</fieldset><fieldset class="wa-trg-sec"><legend>Limits for every trigger</legend>' +
      limitHtml +
      "</fieldset>"
    );
  }

  /* ---------- editing helpers ---------- */

  function getAt(obj, path) {
    return String(path)
      .split(".")
      .reduce((o, k) => (o === null || o === undefined ? o : o[k]), obj);
  }
  function setAt(obj, path, value) {
    const keys = String(path).split(".");
    const last = keys.pop();
    const parent = keys.reduce((o, k) => o[k], obj);
    parent[last] = value;
  }
  const NUMERIC = [
    "minBase",
    "limits.cooldownHours",
    "limits.rearm.days",
    "persistence.n",
    "persistence.m",
  ];
  const TEXT = [
    "name",
    "description",
    "priority",
    "limits.quietHours",
    "limits.activeFrom",
    "limits.activeTo",
  ];

  function withDraft(fn, redraw) {
    if (!s.draft) return;
    fn(s.draft);
    if (redraw) paint();
    changed();
  }
  function defaultOperator(op, c, prev) {
    if (op === "above" || op === "below") return { op };
    if (op === "between") return { op, low: 0, high: 100 };
    if (CHANGE_OPS.includes(op)) {
      const fits =
        prev &&
        prev.unit &&
        (c.form === "pct" ? prev.unit !== "count" : prev.unit !== "points");
      return {
        op,
        amount: prev && prev.amount !== undefined ? prev.amount : 5,
        unit: fits ? prev.unit : c.form === "pct" ? "points" : "percent",
      };
    }
    if (op === "crossed") return { op, direction: "either" };
    if (op === "entered_band" || op === "left_band") return { op, band: "off" };
    if (op === "top_n" || op === "bottom_n") return { op, n: 3 };
    return { op: "no_data" };
  }
  /** Changes one part of a condition; true when the form must be redrawn. */
  function setCond(c, field, value) {
    const v = typeof value === "boolean" ? value : String(value);
    switch (field) {
      case "kpi":
        if (!(v in KPI)) return false;
        c.kpi = v;
        if (!formsOf(v).includes(c.form)) c.form = formsOf(v)[0];
        if (c.form !== "pct" && c.operator.unit === "points")
          c.operator.unit = "percent";
        if (c.form !== "pct" && BAND_OPS.includes(c.operator.op))
          c.operator = defaultOperator("fell_by", c);
        return true;
      case "form":
        if (!formsOf(c.kpi).includes(v)) return false;
        c.form = v;
        if (v !== "pct" && c.operator.unit === "points")
          c.operator.unit = "percent";
        if (v === "pct" && c.operator.unit === "count")
          c.operator.unit = "points";
        if (v !== "pct" && BAND_OPS.includes(c.operator.op))
          c.operator = defaultOperator("fell_by", c);
        return true;
      case "specialtyGroup":
      case "payor":
      case "basis":
        c.filters[field] = v;
        return false;
      case "period":
        if (!PERIODS.some((p) => p[0] === v)) return false;
        c.period =
          v === "rolling"
            ? { kind: v, days: 7 }
            : v === "custom"
              ? { kind: v, from: istDay(-30), to: istDay(-1) }
              : { kind: v };
        return true;
      case "days":
        if (c.period.kind === "rolling") c.period.days = num(v);
        return false;
      case "from":
      case "to":
        if (c.period.kind === "custom") c.period[field] = v;
        return false;
      case "compare":
        if (!COMPARES.some((p) => p[0] === v)) return false;
        c.compare =
          v === "previous" || v === "same_last_year"
            ? {
                kind: "period",
                which: v,
                likeForLike:
                  c.compare.kind === "period"
                    ? c.compare.likeForLike !== false
                    : true,
              }
            : v === "custom_period"
              ? { kind: v, from: istDay(-60), to: istDay(-31) }
              : { kind: v };
        return true;
      case "likeForLike":
        if (c.compare.kind === "period")
          c.compare.likeForLike = v === true || v === "true";
        return false;
      case "compareFrom":
      case "compareTo":
        if (c.compare.kind === "custom_period")
          c.compare[field === "compareFrom" ? "from" : "to"] = v;
        return false;
      case "op":
        if (!OPERATORS.some((p) => p[0] === v)) return false;
        c.operator = defaultOperator(v, c, c.operator);
        // A band test only reads the status band.
        if (BAND_OPS.includes(v)) c.compare = { kind: "band" };
        return true;
      case "value":
      case "low":
      case "high":
      case "amount":
      case "n":
        c.operator[field] = num(v);
        return false;
      case "unit":
      case "direction":
      case "band":
        c.operator[field] = v;
        return false;
      default:
        return false;
    }
  }
  const PRESETS = {
    quarter: { period: "quarter_to_date", which: "previous" },
    month: { period: "month_to_date", which: "previous" },
    closed_month: { period: "last_month", which: "previous" },
    last_year: { period: null, which: "same_last_year" },
  };
  function defaultFieldSource(field) {
    if (field === "unit")
      return s.draft.scope.level === "unit" ? "scope_name" : "unit";
    if (FIELD_DEFAULT[field]) return FIELD_DEFAULT[field];
    return SOURCES.some((x) => x[0] === field) ? field : "";
  }
  function loadBuilderData() {
    void loadOptions();
    void loadUsers();
    void loadGroups();
    if (actionOf("whatsapp")) void loadTemplates();
    if (actionOf("report")) void loadReports();
    changed();
  }

  /* ---------- handlers ---------- */

  const T = {
    go(view) {
      if (!["list", "log", "settings"].includes(view)) return;
      s.view = view;
      s.msg = "";
      s.current = null;
      s.draft = null;
      paint();
      if (view === "list") void loadList();
      if (view === "log") {
        if (!s.log.from) {
          s.log.from = istDay(-6);
          s.log.to = istDay(0);
        }
        if (s.list === null) void loadList();
        void T.loadLog();
      }
      if (view === "settings") {
        void loadGroups();
        void loadLimits();
        void loadUsers();
      }
    },
    filter(value) {
      s.filter = value in STATUS ? value : "";
      s.list = null;
      paint();
      void loadList();
    },
    create() {
      s.current = null;
      s.rev = null;
      s.errors = {};
      s.summary = null;
      s.msg = "";
      blank();
      s.view = "builder";
      paint();
      loadBuilderData();
    },
    open(id) {
      s.test = null;
      s.job = null;
      return run(async () => {
        setCurrent(await req("/triggers/" + encodeURIComponent(id)));
        s.view = "detail";
        void loadUsers();
      });
    },
    edit() {
      if (!s.current || !s.current.current) return;
      s.draft = fill(strip(s.current.current));
      s.errors = {};
      s.summary = null;
      s.msg = "";
      s.view = "builder";
      paint();
      loadBuilderData();
      const wa = actionOf("whatsapp");
      if (wa && wa.templateId)
        void loadTemplateFields(wa.templateId).then(() => {
          if (s.view === "builder") paint();
        });
    },
    back() {
      s.errors = {};
      s.msg = "";
      if (s.view === "builder" && s.current) s.view = "detail";
      else {
        s.view = "list";
        s.current = null;
        s.draft = null;
        void loadList();
      }
      paint();
    },
    set(path, value) {
      if (!NUMERIC.includes(path) && !TEXT.includes(path)) return;
      withDraft(
        (d) =>
          setAt(d, path, NUMERIC.includes(path) ? num(value) : String(value)),
        path === "priority",
      );
    },
    setWhen(kind) {
      if (!WHENS.some((w) => w[0] === kind)) return;
      withDraft((d) => {
        const time = d.when.time || "09:00";
        d.when =
          kind === "once"
            ? { kind, at: fromIstLocal(istDay(1) + "T09:00") }
            : kind === "daily"
              ? { kind, time }
              : kind === "weekly"
                ? { kind, time, days: [1] }
                : kind === "monthly"
                  ? { kind, time, day: 1 }
                  : kind === "every_hours"
                    ? { kind, hours: 4 }
                    : kind === "system"
                      ? { kind, event: "data_late" }
                      : { kind };
      }, true);
    },
    whenField(field, value) {
      withDraft((d) => {
        const w = d.when;
        if (field === "at") w.at = fromIstLocal(value);
        else if (field === "time") w.time = String(value);
        else if (field === "hours") w.hours = num(value);
        else if (field === "event") w.event = String(value);
        else if (field === "day")
          w.day = /^\d+$/.test(String(value)) ? Number(value) : String(value);
      });
    },
    toggleDay(n, on) {
      withDraft((d) => {
        const days = (d.when.days || []).filter((x) => x !== n);
        if (on) days.push(n);
        d.when.days = days.sort((a, b) => a - b);
      });
    },
    setJoin(path, value) {
      if (value !== "and" && value !== "or") return;
      withDraft((d) => {
        const g = path === "" ? null : d.conditions.items[Number(path)];
        if (path === "") d.conditions.join = value;
        else if (g && g.items) g.join = value;
      });
    },
    addCondition(group) {
      withDraft((d) => {
        const c = newCondition();
        const g =
          group === undefined || group === ""
            ? null
            : d.conditions.items[Number(group)];
        if (!g) d.conditions.items.push(c);
        else if (g.items) g.items.push(c);
      }, true);
    },
    addGroup() {
      withDraft(
        (d) =>
          d.conditions.items.push({ join: "and", items: [newCondition()] }),
        true,
      );
    },
    removeItem(path) {
      withDraft((d) => {
        const [a, b] = String(path).split(".").map(Number);
        if (b === undefined || Number.isNaN(b)) d.conditions.items.splice(a, 1);
        else {
          const g = d.conditions.items[a];
          if (g && g.items) {
            g.items.splice(b, 1);
            if (!g.items.length) d.conditions.items.splice(a, 1);
          }
        }
      }, true);
    },
    cond(path, field, value) {
      const c = condAt(path);
      if (!c) return;
      if (setCond(c, field, value)) paint();
      changed();
    },
    preset(path, name) {
      const p = PRESETS[name];
      const c = condAt(path);
      if (!p || !c) return;
      if (p.period) c.period = { kind: p.period };
      c.compare = { kind: "period", which: p.which, likeForLike: true };
      if (!CHANGE_OPS.includes(c.operator.op))
        c.operator = defaultOperator("fell_by", c);
      paint();
      changed();
    },
    setPersistence(kind) {
      withDraft((d) => {
        d.persistence =
          kind === "runs"
            ? { kind, n: 2 }
            : kind === "n_of_m"
              ? { kind, n: 3, m: 7 }
              : { kind: "now" };
      }, true);
    },
    setRearm(kind) {
      withDraft((d) => {
        d.limits.rearm =
          kind === "repeat_days" ? { kind, days: 7 } : { kind: "after_clear" };
      }, true);
    },
    scope(field, value) {
      withDraft((d) => {
        const sc = d.scope;
        if (field === "level" && LEVELS.includes(value)) {
          sc.level = value;
          sc.ids = "all";
          if (value !== "department" && value !== "doctor") sc.units = "all";
          s.search.ids = "";
        } else if (field === "unitsMode") {
          sc.units =
            value === "chosen"
              ? Array.isArray(sc.units)
                ? sc.units
                : []
              : "all";
          // Chosen specialties or doctors belong to the hospitals: choose them again.
          if (sc.ids !== "all") sc.ids = [];
        } else if (field === "idsMode")
          sc.ids =
            value === "chosen" ? (Array.isArray(sc.ids) ? sc.ids : []) : "all";
        else if (field === "mode" && (value === "each" || value === "combined"))
          sc.mode = value;
        else if (
          field === "message" &&
          (value === "per_scope" || value === "one_list")
        )
          sc.message = value;
      }, true);
    },
    pick(list, key, on) {
      if (list !== "ids" && list !== "units") return;
      withDraft((d) => {
        const cur = Array.isArray(d.scope[list]) ? d.scope[list] : [];
        const next = cur.filter((k) => k !== key);
        if (on) next.push(String(key));
        d.scope[list] = next;
      }, list === "units");
      const box = byId("wa-trg-pick-" + list);
      if (box && list === "ids") box.innerHTML = pickerBody(list);
    },
    search(list, text) {
      if (list !== "ids" && list !== "units") return;
      s.search[list] = String(text);
      const box = byId("wa-trg-pick-" + list);
      if (box && s.draft) box.innerHTML = pickerBody(list);
    },
    searchUsers(prefix, key, text) {
      s.search["u:" + prefix] = String(text);
      paint();
      const el = byId("wa-trg-" + key + "-usearch");
      if (el && el.focus) el.focus();
    },
    action(kind, field, value) {
      if (!s.draft || !["whatsapp", "email", "report"].includes(kind)) return;
      const d = s.draft;
      let a = actionOf(kind);
      let wait;
      if (field === "on" || (kind === "email" && field === "mode")) {
        const on =
          kind === "email"
            ? value !== "off"
            : value === true || value === "true";
        if (!on) d.actions = d.actions.filter((x) => x.kind !== kind);
        else if (!a) {
          a =
            kind === "whatsapp"
              ? { kind, templateId: "", fields: {} }
              : kind === "email"
                ? { kind, fallbackOnly: false }
                : { kind, reportId: "", via: "email" };
          d.actions.push(a);
          if (kind === "whatsapp") void loadTemplates();
          if (kind === "report") void loadReports();
        }
        if (a && kind === "email" && on) a.fallbackOnly = value === "fallback";
        paint();
      } else if (a && kind === "whatsapp" && field === "templateId") {
        const id = String(value);
        a.templateId = id;
        a.fields = {};
        paint();
        wait = loadTemplateFields(id).then((info) => {
          if (!info || a.templateId !== id) return;
          for (const f of info.fields) {
            const src = defaultFieldSource(f);
            if (src && !a.fields[f]) a.fields[f] = src;
          }
          if (s.view === "builder") paint();
          changed();
        });
      } else if (a && kind === "email" && field === "subject")
        a.subject = String(value);
      else if (a && kind === "report" && field === "reportId") {
        a.reportId = String(value);
        if (!AGGREGATE_DATASETS.includes(datasetOf(a.reportId)))
          a.via = "email";
        paint();
      } else if (a && kind === "report" && field === "via")
        a.via =
          value === "whatsapp_pdf" &&
          AGGREGATE_DATASETS.includes(datasetOf(a.reportId))
            ? "whatsapp_pdf"
            : "email";
      changed();
      return wait;
    },
    mapField(field, source) {
      const a = actionOf("whatsapp");
      if (!a) return;
      if (!source) delete a.fields[field];
      else if (SOURCES.some((x) => x[0] === source)) a.fields[field] = source;
      changed();
    },
    mapFieldAt(i, source) {
      const a = actionOf("whatsapp");
      const f = a && templateFields(a)[Number(i)];
      if (f !== undefined) T.mapField(f, source);
    },
    recip(prefix, kind, key, on) {
      if (!["users", "roles", "groups"].includes(kind)) return;
      withDraft((d) => {
        const r = getAt(d, prefix);
        if (!r || !Array.isArray(r[kind])) return;
        const next = r[kind].filter((k) => k !== key);
        if (on) next.push(String(key));
        r[kind] = next;
      });
    },
    addStep() {
      withDraft((d) => {
        const steps = d.escalation.steps;
        if (steps.length >= 3) return;
        const last = steps.length ? Number(steps.at(-1).afterHours) || 0 : 0;
        steps.push({
          // Each step waits longer than the one before (the API requires it).
          afterHours: last + 4,
          recipients: fillRecipients({ roles: [STEP_ROLES[steps.length]] }),
        });
      }, true);
    },
    removeStep(i) {
      withDraft((d) => d.escalation.steps.splice(Number(i), 1), true);
    },
    stepHours(i, value) {
      withDraft((d) => {
        const st = d.escalation.steps[Number(i)];
        if (st) st.afterHours = num(value);
      });
    },
    validateNow: () => validate(),
    save() {
      if (!s.draft) return;
      return run(async () => {
        const body = bodyOf(s.draft);
        if (s.current) {
          setCurrent(
            await req("/triggers/" + encodeURIComponent(s.current.id), {
              method: "PUT",
              body: JSON.stringify({ body, expectedVersion: s.rev }),
            }),
          );
        } else {
          const r = await post("/triggers", body);
          setCurrent(r.trigger, r.version);
        }
        s.view = "detail";
        s.msg = "Saved as a draft.";
      });
    },
    act(path) {
      if (!s.current || !ACTED[path]) return;
      if (
        path === "retire" &&
        typeof window.confirm === "function" &&
        !window.confirm("Retire this trigger? It will never fire again.")
      )
        return;
      return run(async () => {
        setCurrent(
          await post(
            "/triggers/" + encodeURIComponent(s.current.id) + "/" + path,
            { expectedVersion: s.rev },
          ),
        );
        s.msg = ACTED[path];
      });
    },
    decide(decision) {
      if (!s.current || (decision !== "approve" && decision !== "reject"))
        return;
      const box = byId("wa-trg-comment");
      const comment = box && box.value ? String(box.value) : "";
      if (decision === "reject" && !comment.trim()) {
        s.errors = { comment: "Say why you reject it." };
        paint();
        return;
      }
      return run(async () => {
        setCurrent(
          await post(
            "/triggers/" + encodeURIComponent(s.current.id) + "/" + decision,
            Object.assign(
              { expectedVersion: s.rev },
              comment ? { comment } : {},
            ),
          ),
        );
        s.msg =
          decision === "approve"
            ? "Approved. It can now be switched on."
            : "Rejected.";
      });
    },
    testNow() {
      if (!s.current) return;
      return run(async () => {
        s.test = await post(
          "/triggers/" + encodeURIComponent(s.current.id) + "/test",
          {},
        );
      });
    },
    btDays(value) {
      s.btDays = value;
    },
    async backtest(days) {
      if (!s.current) return;
      const n = Math.min(
        90,
        Math.max(
          7,
          Math.round(Number(days === undefined ? s.btDays : days)) || 30,
        ),
      );
      s.btDays = n;
      s.msg = "";
      try {
        const r = await post(
          "/triggers/" + encodeURIComponent(s.current.id) + "/backtest",
          { days: n },
        );
        s.job = {
          id: r.jobId,
          status: "running",
          progress: 0,
          triggerId: s.current.id,
        };
      } catch (e) {
        fail(e);
        paint();
        return;
      }
      paint();
      await T.pollBacktest();
    },
    async pollBacktest() {
      const j = s.job;
      if (!j || j.status !== "running") return;
      let r;
      try {
        r = await req("/backtests/" + encodeURIComponent(j.id));
      } catch (e) {
        r = { status: "failed", error: (e && e.message) || "" };
      }
      if (s.job !== j) return;
      Object.assign(j, r);
      if (j.status === "done") await loadUsers();
      if (s.view === "detail" && s.current && s.current.id === j.triggerId)
        paint();
      if (j.status === "running") later(() => void T.pollBacktest(), 1500);
    },
    logFilter(field, value) {
      if (!["from", "to", "triggerId", "verdict"].includes(field)) return;
      s.log[field] = String(value);
    },
    async loadLog() {
      const L = s.log;
      L.msg = "";
      L.run = null;
      const from = Date.parse(L.from);
      const to = Date.parse(L.to);
      if (Number.isNaN(from) || Number.isNaN(to) || to < from) {
        L.msg = "Choose a from date on or before the to date.";
        paint();
        return;
      }
      if ((to - from) / 86400000 > 30) {
        L.msg = "Choose at most 31 days.";
        paint();
        return;
      }
      const q = [
        ["from", L.from],
        ["to", L.to],
        ["triggerId", L.triggerId],
        ["verdict", L.verdict],
      ]
        .filter((x) => x[1])
        .map((x) => x[0] + "=" + encodeURIComponent(x[1]))
        .join("&");
      try {
        L.runs = (await req("/trigger-runs?" + q)).runs || [];
      } catch (e) {
        L.runs = null;
        L.msg = (e && e.message) || "The firing log could not be loaded.";
      }
      if (s.view === "log") paint();
    },
    async openRun(runId) {
      try {
        s.log.run = await req("/trigger-runs/" + encodeURIComponent(runId));
      } catch (e) {
        s.log.msg = (e && e.message) || "That run could not be loaded.";
      }
      paint();
    },
    closeRun() {
      s.log.run = null;
      paint();
    },
    groupAdd(name) {
      const g = s.groups && s.groups.value;
      const text = String(name || "").trim();
      if (!g || !text) return;
      const base =
        "g-" +
        (text
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "group");
      let id = base;
      for (let i = 2; g.groups.some((x) => x.id === id); i++)
        id = base + "-" + i;
      g.groups.push({ id, name: text.slice(0, 80), users: [] });
      paint();
    },
    groupRename(i, name) {
      const grp = s.groups && s.groups.value.groups[Number(i)];
      if (grp) grp.name = String(name);
    },
    groupRemove(i) {
      if (!s.groups) return;
      s.groups.value.groups.splice(Number(i), 1);
      paint();
    },
    groupUser(i, userId, on) {
      const grp = s.groups && s.groups.value.groups[Number(i)];
      if (!grp) return;
      grp.users = grp.users.filter((u) => u !== userId);
      if (on) grp.users.push(String(userId));
    },
    searchGroup(i, text) {
      s.search["g" + i] = String(text);
      paint();
      const el = byId("wa-trg-grp-" + i + "-search");
      if (el && el.focus) el.focus();
    },
    async saveGroups() {
      if (!s.groups) return;
      s.groupsMsg = "";
      try {
        s.groups = await req("/trigger-groups", {
          method: "PUT",
          body: JSON.stringify({
            value: { groups: s.groups.value.groups },
            expectedVersion: s.groups.version,
          }),
        });
        s.groupsMsg = "Saved.";
      } catch (e) {
        fail(e);
        s.groupsMsg = s.msg;
      }
      paint();
    },
    limit(field, value) {
      const v = s.limitsSet && s.limitsSet.value;
      if (
        !v ||
        !["quietFrom", "quietTo", "dailyCap", "digestAt"].includes(field)
      )
        return;
      v[field] = field === "dailyCap" ? num(value) : String(value);
    },
    async saveLimits() {
      if (!s.limitsSet) return;
      s.limitsMsg = "";
      try {
        const sent = s.limitsSet.value;
        const r = await req("/trigger-limits", {
          method: "PUT",
          body: JSON.stringify({
            value: sent,
            expectedVersion: s.limitsSet.version,
          }),
        });
        s.limitsSet = {
          value: Object.assign({}, sent, r.value || {}),
          version: r.version,
        };
        s.limitsMsg = "Saved.";
      } catch (e) {
        fail(e);
        s.limitsMsg = s.msg;
      }
      paint();
    },
  };

  /** The tab's renderer: nothing at all for anyone who cannot open Settings. */
  function render(panel) {
    s.panel = panel;
    if (!admin()) {
      panel.innerHTML = "";
      return;
    }
    paint();
    if (s.view === "list") void loadList();
  }
  T._render = render;
  window.OCTA_WA_TRIGGERS = T;
  window.OCTA_WA.registerWaTab("triggers", render);
})();
