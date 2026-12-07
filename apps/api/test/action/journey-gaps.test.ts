/**
 * Lane am-journey-gaps: the monitoring reads (US-3.25, C-J1..C-J8), template and opt-out status, an opt-out
 * given on a call, the ready-made journeys (F5-F11) and the clinical lead's one-time wording review (Flow 3.6),
 * through the test host's real `journey` and `confirm_write` tools. Synthetic data only; every answer and log
 * line is scanned with tests/action-mcp/pii.ts.
 */
import { describe, expect, it } from "vitest";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import {
  ACTION_ROLES,
  ACTION_TOOL_BUDGET_BYTES,
  PER_TOOL_BUDGET_BYTES,
  type Principal,
} from "../../src/action/contracts.js";
import { listing, toolsFor } from "../../src/action/tools/defs.js";
import { ENGINE_KEYS } from "../../src/action/journeys/engine/settings-defs.js";
import {
  LIBRARY,
  specFromLibrary,
  type JourneyTemplate,
} from "../../src/action/journeys/engine/library.js";
import { opsFor } from "../../src/action/journeys/engine/tools.js";
import {
  ANALYST,
  HOUR,
  MARKETING,
  NORTH,
  OTHER_SLM,
  SLM_P,
  UH,
  logsOf,
  pid,
  refOf,
  setup,
  spec,
  type Setup,
} from "./journey-engine-fixtures.js";

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const clean = (v: unknown) => expect(findPatientIdentifiers(v)).toEqual([]);
const CLINICAL: Principal = { ...PRINCIPALS.clinicalLead };
const MD_NORTH: Principal = { ...PRINCIPALS.medicalDirectorNorth };

const t = (
  metaName: string,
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
  body: `Synthetic wording for ${metaName} from {{unit}}.`,
  fields,
  buttons: [],
  ...o,
});
const TEMPLATES: JourneyTemplate[] = [
  t("patient_advice_followup", ["unit"]),
  t("patient_callback_offer", ["unit"]),
  t("patient_estimate_ready", ["unit"]),
  t("patient_appointment_reminder", ["unit", "date"]),
  t("patient_reminder", ["unit"]),
  t("patient_final_reminder", ["unit"]),
  t("patient_feedback_request", ["unit"], {
    buttons: [
      { type: "quick_reply", text: "Good" },
      { type: "quick_reply", text: "Okay" },
      { type: "quick_reply", text: "Poor" },
    ],
  }),
  t("patient_campaign_invitation", ["unit", "date"], {
    status: "paused",
    metaStatus: "PAUSED",
    quality: "RED",
    sendable: false,
  }),
  t("care_hello", []),
];
const ALL_NAMES = TEMPLATES.map((x) => x.metaName);

const clinicalSpec = () =>
  spec({
    name: "Cardiology cohort",
    audience: {
      kind: "cohort",
      segmentBy: "case_mix",
      specialties: ["Cardiology"],
    },
  });

/** A live journey with replies: 1-3 tap yes (handed to the north SLM), 4 taps no, the rest stay silent. */
async function busy(s: Setup) {
  const id = await s.live();
  await s.run();
  s.advance(1);
  for (const n of [1, 2, 3])
    await s.engine.onInbound({
      patientId: pid(n),
      buttonId: "yes",
      at: s.host.now().toISOString(),
    });
  await s.engine.onInbound({
    patientId: pid(4),
    buttonId: "no",
    at: s.host.now().toISOString(),
  });
  await s.run();
  return id;
}

describe("am-journey-gaps: tool lists stay inside the budget", () => {
  it("lists journey for SLMs and clinical reviewers, each role under 8,000 bytes", () => {
    for (const role of ACTION_ROLES) {
      const tools = toolsFor(role).map(listing);
      expect(JSON.stringify(tools).length, role).toBeLessThanOrEqual(
        ACTION_TOOL_BUDGET_BYTES,
      );
      for (const x of tools)
        expect(JSON.stringify(x).length, x.name).toBeLessThanOrEqual(
          PER_TOOL_BUDGET_BYTES,
        );
    }
    for (const role of ["slm", "clinical-lead", "medical-director"] as const)
      expect(toolsFor(role).map((x) => x.name)).toContain("journey");
    expect(opsFor("slm")).toEqual(["opt_out_status", "call_opt_out"]);
    expect(opsFor("clinical-lead")).toContain("review");
    expect(opsFor("clinical-lead")).not.toContain("draft");
    expect(opsFor("unit-head")).not.toContain("review");
    expect(opsFor("unit-head")).toContain("call_opt_out");
  });

  it("refuses an op outside the caller's role", async () => {
    const s = setup();
    const r = await s.journey(SLM_P, { op: "list" });
    expect(r).toMatchObject({ ok: false, code: "role_not_allowed" });
    const c = await s.journey(CLINICAL, { op: "draft", spec: spec() });
    expect(c).toMatchObject({ ok: false, code: "role_not_allowed" });
  });
});

