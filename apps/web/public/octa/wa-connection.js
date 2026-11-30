/*
 * Settings → WhatsApp → Connection (docs/whatsapp/PRD.md W1.1, W1.2, W1.5). Lane wa-connector.
 * Connection settings (no secrets: the access token, app secret and verify token live in SSM and
 * show here only as present or missing), Test connection, and the health panel. The master switch
 * is drawn by wa-admin.js above the tabs. Every value shown goes through OCTA_WA.esc.
 */
(function () {
  "use strict";
  const API = "/api/octa/whatsapp";
  const FIELDS = [
    ["wabaId", "WhatsApp Business account ID", "digits only"],
    ["phoneNumberId", "Phone number ID", "digits only"],
    ["appId", "Meta app ID", "digits only"],
    ["graphVersion", "Graph API version", "for example v21.0"],
  ];
  const SECRETS = [
    ["accessToken", "Access token"],
    ["appSecret", "App secret"],
    ["verifyToken", "Webhook verify token"],
  ];
  const REASONS = {
    not_configured: "Connection settings are not saved yet.",
    token_missing: "No access token in the secure store (SSM).",
    token_rejected:
      "Meta rejected the access token. It may have expired or been revoked.",
    wrong_id: "Meta does not know this phone number ID or account ID.",
    meta_unreachable: "Meta could not be reached. Try again in a few minutes.",
    rate_limited: "Meta is limiting requests. Try again later.",
    meta_rejected: "Meta refused the request.",
    uncertain: "Meta did not give a clear answer. Try again.",
  };
  const STATUS_LABELS = {
    draft: "Draft",
    awaiting_admin: "Awaiting admin",
    rejected_by_admin: "Rejected by admin",
    with_meta: "With Meta",
    approved: "Approved",
    rejected_by_meta: "Rejected by Meta",
    paused: "Paused",
    disabled: "Disabled",
    retired: "Retired",
  };

  let panel = null;
  let conn = null;
  let health = null;
  let loadFailed = false;
  let saveMsg = "";
  let testMsg = "";
  let busy = false;
  /** What the admin typed and has not saved, kept across redraws. */
  let draft = null;

  const esc = (v) => window.OCTA_WA.esc(v);
  const reason = (code) =>
    REASONS[code] || "Something went wrong (" + code + ").";
  const when = (iso) => {
    if (!iso) return "never";
    const d = new Date(iso);
    return isNaN(d.getTime())
      ? "unknown"
      : d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST";
  };
  const known = (v) =>
    v === null || v === undefined ? "Not available" : String(v);

  function settingsForm() {
    const value = draft || (conn && conn.value) || {};
    return (
      '<form class="wa-conn-form" id="wa-conn-form" onsubmit="event.preventDefault(); OCTA_WA_CONNECTION.save()">' +
      FIELDS.map(
        ([key, label, hint]) =>
          '<label class="wa-conn-field"><span>' +
          esc(label) +
          '</span><input type="text" id="wa-conn-' +
          esc(key) +
          '" value="' +
          esc(value[key] || "") +
          '" placeholder="' +
          esc(hint) +
          '" autocomplete="off" spellcheck="false"></label>',
      ).join("") +
      '<div class="wa-conn-actions"><button type="submit" class="btn" id="wa-conn-save"' +
      (busy ? " disabled" : "") +
      ">Save settings</button> " +
      '<span class="note" role="alert" id="wa-conn-save-msg">' +
      esc(saveMsg) +
      "</span></div></form>"
    );
  }

  function secretsBlock() {
    const s = (conn && conn.secrets) || {};
    return (
      '<ul class="wa-conn-secrets">' +
      SECRETS.map(
        ([key, label]) =>
          "<li>" +
          esc(label) +
          ': <strong class="' +
          (s[key] ? "wa-ok" : "wa-bad") +
          '">' +
          (s[key] ? "present" : "missing") +
          "</strong></li>",
      ).join("") +
      '</ul><p class="note">Secrets are never typed here: they are read from the secure store (SSM).</p>'
    );
  }

  function testBlock() {
    return (
      '<div class="wa-conn-actions"><button type="button" class="btn" id="wa-conn-test"' +
      (busy ? " disabled" : "") +
      ' onclick="OCTA_WA_CONNECTION.test()">Test connection</button> ' +
      '<span class="note" role="status" id="wa-conn-test-msg">' +
      esc(testMsg) +
      "</span></div>"
    );
  }

  function healthBlock() {
    if (!health)
      return '<p class="note">Health could not be read. Reload to try again.</p>';
    const phone = health.phone;
    const counts = health.deliveriesToday;
    const templates = health.templatesByStatus;
    const rows = [
      ["Last successful test", when(health.lastTest && health.lastTest.okAt)],
      [
        "Last failed test",
        health.lastTest && health.lastTest.failedAt
          ? when(health.lastTest.failedAt) +
            " · " +
            reason(health.lastTest.reason)
          : "none",
      ],
      ["Display name", phone ? phone.displayName : "Not tested yet"],
      ["Number quality", phone ? phone.quality : "Not tested yet"],
      ["Messaging tier", phone ? phone.messagingLimit : "Not tested yet"],
      ["Last webhook from Meta", when(health.lastWebhookAt)],
    ];
    const countRow = ["sent", "delivered", "read", "failed"]
      .map(
        (k) =>
          '<span class="wa-conn-count"><b>' +
          esc(counts ? counts[k] || 0 : "—") +
          "</b> " +
          esc(k) +
          "</span>",
      )
      .join("");
    const templateRow = templates
      ? Object.keys(templates).length
        ? Object.entries(templates)
            .map(
              ([k, n]) =>
                '<span class="wa-conn-count"><b>' +
                esc(n) +
                "</b> " +
                esc(STATUS_LABELS[k] || k) +
                "</span>",
            )
            .join("")
        : '<span class="note">No templates yet.</span>'
      : '<span class="note">Not available</span>';
    return (
      '<dl class="wa-conn-health">' +
      rows
        .map(
          ([k, v]) => "<dt>" + esc(k) + "</dt><dd>" + esc(known(v)) + "</dd>",
        )
        .join("") +
      "</dl>" +
      '<h4 class="wa-conn-sub">Today (' +
      esc(health.day) +
      ")</h4>" +
      (counts
        ? '<div class="wa-conn-counts">' + countRow + "</div>"
        : '<p class="note">Delivery counts not available.</p>') +
      '<h4 class="wa-conn-sub">Templates by status</h4><div class="wa-conn-counts">' +
      templateRow +
      "</div>"
    );
  }

  function draw() {
    if (!panel) return;
    if (loadFailed) {
      panel.innerHTML =
        '<p class="note">Connection settings could not be loaded. Reload the page.</p>';
      return;
    }
    panel.innerHTML =
      '<div class="wa-conn">' +
      '<section class="wa-conn-card"><h3>Connection settings</h3>' +
      settingsForm() +
      "</section>" +
      '<section class="wa-conn-card"><h3>Secrets</h3>' +
      secretsBlock() +
      testBlock() +
      "</section>" +
      '<section class="wa-conn-card"><h3>Health</h3>' +
      healthBlock() +
      "</section></div>";
  }

  async function load() {
    const req = window.OCTA.request;
    try {
      conn = await req(API + "/connection");
      loadFailed = false;
    } catch {
      conn = null;
      loadFailed = true;
    }
    try {
      health = await req(API + "/health");
    } catch {
      health = null;
    }
    draw();
  }

  function typed() {
    const value = {};
    for (const [key] of FIELDS) {
      const input = document.getElementById("wa-conn-" + key);
      value[key] = String((input && input.value) || "").trim();
    }
    return value;
  }

  async function save() {
    if (!conn || busy) return;
    const value = typed();
    draft = value;
    busy = true;
    saveMsg = "Saving…";
    draw();
    try {
      const r = await window.OCTA.request(API + "/connection", {
        method: "PUT",
        body: JSON.stringify({ value, expectedVersion: conn.version }),
      });
      conn = Object.assign({}, conn, { value: r.value, version: r.version });
      draft = null;
      saveMsg = "Saved.";
    } catch (e) {
      saveMsg =
        e && e.status === 400
          ? "Check the fields: IDs are digits only and the version looks like v21.0."
          : (e && e.message) || "Could not save.";
    }
    busy = false;
    draw();
  }

  async function test() {
    if (busy) return;
    if (conn) draft = typed();
    busy = true;
    testMsg = "Testing…";
    draw();
    try {
      const r = await window.OCTA.request(API + "/connection/test", {
        method: "POST",
        body: "{}",
      });
      testMsg = r.ok
        ? "Connected: " +
          r.health.displayName +
          " · quality " +
          r.health.quality +
          " · " +
          r.health.messagingLimit
        : "Not connected. " + reason(r.reason);
    } catch (e) {
      testMsg = (e && e.message) || "The test could not run.";
    }
    busy = false;
    try {
      health = await window.OCTA.request(API + "/health");
    } catch {
      health = null;
    }
    draw();
  }

  window.OCTA_WA_CONNECTION = { save, test, reload: load };
  if (window.OCTA_WA)
    window.OCTA_WA.registerWaTab("connection", (target) => {
      panel = target;
      panel.innerHTML = '<p class="note">Loading connection…</p>';
      void load();
    });
})();
