// Lane am-workspace, swapped to the real routes by lane am-ledger-tools: apps/web/public/octa/ws-api.js
// keeps the contract's rules (transitions, scope, two-step writes, idempotency, conflicts, honest
// unknowns) against apps/api/src/action/routes.ts on the dev server's seeded memoryDb.
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createContext, runInContext } from "node:vm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACTION_TRANSITIONS } from "../src/action/contracts.js";
import { createWsDevApp } from "../../../scripts/action-mcp/ws-dev-server.js";
// --- am-journey-ui ---
import { createHash } from "node:crypto";
import { findPatientIdentifiers } from "../../../tests/action-mcp/pii.js";
// --- end am-journey-ui ---

const dir = new URL("../../web/public/octa/", import.meta.url);
const source = readFileSync(new URL("ws-api.js", dir), "utf8");

/* eslint-disable @typescript-eslint/no-explicit-any */
type Api = any;

let server: Server;
let base = "";
beforeAll(async () => {
  const app = await createWsDevApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const devPost = (path: string, body: unknown = {}) =>
  fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then((r) => r.json());

/** ws-api.js in a sandbox whose window.OCTA.request reaches the routes as `as`, like runtime.js. */
function load(as = "u-uh-ban"): Api {
  const window: Record<string, unknown> = {
    OCTA: {
      async request(path: string, options: RequestInit = {}) {
        const r = await fetch(base + "/uat" + path, {
          ...options,
          headers: { "Content-Type": "application/json", "x-ws-viewer": as },
        });
        if (!r.ok)
          throw Object.assign(new Error("HTTP " + r.status), {
            status: r.status,
          });
        return r.json();
      },
    },
  };
  window.window = window;
  const context = createContext({
    window,
    globalThis: window,
    URLSearchParams,
    console,
  });
  runInContext(source, context);
  return window.OCTA_WS_API as Api;
}

describe("ws-api over the ledger routes", () => {
  let api: Api;
  beforeEach(async () => {
    await devPost("/__dev/reset");
    api = load();
  });

  it("mirrors the contract's transition table", () => {
    expect(api.constants.ACTION_TRANSITIONS).toEqual(ACTION_TRANSITIONS);
  });

  it("only lists actions in the viewer's units", async () => {
    const list = await api.listActions({});
    const units = new Set(list.actions.map((a: any) => a.unitKey));
    expect([...units]).toEqual(["banjara"]);
    const hitech = load("u-uh-hit");
    const other = await hitech.getAction("A-1002");
    expect(other.ok).toBe(false);
  });

  it("accepts a proposal once and refuses a stale version with who changed it", async () => {
    const before = await api.getAction("A-1010");
    expect(before.action.allowed).toContain("accept");
    const r = await api.transition("A-1010", "accept", {
      expectedVersion: before.action.version,
    });
    expect(r.ok).toBe(true);
    const stale = await api.transition("A-1010", "start", {
      expectedVersion: before.action.version,
    });
    expect(stale).toMatchObject({ ok: false, reason: "conflict" });
    expect(stale.message).toMatch(/^Changed by /);
  });

  it("needs a reason to reject", async () => {
    const r = await api.transition("A-1011", "reject", {});
    expect(r).toMatchObject({ ok: false });
    const ok = await api.transition("A-1011", "reject", {
      reason: "not_a_priority",
    });
    expect(ok.ok).toBe(true);
  });

  it("refuses a claim while child actions are open", async () => {
    const parent = await api.getAction("A-1002");
    expect(parent.action.blocked?.claim_done).toMatch(/child/);
    const r = await api.transition("A-1002", "claim_done", { text: "done" });
    expect(r.ok).toBe(false);
  });

  it("raises through preview then confirm, once per idempotency key", async () => {
    const p = await api.previewRaise({
      title: "Weekly pharmacy review",
      expectedResult: "Pharmacy reviews happen every week.",
      type: "review",
      unitKey: "banjara",
      ownerId: "u-uh-ban",
      target: { kind: "unit", key: "banjara", label: "Banjara Hills" },
      verification: "raiser",
      dueDate: api.addDays(api.today(), 7),
    });
    expect(p.ok).toBe(true);
    expect(p.preview.token).toBeTruthy();
    const first = await api.confirm({
      token: p.preview.token,
      idempotencyKey: "k1",
    });
    const again = await api.confirm({
      token: p.preview.token,
      idempotencyKey: "k1",
    });
    expect(first.ok).toBe(true);
    expect(again.result.actionId).toBe(first.result.actionId);
    const reused = await api.confirm({
      token: p.preview.token,
      idempotencyKey: "k2",
    });
    expect(reused).toMatchObject({ ok: false, reason: "token_mismatch" });
  });

  it("refuses a raise outside the viewer's units", async () => {
    const p = await api.previewRaise({
      title: "Hitech follow-up",
      expectedResult: "Done.",
      type: "review",
      unitKey: "hitech",
      ownerId: "u-uh-hit",
      target: { kind: "unit", key: "hitech", label: "Hitech City" },
      verification: "raiser",
      dueDate: api.addDays(api.today(), 7),
    });
    expect(p.ok).toBe(false);
  });

  it("warns about a near-duplicate open action", async () => {
    const p = await api.previewRaise({
      title: "Lift cardiology OP to IP at Banjara Hills",
      expectedResult: "Cardiology advised-to-admit reaches 20%.",
      type: "performance",
      unitKey: "banjara",
      ownerId: "u-slm-dr",
      target: { kind: "specialty", key: "CARDIO", label: "Cardiology" },
      verification: "data",
      metric: { measure: "op_to_ip_pct", baseline: 16, target: 20 },
      checkDate: api.addDays(api.today(), 30),
      dueDate: api.addDays(api.today(), 14),
    });
    if (!p.ok) throw new Error(p.message);
    expect(p.duplicates.map((d: any) => d.actionId)).toContain("A-1002");
    expect(p.preview.warnings.join(" ")).toMatch(/A-1002/);
  });

  it("never reports an unknown as 0", async () => {
    const mal = load("u-uh-mal");
    const a = await mal.getAction("A-1006");
    expect(a.dataDay.complete).toBe(false);
    const pack = await load("u-ch").reviewPack();
    const na = pack.units.find((u: any) => !u.available);
    expect(na).toBeTruthy();
    expect(na.reason).toBeTruthy();
    expect(na.bottleneck).toBeUndefined();
  });

  it("reports changes since a cursor", async () => {
    const start = await api.changes(0);
    await devPost("/__dev/comment", {
      actionId: "A-1002",
      by: "u-ch",
      text: "Moved the review to Friday.",
    });
    const next = await api.changes(start.cursor);
    expect(next.changed).toEqual([
      expect.objectContaining({ actionId: "A-1002", updatedBy: "u-ch" }),
    ]);
  });
});

// --- am-journey-ui --- the journey pages' methods, pinned against the engine's real routes on the dev
// server's seeded journeys (scripts/action-mcp/ws-journey-seed.ts). Refs only; no patient id or phone.
describe("ws-api journeys over the engine routes", () => {
  const ref = (n: number) =>
    createHash("sha256")
      .update(`optout|SYN${String(n).padStart(6, "0")}`)
      .digest("hex")
      .slice(0, 40);
  const clean = (v: unknown) => expect(findPatientIdentifiers(v)).toEqual([]);
  beforeEach(async () => {
    await devPost("/__dev/reset");
  });

  it("lists the journeys in the viewer's units", async () => {
    const ban = await load().journeys();
    expect(ban.journeys.map((j: any) => j.journeyId)).toEqual([
      "J-0001",
      "J-0002",
      "J-0003",
      "J-0005",
    ]);
    expect(ban.journeys[0]).toMatchObject({
      status: "live",
      owner: "u-uh-ban",
      units: ["banjara"],
      stuck: { count: expect.any(Number) },
    });
    const hit = await load("u-uh-hit").journeys();
    expect(hit.journeys.map((j: any) => j.journeyId)).toEqual(["J-0004"]);
    expect(hit.journeys[0].pausedFor).toBe("auto_opt_out");
    const slm = await load("u-slm-dr").journeys();
    expect(slm).toMatchObject({ ok: false, code: "role_not_allowed" });
  });

  it("reads a journey: flow, counts per step, patients by ref, hand-offs and versions", async () => {
    const s = await load().journey("J-0001");
    expect(s.ok).toBe(true);
    expect(s.flow.start).toBe("hello");
    expect(s.flow.nodes.find((n: any) => n.id === "hello")).toMatchObject({
      kind: "message",
      template: "care_hello",
      buttons: ["yes", "no"],
    });
    expect(s.flow.edges).toContainEqual({
      from: "ask",
      to: "remind",
      kind: "no_reply",
    });
    expect(s.flow.edges).toContainEqual({
      from: "ask",
      to: "thanks",
      kind: "button",
      label: "yes",
    });
    expect(s.atStep.wait2).toBeGreaterThan(0);
    expect(s.counts).toEqual({
      messaged: expect.any(Number),
      holdout: expect.any(Number),
      open: expect.any(Number),
    });
    expect(s.approvedNow).toBe(true);
    expect(s.versions[0]).toMatchObject({
      version: 1,
      changed: expect.any(Array),
    });
    expect(s.handOffs[0]).toMatchObject({
      patientRef: expect.stringMatching(/^[a-f0-9]{40}$/),
      worklistItemId: expect.stringMatching(/^W-/),
      crmStatus: expect.any(String),
    });
    for (const p of s.patients) expect(p.patientRef).toMatch(/^[a-f0-9]{40}$/);
    clean(s);
    const other = await load("u-uh-hit").journey("J-0001");
    expect(other).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("names each validation failure's step", async () => {
    const v = await load().validateJourney("J-0003");
    expect(v.validation.ok).toBe(false);
    expect(v.validation.failures).toContainEqual(
      expect.objectContaining({ code: "template_not_approved", step: "hello" }),
    );
    expect(v.validation.failures).toContainEqual(
      expect.objectContaining({ code: "clinical_wording", phrase: "surgery" }),
    );
    expect(v.flow.nodes.length).toBeGreaterThan(0);
  });

  it("reads results for the messaged group and the holdout", async () => {
    const r = await load().journeyResults("J-0001");
    for (const g of ["messaged", "holdout"])
      expect(r[g]).toEqual({
        patients: expect.any(Number),
        messaged: expect.any(Number),
        replied: expect.any(Number),
        booked: expect.any(Number),
        admitted: expect.any(Number),
        admittedPct: expect.any(Number),
        optedOut: expect.any(Number),
      });
    expect(r.messaged.admitted).toBeGreaterThan(0);
    expect(typeof r.admittedPctDifference).toBe("number");
    expect(r.rates).toMatchObject({
      optOutPct: expect.any(Number),
      failurePct: expect.any(Number),
      tried: expect.any(Number),
    });
  });

  it("reads one conversation by ref, both directions, with no phone", async () => {
    const c = await load().conversation(ref(9));
    expect(c.ok).toBe(true);
    expect(c.messages.map((m: any) => m.direction)).toEqual(["out", "in"]);
    expect(c.messages[1]).toMatchObject({ kind: "button", choice: "no" });
    expect(c.messages[0]).toMatchObject({
      step: "hello",
      number: "patient",
      status: expect.any(String),
    });
    clean(c);
    const opted = await load().conversation(ref(13));
    expect(opted.messages.some((m: any) => m.optOut === "opt_out")).toBe(true);
    // An SLM sees only patients handed to them; marketing never reads conversations.
    expect(await load("u-mkt").conversation(ref(9))).toMatchObject({
      ok: false,
    });
    expect(await load().conversation("not-a-ref")).toMatchObject({
      ok: false,
      code: "invalid_ref",
    });
  });

  it("approves only as marketing, with consent, by preview then confirm", async () => {
    const uh = await load().previewJourney("J-0002", "approve", {
      consent: true,
    });
    expect(uh).toMatchObject({ ok: false, code: "role_not_allowed" });
    const mkt = load("u-mkt");
    const noConsent = await mkt.previewJourney("J-0002", "approve", {});
    expect(noConsent).toMatchObject({ ok: false, code: "consent_required" });
    const p = await mkt.previewJourney("J-0002", "approve", { consent: true });
    expect(p.ok).toBe(true);
    expect(p.proposed).toMatchObject({
      audienceSize: expect.any(Number),
      messaged: expect.any(Number),
      holdoutPct: expect.any(Number),
      consentConfirmed: true,
      cost: {
        templatesPerPatientAtMost: expect.any(Number),
        rupeesAtMost: expect.any(Number),
      },
    });
    expect(p.proposed.samples[0]).toMatchObject({
      step: "hello",
      text: expect.any(String),
    });
    expect(p.proposed.schedule).toContainEqual({ step: "ask", hours: 72 });
    clean(p);
    // No approval, no launch.
    const early = await load().previewJourney("J-0002", "launch");
    expect(early).toMatchObject({ ok: false, code: "not_approved" });
    const done = await mkt.confirm({ token: p.token, idempotencyKey: "j-a1" });
    expect(done.ok).toBe(true);
    expect((await load().journey("J-0002")).approvedNow).toBe(true);
    const launch = await load().previewJourney("J-0002", "launch");
    expect(launch).toMatchObject({
      ok: true,
      proposed: { status: "live", audienceSize: expect.any(Number) },
    });
  });

  it("pauses, resumes and stops by preview then confirm", async () => {
    const api = load();
    const p = await api.previewJourney("J-0001", "pause");
    expect(p).toMatchObject({
      ok: true,
      operation: "journey_pause",
      current: { status: "live" },
      proposed: { status: "paused" },
    });
    expect((await api.journey("J-0001")).journey.status).toBe("live");
    const r = await api.confirm({ token: p.token, idempotencyKey: "j-p1" });
    expect(r.ok).toBe(true);
    expect((await api.journey("J-0001")).journey).toMatchObject({
      status: "paused",
      pausedFor: "owner",
    });
    const stop = await api.previewJourney("J-0001", "stop");
    expect(stop.warnings.join(" ")).toMatch(/closes every patient/);
    // Only the owner, the approver or a process admin acts on a journey.
    const ch = await load("u-uh-hit").previewJourney("J-0004", "resume");
    expect(ch.ok).toBe(true);
    expect(await load("u-an").previewJourney("J-0001", "resume")).toMatchObject(
      { ok: false, code: "not_owner" },
    );
  });

  it("drafts a journey and previews an edit as a new version", async () => {
    const api = load();
    const s = await api.journey("J-0005");
    const spec = {
      name: "Neuro check-in",
      unitKeys: ["banjara"],
      audience: { kind: "cohort", segmentBy: "case_mix" },
      languages: ["en"],
      start: "a",
      steps: [
        {
          id: "a",
          kind: "message",
          text: { en: "Hello from CARE Hospitals." },
          template: { name: "care_hello", params: [] },
          next: "b",
        },
        { id: "b", kind: "closure", outcome: "completed" },
      ],
    };
    const d = await api.draftJourney(spec);
    expect(d).toMatchObject({ ok: true, status: "draft", version: 1 });
    expect(d.journeyId).toMatch(/^J-/);
    const e = await api.previewJourney("J-0005", "edit", { spec });
    expect(e).toMatchObject({
      ok: true,
      current: { version: s.journey.version },
      proposed: { version: s.journey.version + 1, needsApproval: true },
    });
    const bad = await api.previewJourney("J-0005", "edit", {
      spec: { ...spec, steps: spec.steps.slice(0, 1) },
    });
    expect(bad.ok).toBe(false);
  });

  it("reads the journey thresholds from the engine's settings", async () => {
    const t = await load().journeySettings();
    expect(t["journeys.auto_pause_opt_out_pct"]).toBe(5);
    expect(t["journeys.auto_pause_failure_pct"]).toBe(15);
    expect(t["journeys.auto_pause_min_sends"]).toBe(20);
    expect(t["journeys.handoff_due_hours"]).toBe(24);
    expect(Object.keys(t).every((k) => k.startsWith("journeys."))).toBe(true);
  });
});
// --- end am-journey-ui ---

// --- am-journey-gaps --- monitoring reads, templates and the library, call opt-outs, the clinical review
describe("ws-api journey gaps over the engine routes", () => {
  const ref = (n: number) =>
    createHash("sha256")
      .update(`optout|SYN${String(n).padStart(6, "0")}`)
      .digest("hex")
      .slice(0, 40);
  const clean = (v: unknown) => expect(findPatientIdentifiers(v)).toEqual([]);
  beforeEach(async () => {
    await devPost("/__dev/reset");
  });

  it("list rows carry counts and rates; non-responders, choices and the weekly review read in full", async () => {
    const api = load();
    const list = await api.journeys();
    expect(list.journeys[0]).toMatchObject({
      counts: { messaged: expect.any(Number), open: expect.any(Number) },
      rates: { optOutPct: expect.any(Number) },
    });
    const nr = await api.journeyNonResponders("J-0001");
    clean(nr);
    expect(nr).toMatchObject({ ok: true, byStep: expect.any(Array) });
    expect(nr.refs.every((r: string) => /^[a-f0-9]{40}$/.test(r))).toBe(true);
    const ch = await api.journeyChoices("J-0001");
    clean(ch);
    expect(ch.choices).toContainEqual(
      expect.objectContaining({ button: "yes", patients: expect.any(Number) }),
    );
    const wk = await api.journeyWeekly();
    clean(wk);
    expect(wk.journeys.map((j: any) => j.journeyId)).toContain("J-0001");
    const st = await api.journey("J-0001");
    expect(st.spec).toMatchObject({ start: expect.any(String) });
    expect(st.allowed).toEqual(expect.arrayContaining(["pause"]));
  });

  it("templates with status and the journeys using them; the library drafts for a unit", async () => {
    const t = await load("u-md-ban").journeyTemplates();
    expect(t).toMatchObject({ ok: true, available: true, prefix: "patient" });
    expect(t.templates).toHaveLength(8);
    expect(t.library.map((x: any) => x.playbook)).toContain("F9");
    const d = await load().draftFromLibrary({
      id: "untouched-lead",
      unit: "banjara",
      unitLabel: "Banjara Hills",
    });
    expect(d).toMatchObject({ ok: true, status: "draft" });
    const t2 = await load().journeyTemplates();
    const used = t2.templates.find(
      (x: any) => x.metaName === "patient_advice_followup",
    );
    expect(used.usedBy.map((u: any) => u.journeyId)).toContain(d.journeyId);
    const f9 = await load().draftFromLibrary({
      id: "appointment-reminder",
      unit: "banjara",
      unitLabel: "Banjara Hills",
    });
    expect(f9).toMatchObject({ ok: false, code: "not_available" });
    const mkt = await load("u-mkt").draftFromLibrary({
      id: "untouched-lead",
      unit: "banjara",
      unitLabel: "Banjara Hills",
    });
    expect(mkt.ok).toBe(false);
  });

  it("an opt-out given on a call: status by ref, preview then confirm; an SLM only for their own", async () => {
    const api = load();
    expect(await api.optOuts(ref(13))).toMatchObject({ optedOut: true });
    expect(await api.optOuts(ref(3))).toMatchObject({ optedOut: false });
    const counts = await api.optOuts();
    clean(counts);
    expect(counts.register.optedOut).toBeGreaterThan(0);
    const p = await api.previewCallOptOut(ref(3));
    expect(p).toMatchObject({ ok: true, proposed: { source: "call" } });
    const done = await api.confirm({ token: p.token, idempotencyKey: "oo-1" });
    expect(done.ok).toBe(true);
    expect(await api.optOuts(ref(3))).toMatchObject({ optedOut: true });
    const slm = load("u-slm-is");
    expect(await slm.previewCallOptOut(ref(4))).toMatchObject({ ok: false });
  });

  it("a clinical reviewer reviews a new clinical cohort before marketing can approve", async () => {
    const d = await load().draftJourney({
      name: "Neuro cohort",
      unitKeys: ["banjara"],
      audience: {
        kind: "cohort",
        segmentBy: "case_mix",
        specialties: ["Neuro"],
      },
      languages: ["en"],
      start: "hello",
      steps: [
        {
          id: "hello",
          kind: "message",
          text: { en: "Hello from CARE Hospitals. A short note for you." },
          template: { name: "care_hello", params: [] },
          next: "done",
        },
        { id: "done", kind: "closure", outcome: "completed" },
      ],
    });
    expect(d.ok).toBe(true);
    const id = d.journeyId;
    const s = await load("u-md-ban").journey(id);
    expect(s.clinicalReview).toMatchObject({ required: true, review: null });
    expect(s.allowed).toEqual(["review"]);
    expect(await load().previewJourney(id, "review")).toMatchObject({
      ok: false,
    });
    const p = await load("u-md-ban").previewJourney(id, "review");
    expect(p).toMatchObject({ ok: true, proposed: { specialties: ["Neuro"] } });
    const done = await load("u-md-ban").confirm({
      token: p.token,
      idempotencyKey: "rv-1",
    });
    expect(done.ok).toBe(true);
    expect((await load().journey(id)).clinicalReview.review).toMatchObject({
      by: "u-md-ban",
    });
  });
});
// --- end am-journey-gaps ---

describe("workspace scripts", () => {
  const files = readdirSync(dir).filter((f) => /^ws-.*\.js$/.test(f));

  it("never write HTML strings", () => {
    expect(files.length).toBeGreaterThanOrEqual(12);
    for (const f of files) {
      const text = readFileSync(new URL(f, dir), "utf8");
      expect(text, f).not.toMatch(
        /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write/,
      );
    }
  });

  it("carry no patient identifier fields", () => {
    for (const f of files) {
      const text = readFileSync(new URL(f, dir), "utf8");
      expect(text, f).not.toMatch(
        /\b(patient_?name|patientName|uhid|mobile_?no|phone_?number|aadhaar)\b/i,
      );
    }
  });
});
