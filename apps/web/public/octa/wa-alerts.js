/*
 * In-app alerts on the Command Center and Insights (docs/whatsapp/PRD-phase2.md T5.6).
 * Lane trg-alerts owns this file. It loads for every signed-in user and only ever calls the
 * caller's own /me/alerts routes: the server sends only alerts for units the caller may see.
 * octa-app.js asks for a placeholder with strip(view, units) while it builds a page, and calls
 * afterRender(view) once the page is on screen; the strip then fills itself. No alerts, or any
 * failure to reach the server, leaves the strip empty and hidden: it never blocks the page.
 * Alerts carry totals and rates only; every value shown is escaped.
 */
(function () {
  "use strict";
  const API = "/api/octa/whatsapp/me/alerts";
  const SHOWN = 3;
  const esc = (value) =>
    window.OCTA_WA?.esc
      ? window.OCTA_WA.esc(value)
      : String(value ?? "").replace(
          /[&<>"']/g,
          (c) =>
            ({
              "&": "&amp;",
              "<": "&lt;",
              ">": "&gt;",
              '"': "&quot;",
              "'": "&#39;",
            })[c],
        );
  const byId = (id) => document.getElementById(id);
  const call = (path, options) => window.OCTA.request(API + path, options);
  const VIEWS = ["command", "insights"];
  const viewOf = (v) => (v === "insights" ? "insights" : "command");
  const PRIORITY = { high: "High", normal: "Normal", low: "Low" };
  const STATUS = {
    open: "Open",
    acknowledged: "Acknowledged",
    resolved: "Resolved",
  };
  const problem = (e) =>
    e?.status === 409
      ? "Someone else has already acted on this alert."
      : e?.status === 404
        ? "This alert is no longer available to you."
        : e?.status === 400
          ? "Give a reason on one line, up to 300 characters."
          : "Could not reach the server. Try again.";

  // Units on screen per view, as unit keys.
  const onScreen = { command: [], insights: [] };
  const generation = { command: 0, insights: 0, all: 0 };
  // Buttons carry a small number, never an id or any text from the server.
  let rows = new Map();
  let nextRow = 1;
  const remember = (alert) => {
    const n = nextRow++;
    rows.set(n, alert);
    return n;
  };
  const rowAlert = (n) => rows.get(Number(n));

  /** Unit names or keys → unit keys the payload knows. */
  function unitKeys(units) {
    const known = window.OCTA_PAYLOAD?.scope?.units || [];
    const out = [];
    for (const u of Array.isArray(units) ? units : []) {
      const hit = known.find((k) => k.unitId === u || k.name === u);
      if (hit?.unitId && !out.includes(hit.unitId)) out.push(hit.unitId);
    }
    return out;
  }
  const unitName = (key) =>
    (window.OCTA_PAYLOAD?.scope?.units || []).find((k) => k.unitId === key)
      ?.name || key;

  /** The placeholder octa-app.js puts at the top of the view. */
  function strip(view, units) {
    const v = viewOf(view);
    onScreen[v] = unitKeys(units);
    return '<div id="wa-alerts-' + v + '" class="wa-alerts" hidden></div>';
  }

  /** Alerts for this view: its units, and on Insights also cluster and group alerts. */
  const forView = (v, alerts) =>
    alerts.filter((a) =>
      a?.scope?.unitKey
        ? onScreen[v].includes(a.scope.unitKey)
        : v === "insights",
    );

  function age(iso) {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return "";
    const minutes = Math.max(0, Math.round((Date.now() - t) / 60_000));
    if (minutes < 60) return minutes + " min ago";
    const hours = Math.round(minutes / 60);
    if (hours < 48) return hours + " h ago";
    return Math.round(hours / 24) + " days ago";
  }
  function scopeText(a) {
    const s = a.scope || {};
    const unit =
      s.unitKey && s.level !== "unit" ? " · " + unitName(s.unitKey) : "";
    return String(s.label ?? "") + unit;
  }
  function alertBlock(a, where) {
    const n = remember(a);
    const pri = PRIORITY[a.priority] ? a.priority : "normal";
    const lines = (Array.isArray(a.summary) ? a.summary : [])
      .slice(0, 6)
      .map((l) => "<li>" + esc(l) + "</li>")
      .join("");
    const done =
      a.status === "acknowledged"
        ? '<div class="note">Acknowledged by ' +
          esc(a.acknowledgedBy) +
          ": " +
          esc(a.reason) +
          "</div>"
        : a.status === "resolved"
          ? '<div class="note">Resolved by ' +
            esc(a.resolvedBy) +
            (a.resolveNote ? ": " + esc(a.resolveNote) : "") +
            "</div>"
          : "";
    const buttons =
      (a.status === "open"
        ? '<button type="button" class="btn wa-al-btn" onclick="OCTA_WA_ALERTS.ackStart(' +
          n +
          ')">Acknowledge</button> '
        : "") +
      (a.status !== "resolved"
        ? '<button type="button" class="btn wa-al-btn" onclick="OCTA_WA_ALERTS.resolve(' +
          n +
          ')">Resolve</button>'
        : "");
    return (
      '<div class="wa-al-item wa-al-' +
      pri +
      '">' +
      '<div class="wa-al-head"><span class="wa-al-pri">' +
      esc(PRIORITY[pri]) +
      "</span> <b>" +
      esc(a.triggerName) +
      '</b> <span class="note">' +
      esc(scopeText(a)) +
      " · " +
      esc(age(a.at)) +
      (where === "all" ? " · " + esc(STATUS[a.status] || "") : "") +
      "</span></div>" +
      (lines ? '<ul class="wa-al-lines">' + lines + "</ul>" : "") +
      done +
      '<div class="wa-al-actions">' +
      buttons +
      ' <span class="wa-al-ack" id="wa-al-ack-' +
      n +
      '"></span> <span class="note" role="alert" id="wa-al-msg-' +
      n +
      '"></span></div></div>'
    );
  }

  async function afterRender(view) {
    const v = viewOf(view);
    const gen = ++generation[v];
    const box = byId("wa-alerts-" + v);
    if (!box) return;
    let alerts;
    try {
      alerts = (await call("?status=open"))?.alerts;
    } catch {
      alerts = null;
    }
    // A later render owns the strip now.
    if (gen !== generation[v]) return;
    const mine = forView(v, Array.isArray(alerts) ? alerts : []);
    if (!mine.length) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.innerHTML =
      '<div class="wa-al-bar"><b>Alerts</b> <span class="wa-al-count">' +
      esc(mine.length) +
      " open</span> " +
      '<button type="button" class="btn wa-al-all" onclick="OCTA_WA_ALERTS.openAll(\'' +
      v +
      "')\">Show all</button></div>" +
      mine
        .slice(0, SHOWN)
        .map((a) => alertBlock(a, v))
        .join("");
    box.hidden = false;
  }

  function ackStart(n) {
    const a = rowAlert(n);
    const slot = byId("wa-al-ack-" + Number(n));
    if (!a || !slot) return;
    slot.innerHTML =
      '<label class="sf">Reason <input type="text" maxlength="300" id="wa-al-reason-' +
      Number(n) +
      '"></label> <button type="button" class="btn" onclick="OCTA_WA_ALERTS.ackSend(' +
      Number(n) +
      ')">Confirm</button>';
  }
  async function ackSend(n) {
    const a = rowAlert(n);
    const msg = byId("wa-al-msg-" + Number(n));
    const reason = String(
      byId("wa-al-reason-" + Number(n))?.value ?? "",
    ).trim();
    if (!a) return;
    if (!reason || reason.length > 300 || /[\r\n]/.test(reason)) {
      if (msg) msg.textContent = problem({ status: 400 });
      return;
    }
    try {
      await call("/" + encodeURIComponent(a.alertId) + "/acknowledge", {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
    } catch (e) {
      if (msg) msg.textContent = problem(e);
      return;
    }
    refresh();
  }
  async function resolve(n) {
    const a = rowAlert(n);
    const msg = byId("wa-al-msg-" + Number(n));
    if (!a) return;
    try {
      await call("/" + encodeURIComponent(a.alertId) + "/resolve", {
        method: "POST",
        body: "{}",
      });
    } catch (e) {
      if (msg) msg.textContent = problem(e);
      return;
    }
    refresh();
  }
  function refresh() {
    rows = new Map();
    for (const v of VIEWS) if (byId("wa-alerts-" + v)) void afterRender(v);
    const dialog = byId("wa-al-dialog");
    if (dialog && !dialog.hidden) void loadAll();
  }

  // ---------- "Show all": the list with filters ----------
  let allView = "command";
  function openAll(view) {
    allView = viewOf(view);
    let box = byId("wa-al-dialog");
    if (!box) {
      box = document.createElement("div");
      box.id = "wa-al-dialog";
      document.body.appendChild(box);
    }
    box.className = "wa-mine";
    box.innerHTML =
      '<div class="wa-mine-box wa-al-box" role="dialog" aria-modal="true" aria-labelledby="wa-al-title">' +
      '<h3 id="wa-al-title">Alerts</h3>' +
      '<div class="wa-al-filters"><label class="sf">Status <select id="wa-al-status" onchange="OCTA_WA_ALERTS.loadAll()">' +
      '<option value="open">Open</option><option value="acknowledged">Acknowledged</option>' +
      '<option value="resolved">Resolved</option><option value="">All</option></select></label> ' +
      '<label class="sf">Unit <select id="wa-al-unit" onchange="OCTA_WA_ALERTS.loadAll()">' +
      '<option value="">All on this page</option>' +
      onScreen[allView]
        .map(
          (u) =>
            '<option value="' + esc(u) + '">' + esc(unitName(u)) + "</option>",
        )
        .join("") +
      "</select></label></div>" +
      '<div id="wa-al-list"><p class="note">Loading…</p></div>' +
      '<button type="button" class="btn" onclick="OCTA_WA_ALERTS.closeAll()">Close</button>' +
      "</div>";
    box.hidden = false;
    void loadAll();
  }
  function closeAll() {
    const box = byId("wa-al-dialog");
    if (!box) return;
    box.hidden = true;
    box.innerHTML = "";
  }
  async function loadAll() {
    const list = byId("wa-al-list");
    if (!list) return;
    const gen = ++generation.all;
    const status = String(byId("wa-al-status")?.value ?? "open");
    const unit = String(byId("wa-al-unit")?.value ?? "");
    const query = [];
    if (STATUS[status]) query.push("status=" + encodeURIComponent(status));
    if (onScreen[allView].includes(unit))
      query.push("unit=" + encodeURIComponent(unit));
    let alerts;
    try {
      alerts = (await call(query.length ? "?" + query.join("&") : ""))?.alerts;
    } catch (e) {
      if (gen === generation.all)
        list.innerHTML =
          '<p class="note" role="alert">' + esc(problem(e)) + "</p>";
      return;
    }
    if (gen !== generation.all) return;
    const mine = forView(allView, Array.isArray(alerts) ? alerts : []);
    list.innerHTML = mine.length
      ? mine.map((a) => alertBlock(a, "all")).join("")
      : '<p class="note">No alerts here.</p>';
  }

  window.OCTA_WA_ALERTS = {
    strip,
    afterRender,
    ackStart,
    ackSend,
    resolve,
    openAll,
    closeAll,
    loadAll,
  };
})();
