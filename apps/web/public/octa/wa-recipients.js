/*
 * Settings → WhatsApp → Recipients and Delivery log, and the "My WhatsApp" dialog
 * (docs/whatsapp/PRD.md W3.1–W3.6). Lane wa-recipients owns this file.
 * This file loads for every signed-in user: the two admin tabs render nothing unless
 * window.OCTA.canAccessSettings() is true (and the server refuses everyone else anyway).
 * "My WhatsApp" is for anyone, and only ever reads or changes the caller's own record.
 * Numbers arrive masked from the server; nothing here ever shows message text.
 */
(function () {
  "use strict";
  const API = "/api/octa/whatsapp";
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
  const admin = () => !!window.OCTA?.canAccessSettings?.();
  const call = (path, options) => window.OCTA.request(API + path, options);
  const todayIst = () =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const daysAgoIst = (n) =>
    new Date(Date.now() + 330 * 60_000 - n * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const timeIst = (iso) => {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return "";
    return new Date(t + 330 * 60_000)
      .toISOString()
      .slice(0, 16)
      .replace("T", " ");
  };
  const problem = (e) =>
    e?.status === 409
      ? "Changed by someone else. Reload and try again."
      : e?.status === 400
        ? "Not saved: check the details (a user needs a valid mobile number to opt in)."
        : e?.status === 403
          ? "Not authorized for this action."
          : "Could not reach the server. Try again.";

  const STATE = {
    none: "No consent",
    opted_in: "Opted in",
    opted_out: "Opted out",
  };
  const METHOD = {
    written_form: "written form",
    email: "email",
    in_app: "in the app",
    whatsapp: "WhatsApp reply",
  };
  const consentText = (c, needed = requireOptIn) => {
    const state =
      !needed && (!c || c.state === "none")
        ? "Not opted out"
        : STATE[c?.state] || "No consent";
    if (!c || c.state === "none") return esc(state);
    return (
      esc(state) +
      '<br><span class="note">' +
      esc(c.givenOn || String(c.at || "").slice(0, 10)) +
      (c.method ? " · " + esc(METHOD[c.method] || c.method) : "") +
      (c.by ? " · by " + esc(c.by) : "") +
      "</span>"
    );
  };

  // ---------- Recipients tab (W3.1, W3.2, W3.5) ----------
  let rcPanel = null;
  let rows = [];
  let me = "";
  // Owner 2026-12-07: opting in is required only while the setting whatsapp.require_opt_in is on.
  let requireOptIn = false;
  let picked = null;

  function renderRecipients(panel) {
    if (!admin()) {
      panel.innerHTML = "";
      return;
    }
    rcPanel = panel;
    panel.innerHTML = '<p class="note">Loading recipients…</p>';
    void loadRecipients();
  }
  async function loadRecipients() {
    if (!rcPanel || !admin()) return;
    try {
      const r = await call("/recipients");
      rows = Array.isArray(r?.recipients) ? r.recipients : [];
      me = String(r?.me || "");
      requireOptIn = r?.requireOptIn === true;
    } catch (e) {
      rcPanel.innerHTML =
        '<p class="note" role="alert">' + esc(problem(e)) + "</p>";
      return;
    }
    drawRecipients();
    void loadSendable();
  }
  async function loadSendable() {
    const select = byId("wa-ts-template");
    if (!select || !admin()) return;
    let list;
    try {
      list = (await call("/test-send/templates"))?.templates || [];
    } catch {
      list = [];
    }
    select.innerHTML =
      '<option value="">' +
      (list.length
        ? "Choose an approved template"
        : "No template is approved by an admin and Meta yet") +
      "</option>" +
      list
        .map(
          (t) =>
            '<option value="' +
            esc(t.templateId) +
            '">' +
            esc(t.metaName) +
            " v" +
            esc(t.version) +
            " · " +
            esc(t.language) +
            "</option>",
        )
        .join("");
  }
  const unitsText = (r) =>
    ["admin", "cxo"].includes(r.role)
      ? "All units"
      : esc((r.units || []).join(", ") || "None");
  function drawRecipients() {
    const own = rows.find((r) => r.userId === me);
    const ownLine = own
      ? "Your number " +
        esc(own.number || "is not set") +
        " · " +
        (own.consent?.state === "opted_out"
          ? "Opted out · a test cannot reach you until you opt back in"
          : own.consent?.state === "opted_in"
            ? "Opted in"
            : requireOptIn
              ? "No consent · you must be opted in before a test can reach you"
              : "Not opted out · opting in is not required")
      : "";
    rcPanel.innerHTML =
      '<div class="wa-rc">' +
      '<div class="wa-rc-test" id="wa-rc-test">' +
      "<h3>Test send to me</h3>" +
      '<p class="note">Sends an approved template to your own number only, filled with the catalogue sample values. ' +
      ownLine +
      "</p>" +
      '<label>Template <select id="wa-ts-template" onchange="OCTA_WA_RECIPIENTS.pickTemplate()"><option value="">Loading approved templates…</option></select></label>' +
      '<div id="wa-ts-fields" class="wa-ts-fields"></div>' +
      '<button type="button" class="btn" id="wa-ts-send" onclick="OCTA_WA_RECIPIENTS.testSend()">Test send to me</button> ' +
      '<span id="wa-ts-msg" class="note" role="status"></span>' +
      "</div>" +
      '<div id="wa-rc-form" class="wa-rc-form" hidden></div>' +
      '<table class="wa-table"><thead><tr><th>Name</th><th>Role</th><th>Units</th><th>WhatsApp number</th><th>Consent</th><th></th></tr></thead><tbody>' +
      (rows.length
        ? rows
            .map(
              (r) =>
                "<tr><td>" +
                esc(r.displayName) +
                '<br><span class="note">' +
                esc(r.userId) +
                "</span></td><td>" +
                esc(r.role) +
                "</td><td>" +
                unitsText(r) +
                "</td><td>" +
                (r.number
                  ? esc(r.number)
                  : '<span class="note">No valid number</span>') +
                "</td><td>" +
                consentText(r.consent) +
                '</td><td><button type="button" class="btn" onclick="OCTA_WA_RECIPIENTS.openConsent(' +
                esc(JSON.stringify(String(r.userId))) +
                ')">Record consent</button></td></tr>',
            )
            .join("")
        : '<tr><td colspan="6" class="note">No active users.</td></tr>') +
      "</tbody></table></div>";
  }

  function openConsent(userId) {
    const r = rows.find((x) => x.userId === userId);
    const form = byId("wa-rc-form");
    if (!r || !form || !admin()) return;
    const optedIn = r.consent?.state === "opted_in";
    form.innerHTML =
      "<h3>Consent for " +
      esc(r.displayName) +
      "</h3>" +
      (r.numberValid
        ? ""
        : '<p class="note">No valid mobile number on this user: consent can only be withdrawn until an admin adds one in Users.</p>') +
      '<label>Decision <select id="wa-cf-state">' +
      '<option value="opted_in"' +
      (optedIn || !r.numberValid ? "" : " selected") +
      (r.numberValid ? "" : " disabled") +
      ">Opted in</option>" +
      '<option value="opted_out"' +
      (optedIn || !r.numberValid ? " selected" : "") +
      ">Opted out / withdrawn</option></select></label> " +
      '<label>Date given <input type="date" id="wa-cf-date" max="' +
      esc(todayIst()) +
      '" value="' +
      esc(todayIst()) +
      '"></label> ' +
      '<label>How <select id="wa-cf-method">' +
      '<option value="written_form">Written form</option>' +
      '<option value="email">Email</option>' +
      '<option value="in_app">In the app</option></select></label> ' +
      '<label>Note <input id="wa-cf-note" maxlength="200" placeholder="Optional, no patient details"></label> ' +
      '<button type="button" class="btn" onclick="OCTA_WA_RECIPIENTS.saveConsent(' +
      esc(JSON.stringify(String(r.userId))) +
      ')">Save</button> ' +
      '<button type="button" class="btn" onclick="OCTA_WA_RECIPIENTS.closeConsent()">Cancel</button> ' +
      '<span id="wa-cf-msg" class="note" role="alert"></span>';
    form.hidden = false;
  }
  function closeConsent() {
    const form = byId("wa-rc-form");
    if (!form) return;
    form.hidden = true;
    form.innerHTML = "";
  }
  async function saveConsent(userId) {
    const r = rows.find((x) => x.userId === userId);
    const msg = byId("wa-cf-msg");
    if (!r || !admin()) return;
    const note = String(byId("wa-cf-note")?.value || "")
      .replace(/[\r\n]+/g, " ")
      .trim();
    try {
      await call("/recipients/" + encodeURIComponent(userId) + "/consent", {
        method: "PUT",
        body: JSON.stringify({
          state: byId("wa-cf-state")?.value,
          givenOn: byId("wa-cf-date")?.value,
          method: byId("wa-cf-method")?.value,
          ...(note ? { note } : {}),
          expectedVersion: Number(r.version || 0),
        }),
      });
    } catch (e) {
      if (msg) msg.textContent = problem(e);
      return;
    }
    closeConsent();
    await loadRecipients();
  }

  async function pickTemplate() {
    const id = String(byId("wa-ts-template")?.value || "").trim();
    const box = byId("wa-ts-fields");
    const msg = byId("wa-ts-msg");
    picked = null;
    if (box) box.innerHTML = "";
    if (msg) msg.textContent = "";
    if (!id || !admin()) return;
    try {
      picked = await call(
        "/test-send/template?templateId=" + encodeURIComponent(id),
      );
    } catch (e) {
      if (msg)
        msg.textContent =
          e?.status === 404
            ? "That template is not approved by an admin and Meta, or is retired."
            : problem(e);
      return;
    }
    if (box)
      box.innerHTML =
        '<p class="note">' +
        esc(picked.metaName) +
        " v" +
        esc(picked.version) +
        " · " +
        esc(picked.language) +
        " · sent with these sample values; nothing typed is sent</p>" +
        (picked.fields || [])
          .map(
            (f, i) =>
              "<label>" +
              esc(f) +
              ' <input id="wa-ts-f' +
              i +
              '" readonly value="' +
              esc(picked.samples?.[f] ?? "") +
              '"></label> ',
          )
          .join("");
  }
  async function testSend() {
    const msg = byId("wa-ts-msg");
    if (!admin()) return;
    if (!picked) {
      if (msg) msg.textContent = "Load an approved template first.";
      return;
    }
    if (msg) msg.textContent = "Sending…";
    try {
      // No recipient in the body: the server sends to the signed-in admin's own record.
      const r = await call("/test-send", {
        method: "POST",
        body: JSON.stringify({ templateId: picked.templateId }),
      });
      const o = r?.outcome || {};
      if (msg)
        msg.textContent =
          o.status === "sent"
            ? "Sent. Follow it in the Delivery log."
            : "Not sent: " +
              (o.status || "unknown") +
              (o.reasonCode ? " (" + o.reasonCode + ")" : "");
    } catch (e) {
      if (msg) msg.textContent = problem(e);
    }
  }

  // ---------- Delivery log tab (W3.6) ----------
  const STATUSES = [
    "sent",
    "delivered",
    "read",
    "failed",
    "refused",
    "uncertain",
    "switched_off",
  ];
  function renderLog(panel) {
    if (!admin()) {
      panel.innerHTML = "";
      return;
    }
    panel.innerHTML =
      '<div class="wa-log">' +
      '<div class="wa-log-filters">' +
      '<label>From <input type="date" id="wa-log-from" value="' +
      esc(daysAgoIst(6)) +
      '"></label> ' +
      '<label>To <input type="date" id="wa-log-to" value="' +
      esc(todayIst()) +
      '"></label> ' +
      '<label>Status <select id="wa-log-status"><option value="">Any</option>' +
      STATUSES.map(
        (s) => '<option value="' + esc(s) + '">' + esc(s) + "</option>",
      ).join("") +
      "</select></label> " +
      '<label>Template <select id="wa-log-template"><option value="">Any</option></select></label> ' +
      '<label>Recipient <select id="wa-log-user"><option value="">Anyone</option></select></label> ' +
      '<button type="button" class="btn" onclick="OCTA_WA_RECIPIENTS.loadLog()">Show</button> ' +
      '<span class="note">up to 31 days</span></div>' +
      '<div id="wa-log-table"><p class="note">Loading…</p></div></div>';
    void loadLogChoices().then(loadLog);
  }
  /** Template names for the log and both filters; ids stay underneath. */
  let templateNames = new Map();
  async function loadLogChoices() {
    const [templates, people] = await Promise.all([
      call("/templates").then(
        (r) => (Array.isArray(r?.templates) ? r.templates : []),
        () => [],
      ),
      call("/recipients").then(
        (r) => (Array.isArray(r?.recipients) ? r.recipients : []),
        () => [],
      ),
    ]);
    templateNames = new Map(templates.map((t) => [t.id, t.name]));
    const options = (list) =>
      list
        .map(
          ([value, text]) =>
            '<option value="' + esc(value) + '">' + esc(text) + "</option>",
        )
        .join("");
    const t = byId("wa-log-template");
    if (t)
      t.innerHTML =
        '<option value="">Any</option>' +
        options(templates.map((x) => [x.id, x.name]));
    const u = byId("wa-log-user");
    if (u)
      u.innerHTML =
        '<option value="">Anyone</option>' +
        options(people.map((x) => [x.userId, x.displayName || x.userId]));
  }
  const trailText = (trail) =>
    (Array.isArray(trail) ? trail : [])
      .map(
        (t) =>
          esc(t.status) +
          " " +
          esc(timeIst(t.at).slice(11)) +
          (t.reasonCode ? " (" + esc(t.reasonCode) + ")" : ""),
      )
      .join(" → ");
  const reasonText = (r) =>
    r?.kind === "test"
      ? "Test by " + esc(r.by)
      : r?.kind === "trigger"
        ? "Trigger " + esc(r.triggerId) + " v" + esc(r.version)
        : "";
  async function loadLog() {
    const box = byId("wa-log-table");
    if (!box || !admin()) return;
    const q = [
      ["from", byId("wa-log-from")?.value || daysAgoIst(6)],
      ["to", byId("wa-log-to")?.value || todayIst()],
    ];
    const status = byId("wa-log-status")?.value;
    const template = String(byId("wa-log-template")?.value || "").trim();
    const user = String(byId("wa-log-user")?.value || "").trim();
    if (status) q.push(["status", status]);
    if (template) q.push(["templateId", template]);
    if (user) q.push(["userId", user]);
    let r;
    try {
      r = await call(
        "/delivery?" +
          q.map(([k, v]) => k + "=" + encodeURIComponent(String(v))).join("&"),
      );
    } catch (e) {
      box.innerHTML =
        '<p class="note" role="alert">' +
        esc(
          e?.status === 400
            ? "Pick a range of up to 31 days, from before to."
            : problem(e),
        ) +
        "</p>";
      return;
    }
    const records = Array.isArray(r?.records) ? r.records : [];
    box.innerHTML =
      '<table class="wa-table"><thead><tr><th>Time (IST)</th><th>Template</th><th>Recipient</th><th>Number</th><th>Why</th><th>Status</th><th>Trail</th></tr></thead><tbody>' +
      (records.length
        ? records
            .map(
              (x) =>
                "<tr><td>" +
                esc(timeIst(x.at)) +
                "</td><td>" +
                esc(templateNames.get(x.templateId) || x.templateId) +
                " v" +
                esc(x.templateVersion) +
                "</td><td>" +
                esc(x.name || x.userId) +
                "</td><td>" +
                esc(x.number || "") +
                "</td><td>" +
                reasonText(x.reason) +
                '</td><td><span class="wa-st wa-st-' +
                esc(x.status) +
                '">' +
                esc(x.status) +
                "</span>" +
                (x.reasonCode ? " " + esc(x.reasonCode) : "") +
                "</td><td>" +
                trailText(x.trail) +
                "</td></tr>",
            )
            .join("")
        : '<tr><td colspan="7" class="note">No messages in this range.</td></tr>') +
      "</tbody></table>" +
      (r?.truncated
        ? '<p class="note">Showing the newest 1,000. Narrow the filters to see the rest.</p>'
        : "");
  }

  // ---------- My WhatsApp (W3.3): any signed-in user, own record only ----------
  let mine = null;
  function openMine() {
    let box = byId("wa-mine");
    if (!box) {
      box = document.createElement("div");
      box.id = "wa-mine";
      document.body.appendChild(box);
    }
    box.className = "wa-mine";
    box.innerHTML =
      '<div class="wa-mine-box" role="dialog" aria-modal="true" aria-labelledby="wa-mine-title">' +
      '<h3 id="wa-mine-title">My WhatsApp</h3>' +
      '<div id="wa-mine-body"><p class="note">Loading…</p></div>' +
      '<button type="button" class="btn" onclick="OCTA_WA_RECIPIENTS.closeMine()">Close</button>' +
      "</div>";
    box.hidden = false;
    void loadMine();
  }
  function closeMine() {
    const box = byId("wa-mine");
    if (!box) return;
    box.hidden = true;
    box.innerHTML = "";
  }
  async function loadMine() {
    const body = byId("wa-mine-body");
    if (!body) return;
    try {
      mine = await call("/me/consent");
    } catch (e) {
      body.innerHTML =
        '<p class="note" role="alert">' + esc(problem(e)) + "</p>";
      return;
    }
    const state = mine?.consent?.state || "none";
    const needed = mine?.requireOptIn === true;
    body.innerHTML =
      '<p class="note">Command Center can send you WhatsApp updates with totals and rates for your units: never patient details. You can stop at any time here, or by replying STOP on WhatsApp.</p>' +
      "<p>Your number: <b>" +
      esc(mine?.number || "not set") +
      "</b></p>" +
      "<p>Status: <b>" +
      consentText(mine?.consent, needed) +
      "</b></p>" +
      (needed
        ? ""
        : '<p class="note">You do not need to opt in: you get WhatsApp updates unless you stop them.</p>') +
      (state === "opted_in" || (!needed && state === "none")
        ? '<button type="button" class="btn" onclick="OCTA_WA_RECIPIENTS.setMine(\'opted_out\')">Stop WhatsApp messages</button>'
        : mine?.numberValid && mine?.active
          ? '<button type="button" class="btn" onclick="OCTA_WA_RECIPIENTS.setMine(\'opted_in\')">Yes, send me WhatsApp updates</button>'
          : '<p class="note">Ask an admin to add your mobile number to your account first.</p>') +
      ' <span id="wa-mine-msg" class="note" role="alert"></span>';
  }
  async function setMine(state) {
    if (!mine || !["opted_in", "opted_out"].includes(state)) return;
    const msg = byId("wa-mine-msg");
    try {
      await call("/me/consent", {
        method: "PUT",
        body: JSON.stringify({ state, expectedVersion: mine.version || 0 }),
      });
    } catch (e) {
      if (msg) msg.textContent = problem(e);
      return;
    }
    await loadMine();
  }

  window.OCTA_WA_RECIPIENTS = {
    renderRecipients,
    renderLog,
    openConsent,
    closeConsent,
    saveConsent,
    pickTemplate,
    testSend,
    loadLog,
    openMine,
    closeMine,
    setMine,
  };
  window.OCTA_WA?.registerWaTab?.("recipients", renderRecipients);
  window.OCTA_WA?.registerWaTab?.("log", renderLog);
})();
