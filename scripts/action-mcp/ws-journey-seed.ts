/**
 * Dev-only journeys for the Actions workspace (lane am-journey-ui): the real journey engine, attached to the dev
 * server's ToolsDeps, driven through its own operations (draft, test, approve, launch, the step runner, replies,
 * the daily pass) on invented leads. Patient IDs are SYN000nnn and never leave the server: the pages see refs.
 * No name or phone anywhere; the patient channel is the engine's fake one and reaches nobody. Never deployed.
 *
 * Journeys (owner u-uh-ban or u-uh-hit, approver u-mkt):
 *   J-0001 Untouched lead follow-up   banjara  live, with replies, hand-offs, an opt-out, conversions
 *   J-0002 Win-back                   banjara  draft, tested, waiting for approval
 *   J-0003 Estimate follow-up         banjara  draft that fails validation (unapproved template, wording)
 *   J-0004 Cardiology cohort          hitech   auto-paused on its opt-out rate
 *   J-0005 Weekend OPD reminder       banjara  paused by its owner
 *
 * Clinical cohorts (J-0001, J-0002, J-0004, J-0005) are reviewed by u-clinical before approval (lane am-journey-gaps);
 * u-md-ban (medical director) can review new ones on the pages.
 */
import type { Principal } from "../../apps/api/src/action/contracts.js";
import type { AudienceLead } from "../../apps/api/src/action/journeys/audience.js";
import {
  fakePatientChannel,
  patientSender,
} from "../../apps/api/src/action/journeys/journey-send.js";
import { OptOutRegister } from "../../apps/api/src/action/journeys/optout.js";
import { JOURNEY_KEYS } from "../../apps/api/src/action/journeys/settings-defs.js";
import { journeyEngine } from "../../apps/api/src/action/journeys/engine/engine.js";
import type { JourneySpec } from "../../apps/api/src/action/journeys/engine/model.js";
import {
  attachJourneys,
  audiencePort,
  conversionPort,
} from "../../apps/api/src/action/journeys/engine/tools.js";
import { ENGINE_KEYS } from "../../apps/api/src/action/journeys/engine/settings-defs.js";
import type { JourneyTemplate } from "../../apps/api/src/action/journeys/engine/library.js";
import { StaffStore } from "../../apps/api/src/action/notify/staff-store.js";
import type { ToolsDeps } from "../../apps/api/src/action/tools/deps.js";

const HOUR = 3_600_000;
const pid = (n: number) => `SYN${String(n).padStart(6, "0")}`;
const TEST_IDS = ["SYN900001", "SYN900002"];
const APPROVED = ["care_hello", "care_reminder", "care_winback"];

const person = (
  userId: string,
  role: Principal["role"],
  unitKeys: string[],
): Principal => ({
  userId,
  role,
  unitKeys,
  seesRealPatientIds: false,
  channel: "email",
});
const UH_BAN = person("u-uh-ban", "unit-head", ["banjara"]);
const UH_HIT = person("u-uh-hit", "unit-head", ["hitech"]);
const MKT = person("u-mkt", "marketing", ["banjara", "hitech"]);
// --- am-journey-gaps --- the clinical lead who reviews clinical cohorts' wording, and the patient templates
const CLINICAL = person("u-clinical", "clinical-lead", ["banjara", "hitech"]);
const tpl = (
  metaName: string,
  body: string,
  fields: string[],
  o: Partial<JourneyTemplate> = {},
): JourneyTemplate => ({
  metaName,
  language: "en",
  category: "UTILITY",
  status: "approved",
  metaStatus: "APPROVED",
  quality: "GREEN",
  sendable: true,
  body,
  fields,
  buttons: [],
  ...o,
});
const qr = (...t: string[]) => t.map((text) => ({ type: "quick_reply", text }));
/** Invented wording for the dev server's templates page; the real wording lives in the WhatsApp store. */
export const DEV_TEMPLATES: JourneyTemplate[] = [
  tpl(
    "patient_advice_followup",
    "Hello from {{unit}}. Your doctor advised further care. Would you like us to help you plan it?",
    ["unit"],
    { buttons: qr("Yes, call me", "Not now") },
  ),
  tpl(
    "patient_callback_offer",
    "{{unit}} can call you back about your care. When suits you?",
    ["unit"],
    { buttons: qr("Morning", "Afternoon", "Evening") },
  ),
  tpl(
    "patient_estimate_ready",
    "Your estimate from {{unit}} is ready. Would you like a call to go through it?",
    ["unit"],
    { buttons: qr("Yes, call me", "Not now"), quality: "YELLOW" },
  ),
  tpl(
    "patient_appointment_reminder",
    "A reminder of your appointment at {{unit}} on {{date}}.",
    ["unit", "date"],
  ),
  tpl("patient_reminder", "A gentle reminder from {{unit}}.", ["unit"], {
    buttons: qr("Yes, call me", "Not now"),
  }),
  tpl(
    "patient_final_reminder",
    "This is our last message from {{unit}} about this.",
    ["unit"],
    { buttons: qr("Yes, call me", "No thanks") },
  ),
  tpl("patient_feedback_request", "How was your visit to {{unit}}?", ["unit"], {
    buttons: qr("Good", "Okay", "Poor"),
    category: "MARKETING",
  }),
  tpl(
    "patient_campaign_invitation",
    "{{unit}} invites you to a health camp on {{date}}.",
    ["unit", "date"],
    {
      buttons: qr("I will come", "Not this time"),
      category: "MARKETING",
      status: "paused",
      metaStatus: "PAUSED",
      quality: "RED",
      sendable: false,
    },
  ),
];
// --- end am-journey-gaps ---