describe("am-journey-gaps: monitoring reads (US-3.25)", () => {
  it("C-J1: the list carries counts and rates per journey", async () => {
    const s = setup();
    const id = await busy(s);
    const r = await s.journey(UH, { op: "list" });
    clean(r);
    const row = (r.journeys as Rec[]).find((j) => j.journeyId === id)!;
    expect(row.counts).toMatchObject({ messaged: 10, holdout: 0 });
    expect(row.rates).toMatchObject({
      messaged: 10,
      optedOut: 0,
      optOutPct: 0,
    });
  });

  it("G6: non-responders by the step they wait at, refs only", async () => {
    const s = setup();
    const id = await busy(s);
    const { result: r, lines } = await logsOf(() =>
      s.journey(UH, { op: "non_responders", journeyId: id }),
    );
    clean(r);
    clean(lines);
    expect(r).toMatchObject({ ok: true, messaged: 10, silent: 6, open: 6 });
    expect(r.byStep).toContainEqual(
      expect.objectContaining({
        step: "ask",
        patients: 6,
        nextIfSilent: "remind",
      }),
    );
    expect(r.refs).toContain(refOf(pid(10)));
    expect(r.refs).not.toContain(refOf(pid(1)));
  });

  it("G4: choice analysis counts taps per button and where they lead", async () => {
    const s = setup();
    const id = await busy(s);
    const r = await s.journey(UH, { op: "choices", journeyId: id });
    clean(r);
    expect(r).toMatchObject({ ok: true, replied: 4, tapped: 4 });
    expect(r.choices).toContainEqual(
      expect.objectContaining({
        step: "ask",
        button: "yes",
        patients: 3,
        leadsTo: "thanks",
      }),
    );
    expect(r.choices).toContainEqual(
      expect.objectContaining({
        button: "no",
        patients: 1,
        endsAs: "declined",
      }),
    );
  });

  it("G13: the weekly review lists every launched journey with hand-offs and decisions", async () => {
    const s = setup();
    const id = await busy(s);
    const r = await s.journey(UH, { op: "weekly" });
    clean(r);
    expect(r).toMatchObject({ ok: true, days: 7 });
    const row = (r.journeys as Rec[]).find((j) => j.journeyId === id)!;
    expect(row).toMatchObject({
      enrolledThisWeek: 10,
      repliedThisWeek: 4,
      handOffsThisWeek: 3,
      needsDecision: null,
    });
    s.set(ENGINE_KEYS.weeklyDays, 1);
    s.advance(48);
    const later = await s.journey(UH, { op: "weekly" });
    expect(later.days).toBe(1);
  });

  it("C-J4, C-J5, C-J8: status has the spec and allowed ops; results the minimum group", async () => {
    const s = setup();
    const id = await busy(s);
    const st = await s.journey(UH, { op: "status", journeyId: id });
    expect(st.spec).toMatchObject({ start: "hello" });
    expect(st.allowed).toEqual(
      expect.arrayContaining(["pause", "edit", "stop"]),
    );
    expect(st.allowed).not.toContain("approve");
    const res = await s.journey(UH, { op: "results", journeyId: id });
    expect(res).toMatchObject({ minGroup: 30, tooFew: true });
  });

  it("C-J2, C-J3: the approval preview counts exclusions and shows every language", async () => {
    const s = setup();
    const d = await s.journey(UH, {
      op: "draft",
      spec: spec({
        languages: ["en", "te"],
        steps: spec().steps.map((x) =>
          x.kind === "message"
            ? {
                ...x,
                text: { ...x.text, te: "Synthetic Telugu wording." },
                ...(x.buttons
                  ? {
                      buttons: x.buttons.map((b) => ({
                        ...b,
                        label: { ...b.label, te: "Synthetic" },
                      })),
                    }
                  : {}),
              }
            : x,
        ),
      }),
    });
    const id = String(d.journeyId);
    await s.write(UH, { op: "test", journeyId: id });
    const p = await s.journey(MARKETING, {
      op: "approve",
      journeyId: id,
      consent: true,
    });
    clean(p);
    expect(p.ok).toBe(true);
    expect(p.proposed.languages).toEqual(["en", "te"]);
    expect(p.proposed.excluded).toEqual(expect.any(Object));
    expect(p.proposed.samples[0].byLanguage).toMatchObject({
      en: { text: expect.any(String) },
      te: { text: "Synthetic Telugu wording." },
    });
  });
});

