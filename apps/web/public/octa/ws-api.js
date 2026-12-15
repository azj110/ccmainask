/* global window, URLSearchParams */
/*
 * Action workspace — the one data module (docs/action-mcp/lanes/am-workspace.md).
 *
 * Every page reads and writes through window.OCTA_WS_API and nothing else. Each method calls the
 * ledger's REST routes (apps/api/src/action/routes.ts, lane am-ledger-tools) through
 * window.OCTA.request: same names, same arguments, same answers as the mock it replaced. Who the
 * viewer is comes from the server's session, never from the page.
 */
(function () {
  "use strict";
  const root = typeof window !== "undefined" ? window : globalThis;

  // ---- contracts.ts mirrors (kept in step by the ws-api unit test) ----------------------------
  const ACTION_STATUSES = [
    "proposed",
    "accepted",
    "in_progress",
    "done_claimed",
    "awaiting_data",
    "landed",
    "slipped",
    "closed",
    "escalated",
    "rejected",
    // --- am-actions-ux ---
    "cancelled",
    "deleted",
    // --- end am-actions-ux ---
  ];
  const ACTION_TRANSITIONS = {
    proposed: ["accepted", "rejected", "cancelled", "deleted"],
    accepted: ["in_progress", "done_claimed", "escalated", "cancelled"],
    in_progress: ["done_claimed", "escalated", "cancelled"],
    done_claimed: [
      "landed",
      "slipped",
      "awaiting_data",
      "closed",
      "in_progress",
      "cancelled",
    ],
    awaiting_data: ["landed", "slipped", "cancelled"],
    landed: ["closed"],
    slipped: ["in_progress", "escalated", "cancelled"],
    escalated: ["in_progress", "closed", "cancelled"],
    closed: [],
    rejected: [],
    cancelled: [],
    deleted: ["proposed"],
  };
  const ACTION_TYPES = [
    "performance",
    "process",
    "lead",
    "clinical",
    "marketing",
    "review",
  ];
  const OPEN = [
    "proposed",
    "accepted",
    "in_progress",
    "done_claimed",
    "awaiting_data",
    "slipped",
    "escalated",
  ];
  /** Reasons offered when rejecting a proposal or a claim; free text is always allowed too. */
  const REJECT_REASONS = [
    ["already_in_hand", "Already in hand under another action"],
    ["data_wrong", "The numbers behind it look wrong"],
    ["not_our_lever", "Not something this unit can change"],
    ["wrong_owner", "Wrong owner"],
    ["not_now", "Right idea, wrong time"],
    ["other", "Other"],
  ];
  const CLAIM_REJECT_REASONS = [
    ["no_evidence", "The evidence does not show it"],
    ["partial", "Only part of it is done"],
    ["other", "Other"],
  ];
  /** Measure catalogue: label, unit and the Command Center page each number links to. */
  const MEASURES = {
    op_to_ip_pct: {
      label: "OP to IP conversion",
      unit: "%",
      view: "conversion",
    },
    advice_capture_pct: {
      label: "Advice capture",
      unit: "%",
      view: "compliance",
    },
    stale_leads: { label: "Leads open 14+ days", unit: "", view: "pipeline" },
    touched_48h_pct: {
      label: "Leads touched within 48 h",
      unit: "%",
      view: "slm",
    },
  };

  // ---- dates (client-side, synchronous: the pages draw with them) -------------------------------
  const IST = 330 * 60 * 1000;
  const dayOf = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
  const today = () => dayOf(Date.now());
  const addDays = (day, n) => {
    const d = new Date(day + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  // ---- transport -------------------------------------------------------------------------------
  const BASE = "/api/octa/ws";
  const request = (path, options) => root.OCTA.request(BASE + path, options);
  const get = (path, query) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {}))
      if (v !== undefined && v !== null && v !== "" && v !== false)
        q.set(k, String(v));
    const s = q.toString();
    return request(path + (s ? "?" + s : ""));
  };
  const post = (path, body) =>
    request(path, { method: "POST", body: JSON.stringify(body || {}) });
  const id = (v) => encodeURIComponent(String(v));

  root.OCTA_WS_API = {
    /** Kept for callers of the mock: the viewer is the signed-in person, so there is nothing to set. */
    configure: () => undefined,
    me: () => get("/me"),
    myDay: () => get("/my-day"),
    listActions: (filter = {}) => get("/actions", filter),
    getAction: (actionId) => get("/actions/" + id(actionId)),
    units: () => get("/units"),
    targets: () => get("/targets"),
    people: (unitKey) => get("/people", { unit: unitKey }),
    baselineFor: (measure, unitKey, targetKey) =>
      get("/baseline", { measure, unit: unitKey, target: targetKey }),
    transition: (actionId, op, body = {}) =>
      post("/actions/" + id(actionId) + "/transition", { ...body, op }),
    comment: (actionId, text, mentions = []) =>
      post("/actions/" + id(actionId) + "/comments", { text, mentions }),
    previewRaise: (draft) => post("/preview/raise", draft),
    previewEdit: (actionId, changes) =>
      post("/preview/edit/" + id(actionId), changes),
    confirm: (req) => post("/confirm", req),
    settings: (unitKey = null) => get("/settings", { unit: unitKey }),
    simulate: (key, unitKey, value) =>
      post("/settings/simulate", { key, unitKey, value }),
    previewSetting: (key, unitKey, value, startsOn, note) =>
      post("/preview/setting", { key, unitKey, value, startsOn, note }),
    rollback: (key, unitKey, toVersion) =>
      post("/settings/rollback", { key, unitKey, toVersion }),
    reviewPack: () => get("/review-pack"),
    preferences: () => get("/preferences"),
    savedViews: () => get("/views"),
    saveView: (name, filter) => post("/views", { name, filter }),
    deleteView: (viewId) =>
      request("/views/" + id(viewId), { method: "DELETE" }),
    changes: (since = 0) => get("/changes", { since }),
    // --- am-actions-ux --- previews for cancel/delete/restore (warnings first), own channel, evidence files
    previewTransition: (actionId, op, body = {}) =>
      post("/preview/transition/" + id(actionId), { ...body, op }),
    savePreferences: (channel, expectedVersion) =>
      post("/preferences", { channel, expectedVersion }),
    /** data: the file's bytes as base64; answers { ok, attachmentKey } or a refusal. */
    uploadFile: (actionId, contentType, data) =>
      post("/actions/" + id(actionId) + "/files", { contentType, data }),
    /** The download address of a stored file (attachmentKey actions/<actionId>/<fileId>). */
    fileUrl: (attachmentKey) => {
      const [, actionId, fileId] = String(attachmentKey).split("/");
      return (
        (root.OCTA?.apiBase ?? "/uat") +
        BASE +
        "/actions/" +
        id(actionId) +
        "/files/" +
        id(fileId)
      );
    },
    // --- end am-actions-ux ---
    // --- am-journey-ui --- the journey engine's routes (action/journeys/engine/routes.ts); writes preview
    // here and are confirmed through confirm() with the preview's token, like every other write.
    journeys: (unitKey) => get("/journeys", { unit: unitKey }),
    journey: (journeyId) => get("/journeys/" + id(journeyId)),
    journeyResults: (journeyId) =>
      get("/journeys/" + id(journeyId) + "/results"),
    conversation: (ref) => get("/journeys/conversation/" + id(ref)),
    draftJourney: (spec) => post("/journeys", { spec }),
    validateJourney: (journeyId) =>
      post("/journeys/" + id(journeyId) + "/validate"),
    /** op: test | approve | launch | pause | resume | edit | stop; opts: { spec?, consent? }. */
    previewJourney: (journeyId, op, opts = {}) =>
      post("/journeys/" + id(journeyId) + "/preview", {
        op,
        ...(opts.spec ? { spec: opts.spec } : {}),
        ...(opts.consent !== undefined ? { consent: !!opts.consent } : {}),
      }),
    /** The engine's journey settings as they stand (group level): key -> value, best practice when unset. */
    journeySettings: async () => {
      const s = await get("/settings");
      const out = {};
      for (const it of s.items || [])
        if (String(it.definition?.key).startsWith("journeys."))
          out[it.definition.key] =
            it.current?.value ?? it.definition.bestPractice;
      return out;
    },
    // --- end am-journey-ui ---
    // --- am-admin-gaps --- the Changes page (CRM requests, tickets, retry, transfers), the Rules page (CARE's
    // rules and the built-in detection rules) and Run detection now. Writes preview here; confirm() makes them.
    crmChanges: (filter = {}) => get("/crm/list", filter),
    crmChange: (changeId) => get("/crm/change/" + id(changeId)),
    previewCrmRetry: (changeId) =>
      post("/crm/change/" + id(changeId) + "/retry"),
    crmTransfers: (unitKey) => get("/crm/transfers", { unit: unitKey }),
    crmTransfer: (runId) => get("/crm/transfer/" + id(runId)),
    resumeTransfer: (runId) => post("/crm/transfer/" + id(runId) + "/resume"),
    previewTransferCancel: (runId) =>
      post("/crm/transfer/" + id(runId) + "/cancel"),
    careRules: () => get("/rules"),
    careRule: (ruleId) => get("/rules/" + id(ruleId)),
    simulateCareRule: (rule) => post("/rules/simulate", { rule }),
    /** op: define (ruleId?, definition) | apply (ruleId, version?) | retire (ruleId); note optional. */
    previewCareRule: (body) => post("/rules/preview", body),
    detectionRules: () => get("/detection/rules"),
    detectionRuns: (unitKey) => get("/detection/runs", { unit: unitKey }),
    previewDetectionRun: (unitKey, day) =>
      post("/detection/run", day ? { unitKey, day } : { unitKey }),
    previewRollback: (key, unitKey, note) =>
      post("/preview/rollback", { key, unitKey, ...(note ? { note } : {}) }),
    // --- end am-admin-gaps ---
    // --- am-journey-gaps --- monitoring reads, templates and the library, opt-outs (counts or one ref's yes/no)
    journeyNonResponders: (journeyId) =>
      get("/journeys/" + id(journeyId) + "/non-responders"),
    journeyChoices: (journeyId) =>
      get("/journeys/" + id(journeyId) + "/choices"),
    journeyWeekly: (unitKey) => get("/journeys/weekly", { unit: unitKey }),
    journeyTemplates: (unitKey) =>
      get("/journeys/templates", { unit: unitKey }),
    optOuts: (ref) => get("/journeys/opt-outs", { ref }),
    previewCallOptOut: (ref) => post("/journeys/opt-outs/preview", { ref }),
    /** A ready-made journey drafted for one unit: { id, unit, unitLabel, date?, specialties? }. */
    draftFromLibrary: (b) => post("/journeys/library", b),
    // --- end am-journey-gaps ---
    // --- am-worklist-ui --- the worklist routes (action/routes.ts, am-worklist and am-worklist-ui blocks). A
    // reply is one step (the page's undo is its confirm); a send previews and is confirmed through confirm().
    worklist: (day) => get("/worklist", { day }),
    worklistHistory: (days) => get("/worklist/history", { days }),
    worklistUnit: (unitKey, day) =>
      get("/worklist/unit", { unit: unitKey, day }),
    worklistReply: (body) => post("/worklist/reply", body),
    previewWorklistSend: (slm, unitKey) =>
      post("/worklist/send/preview", {
        slm,
        ...(unitKey ? { unit: unitKey } : {}),
      }),
    /** A CRM change on one lead (am-crm-adapter's POST /crm/preview), confirmed through confirm(). */
    previewCrm: (change) => post("/crm/preview", change),
    // --- end am-worklist-ui ---
    constants: {
      ACTION_STATUSES,
      ACTION_TRANSITIONS,
      ACTION_TYPES,
      OPEN,
      REJECT_REASONS,
      CLAIM_REJECT_REASONS,
      MEASURES,
    },
    today: () => today(),
    addDays,
  };
})();