function lead(n: number, unitKey: string, o: Partial<AudienceLead> = {}) {
  return {
    patientId: pid(n),
    unitKey,
    consultDate: "2026-11-24",
    specialty: "Cardiology",
    caseMix: "Surgical",
    payorGroup: "CTI",
    outcome: "Open",
    leadDisposition: null,
    callDisposition: null,
    lastCallAt: null,
    lastNoteAt: null,
    estimateValue: null,
    ...o,
  } as AudienceLead;
}

const hello = (unit: string, name: string, specialties?: string[]) =>
  ({
    name,
    unitKeys: [unit],
    audience: {
      kind: "cohort",
      segmentBy: "case_mix",
      ...(specialties ? { specialties } : {}),
    },
    languages: ["en"],
    start: "hello",
    steps: [
      {
        id: "hello",
        kind: "message",
        text: {
          en: "Hello from CARE Hospitals. Would you like help planning your visit?",
        },
        template: { name: "care_hello", params: [] },
        buttons: [
          { id: "yes", label: { en: "Yes please" } },
          { id: "no", label: { en: "Not now" } },
        ],
        next: "ask",
      },
      {
        id: "ask",
        kind: "choice",
        hours: 48,
        options: [
          { button: "yes", next: "thanks" },
          { button: "no", next: "bye" },
        ],
        noReply: "remind",
      },
      {
        id: "thanks",
        kind: "message",
        text: { en: "Thank you. Our team will call you today." },
        next: "call",
      },
      { id: "call", kind: "handoff", next: "done" },
      { id: "done", kind: "closure", outcome: "handed_off" },
      { id: "bye", kind: "closure", outcome: "declined" },
      {
        id: "remind",
        kind: "message",
        text: { en: "A reminder from CARE Hospitals: we are here to help." },
        template: { name: "care_reminder", params: [] },
        next: "wait2",
      },
      { id: "wait2", kind: "wait", hours: 48, next: "late" },
      { id: "late", kind: "handoff", next: "unreachable" },
      { id: "unreachable", kind: "closure", outcome: "unreachable" },
    ],
  }) as JourneySpec;

const winBack: JourneySpec = {
  name: "Win-back",
  unitKeys: ["banjara"],
  audience: { kind: "cohort", segmentBy: "case_mix", specialties: ["Ortho"] },
  languages: ["en"],
  start: "hello",
  steps: [
    {
      id: "hello",
      kind: "message",
      text: {
        en: "It has been a while since your visit to CARE Hospitals. Shall we help you book a follow-up?",
      },
      template: { name: "care_winback", params: [] },
      buttons: [
        { id: "book", label: { en: "Book a visit" } },
        { id: "later", label: { en: "Maybe later" } },
      ],
      next: "ask",
    },
    {
      id: "ask",
      kind: "choice",
      hours: 72,
      options: [
        { button: "book", next: "call" },
        { button: "later", next: "bye" },
      ],
      noReply: "bye",
    },
    { id: "call", kind: "handoff", next: "booked" },
    { id: "booked", kind: "closure", outcome: "booked" },
    { id: "bye", kind: "closure", outcome: "declined" },
  ],
};