describe("am-journey-gaps: template and opt-out status", () => {
  it("template_status lists patient templates with quality and the journeys that use them", async () => {
    const s = setup({ templates: async () => TEMPLATES });
    const d = await s.journey(UH, {
      op: "draft",
      spec: spec({
        steps: spec().steps.map((x) =>
          x.id === "remind" && x.kind === "message"
            ? {
                ...x,
                template: { name: "patient_campaign_invitation", params: [] },
              }
            : x,
        ),
      }),
    });
    const r = await s.journey(UH, { op: "template_status" });
    clean(r);
    expect(r).toMatchObject({ ok: true, available: true, prefix: "patient" });
    const names = (r.templates as Rec[]).map((x) => x.metaName);
    expect(names).toHaveLength(8);
    expect(names).not.toContain("care_hello");
    const camp = (r.templates as Rec[]).find(
      (x) => x.metaName === "patient_campaign_invitation",
    )!;
    expect(camp).toMatchObject({ quality: "RED", sendable: false });
    expect(camp.usedBy).toEqual([
      expect.objectContaining({ journeyId: d.journeyId, status: "draft" }),
    ]);
    expect(r.blocked).toEqual(["patient_campaign_invitation"]);
  });

  it("says so when the templates store cannot be read", async () => {
    const s = setup({
      templates: async () => {
        throw new Error("down");
      },
    });
    const r = await s.journey(UH, { op: "template_status" });
    expect(r).toMatchObject({ ok: true, available: false });
  });

  it("opt_out_status gives counts, or one patient's yes or no by ref; never a number", async () => {
    const s = setup();
    const id = await busy(s);
    await s.engine.onInbound({
      patientId: pid(5),
      text: "stop",
      at: s.host.now().toISOString(),
    });
    const all = await s.journey(UH, { op: "opt_out_status" });
    clean(all);
    expect(all.register).toMatchObject({ optedOut: 1 });
    expect(all.byJourney).toContainEqual(
      expect.objectContaining({ journeyId: id, optedOut: 1 }),
    );
    const one = await s.journey(SLM_P, {
      op: "opt_out_status",
      patientRef: refOf(pid(5)),
    });
    clean(one);
    expect(one).toMatchObject({ optedOut: true, source: "keyword" });
    expect(JSON.stringify(one)).not.toContain(pid(5));
    const no = await s.journey(UH, {
      op: "opt_out_status",
      patientRef: refOf(pid(6)),
    });
    expect(no).toMatchObject({ optedOut: false });
    const bad = await s.journey(UH, {
      op: "opt_out_status",
      patientRef: pid(6),
    });
    expect(bad).toMatchObject({ ok: false, code: "invalid_ref" });
  });
});

