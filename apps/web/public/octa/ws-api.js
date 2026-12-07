/* global window, localStorage, setTimeout */
/*
 * Action workspace — the one data module (docs/action-mcp/lanes/am-workspace.md).
 *
 * Every page reads and writes through window.OCTA_WS_API and nothing else. Today it is a mock
 * backed by synthetic fixtures shaped like apps/api/src/action/contracts.ts (Action, ActionEvent,
 * Preview, WriteResult, SettingDefinition, SettingVersion, SimulationReport, UnitDayStatus).
 * When am-ledger-tools ships the real routes, only this file changes: each method keeps its name,
 * arguments and answer shape, and calls window.OCTA.request instead of the store below.
 *
 * Fixture rules: invented people and doctors, aggregates only, never a patient identifier.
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
  ];
  const ACTION_TRANSITIONS = {
    proposed: ["accepted", "rejected"],
    accepted: ["in_progress", "done_claimed", "escalated"],
    in_progress: ["done_claimed", "escalated"],
    done_claimed: [
      "landed",
      "slipped",
      "awaiting_data",
      "closed",
      "in_progress",
    ],
    awaiting_data: ["landed", "slipped"],
    landed: ["closed"],
    slipped: ["in_progress", "escalated"],
    escalated: ["in_progress", "closed"],
    closed: [],
    rejected: [],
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
  const LEADER_ROLES = [
    "group-ceo",
    "cluster-head",
    "review-owner",
    "unit-head",
    "prodigy-admin",
  ];
  const PROCESS_ADMIN_ROLES = ["review-owner", "prodigy-admin"];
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

  const UNITS = [
    { key: "banjara", label: "Banjara Hills" },
    { key: "hitech", label: "Hitech City" },
    { key: "malakpet", label: "Malakpet" },
    { key: "nampally", label: "Nampally" },
  ];
  const ALL = UNITS.map((u) => u.key);
  // Invented people. Names are made up for the mock and match no CARE staff list.
  const PEOPLE = [
    p("u-ceo", "Arvind Mehra", "group-ceo", ALL, null, "email"),
    p("u-ch", "Sunita Varma", "cluster-head", ALL, "u-ceo", "both"),
    p("u-ro", "Neha Kulkarni", "review-owner", ALL, "u-ceo", "email"),
    p("u-admin", "Prodigy support", "prodigy-admin", ALL, null, "email"),
    p("u-uh-ban", "Rahul Desai", "unit-head", ["banjara"], "u-ch", "both"),
    p("u-uh-hit", "Kiran Reddy", "unit-head", ["hitech"], "u-ch", "both"),
    p("u-uh-mal", "Farah Siddiqui", "unit-head", ["malakpet"], "u-ch", "both"),
    p("u-uh-nam", "Vikram Joshi", "unit-head", ["nampally"], "u-ch", "email"),
    p(
      "u-mkt",
      "Priya Nair",
      "marketing",
      ["banjara", "hitech"],
      "u-ch",
      "whatsapp",
    ),
    p(
      "u-md-ban",
      "Dr. Meera Iyer",
      "medical-director",
      ["banjara"],
      "u-uh-ban",
      "whatsapp",
    ),
    p("u-slm-dr", "Deepa Raman", "slm", ["banjara"], "u-uh-ban", "whatsapp"),
    p("u-slm-ap", "Arjun Pillai", "slm", ["banjara"], "u-uh-ban", "whatsapp"),
    p("u-slm-lr", "Lakshmi Rao", "slm", ["malakpet"], "u-uh-mal", "whatsapp"),
    p("u-slm-is", "Imran Shaikh", "slm", ["hitech"], "u-uh-hit", "whatsapp"),
    p("u-an", "Tanvi Shah", "analyst", ALL, "u-ro", "email"),
  ];
  function p(userId, name, role, unitKeys, reportsTo, channel) {
    return { userId, name, role, unitKeys, reportsTo, channel };
  }
  /** Invented doctors and specialties used as action targets (never patients). */
  const TARGETS = [
    { kind: "unit", key: "banjara", label: "Banjara Hills" },
    { kind: "unit", key: "malakpet", label: "Malakpet" },
    { kind: "unit", key: "hitech", label: "Hitech City" },
    { kind: "unit", key: "nampally", label: "Nampally" },
    { kind: "specialty", key: "CARDIO", label: "Cardiology" },
    { kind: "specialty", key: "ORTHO", label: "Orthopaedics" },
    { kind: "specialty", key: "ONCO", label: "Medical oncology" },
    { kind: "specialty", key: "GASTRO", label: "Gastroenterology" },
    { kind: "doctor", key: "D-SN", label: "Dr. S. Narayan (Cardiology)" },
    { kind: "doctor", key: "D-PB", label: "Dr. P. Bose (Orthopaedics)" },
    { kind: "doctor", key: "D-KM", label: "Dr. K. Menon (Oncology)" },
    { kind: "slm", key: "u-slm-ap", label: "Arjun Pillai (SLM)" },
    { kind: "slm", key: "u-slm-dr", label: "Deepa Raman (SLM)" },
    { kind: "lead_list", key: "stale-14d", label: "Leads open 14+ days" },
    { kind: "department", key: "OPD-FRONT", label: "OPD front desk" },
  ];

  // ---- clock -----------------------------------------------------------------------------------
  let clock = () => Date.now();
  let latency = 120;
  const IST = 330 * 60 * 1000;
  const dayOf = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
  const today = () => dayOf(clock());
  const addDays = (day, n) => {
    const d = new Date(day + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  /** ISO time n days from today at hh:mm IST. */
  const at = (n, hhmm = "10:00") =>
    new Date(
      Date.parse(addDays(today(), n) + "T" + hhmm + ":00Z") - IST,
    ).toISOString();
  const nowIso = () => new Date(clock()).toISOString();
  const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const wait = (value) =>
    new Promise((resolve) =>
      latency > 0
        ? setTimeout(() => resolve(clone(value)), latency)
        : resolve(clone(value)),
    );

  // ---- store -----------------------------------------------------------------------------------
  let actions = new Map();
  let events = new Map();
  let settingsVersions = [];
  let previews = new Map();
  let idempotent = new Map();
  let changeLog = [];
  let cursor = 0;
  let viewer = null;
  let scripted = [];
  let seq = 2000;
  let tokenSeq = 0;
  let lastDetection = null;

  function seed() {
    actions = new Map();
    events = new Map();
    previews = new Map();
    idempotent = new Map();
    changeLog = [];
    cursor = 0;
    seq = 2000;
    const t = today();
    const base = (over) => ({
      parentId: null,
      metric: null,
      checkDate: null,
      slips: 0,
      evidence: [],
      source: null,
      createdAt: at(-12),
      updatedAt: at(-1),
      version: 1,
      ...over,
    });
    const list = [
      base({
        actionId: "A-1001",
        type: "performance",
        title: "Lift CONGO OP to IP conversion at Banjara Hills to 19%",
        expectedResult:
          "Advised-base OP to IP for cardiac, oncology, neuro, gastro and ortho reaches 19% on the 90-day window.",
        raisedBy: "u-ceo",
        ownerId: "u-ch",
        unitKey: "banjara",
        target: { kind: "unit", key: "banjara", label: "Banjara Hills" },
        metric: {
          measure: "op_to_ip_pct",
          baseline: 15.1,
          target: 19,
          measured: null,
        },
        verification: "data",
        dueDate: addDays(t, 24),
        checkDate: addDays(t, 54),
        status: "in_progress",
        createdAt: at(-20),
        version: 4,
      }),
      base({
        actionId: "A-1002",
        parentId: "A-1001",
        type: "performance",
        title: "Lift cardiology OP to IP at Banjara Hills from 14.2% to 20%",
        expectedResult:
          "Cardiology advised-to-admit reaches 20% with every advised lead called within 48 hours.",
        raisedBy: "u-ch",
        ownerId: "u-uh-ban",
        unitKey: "banjara",
        target: { kind: "specialty", key: "CARDIO", label: "Cardiology" },
        metric: {
          measure: "op_to_ip_pct",
          baseline: 14.2,
          target: 20,
          measured: null,
        },
        verification: "data",
        dueDate: addDays(t, 2),
        checkDate: addDays(t, 10),
        status: "in_progress",
        evidence: [
          { label: "Advised, last 90 days", value: "246" },
          { label: "Admitted within 45 days", value: "35" },
          { label: "Group CONGO average", value: "18.4%" },
        ],
        createdAt: at(-18),
        version: 3,
      }),
      base({
        actionId: "A-1003",
        parentId: "A-1002",
        type: "lead",
        title: "Call every advised cardiology lead within 48 hours",
        expectedResult:
          "No advised cardiology lead older than 48 hours without a first call; checked from the SLM call log.",
        raisedBy: "u-uh-ban",
        ownerId: "u-slm-dr",
        unitKey: "banjara",
        target: { kind: "slm", key: "u-slm-dr", label: "Deepa Raman (SLM)" },
        verification: "raiser",
        dueDate: addDays(t, -1),
        status: "done_claimed",
        createdAt: at(-14),
        updatedAt: at(0, "08:40"),
        version: 5,
      }),
      base({
        actionId: "A-1004",
        parentId: "A-1002",
        type: "clinical",
        title:
          "Review advised-not-admitted cardiology cases with Dr. S. Narayan",
        expectedResult:
          "Agreed list of reasons and a next step per reason, shared with the Unit Head.",
        raisedBy: "u-uh-ban",
        ownerId: "u-md-ban",
        unitKey: "banjara",
        target: {
          kind: "doctor",
          key: "D-SN",
          label: "Dr. S. Narayan (Cardiology)",
        },
        verification: "raiser",
        dueDate: addDays(t, 2),
        status: "accepted",
        createdAt: at(-14),
        version: 2,
      }),
      base({
        actionId: "A-1005",
        parentId: "A-1002",
        type: "process",
        title: "Clear cardiology leads open 14 days or more",
        expectedResult:
          "Every cardiology lead open 14+ days has an outcome or a dated follow-up.",
        raisedBy: "u-uh-ban",
        ownerId: "u-slm-ap",
        unitKey: "banjara",
        target: {
          kind: "lead_list",
          key: "stale-14d",
          label: "Leads open 14+ days",
        },
        metric: {
          measure: "stale_leads",
          baseline: 41,
          target: 0,
          measured: null,
        },
        verification: "data",
        dueDate: addDays(t, -2),
        checkDate: addDays(t, 5),
        status: "in_progress",
        createdAt: at(-14),
        version: 3,
      }),
      base({
        actionId: "A-1006",
        parentId: "A-1001",
        type: "performance",
        title: "Bring Malakpet orthopaedics conversion back to 12%",
        expectedResult:
          "Orthopaedics OP to IP (advised base) at 12% or better on the 90-day window.",
        raisedBy: "u-ch",
        ownerId: "u-uh-mal",
        unitKey: "malakpet",
        target: { kind: "specialty", key: "ORTHO", label: "Orthopaedics" },
        metric: {
          measure: "op_to_ip_pct",
          baseline: 8.1,
          target: 12,
          measured: 9.4,
        },
        verification: "data",
        dueDate: addDays(t, -3),
        checkDate: addDays(t, -1),
        status: "slipped",
        slips: 1,
        createdAt: at(-40),
        version: 6,
      }),
      base({
        actionId: "A-1007",
        parentId: "A-1001",
        type: "marketing",
        title: "Follow-up plan for the November cardiac screening camp",
        expectedResult:
          "Every camp attendee advised a consult is offered a slot within 7 days.",
        raisedBy: "u-ch",
        ownerId: "u-mkt",
        unitKey: "banjara",
        target: { kind: "unit", key: "banjara", label: "Banjara Hills" },
        verification: "raiser",
        dueDate: addDays(t, -6),
        status: "closed",
        createdAt: at(-30),
        updatedAt: at(-5),
        version: 5,
      }),
      base({
        actionId: "A-1008",
        type: "review",
        title: "Hitech oncology pipeline review with the SLM team",
        expectedResult:
          "Each open oncology lead has an owner and a dated next step.",
        raisedBy: "u-ch",
        ownerId: "u-uh-hit",
        unitKey: "hitech",
        target: { kind: "specialty", key: "ONCO", label: "Medical oncology" },
        metric: {
          measure: "op_to_ip_pct",
          baseline: 11.3,
          target: 14,
          measured: null,
        },
        verification: "data",
        dueDate: addDays(t, -8),
        checkDate: addDays(t, -1),
        status: "awaiting_data",
        createdAt: at(-35),
        version: 4,
      }),
      base({
        actionId: "A-1009",
        type: "process",
        title: "Advice capture at Nampally OPD back above 85%",
        expectedResult:
          "Advice captured for 85% or more of billed OPD visits for two weeks running.",
        raisedBy: "u-ch",
        ownerId: "u-uh-nam",
        unitKey: "nampally",
        target: {
          kind: "department",
          key: "OPD-FRONT",
          label: "OPD front desk",
        },
        metric: {
          measure: "advice_capture_pct",
          baseline: 72.4,
          target: 85,
          measured: 88.1,
        },
        verification: "data",
        dueDate: addDays(t, -9),
        checkDate: addDays(t, -2),
        status: "landed",
        createdAt: at(-30),
        updatedAt: at(-2),
        version: 5,
      }),
      base({
        actionId: "A-1010",
        type: "performance",
        title: "Cardiology advised-to-admit fell 6 points in two weeks",
        expectedResult:
          "Find the cause by doctor and lift cardiology back to 18% within 30 days.",
        raisedBy: "system:detection",
        ownerId: "u-uh-ban",
        unitKey: "banjara",
        target: { kind: "specialty", key: "CARDIO", label: "Cardiology" },
        metric: {
          measure: "op_to_ip_pct",
          baseline: 12.1,
          target: 18,
          measured: null,
        },
        verification: "data",
        dueDate: addDays(t, 14),
        checkDate: addDays(t, 30),
        status: "proposed",
        evidence: [
          { label: "Last 14 days", value: "12.1%" },
          { label: "Previous 14 days", value: "18.3%" },
          { label: "Advised in window", value: "58" },
          { label: "Doctors below 10%", value: "2 of 6" },
        ],
        source: { rule: "conversion_drop_14d", settingsVersion: 4 },
        createdAt: at(0, "09:52"),
        updatedAt: at(0, "09:52"),
      }),
      base({
        actionId: "A-1011",
        type: "process",
        title: "17 advised leads untouched for 48 hours (Arjun Pillai)",
        expectedResult:
          "Every lead on the list has a first call logged within 2 working days.",
        raisedBy: "system:detection",
        ownerId: "u-uh-ban",
        unitKey: "banjara",
        target: { kind: "slm", key: "u-slm-ap", label: "Arjun Pillai (SLM)" },
        metric: {
          measure: "touched_48h_pct",
          baseline: 62,
          target: 95,
          measured: null,
        },
        verification: "data",
        dueDate: addDays(t, 2),
        checkDate: addDays(t, 9),
        status: "proposed",
        evidence: [
          { label: "Leads untouched 48 h", value: "17" },
          { label: "SLM worklist size", value: "64" },
          { label: "Unit average untouched", value: "6" },
        ],
        source: { rule: "slm_untouched_48h", settingsVersion: 4 },
        createdAt: at(0, "09:52"),
        updatedAt: at(0, "09:52"),
      }),
      base({
        actionId: "A-1012",
        type: "process",
        title: "Advice capture 61% at Dr. P. Bose's clinic",
        expectedResult:
          "Advice captured for 85% of billed visits at the clinic for two weeks.",
        raisedBy: "system:detection",
        ownerId: "u-uh-ban",
        unitKey: "banjara",
        target: {
          kind: "doctor",
          key: "D-PB",
          label: "Dr. P. Bose (Orthopaedics)",
        },
        metric: {
          measure: "advice_capture_pct",
          baseline: 61,
          target: 85,
          measured: null,
        },
        verification: "data",
        dueDate: addDays(t, 7),
        checkDate: addDays(t, 21),
        status: "proposed",
        evidence: [
          { label: "Billed visits, 14 days", value: "212" },
          { label: "Advice captured", value: "129" },
          { label: "Unit capture rate", value: "84%" },
        ],
        source: { rule: "compliance_gap_doctor", settingsVersion: 4 },
        createdAt: at(-1, "09:50"),
        updatedAt: at(-1, "09:50"),
      }),
      base({
        actionId: "A-1013",
        type: "performance",
        title: "Malakpet gastro day-care leads not converting",
        expectedResult: "Gastro day-care conversion back to 20% in 30 days.",
        raisedBy: "system:detection",
        ownerId: "u-uh-mal",
        unitKey: "malakpet",
        target: { kind: "specialty", key: "GASTRO", label: "Gastroenterology" },
        metric: {
          measure: "op_to_ip_pct",
          baseline: 13.5,
          target: 20,
          measured: null,
        },
        verification: "data",
        dueDate: addDays(t, 14),
        checkDate: addDays(t, 30),
        status: "proposed",
        evidence: [
          { label: "Last 30 days", value: "13.5%" },
          { label: "Previous 30 days", value: "21.0%" },
        ],
        source: { rule: "conversion_drop_30d", settingsVersion: 4 },
        createdAt: at(-2, "09:51"),
        updatedAt: at(-2, "09:51"),
      }),
      base({
        actionId: "A-1014",
        parentId: "A-1005",
        type: "lead",
        title: "Call-back dates missing on 23 cardiology leads",
        expectedResult: "Every listed lead has a dated call-back in OCTA.",
        raisedBy: "u-uh-ban",
        ownerId: "u-slm-ap",
        unitKey: "banjara",
        target: {
          kind: "lead_list",
          key: "stale-14d",
          label: "Leads open 14+ days",
        },
        verification: "raiser",
        dueDate: addDays(t, -5),
        status: "escalated",
        slips: 2,
        createdAt: at(-21),
        updatedAt: at(-1, "07:00"),
        version: 7,
      }),
      base({
        actionId: "A-1015",
        type: "process",
        title: "Weekly SLM huddle notes shared every Monday",
        expectedResult: "Notes in the unit channel by 11:00 each Monday.",
        raisedBy: "u-ch",
        ownerId: "u-uh-ban",
        unitKey: "banjara",
        target: { kind: "unit", key: "banjara", label: "Banjara Hills" },
        verification: "raiser",
        dueDate: addDays(t, 11),
        status: "accepted",
        createdAt: at(-6),
        version: 2,
      }),
      base({
        actionId: "A-1017",
        type: "review",
        title: "Share the cardiology case-review outcome with the cluster",
        expectedResult:
          "One page with reasons by doctor and the agreed next steps, sent to the Cluster Head.",
        raisedBy: "u-ch",
        ownerId: "u-uh-ban",
        unitKey: "banjara",
        target: { kind: "specialty", key: "CARDIO", label: "Cardiology" },
        verification: "raiser",
        dueDate: addDays(t, -1),
        status: "in_progress",
        createdAt: at(-9),
        version: 2,
      }),
      base({
        actionId: "A-1016",
        type: "process",
        title: "OPD wait time above 40 minutes on Saturdays",
        expectedResult: "Saturday OPD wait under 30 minutes.",
        raisedBy: "system:detection",
        ownerId: "u-uh-ban",
        unitKey: "banjara",
        target: { kind: "unit", key: "banjara", label: "Banjara Hills" },
        verification: "raiser",
        dueDate: addDays(t, 10),
        status: "rejected",
        source: { rule: "opd_wait_weekend", settingsVersion: 3 },
        createdAt: at(-4),
        updatedAt: at(-3),
        version: 2,
      }),
    ];
    for (const a of list) {
      a.updatedAt = a.updatedAt || a.createdAt;
      actions.set(a.actionId, a);
      events.set(a.actionId, []);
      log(a.actionId, {
        kind: "created",
        actor: a.raisedBy,
        channel: a.raisedBy.startsWith("system") ? "system" : "website",
        at: a.createdAt,
        text: a.raisedBy.startsWith("system")
          ? "Proposed from the data after the morning refresh."
          : undefined,
      });
    }
    // A few threads with every channel, so the one-thread view has something to show.
    const ev = (id, e) => log(id, e);
    ev("A-1002", {
      kind: "accepted",
      actor: "u-uh-ban",
      channel: "whatsapp",
      at: at(-17, "10:12"),
    });
    ev("A-1002", {
      kind: "child_added",
      actor: "u-uh-ban",
      channel: "website",
      at: at(-14, "11:05"),
      text: "Added 3 actions for the SLM team and the Medical Director.",
    });
    ev("A-1002", {
      kind: "comment",
      actor: "u-ch",
      channel: "claude",
      at: at(-3, "17:40"),
      text: "@Rahul Desai the Tuesday pack shows two doctors below 10%. Can Dr. Meera Iyer cover both?",
      mentions: ["u-uh-ban", "u-md-ban"],
    });
    ev("A-1002", {
      kind: "comment",
      actor: "u-md-ban",
      channel: "whatsapp",
      at: at(-2, "09:15"),
      text: "Yes, both on Thursday's list.",
    });
    ev("A-1002", {
      kind: "reminder_sent",
      actor: "system:escalation",
      channel: "system",
      at: at(-1, "09:00"),
      text: "Reminder sent by email and WhatsApp: due in 5 days.",
    });
    ev("A-1003", {
      kind: "accepted",
      actor: "u-slm-dr",
      channel: "whatsapp",
      at: at(-13, "09:40"),
    });
    ev("A-1003", {
      kind: "evidence",
      actor: "u-slm-dr",
      channel: "email",
      at: at(-1, "18:20"),
      text: "Call log export for 30 Nov to 6 Dec attached: 52 of 52 advised cardiology leads called within 48 hours.",
      attachmentKey: "evidence/A-1003/call-log-week.pdf",
    });
    ev("A-1003", {
      kind: "done_claimed",
      actor: "u-slm-dr",
      channel: "whatsapp",
      at: at(0, "08:40"),
      text: "Done. Every new lead called the same or next day.",
    });
    ev("A-1005", {
      kind: "status",
      actor: "u-slm-ap",
      channel: "whatsapp",
      at: at(-4, "16:02"),
      text: "Started. 41 on the list, 18 closed so far.",
    });
    ev("A-1005", {
      kind: "reminder_sent",
      actor: "system:escalation",
      channel: "system",
      at: at(-2, "09:00"),
      text: "Due today. Reminder sent to the owner.",
    });
    ev("A-1006", {
      kind: "verified",
      actor: "system:verification",
      channel: "system",
      at: at(-1, "10:30"),
      text: "Slipped: measured 9.4% against a target of 12% (baseline 8.1%).",
    });
    ev("A-1009", {
      kind: "verified",
      actor: "system:verification",
      channel: "system",
      at: at(-2, "10:30"),
      text: "Landed: measured 88.1% against a target of 85% (baseline 72.4%).",
    });
    ev("A-1014", {
      kind: "escalated",
      actor: "system:escalation",
      channel: "system",
      at: at(-1, "07:00"),
      text: "Second slip: escalated to Rahul Desai (owner's manager).",
    });
    ev("A-1016", {
      kind: "rejected",
      actor: "u-uh-ban",
      channel: "website",
      at: at(-3, "11:20"),
      reason: "not_our_lever",
      text: "Saturday OPD staffing is set by the group roster.",
    });
    settingsVersions = seedSettings();
    // A WhatsApp reply that arrives while the page is open (principle 11), on the first poll
    // after it is due. The poll reads it through changes().
    scripted = [
      {
        dueMs: clock() + 25_000,
        apply() {
          log("A-1005", {
            kind: "comment",
            actor: "u-slm-ap",
            channel: "whatsapp",
            at: nowIso(),
            text: "29 of 41 closed now. The rest are call-backs booked for Wednesday.",
          });
          touch("A-1005", "u-slm-ap", 0);
        },
      },
    ];
    lastDetection = at(0, "09:52");
  }

  function log(actionId, e) {
    const list = events.get(actionId) || [];
    const event = { actionId, seq: list.length + 1, ...e };
    for (const k of Object.keys(event))
      if (event[k] === undefined) delete event[k];
    list.push(event);
    events.set(actionId, list);
    changeLog.push({ cursor: ++cursor, actionId });
    return event;
  }
  /** A change by someone else: bumps the version, as the ledger would. */
  function touch(actionId, by, bump = 1) {
    const a = actions.get(actionId);
    if (!a) return;
    a.version += bump;
    a.updatedAt = nowIso();
    a.updatedBy = by;
    changeLog.push({ cursor: ++cursor, actionId });
  }

  // ---- settings ---------------------------------------------------------------------------------
  const SETTINGS = [
    {
      key: "unit.open_performance_cap",
      level: "unit",
      description:
        "Open performance actions a unit holds at once; new proposals wait in a ranked backlog.",
      allowed: { kind: "int", min: 1, max: 10 },
      bestPractice: 3,
    },
    {
      key: "proposal.answer_within_hours",
      level: "group",
      description:
        "Working hours a proposal may wait for an answer before the Unit Head is reminded.",
      allowed: { kind: "hours", min: 4, max: 72 },
      bestPractice: 24,
    },
    {
      key: "verify.leading_indicator_days",
      level: "group",
      description:
        "Days after a claim when leading indicators are checked for a data-linked action.",
      allowed: { kind: "int", min: 3, max: 14 },
      bestPractice: 7,
    },
    {
      key: "escalation.tell_raiser_after_days",
      level: "group",
      description: "Days past due before the raiser is told.",
      allowed: { kind: "int", min: 1, max: 7 },
      bestPractice: 2,
    },
    {
      key: "escalation.tell_manager_after_days",
      level: "group",
      description: "Days past due before the raiser's manager is told.",
      allowed: { kind: "int", min: 2, max: 14 },
      bestPractice: 5,
    },
    {
      key: "detection.conversion_drop_points",
      level: "unit",
      description:
        "Fall in OP to IP points over 14 days that raises a proposal for a specialty.",
      allowed: { kind: "int", min: 2, max: 15 },
      bestPractice: 5,
    },
    {
      key: "digest.send_at",
      level: "group",
      description: "Time the daily digest email goes out (IST).",
      allowed: { kind: "enum", values: ["09:00", "10:00", "11:00"] },
      bestPractice: "10:00",
    },
  ];
  function seedSettings() {
    const v = (key, unitKey, value, version, changedBy, daysAgo, note) => ({
      key,
      unitKey,
      value,
      version,
      changedBy,
      changedAt: at(-daysAgo, "15:00"),
      startsOn: addDays(today(), -daysAgo + 1),
      ...(note ? { note } : {}),
    });
    return [
      v(
        "unit.open_performance_cap",
        null,
        3,
        1,
        "u-admin",
        60,
        "First best-practice set",
      ),
      v(
        "unit.open_performance_cap",
        "banjara",
        3,
        1,
        "u-admin",
        60,
        "First best-practice set",
      ),
      v(
        "unit.open_performance_cap",
        "banjara",
        4,
        2,
        "u-uh-ban",
        12,
        "Cardiology push needs a fourth slot",
      ),
      v(
        "proposal.answer_within_hours",
        null,
        24,
        1,
        "u-admin",
        60,
        "First best-practice set",
      ),
      v(
        "proposal.answer_within_hours",
        null,
        36,
        2,
        "u-ro",
        20,
        "Shadow week: Unit Heads asked for more time",
      ),
      v(
        "verify.leading_indicator_days",
        null,
        7,
        1,
        "u-admin",
        60,
        "First best-practice set",
      ),
      v(
        "escalation.tell_raiser_after_days",
        null,
        2,
        1,
        "u-admin",
        60,
        "First best-practice set",
      ),
      v(
        "escalation.tell_manager_after_days",
        null,
        5,
        1,
        "u-admin",
        60,
        "First best-practice set",
      ),
      v(
        "detection.conversion_drop_points",
        null,
        5,
        1,
        "u-admin",
        60,
        "First best-practice set",
      ),
      v(
        "digest.send_at",
        null,
        "09:00",
        1,
        "u-admin",
        60,
        "First best-practice set",
      ),
      v(
        "digest.send_at",
        null,
        "10:00",
        2,
        "u-ro",
        30,
        "After the 09:45 refresh, so the digest has today's data",
      ),
    ];
  }
  function settingHistory(key, unitKey) {
    return settingsVersions
      .filter((s) => s.key === key && s.unitKey === unitKey)
      .sort((a, b) => b.version - a.version);
  }
  function currentSetting(key, unitKey) {
    const own = settingHistory(key, unitKey)[0];
    if (own) return { ...own, inherited: false };
    const group = settingHistory(key, null)[0];
    return group ? { ...group, inherited: unitKey != null } : null;
  }
  function checkValue(def, value) {
    const a = def.allowed;
    if (a.kind === "enum")
      return a.values.includes(String(value))
        ? null
        : "Choose one of " + a.values.join(", ") + ".";
    const n = Number(value);
    if (!Number.isInteger(n) || n < a.min || n > a.max)
      return (
        "Allowed " +
        a.min +
        " to " +
        a.max +
        (a.kind === "hours" ? " hours." : ".")
      );
    return null;
  }

  // ---- data days (UnitDayStatus) ---------------------------------------------------------------
  function dayStatus(unitKey) {
    const day = addDays(today(), -1);
    const ok = (rows, floor) => ({ rows, floor, ok: rows >= floor });
    if (unitKey === "malakpet")
      return {
        unitKey,
        day,
        complete: false,
        feeds: {
          opd: ok(412, 300),
          admission: { rows: 0, floor: 40, ok: false },
          advice: ok(188, 120),
          crm: ok(96, 60),
        },
        reason: "the admission feed has no rows",
        checkedAt: at(0, "09:46"),
      };
    return {
      unitKey,
      day,
      complete: true,
      feeds: {
        opd: ok(520, 300),
        admission: ok(71, 40),
        advice: ok(240, 120),
        crm: ok(130, 60),
      },
      checkedAt: at(0, "09:46"),
    };
  }

  // ---- viewer and scope ---------------------------------------------------------------------------
  const person = (id) => PEOPLE.find((x) => x.userId === id) || null;
  const displayName = (id) => {
    if (!id) return "Unknown";
    if (id.startsWith("system:"))
      return (
        {
          "system:detection": "Detection job",
          "system:verification": "Verification job",
          "system:escalation": "Escalation job",
          "system:digest": "Daily digest",
        }[id] || "System"
      );
    return person(id)?.name || "Former user";
  };
  /** The mock picks its viewer from the signed-in profile; ?ws-as=<userId> overrides it (mock only). */
  function configure(options = {}) {
    if (typeof options.clock === "function") clock = options.clock;
    if (typeof options.latency === "number") latency = options.latency;
    let id = options.as;
    if (!id) {
      const role = options.profile?.role;
      id =
        {
          admin: "u-admin",
          cxo: "u-ceo",
          "cluster-head": "u-ch",
          slm: "u-slm-ap",
        }[role] || "u-uh-ban";
    }
    viewer = person(id) || person("u-uh-ban");
    seed();
    return me();
  }
  const isLeader = (u = viewer) => LEADER_ROLES.includes(u.role);
  const isProcessAdmin = (u = viewer) => PROCESS_ADMIN_ROLES.includes(u.role);
  const inScope = (a, u = viewer) => u.unitKeys.includes(a.unitKey);
  /** Everyone who reports to u, directly or further down. */
  function reportsOf(u) {
    const out = new Set();
    const walk = (id) => {
      for (const x of PEOPLE)
        if (x.reportsTo === id && !out.has(x.userId)) {
          out.add(x.userId);
          walk(x.userId);
        }
    };
    walk(u.userId);
    return out;
  }
  function me() {
    return clone({
      userId: viewer.userId,
      name: viewer.name,
      role: viewer.role,
      unitKeys: viewer.unitKeys,
      reportsTo: viewer.reportsTo,
      channel: viewer.channel,
      isLeader: isLeader(),
      isProcessAdmin: isProcessAdmin(),
      isAdmin: viewer.role === "prodigy-admin",
      seesRealPatientIds: false,
      mock: true,
    });
  }

  /** What this viewer may do with this action. The server decides; the page only draws these. */
  function allowedFor(a) {
    const u = viewer;
    const ops = [];
    if (!inScope(a, u)) return ops;
    const owner = a.ownerId === u.userId;
    const raiser = a.raisedBy === u.userId;
    const below = reportsOf(u);
    const ownerPerson = person(a.ownerId);
    const managerOfOwner =
      ownerPerson?.reportsTo === u.userId ||
      (!ownerPerson?.reportsTo && u.role === "group-ceo");
    const decider =
      owner ||
      below.has(a.ownerId) ||
      ["group-ceo", "cluster-head"].includes(u.role);
    if (a.status === "proposed" && decider)
      ops.push("accept", "reject", "edit");
    if (owner && a.status === "accepted") ops.push("start");
    if (owner && ["accepted", "in_progress"].includes(a.status)) {
      ops.push("claim_done");
      if (isLeader(u) || below.size) ops.push("add_child");
    }
    if (raiser && a.status === "done_claimed" && a.verification === "raiser")
      ops.push("confirm_done", "reject_done");
    if (owner && a.status === "slipped" && a.slips < 2) ops.push("reopen");
    if (a.status === "escalated" && (managerOfOwner || u.role === "group-ceo"))
      ops.push("extend", "close");
    if (a.status === "landed" && (raiser || owner)) ops.push("close");
    if (!["closed", "rejected"].includes(a.status)) ops.push("comment");
    return ops;
  }
  /** Why claim_done is not available right now, or null (US-1.4). */
  function claimBlock(a) {
    const open = [...actions.values()].filter(
      (c) =>
        c.parentId === a.actionId && !["closed", "rejected"].includes(c.status),
    );
    return open.length
      ? "Close the " +
          open.length +
          " open child action" +
          (open.length > 1 ? "s" : "") +
          " first."
      : null;
  }
  function view(a) {
    const kids = [...actions.values()].filter((c) => c.parentId === a.actionId);
    return {
      ...a,
      allowed: allowedFor(a),
      blocked: a.status !== "proposed" ? { claim_done: claimBlock(a) } : {},
      childCount: kids.length,
    };
  }
  const visible = () => [...actions.values()].filter((a) => inScope(a));

  // ---- reads ----------------------------------------------------------------------------------
  function people(unitKey) {
    // Owners a raiser may pick: people who share a unit with them (US-1.2), optionally one unit.
    return clone(
      PEOPLE.filter(
        (x) =>
          x.unitKeys.some((k) => viewer.unitKeys.includes(k)) &&
          (!unitKey || x.unitKeys.includes(unitKey)),
      ).map((x) => ({
        userId: x.userId,
        name: x.name,
        role: x.role,
        unitKeys: x.unitKeys.filter((k) => viewer.unitKeys.includes(k)),
        reportsTo: x.reportsTo,
      })),
    );
  }
  function nextRefresh() {
    // Detection runs after the 09:45 refresh, Monday to Saturday.
    let d = today();
    const ist = new Date(clock() + IST);
    const past = ist.getUTCHours() * 60 + ist.getUTCMinutes() >= 9 * 60 + 45;
    if (past) d = addDays(d, 1);
    if (new Date(d + "T00:00:00Z").getUTCDay() === 0) d = addDays(d, 1);
    return d + "T09:45";
  }
  function myDay() {
    const u = viewer;
    const t = today();
    const mine = visible();
    const below = reportsOf(u);
    const byDue = (a, b) =>
      a.dueDate.localeCompare(b.dueDate) ||
      a.actionId.localeCompare(b.actionId);
    const proposals = mine
      .filter(
        (a) =>
          a.status === "proposed" &&
          (a.ownerId === u.userId || below.has(a.ownerId)),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const due = mine
      .filter(
        (a) =>
          a.ownerId === u.userId &&
          ["accepted", "in_progress", "slipped"].includes(a.status) &&
          a.dueDate <= addDays(t, 3),
      )
      .sort(byDue);
    const claims = mine
      .filter(
        (a) =>
          a.status === "done_claimed" &&
          a.raisedBy === u.userId &&
          a.verification === "raiser",
      )
      .sort(byDue);
    const escalations = mine
      .filter(
        (a) =>
          a.status === "escalated" &&
          (person(a.ownerId)?.reportsTo === u.userId ||
            (u.role === "group-ceo" && !person(a.ownerId)?.reportsTo)),
      )
      .sort(byDue);
    const taken = new Set(
      [...proposals, ...due, ...claims, ...escalations].map((a) => a.actionId),
    );
    const other = mine
      .filter(
        (a) =>
          !taken.has(a.actionId) &&
          OPEN.includes(a.status) &&
          (a.ownerId === u.userId || a.raisedBy === u.userId),
      )
      .sort(byDue);
    return wait({
      today: t,
      me: me(),
      dataDays: u.unitKeys.map(dayStatus),
      lastDetection,
      nextRefresh: nextRefresh(),
      sections: {
        proposals: proposals.map(view),
        due: due.map(view),
        claims: claims.map(view),
        escalations: escalations.map(view),
        other: other.map(view),
      },
      names: names(),
    });
  }
  function names() {
    const out = {};
    for (const x of PEOPLE) out[x.userId] = x.name;
    for (const id of [
      "system:detection",
      "system:verification",
      "system:escalation",
    ])
      out[id] = displayName(id);
    return out;
  }
  function listActions(filter = {}) {
    let list = visible();
    if (filter.unit) list = list.filter((a) => a.unitKey === filter.unit);
    if (filter.owner) list = list.filter((a) => a.ownerId === filter.owner);
    if (filter.type) list = list.filter((a) => a.type === filter.type);
    if (filter.status) list = list.filter((a) => a.status === filter.status);
    if (filter.mine)
      list = list.filter(
        (a) => a.ownerId === viewer.userId || a.raisedBy === viewer.userId,
      );
    if (filter.due) {
      const t = today();
      list = list.filter((a) =>
        filter.due === "overdue"
          ? OPEN.includes(a.status) && a.dueDate < t
          : filter.due === "week"
            ? a.dueDate >= t && a.dueDate <= addDays(t, 7)
            : filter.due === "month"
              ? a.dueDate >= t && a.dueDate <= addDays(t, 30)
              : true,
      );
    }
    if (filter.q) {
      const q = String(filter.q).toLowerCase();
      list = list.filter(
        (a) =>
          a.title.toLowerCase().includes(q) ||
          a.actionId.toLowerCase().includes(q) ||
          a.target.label.toLowerCase().includes(q),
      );
    }
    return wait({
      today: today(),
      actions: list.map(view),
      all: visible().map((a) => ({
        actionId: a.actionId,
        parentId: a.parentId,
      })),
      units: UNITS.filter((u) => viewer.unitKeys.includes(u.key)),
      dataDays: viewer.unitKeys.map(dayStatus),
      names: names(),
      cursor,
    });
  }
  function getAction(id) {
    const a = actions.get(id);
    // Not found and out of scope answer the same, so the page never confirms an id exists.
    if (!a || !inScope(a))
      return wait({ ok: false, reason: "not_found_or_out_of_scope" });
    const chain = [];
    let parent = a.parentId ? actions.get(a.parentId) : null;
    while (parent) {
      chain.unshift(
        inScope(parent)
          ? { actionId: parent.actionId, title: parent.title, visible: true }
          : {
              actionId: null,
              title: "An action outside your units",
              visible: false,
            },
      );
      parent = parent.parentId ? actions.get(parent.parentId) : null;
    }
    const kids = [...actions.values()]
      .filter((c) => c.parentId === id && inScope(c))
      .map(view);
    return wait({
      ok: true,
      today: today(),
      action: view(a),
      parents: chain,
      children: kids,
      thread: events.get(id) || [],
      dataDay: dayStatus(a.unitKey),
      names: names(),
      mentionable: people(a.unitKey).map((x) => ({
        userId: x.userId,
        name: x.name,
      })),
      cursor,
    });
  }
  function units() {
    return wait(UNITS.filter((u) => viewer.unitKeys.includes(u.key)));
  }
  function targets() {
    return wait(
      TARGETS.filter(
        (t) => t.kind !== "unit" || viewer.unitKeys.includes(t.key),
      ),
    );
  }
  /** Baseline for a measure on a target, from Command Center (mock numbers). */
  function baselineFor(measure, unitKey, targetKey) {
    if (!MEASURES[measure])
      return wait({ value: null, reason: "Unknown measure" });
    if (dayStatus(unitKey).complete === false)
      return wait({
        value: null,
        reason:
          "Not available: " +
          labelOfUnit(unitKey) +
          "'s data for yesterday is incomplete (" +
          dayStatus(unitKey).reason +
          ").",
      });
    const seedN =
      [...(unitKey + targetKey + measure)].reduce(
        (n, c) => n + c.charCodeAt(0),
        0,
      ) % 100;
    const value =
      MEASURES[measure].unit === "%"
        ? Math.round((8 + (seedN % 60) / 4) * 10) / 10
        : 10 + (seedN % 40);
    return wait({ value, reason: null });
  }
  const labelOfUnit = (k) => UNITS.find((u) => u.key === k)?.label || k;

  // ---- writes -----------------------------------------------------------------------------------
  const fail = (reason, message) => ({ ok: false, reason, message });
  const ok = (result) => ({
    ok: true,
    result,
    auditId: "aud-" + (++seq).toString(36),
  });
  const OPS = {
    accept: "accepted",
    reject: "rejected",
    start: "in_progress",
    claim_done: "done_claimed",
    confirm_done: "closed",
    reject_done: "in_progress",
    reopen: "in_progress",
    extend: "in_progress",
    close: "closed",
  };
  const EVENT_OF = {
    accept: "accepted",
    reject: "rejected",
    start: "status",
    claim_done: "done_claimed",
    confirm_done: "confirmed_by_raiser",
    reject_done: "rejected_by_raiser",
    reopen: "status",
    extend: "status",
    close: "closed",
  };
  /**
   * One status change. `expectedVersion` is the version the page drew; a different one answers
   * conflict with who changed it, and the page offers a reload (principle 11).
   */
  function transition(actionId, op, body = {}) {
    const a = actions.get(actionId);
    if (!a || !inScope(a))
      return wait(fail("out_of_scope", "This action is not in your units."));
    if (body.expectedVersion != null && body.expectedVersion !== a.version)
      return wait({
        ...fail(
          "conflict",
          "Changed by " +
            displayName(a.updatedBy || a.ownerId) +
            " since you opened it.",
        ),
        current: view(a),
      });
    const allowed = allowedFor(a);
    if (!allowed.includes(op))
      return wait(fail("refused", "You can't do that on this action now."));
    const next = OPS[op];
    if (!next || !ACTION_TRANSITIONS[a.status].includes(next))
      return wait(
        fail(
          "invalid_transition",
          "Can't move from " + a.status + " to " + next + ".",
        ),
      );
    if (op === "claim_done") {
      const block = claimBlock(a);
      if (block) return wait(fail("refused", block));
      if (a.verification === "raiser" && !String(body.text || "").trim())
        return wait(
          fail(
            "refused",
            "Add the evidence: the data can't show this one, so the raiser confirms from what you send.",
          ),
        );
    }
    if (["reject", "reject_done", "close"].includes(op) && !body.reason)
      return wait(fail("refused", "A reason is required."));
    if (["reopen", "extend"].includes(op)) {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate || "") ||
        body.dueDate < today()
      )
        return wait(fail("refused", "Pick a new due date from today on."));
    }
    const before = { status: a.status, dueDate: a.dueDate };
    a.status = next;
    if (body.dueDate && ["reopen", "extend"].includes(op))
      a.dueDate = body.dueDate;
    a.version += 1;
    a.updatedAt = nowIso();
    a.updatedBy = viewer.userId;
    log(actionId, {
      kind: EVENT_OF[op],
      actor: viewer.userId,
      channel: "website",
      at: a.updatedAt,
      text: body.text || undefined,
      reason: body.reason || undefined,
      before,
      after: { status: a.status, dueDate: a.dueDate },
    });
    return wait(ok(view(a)));
  }
  function comment(actionId, text, mentions = []) {
    const a = actions.get(actionId);
    if (!a || !inScope(a))
      return wait(fail("out_of_scope", "This action is not in your units."));
    const body = String(text || "").trim();
    if (!body) return wait(fail("refused", "Write something first."));
    if (body.length > 2000)
      return wait(fail("refused", "Keep it under 2000 characters."));
    const allowed = new Set(people(a.unitKey).map((x) => x.userId));
    const event = log(actionId, {
      kind: "comment",
      actor: viewer.userId,
      channel: "website",
      at: nowIso(),
      text: body,
      mentions: mentions.filter((m) => allowed.has(m)),
    });
    a.updatedBy = viewer.userId;
    return wait(ok(event));
  }

  const tokenize = (s) =>
    new Set(
      String(s)
        .toLowerCase()
        .replace(/[^a-z0-9%. ]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 2),
    );
  function similar(a, b) {
    const x = tokenize(a);
    const y = tokenize(b);
    if (!x.size || !y.size) return 0;
    let common = 0;
    for (const w of x) if (y.has(w)) common++;
    return common / Math.min(x.size, y.size);
  }
  function validateDraft(d) {
    const errors = {};
    const title = String(d.title || "").trim();
    if (title.length < 3)
      errors.title = "Give it a title of 3 characters or more.";
    if (title.length > 200)
      errors.title = "Keep the title under 200 characters.";
    if (String(d.expectedResult || "").trim().length < 3)
      errors.expectedResult = "Say what done looks like.";
    if (!ACTION_TYPES.includes(d.type)) errors.type = "Pick a type.";
    if (!viewer.unitKeys.includes(d.unitKey))
      errors.unitKey = "Pick one of your units.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.dueDate || ""))
      errors.dueDate = "Pick a due date.";
    else if (d.dueDate < today())
      errors.dueDate = "The due date is in the past.";
    if (d.checkDate && d.dueDate && d.checkDate < d.dueDate)
      errors.checkDate = "The check date can't be before the due date.";
    if (!["data", "raiser"].includes(d.verification))
      errors.verification = "Pick how done is proven.";
    if (d.verification === "data") {
      if (!d.metric?.measure || !MEASURES[d.metric.measure])
        errors.metric = "Pick the measure the data checks.";
      else if (
        d.metric.target == null ||
        !Number.isFinite(Number(d.metric.target))
      )
        errors.metric = "Set the target value.";
      if (!d.checkDate)
        errors.checkDate = "Data-checked actions need a check date.";
    }
    if (!d.target?.key) errors.target = "Pick what the action is about.";
    return errors;
  }
  function previewRaise(draft) {
    const d = clone(draft || {});
    const errors = validateDraft(d);
    const owner = person(d.ownerId);
    if (!owner) errors.ownerId = "Pick an owner.";
    else if (!owner.unitKeys.includes(d.unitKey))
      return wait({
        ...fail(
          "out_of_scope",
          owner.name +
            " is not in " +
            labelOfUnit(d.unitKey) +
            ". Pick someone inside your units.",
        ),
        errors: { ownerId: "Outside your scope." },
      });
    if (d.parentId) {
      const parent = actions.get(d.parentId);
      if (!parent || !inScope(parent)) errors.parentId = "Parent not found.";
      else if (!allowedFor(parent).includes("add_child"))
        errors.parentId =
          "You can add child actions only to your own open actions.";
    }
    if (Object.keys(errors).length)
      return wait({ ...fail("refused", "Fix the marked fields."), errors });
    const proposed = {
      actionId: "(new)",
      type: d.type,
      title: d.title.trim(),
      expectedResult: d.expectedResult.trim(),
      parentId: d.parentId || null,
      raisedBy: viewer.userId,
      ownerId: d.ownerId,
      unitKey: d.unitKey,
      target: d.target,
      metric:
        d.verification === "data"
          ? {
              measure: d.metric.measure,
              baseline: d.metric.baseline ?? null,
              target: Number(d.metric.target),
              measured: null,
            }
          : null,
      verification: d.verification,
      dueDate: d.dueDate,
      checkDate: d.checkDate || null,
      status: "proposed",
      slips: 0,
      evidence: [],
      source: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      version: 1,
    };
    const warnings = [];
    const duplicates = [];
    for (const a of visible())
      if (
        OPEN.includes(a.status) &&
        a.unitKey === d.unitKey &&
        ((a.target.key === d.target?.key && similar(a.title, d.title) >= 0.3) ||
          similar(a.title, d.title) > 0.75)
      ) {
        duplicates.push({
          actionId: a.actionId,
          title: a.title,
          status: a.status,
          ownerId: a.ownerId,
        });
      }
    if (duplicates.length)
      warnings.push(
        "Looks like " +
          (duplicates.length === 1
            ? "an open action"
            : duplicates.length + " open actions") +
          " on the same thing: " +
          duplicates.map((x) => x.actionId + " " + x.title).join("; ") +
          ".",
      );
    const cap = Number(
      currentSetting("unit.open_performance_cap", d.unitKey)?.value ?? 3,
    );
    const openPerf = visible().filter(
      (a) =>
        a.unitKey === d.unitKey &&
        a.type === "performance" &&
        [
          "accepted",
          "in_progress",
          "done_claimed",
          "awaiting_data",
          "slipped",
          "escalated",
        ].includes(a.status),
    ).length;
    if (d.type === "performance" && openPerf >= cap)
      warnings.push(
        labelOfUnit(d.unitKey) +
          " already holds " +
          openPerf +
          " open performance actions (cap " +
          cap +
          "). This one waits in the backlog until a slot opens.",
      );
    if (d.verification === "data" && d.metric?.baseline == null)
      warnings.push(
        "No baseline from Command Center yet: verification will compare against the value on the day it is accepted.",
      );
    return wait({
      ok: true,
      preview: makePreview("raise_action", null, proposed, warnings),
      duplicates,
    });
  }
  function previewEdit(actionId, changes) {
    const a = actions.get(actionId);
    if (!a || !inScope(a))
      return wait(fail("out_of_scope", "This action is not in your units."));
    if (!allowedFor(a).includes("edit"))
      return wait(fail("refused", "Only proposals can be edited here."));
    const proposed = { ...clone(a) };
    const errors = {};
    if (changes.dueDate != null) {
      if (changes.dueDate < today())
        errors.dueDate = "The due date is in the past.";
      proposed.dueDate = changes.dueDate;
    }
    if (changes.ownerId != null) {
      const owner = person(changes.ownerId);
      if (!owner || !owner.unitKeys.includes(a.unitKey))
        errors.ownerId = "Pick someone in " + labelOfUnit(a.unitKey) + ".";
      proposed.ownerId = changes.ownerId;
    }
    if (changes.target != null && a.metric) {
      if (!Number.isFinite(Number(changes.target)))
        errors.target = "Enter a number.";
      proposed.metric = { ...a.metric, target: Number(changes.target) };
    }
    if (Object.keys(errors).length)
      return wait({ ...fail("refused", "Fix the marked fields."), errors });
    return wait({
      ok: true,
      preview: makePreview("edit_action", clone(a), proposed, []),
    });
  }
  function makePreview(operation, current, proposed, warnings, extra) {
    const token =
      "pv-" +
      (++tokenSeq).toString(36) +
      "-" +
      Math.round(clock() % 1e6).toString(36);
    const preview = {
      token,
      expiresAt: new Date(clock() + 10 * 60 * 1000).toISOString(),
      operation,
      current,
      proposed,
      warnings,
    };
    previews.set(token, { preview, by: viewer.userId, extra });
    return preview;
  }
  /** Confirm a preview. A retry with the same idempotency key answers the first result. */
  function confirm(request) {
    const { token, idempotencyKey } = request || {};
    if (idempotencyKey && idempotent.has(idempotencyKey))
      return wait(idempotent.get(idempotencyKey));
    const held = previews.get(token);
    if (!held || held.by !== viewer.userId)
      return wait(
        fail(
          "token_mismatch",
          "This preview is not yours or no longer exists. Preview again.",
        ),
      );
    if (Date.parse(held.preview.expiresAt) < clock()) {
      previews.delete(token);
      return wait(
        fail(
          "token_expired",
          "The preview expired after 10 minutes. Preview again.",
        ),
      );
    }
    previews.delete(token);
    const { operation, proposed, current } = held.preview;
    let result;
    if (operation === "raise_action") {
      const id = "A-" + ++seq;
      const a = {
        ...proposed,
        actionId: id,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      actions.set(id, a);
      events.set(id, []);
      log(id, {
        kind: "created",
        actor: viewer.userId,
        channel: "website",
        at: a.createdAt,
      });
      if (a.parentId)
        log(a.parentId, {
          kind: "child_added",
          actor: viewer.userId,
          channel: "website",
          at: a.createdAt,
          text: "Added " + id + ": " + a.title,
        });
      result = ok(view(a));
    } else if (operation === "edit_action") {
      const a = actions.get(current.actionId);
      if (a.version !== current.version)
        result = fail(
          "conflict",
          "Changed by " +
            displayName(a.updatedBy || a.ownerId) +
            " since you previewed it.",
        );
      else {
        const before = {};
        const after = {};
        for (const k of ["dueDate", "ownerId", "metric"])
          if (JSON.stringify(a[k]) !== JSON.stringify(proposed[k])) {
            before[k] = clone(a[k]);
            after[k] = clone(proposed[k]);
            a[k] = clone(proposed[k]);
          }
        a.version += 1;
        a.updatedAt = nowIso();
        a.updatedBy = viewer.userId;
        log(a.actionId, {
          kind: "edited",
          actor: viewer.userId,
          channel: "website",
          at: a.updatedAt,
          before,
          after,
        });
        result = ok(view(a));
      }
    } else if (operation === "apply_setting") {
      const s = proposed;
      const history = settingHistory(s.key, s.unitKey);
      const live = currentSetting(s.key, s.unitKey);
      const expected = held.extra?.expectedVersion ?? 0;
      const ownVersion = history[0]?.version ?? 0;
      if (expected !== ownVersion)
        result = fail(
          "conflict",
          "Changed by " +
            displayName(live?.changedBy) +
            " since you previewed it.",
        );
      else {
        const v = {
          ...s,
          version: ownVersion + 1,
          changedBy: viewer.userId,
          changedAt: nowIso(),
        };
        settingsVersions.push(v);
        result = ok(v);
      }
    } else result = fail("refused", "Unknown operation.");
    if (idempotencyKey) idempotent.set(idempotencyKey, result);
    return wait(result);
  }

  // ---- settings reads and writes ---------------------------------------------------------------------
  function canChange(def, unitKey) {
    if (isProcessAdmin()) return { ok: true };
    if (
      viewer.role === "unit-head" &&
      def.level === "unit" &&
      unitKey &&
      viewer.unitKeys.includes(unitKey)
    )
      return { ok: true };
    return {
      ok: false,
      reason:
        def.level === "group"
          ? "Group-level: only the two process admins change it."
          : "Unit Heads change unit-level settings for their own unit only.",
    };
  }
  function settings(unitKey = null) {
    const unit = unitKey && viewer.unitKeys.includes(unitKey) ? unitKey : null;
    return wait({
      me: me(),
      unitKey: unit,
      units: UNITS.filter((u) => viewer.unitKeys.includes(u.key)),
      items: SETTINGS.map((def) => {
        const scopeKey = def.level === "unit" ? unit : null;
        return {
          definition: def,
          unitKey: scopeKey,
          current: currentSetting(def.key, scopeKey),
          history: [
            ...settingHistory(def.key, scopeKey),
            ...(scopeKey
              ? settingHistory(def.key, null).map((v) => ({
                  ...v,
                  inherited: true,
                }))
              : []),
          ],
          canChange: canChange(def, scopeKey),
        };
      }),
    });
  }
  function simulate(key, unitKey, value) {
    const def = SETTINGS.find((s) => s.key === key);
    if (!def) return wait(fail("refused", "Unknown setting."));
    const bad = checkValue(def, value);
    if (bad) return wait(fail("refused", bad));
    const current = currentSetting(key, def.level === "unit" ? unitKey : null);
    const now = typeof current?.value === "number" ? current.value : 0;
    const diff = def.allowed.kind === "enum" ? 0 : Number(value) - now;
    const k = key.length % 3;
    const deltas = {
      proposals: key.startsWith("detection")
        ? -Math.round(diff * 3)
        : key.startsWith("unit.")
          ? Math.round(diff * 2)
          : 0,
      escalations:
        key.startsWith("escalation") || key.startsWith("proposal")
          ? -Math.round(diff * (1 + k)) / 1
          : 0,
      reminders: key.startsWith("proposal")
        ? -Math.round(diff / 6)
        : key.startsWith("escalation")
          ? -Math.round(diff * 2)
          : 0,
    };
    for (const d of Object.keys(deltas)) deltas[d] = Math.round(deltas[d]) || 0;
    return wait({ ok: true, report: { key, days: 30, deltas } });
  }
  function previewSetting(key, unitKey, value, startsOn, note) {
    const def = SETTINGS.find((s) => s.key === key);
    if (!def) return wait(fail("refused", "Unknown setting."));
    const scopeKey = def.level === "unit" ? unitKey || null : null;
    const may = canChange(def, scopeKey);
    if (!may.ok) return wait(fail("out_of_scope", may.reason));
    const bad = checkValue(def, value);
    if (bad) return wait({ ...fail("refused", bad), errors: { value: bad } });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn || "") || startsOn < today())
      return wait({
        ...fail("refused", "Start today or later."),
        errors: { startsOn: "Start today or later." },
      });
    const current = currentSetting(key, scopeKey);
    const proposed = {
      key,
      unitKey: scopeKey,
      value: def.allowed.kind === "enum" ? String(value) : Number(value),
      version: (settingHistory(key, scopeKey)[0]?.version ?? 0) + 1,
      changedBy: viewer.userId,
      changedAt: nowIso(),
      startsOn,
      ...(note ? { note: String(note).slice(0, 300) } : {}),
    };
    const warnings = [];
    if (String(proposed.value) !== String(def.bestPractice))
      warnings.push("Differs from best practice (" + def.bestPractice + ").");
    const other = PEOPLE.filter(
      (x) => PROCESS_ADMIN_ROLES.includes(x.role) && x.userId !== viewer.userId,
    ).map((x) => x.name);
    warnings.push("On confirm, " + other.join(" and ") + " will be told.");
    return wait({
      ok: true,
      preview: makePreview("apply_setting", current, proposed, warnings, {
        expectedVersion: settingHistory(key, scopeKey)[0]?.version ?? 0,
      }),
    });
  }
  /** Roll back to the version before the live one: one step, logged as a new version (US-1.19). */
  function rollback(key, unitKey, toVersion) {
    const def = SETTINGS.find((s) => s.key === key);
    if (!def) return wait(fail("refused", "Unknown setting."));
    const scopeKey = def.level === "unit" ? unitKey || null : null;
    const may = canChange(def, scopeKey);
    if (!may.ok) return wait(fail("out_of_scope", may.reason));
    const history = settingHistory(key, scopeKey);
    const target = history.find((v) => v.version === toVersion);
    if (!target || history[0].version === toVersion)
      return wait(fail("refused", "Pick an earlier version."));
    const v = {
      ...target,
      version: history[0].version + 1,
      changedBy: viewer.userId,
      changedAt: nowIso(),
      startsOn: today(),
      note: "Rolled back to v" + toVersion,
    };
    settingsVersions.push(v);
    return wait(ok(v));
  }

  // ---- review pack -----------------------------------------------------------------------------
  function reviewPack() {
    const t = today();
    const dow = new Date(t + "T00:00:00Z").getUTCDay();
    const monday = addDays(t, -((dow + 6) % 7));
    const weekFrom = addDays(monday, -7);
    const weekTo = addDays(monday, -1);
    const lastWeek = visible()
      .filter(
        (a) =>
          a.status !== "proposed" &&
          a.status !== "rejected" &&
          (a.updatedAt.slice(0, 10) >= weekFrom || OPEN.includes(a.status)),
      )
      .sort(
        (a, b) =>
          a.unitKey.localeCompare(b.unitKey) ||
          a.dueDate.localeCompare(b.dueDate),
      )
      .map(view);
    const PACK = {
      banjara: {
        bottleneck: {
          measure: "op_to_ip_pct",
          label: "OP to IP conversion (advised base)",
          value: 15.1,
          target: 19,
          previous: 17.8,
        },
        causes: [
          {
            kind: "specialty",
            label: "Cardiology",
            text: "12.1% against 18.3% the fortnight before; 58 advised.",
          },
          {
            kind: "doctor",
            label: "Dr. S. Narayan (Cardiology)",
            text: "9 of 31 advised admitted within 45 days.",
          },
          {
            kind: "slm",
            label: "Arjun Pillai (SLM)",
            text: "17 advised leads untouched for 48 hours.",
          },
        ],
      },
      hitech: {
        bottleneck: {
          measure: "op_to_ip_pct",
          label: "Oncology OP to IP",
          value: 11.3,
          target: 14,
          previous: 12.0,
        },
        causes: [
          {
            kind: "specialty",
            label: "Medical oncology",
            text: "Volume down since June; conversion holding near 11%.",
          },
        ],
      },
      nampally: {
        bottleneck: {
          measure: "advice_capture_pct",
          label: "Advice capture",
          value: 88.1,
          target: 85,
          previous: 72.4,
        },
        causes: [
          {
            kind: "department",
            label: "OPD front desk",
            text: "Back above target for two weeks.",
          },
        ],
      },
    };
    const unitsOut = viewer.unitKeys.map((k) => {
      const day = dayStatus(k);
      const proposals = visible()
        .filter((a) => a.unitKey === k && a.status === "proposed")
        .map(view);
      if (!day.complete)
        return {
          unitKey: k,
          label: labelOfUnit(k),
          available: false,
          day: day.day,
          reason: day.reason + "; the pack does not estimate this unit",
          proposals,
        };
      const pack = PACK[k];
      return pack
        ? {
            unitKey: k,
            label: labelOfUnit(k),
            available: true,
            ...pack,
            proposals,
          }
        : {
            unitKey: k,
            label: labelOfUnit(k),
            available: false,
            reason:
              "Not available: no bottleneck rule has data for this unit yet.",
            proposals,
          };
    });
    return wait({
      weekFrom,
      weekTo,
      generatedAt: new Date(
        Date.parse(addDays(monday, 0) + "T18:00:00Z") - IST,
      ).toISOString(),
      meetingOn: addDays(monday, 1),
      lastWeek,
      units: unitsOut,
      names: names(),
      today: t,
    });
  }

  // ---- preferences and saved views ------------------------------------------------------------------
  function preferences() {
    return wait({
      channel: viewer.channel,
      quietHours: { from: "21:00", to: "08:00" },
      readOnly: true,
      reason:
        "Prodigy sets these during onboarding for now. Ask support to change them.",
      digestAt: currentSetting("digest.send_at", null)?.value ?? null,
    });
  }
  const viewsKey = () => "ws.views." + (viewer?.userId || "anon");
  let memoryViews = {};
  function readViews() {
    try {
      return JSON.parse(root.localStorage?.getItem(viewsKey()) || "[]");
    } catch {
      return memoryViews[viewsKey()] || [];
    }
  }
  function writeViews(list) {
    try {
      localStorage.setItem(viewsKey(), JSON.stringify(list));
    } catch {
      memoryViews[viewsKey()] = list;
    }
  }
  function savedViews() {
    const own = readViews();
    const builtIn = [
      {
        id: "mine",
        name: "Raised or owned by me",
        filter: { mine: true },
        builtIn: true,
      },
      {
        id: "overdue",
        name: "Overdue",
        filter: { due: "overdue" },
        builtIn: true,
      },
      {
        id: "proposals",
        name: "Waiting for an answer",
        filter: { status: "proposed" },
        builtIn: true,
      },
    ];
    return wait([...builtIn, ...own]);
  }
  function saveView(name, filter) {
    const clean = String(name || "")
      .trim()
      .slice(0, 60);
    if (!clean) return wait(fail("refused", "Name the view."));
    const list = readViews().filter((v) => v.name !== clean);
    const v = {
      id: "v-" + (++seq).toString(36),
      name: clean,
      filter: clone(filter || {}),
    };
    list.push(v);
    writeViews(list.slice(-20));
    return wait(ok(v));
  }
  function deleteView(id) {
    writeViews(readViews().filter((v) => v.id !== id));
    return wait(ok(true));
  }

  // ---- poll --------------------------------------------------------------------------------------------
  /** Changes since a cursor: the ids that moved, so a page redraws only when it must. */
  function changes(since = 0) {
    for (const s of scripted.splice(0))
      if (s.dueMs <= clock()) s.apply();
      else scripted.push(s);
    const ids = [
      ...new Set(
        changeLog.filter((c) => c.cursor > since).map((c) => c.actionId),
      ),
    ];
    return wait({
      cursor,
      changed: ids
        .map((id) => actions.get(id))
        .filter((a) => a && inScope(a))
        .map((a) => ({
          actionId: a.actionId,
          version: a.version,
          updatedBy: a.updatedBy || null,
        })),
    });
  }
  /** Test and gallery hook: someone else edits an action (e.g. a WhatsApp reply). */
  function simulateExternalEdit(actionId, by = "u-ch") {
    const a = actions.get(actionId);
    if (!a) return false;
    log(actionId, {
      kind: "comment",
      actor: by,
      channel: "whatsapp",
      at: nowIso(),
      text: "Moved the review to Friday.",
    });
    touch(actionId, by, 1);
    return true;
  }

  root.OCTA_WS_API = {
    configure,
    me: () => wait(me()),
    myDay,
    listActions,
    getAction,
    units,
    targets,
    people: (unitKey) => wait(people(unitKey)),
    baselineFor,
    transition,
    comment,
    previewRaise,
    previewEdit,
    confirm,
    settings,
    simulate,
    previewSetting,
    rollback,
    reviewPack,
    preferences,
    savedViews,
    saveView,
    deleteView,
    changes,
    simulateExternalEdit,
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
  configure({});
})();