const estimate: JourneySpec = {
  name: "Estimate follow-up",
  unitKeys: ["banjara"],
  audience: { kind: "cohort", segmentBy: "case_mix" },
  languages: ["en"],
  start: "hello",
  steps: [
    {
      id: "hello",
      kind: "message",
      text: {
        en: "Your estimate for the surgery is ready. Would you like to talk to us?",
      },
      template: { name: "care_estimate", params: [] },
      buttons: [{ id: "yes", label: { en: "Yes" } }],
      next: "ask",
    },
    {
      id: "ask",
      kind: "choice",
      hours: 48,
      options: [{ button: "yes", next: "call" }],
      noReply: "bye",
    },
    { id: "call", kind: "handoff", next: "done" },
    { id: "done", kind: "closure", outcome: "handed_off" },
    { id: "bye", kind: "closure", outcome: "declined" },
  ],
};

/** Attaches a seeded journey engine to `deps` (the dev server's ToolsDeps). */
export async function seedJourneys(deps: ToolsDeps): Promise<void> {
  // The engine logs every send and audience to stdout; seeding stays quiet.
  const log = console.log;
  console.log = () => {};
  try {
    await seed(deps);
  } finally {
    console.log = log;
  }
}

async function seed(deps: ToolsDeps): Promise<void> {
  // The engine's clock runs a few days behind the ledger's while seeding, so journeys have a past.
  let shift = 0;
  const now = () => new Date(deps.now().getTime() + shift);
  const leads: AudienceLead[] = [
    ...Array.from({ length: 40 }, (_, i) => lead(i + 1, "banjara")),
    ...Array.from({ length: 15 }, (_, i) =>
      lead(i + 201, "banjara", { specialty: "Ortho", caseMix: "Medical" }),
    ),
    ...Array.from({ length: 8 }, (_, i) =>
      lead(i + 301, "banjara", { specialty: "Neuro", caseMix: "Medical" }),
    ),
    ...Array.from({ length: 30 }, (_, i) => lead(i + 101, "hitech")),
  ];
  const source = {
    async leads(q: { unitKeys: readonly string[]; from: string; to: string }) {
      return leads.filter(
        (l) =>
          q.unitKeys.includes(l.unitKey) &&
          l.consultDate >= q.from &&
          l.consultDate <= q.to,
      );
    },
  };
  deps.journeys = { ...deps.journeys, source };
  // Dev-only values the engine needs to run here: the test numbers, the shared daily limit and the daily
  // pass hour (so the seeding pass runs in the morning). Every threshold the pages show is left as set.
  const overrides = new Map<string, string | number>([
    [ENGINE_KEYS.testIds, TEST_IDS.join(",")],
    [JOURNEY_KEYS.dailyLimit, 1000],
    [ENGINE_KEYS.dailyHour, 0],
  ]);
  const settings = {
    get: async (key: string, unitKey: string | null, day?: string) => {
      const r = await deps.settings.get(key, unitKey, day);
      return r && overrides.has(key)
        ? { ...r, value: overrides.get(key)!, version: 1 }
        : r;
    },
  } as unknown as ToolsDeps["settings"];
  const ed = { ...deps, now, settings } as ToolsDeps;
  const register = new OptOutRegister(deps.db, deps.table, now);
  const staff = new StaffStore(deps.db, deps.table, now);
  const sender = patientSender({
    db: deps.db,
    table: deps.table,
    now,
    settings,
    channel: fakePatientChannel(),
    isOptedOut: (id) => register.isOptedOut(id),
    takeShared: () => staff.takeBudget("other", 1000, 300),
  });
  let w = 0;
  let n = 0;
  const notify = async () => ({ delivered: [], failed: [] });
  const engine = journeyEngine({
    db: deps.db,
    table: deps.table,
    now,
    settings,
    sender,
    register,
    templateApproved: async (name) => APPROVED.includes(name),
    // --- am-journey-gaps ---
    templates: async () => DEV_TEMPLATES,
    // --- end am-journey-gaps ---
    audience: audiencePort(ed, (ids) => engine.liveJourneys(ids)),
    conversions: conversionPort(deps),
    handOff: async (h) => ({
      worklistItemId: `W-${String(++w).padStart(4, "0")}`,
      slmId: h.unitKey === "hitech" ? "u-slm-is" : "u-slm-dr",
      crmStatus: w % 3 === 0 ? "done" : "open",
      note: null,
    }),
    notify,
    newId: () => `J-${String(++n).padStart(4, "0")}`,
    log: () => {},
  });
  attachJourneys(deps, engine);

  const ok = (r: { ok: boolean }, what: string) => {
    if (!r.ok) throw new Error(`journey seed: ${what}: ${JSON.stringify(r)}`);
  };
  const testRun = async (p: Principal, id: string) => {
    ok(await engine.applyTest(p, id), "test " + id);
    shift += HOUR;
    await engine.runDue();
  };
  // --- am-journey-gaps --- clinical cohorts need the clinical lead's wording review before approval
  const review = async (id: string) => {
    const r = (await engine.reviewFacts(id)) as {
      ok: boolean;
      version: number;
      wordingHash: string;
    };
    if (r.ok)
      ok(
        await engine.applyReview(
          CLINICAL,
          id,
          { version: r.version, wordingHash: r.wordingHash },
          null,
        ),
        "review " + id,
      );
  };
  // --- end am-journey-gaps ---
  const approve = async (id: string) => {
    await review(id);
    const f = (await engine.approvalFacts(id)) as {
      ok: boolean;
      version: number;
      wordingHash: string;
      audienceSize: number;
    };
    ok(f, "approval facts " + id);
    ok(
      await engine.applyApprove(MKT, id, {
        version: f.version,
        wordingHash: f.wordingHash,
        audienceSize: f.audienceSize,
      }),
      "approve " + id,
    );
  };
  const tap = (n: number, buttonId: string) =>
    engine.onInbound({ patientId: pid(n), buttonId, at: now().toISOString() });
  const say = (n: number, text: string) =>
    engine.onInbound({ patientId: pid(n), text, at: now().toISOString() });

  // Three days ago: draft, test, approve and launch the live and the auto-paused journeys.
  shift = -76 * HOUR;
  const draft = async (p: Principal, spec: JourneySpec) =>
    (await engine.draft(p, spec)).journey.journeyId;
  const j1 = await draft(
    UH_BAN,
    hello("banjara", "Untouched lead follow-up", ["Cardiology"]),
  );
  const j2 = await draft(UH_BAN, winBack);
  await draft(UH_BAN, estimate);
  const j4 = await draft(
    UH_HIT,
    hello("hitech", "Cardiology cohort", ["Cardiology"]),
  );
  for (const [p, id] of [
    [UH_BAN, j1],
    [UH_HIT, j4],
  ] as const) {
    await testRun(p, id);
    await approve(id);
    ok(await engine.applyLaunch(p, id), "launch " + id);
  }
  shift += HOUR;
  await engine.runDue();

  // Replies on the first day: choices, a cost question, opt-outs (four in Hitech trip its auto-pause).
  shift += 3 * HOUR;
  for (const k of [1, 2, 3, 4, 5, 6, 7, 8]) await tap(k, "yes");
  for (const k of [9, 10, 11]) await tap(k, "no");
  await say(12, "How much will it cost?");
  await say(13, "stop");
  for (const k of [101, 102, 103, 104]) await say(k, "stop");
  await tap(105, "yes");
  await engine.runDue();

  // Two days on: no reply sends the reminder; the rest wait for their last no-reply step.
  shift += 49 * HOUR;
  await engine.runDue();
  await tap(14, "yes");
  await engine.runDue();

  // The win-back draft is tested and waits for marketing's approval.
  await testRun(UH_BAN, j2);
  await review(j2); // am-journey-gaps

  // Today: the daily pass (conversions on complete data days, the stuck check).
  shift = 0;
  const converted = new Set([pid(2), pid(5), pid(20), pid(33)]);
  for (const l of leads)
    if (converted.has(l.patientId)) l.outcome = "Converted";
  await engine.runDaily();

  // Paused by its owner this morning.
  const j5 = await draft(UH_BAN, {
    ...hello("banjara", "Weekend OPD reminder", ["Neuro"]),
  });
  await testRun(UH_BAN, j5);
  shift = 0;
  await approve(j5);
  ok(await engine.applyLaunch(UH_BAN, j5), "launch " + j5);
  shift += HOUR / 2;
  await engine.runDue();
  shift = 0;
  ok(
    await engine.setStatus(UH_BAN.userId, j5, "paused", "owner"),
    "pause " + j5,
  );
}