describe("am-journey-gaps: an opt-out given on a call (Flow 3.3)", () => {
  it("a Unit Head records it by preview then confirm; audited by hashed ref", async () => {
    const s = setup();
    const id = await busy(s);
    const ref = refOf(pid(7));
    const { result, lines } = await logsOf(() =>
      s.write(UH, { op: "call_opt_out", patientRef: ref }),
    );
    clean(result);
    clean(lines);
    expect(result.preview).toMatchObject({
      ok: true,
      proposed: { optedOut: true, source: "call", closesJourneys: 1 },
    });
    expect(result.confirmed).toMatchObject({ ok: true });
    expect(await s.register.isOptedOut(pid(7))).toBe(true);
    expect((await s.enrolment(id, pid(7)))?.closure).toBe("opted_out");
    const entry = s.locked.find((e) => e.ref === `optout:${ref}`)!;
    expect(entry.detail).toMatchObject({ op: "call_opt_out", changed: true });
    clean(s.locked);
    const again = await s.journey(UH, { op: "call_opt_out", patientRef: ref });
    expect(again).toMatchObject({ ok: false, code: "already_opted_out" });
  });

  it("an SLM records it only for a patient handed to them; other roles cannot", async () => {
    const s = setup();
    await busy(s);
    const mine = await s.write(SLM_P, {
      op: "call_opt_out",
      patientRef: refOf(pid(1)),
    });
    expect(mine.confirmed).toMatchObject({ ok: true });
    const other = await s.journey(OTHER_SLM, {
      op: "call_opt_out",
      patientRef: refOf(pid(2)),
    });
    expect(other).toMatchObject({ ok: false, code: "not_your_lead" });
    const silent = await s.journey(SLM_P, {
      op: "call_opt_out",
      patientRef: refOf(pid(9)),
    });
    expect(silent).toMatchObject({ ok: false, code: "not_your_lead" });
    const analyst = await s.journey(ANALYST, {
      op: "call_opt_out",
      patientRef: refOf(pid(2)),
    });
    expect(analyst).toMatchObject({ ok: false, code: "role_not_allowed" });
  });
});

describe("am-journey-gaps: ready-made journeys (F5-F11)", () => {
  it("lists every item; the appointment reminder says what data is missing", async () => {
    const s = setup({ templates: async () => TEMPLATES });
    const r = await s.journey(UH, { op: "library", unit: NORTH });
    clean(r);
    const items = r.library as Rec[];
    expect(items.map((x) => x.playbook)).toEqual([
      "F5",
      "F6",
      "F7",
      "F8",
      "F9",
      "F10",
      "F11",
    ]);
    const f9 = items.find((x) => x.playbook === "F9")!;
    expect(f9).toMatchObject({ available: false, missing: expect.any(String) });
    const f7 = items.find((x) => x.playbook === "F7")!;
    expect(f7.templates).toContainEqual({
      name: "patient_campaign_invitation",
      status: "paused",
      sendable: false,
    });
    expect(f7.spec.unitKeys).toEqual([NORTH]);
  });

  it("each available item drafts a spec that passes validation (bar the clinical review)", async () => {
    const s = setup({
      templates: async () => TEMPLATES,
      approvedTemplates: ALL_NAMES,
    });
    for (const item of LIBRARY.filter((x) => x.available)) {
      const built = specFromLibrary(
        item.id,
        {
          unitKey: NORTH,
          unitLabel: "North",
          date: "2026-12-20",
          specialties: ["Cardiology"],
        },
        TEMPLATES,
      );
      expect(built.ok, item.id).toBe(true);
      if (!built.ok) continue;
      for (const st of built.spec.steps)
        if (st.kind === "message" && st.template)
          expect(st.template.params[0], item.id).toBe("North");
      const d = await s.journey(UH, { op: "draft", spec: built.spec });
      const codes = (d.validation.failures as Rec[]).map((f) => f.code);
      expect(
        codes.filter((c) => c !== "clinical_review_required"),
        item.id,
      ).toEqual([]);
    }
    const fb = specFromLibrary(
      "feedback-request",
      { unitKey: NORTH, unitLabel: "North" },
      TEMPLATES,
    );
    expect(
      fb.ok && fb.spec.steps.find((x) => x.kind === "message"),
    ).toMatchObject({
      buttons: [
        { label: { en: "Good" } },
        { label: { en: "Okay" } },
        { label: { en: "Poor" } },
      ],
    });
  });

  it("refuses what it cannot build, in plain words", () => {
    const i = { unitKey: NORTH, unitLabel: "North" };
    expect(specFromLibrary("appointment-reminder", i, null)).toMatchObject({
      ok: false,
      code: "not_available",
    });
    expect(specFromLibrary("cohort-campaign", i, null)).toMatchObject({
      ok: false,
      code: "specialties_required",
    });
    expect(
      specFromLibrary(
        "cohort-campaign",
        { ...i, specialties: ["Ortho"] },
        null,
      ),
    ).toMatchObject({ ok: false, code: "date_required" });
    expect(specFromLibrary("nope", i, null)).toMatchObject({
      ok: false,
      code: "not_found",
    });
  });
});

describe("am-journey-gaps: the clinical lead's wording review (Flow 3.6)", () => {
  it("a clinical cohort can be tested but not approved until a clinical lead reviews it once", async () => {
    const s = setup();
    const d = await s.journey(UH, { op: "draft", spec: clinicalSpec() });
    const id = String(d.journeyId);
    expect((d.validation.failures as Rec[]).map((f) => f.code)).toEqual([
      "clinical_review_required",
    ]);
    const tested = await s.write(UH, { op: "test", journeyId: id });
    expect(tested.confirmed).toMatchObject({ ok: true });
    const early = await s.journey(MARKETING, {
      op: "approve",
      journeyId: id,
      consent: true,
    });
    expect(early).toMatchObject({ ok: false, code: "invalid" });
    const st = await s.journey(CLINICAL, { op: "status", journeyId: id });
    expect(st.clinicalReview).toMatchObject({ required: true, review: null });
    expect(st.allowed).toEqual(["review"]);

    const uh = await s.journey(UH, { op: "review", journeyId: id });
    expect(uh).toMatchObject({ ok: false, code: "role_not_allowed" });
    const { result: r, lines } = await logsOf(() =>
      s.write(CLINICAL, { op: "review", journeyId: id }),
    );
    clean(r);
    clean(lines);
    expect(r.preview.proposed).toMatchObject({
      specialties: ["Cardiology"],
      messages: expect.arrayContaining([
        expect.objectContaining({ step: "hello" }),
      ]),
    });
    expect(r.confirmed).toMatchObject({ ok: true });
    const entry = s.locked.find(
      (e) => e.ref === `journey:${id}` && e.detail.op === "clinical_review",
    )!;
    expect(entry).toMatchObject({ actor: CLINICAL.userId, kind: "approval" });

    const ok = await s.write(MARKETING, {
      op: "approve",
      journeyId: id,
      consent: true,
    });
    expect(ok.confirmed).toMatchObject({ ok: true });
    const again = await s.journey(MD_NORTH, { op: "review", journeyId: id });
    expect(again).toMatchObject({ ok: false, code: "already_reviewed" });
  });

  it("the same cohort and wording needs no new review; changed wording does", async () => {
    const s = setup();
    const a = await s.journey(UH, { op: "draft", spec: clinicalSpec() });
    await s.write(CLINICAL, { op: "review", journeyId: String(a.journeyId) });
    const b = await s.journey(UH, { op: "draft", spec: clinicalSpec() });
    expect(b.validation.failures).toEqual([]);
    const changed = clinicalSpec();
    const hello = changed.steps[0]!;
    if (hello.kind === "message")
      hello.text = { en: "Hello again from CARE Hospitals." };
    const c = await s.journey(UH, { op: "draft", spec: changed });
    expect((c.validation.failures as Rec[]).map((f) => f.code)).toEqual([
      "clinical_review_required",
    ]);
  });

  it("only a reviewer whose units cover the journey's; switched off by setting", async () => {
    const s = setup();
    const d = await s.journey(UH, { op: "draft", spec: clinicalSpec() });
    const id = String(d.journeyId);
    const south: Principal = {
      ...CLINICAL,
      userId: "u-cl-s",
      unitKeys: ["syn-south"],
    };
    const r = await s.journey(south, { op: "review", journeyId: id });
    expect(r.ok).toBe(false);
    s.set(ENGINE_KEYS.clinicalReview, "off");
    const v = await s.journey(UH, { op: "validate", journeyId: id });
    expect(
      ((v.validation?.failures ?? v.failures ?? []) as Rec[]).map(
        (f) => f.code,
      ),
    ).not.toContain("clinical_review_required");
    const nr = await s.journey(CLINICAL, { op: "review", journeyId: id });
    expect(nr).toMatchObject({ ok: false, code: "review_not_needed" });
  });

  it("a non-clinical audience never needs the review", async () => {
    const s = setup();
    const d = await s.journey(UH, { op: "draft", spec: spec() });
    expect(d.validation.failures).toEqual([]);
    void HOUR;
  });
});
