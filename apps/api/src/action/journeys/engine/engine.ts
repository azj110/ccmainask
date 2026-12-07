/**
 * The journey engine (lane am-journey-engine): drafts, checks, tests, approves and runs patient journeys.
 *
 * - Ops: draft, validate, test, approve, launch, pause, resume, edit, stop; reads: list, status (the flow with
 *   counts and a status per patient), results (per group), the conversation log. Role, scope and the
 *   preview -> confirm tokens are tools.ts's; this file applies what was confirmed.
 * - The step runner runs due steps: a message (free text inside the reply window, else its template; quiet
 *   hours and the per-patient caps make it wait), a wait or choice that ran out (the no-reply rule), a hand-off,
 *   a closure. Every message goes through the patient sender with a key made of the journey, patient, version,
 *   step and step count, so a step never sends twice; an opted-out patient is never messaged; a paused journey
 *   sends nothing (its queued messages are taken out of the patient queue).
 * - Replies: a button moves the patient to its option; free text is sorted (replies.ts); emergency words send
 *   the hospital's number and raise an urgent hand-off.
 * - The daily pass: converted patients leave (complete data days only), the stuck check, trigger enrolment.
 *   Auto-pause runs after every runner pass.
 *
 * Patient IDs stay inside: answers, logs, notices and the locked record carry the hashed ref only.
 */
import { createHash, randomBytes } from "node:crypto";
import type { LockedRecord, Notify, Principal } from "../../contracts.js";
import type { Db } from "../../../octa/platform/store.js";
import type { SettingsReader } from "../../review/settings-defs.js";
import { recordSafely } from "../../audit/locked-record.js";
import { addDays, istDay } from "../../settings/calendar.js";
import type { AudienceDefinition } from "../audience.js";
import {
  PATIENT_SEND_KEYS,
  patientMessageKey,
  type PatientContent,
  type PatientMessage,
  type PatientSender,
} from "../journey-send.js";
import {
  onPatientInbound,
  patientHash,
  recordCallOptOut,
  type OptOutRegister,
  type PatientInbound,
} from "../optout.js";
import {
  JOURNEY_KEYS,
  journeyNumber,
  journeyOn,
  journeySetting,
  journeyWords,
} from "../settings-defs.js";
import {
  edgesOf,
  stepsById,
  type Closure,
  type ConversationEntry,
  type Enrolment,
  type Group,
  type Intent,
  type Journey,
  type JourneySpec,
  type JourneyVersion,
  type MessageStep,
  type Step,
} from "./model.js";
import { cleanReply, sortReply } from "./replies.js";
import { ENGINE_KEYS, HOLDING_LINES } from "./settings-defs.js";
import { JourneyStore, type HandOffRecord } from "./store.js";
import { validateSpec, type ValidationResult } from "./validate.js";
// --- am-journey-gaps --- monitoring reads, templates, the clinical lead's review, call opt-outs
import {
  REVIEW_ROLES,
  ReviewStore,
  cohortKey,
  isClinicalCohort,
  reviewWordingHash,
} from "./clinical-review.js";
import type { JourneyTemplate } from "./library.js";
import {
  choiceAnalysis,
  listStats,
  nonResponders,
  weeklyReview,
} from "./monitor.js";
// --- end am-journey-gaps ---

// ---------------------------------------------------------------- ports

/** The audience, unit by unit (members are patient IDs: server only). */
export type AudiencePort = (
  unitKeys: readonly string[],
  def: AudienceDefinition,
) => Promise<
  | {
      ok: true;
      byUnit: { unitKey: string; members: string[] }[];
      from: string;
      to: string;
      /** am-journey-gaps (C-J2): patients left out, by exclusion, summed over the units. */
      excluded?: Record<string, number>;
    }
  | { ok: false; reason: string }
>;

/** Patients Command Center's complete-day data shows as converted (admitted); null when the day is not complete. */
export type ConversionPort = (
  unitKey: string,
  patientIds: readonly string[],
  from: string,
) => Promise<ReadonlySet<string> | null>;

export interface HandOffRequest {
  journeyId: string;
  unitKey: string;
  patientId: string;
  ref: string;
  urgent: boolean;
  reason: string;
  /** The conversation so far, numbers masked. */
  conversation: string;
  /** The call task's due day. */
  due: string;
}
export type HandOffPort = (h: HandOffRequest) => Promise<{
  worklistItemId: string | null;
  slmId: string | null;
  crmStatus: string | null;
  note: string | null;
}>;

export interface EngineDeps {
  db: Db;
  table: string;
  now: () => Date;
  settings: SettingsReader;
  sender: PatientSender;
  register: OptOutRegister;
  templateApproved: (name: string) => Promise<boolean>;
  audience: AudiencePort;
  conversions: ConversionPort;
  handOff: HandOffPort;
  notify: Notify;
  lockedRecord?: LockedRecord;
  newId?: () => string;
  log?: (e: Record<string, unknown>) => void;
  // --- am-journey-gaps ---
  /** Every template in the WhatsApp templates store (wording and status); null when it cannot be read. */
  templates?: () => Promise<JourneyTemplate[] | null>;
  // --- end am-journey-gaps ---
}

// ---------------------------------------------------------------- helpers

const sha = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");

/** What an approval covers: the wording (texts, templates, labels), languages and audience. Timings are not. */
export function wordingHash(spec: JourneySpec): string {
  return sha({
    languages: spec.languages,
    audience: spec.audience,
    units: spec.unitKeys,
    messages: spec.steps
      .filter((s): s is MessageStep => s.kind === "message")
      .map((s) => ({
        id: s.id,
        text: s.text,
        template: s.template ?? null,
        buttons: s.buttons ?? [],
      })),
  }).slice(0, 32);
}

/** Steps whose content or links changed between two versions (an edit applies to patients before them). */
export function changedSteps(a: JourneySpec, b: JourneySpec): string[] {
  const before = stepsById(a);
  return b.steps
    .filter((s) => sha(before.get(s.id) ?? null) !== sha(s))
    .map((s) => s.id)
    .sort();
}

/** Test enrolments live under `<journeyId>~t<n>`. */
export const baseJourneyId = (id: string) => id.split("~")[0]!;

const inHoldout = (journeyId: string, ref: string, pct: number) =>
  parseInt(sha(["holdout", journeyId, ref]).slice(0, 8), 16) % 100 < pct;

const istHour = (at: Date) =>
  new Date(at.getTime() + 330 * 60_000).getUTCHours();
const istAt = (day: string, hour: number) =>
  new Date(`${day}T${String(hour).padStart(2, "0")}:00:00+05:30`);

/** The flow a page draws: nodes and edges, with a short label per node. */
export function flowOf(spec: JourneySpec) {
  const lang = spec.languages[0]!;
  const short = (s: string) => (s.length > 80 ? `${s.slice(0, 77)}...` : s);
  return {
    start: spec.start,
    nodes: spec.steps.map((s) => ({
      id: s.id,
      kind: s.kind,
      label:
        s.kind === "message"
          ? short(s.text[lang] ?? "")
          : s.kind === "closure"
            ? s.outcome
            : s.kind === "handoff"
              ? "Hand off to the SLM"
              : `${s.hours} h`,
      ...(s.kind === "message" && s.template
        ? { template: s.template.name }
        : {}),
      ...(s.kind === "message" && s.buttons
        ? { buttons: s.buttons.map((b) => b.id) }
        : {}),
      ...(s.kind === "wait" || s.kind === "choice" ? { hours: s.hours } : {}),
      ...(s.kind === "closure" ? { outcome: s.outcome } : {}),
    })),
    edges: [
      ...spec.steps.flatMap((s) =>
        edgesOf(s).map((e) => ({
          from: s.id,
          to: e.to,
          kind: e.kind,
          ...(s.kind === "choice" && e.kind === "button"
            ? { label: s.options.find((o) => o.next === e.to)?.button }
            : {}),
        })),
      ),
      ...Object.entries(spec.intents ?? {}).map(([intent, to]) => ({
        from: "reply",
        to: to!,
        kind: "intent" as const,
        label: intent,
      })),
    ],
  };
}
export type Flow = ReturnType<typeof flowOf>;

export type Outcome =
  | { ok: true; [k: string]: unknown }
  | { ok: false; code: string; message: string; [k: string]: unknown };
const no = (code: string, message: string, extra: object = {}): Outcome => ({
  ok: false,
  code,
  message,
  ...extra,
});

// ---------------------------------------------------------------- the engine

export function journeyEngine(d: EngineDeps) {
  const store = new JourneyStore(d.db, d.table);
  const log =
    d.log ??
    ((e: Record<string, unknown>) =>
      console.log(JSON.stringify({ event: "journey_engine", ...e })));
  const lock = recordSafely(d.lockedRecord);
  const iso = () => d.now().toISOString();
  const today = () => istDay(d.now());
  const num = (k: string) => journeyNumber(d.settings, k, today());
  const newId =
    d.newId ?? (() => `J-${randomBytes(4).toString("hex").toUpperCase()}`);

  async function unitSetting(key: string, unitKey: string): Promise<string> {
    try {
      const u = await d.settings.get(key, unitKey, today());
      if (u) return String(u.value);
    } catch {
      log({ status: "setting_unreadable", key });
    }
    return String(await journeySetting(d.settings, key, today()));
  }

  // ---------------------------------------------------------------- validation

  async function validate(spec: JourneySpec): Promise<ValidationResult> {
    const names = [
      ...new Set(
        spec.steps.flatMap((s) =>
          s.kind === "message" && s.template ? [s.template.name] : [],
        ),
      ),
    ];
    const approved = new Set<string>();
    for (const n of names) if (await d.templateApproved(n)) approved.add(n);
    const w = (k: string) => journeyWords(d.settings, k, today());
    const r = validateSpec(spec, {
      replyWindowHours: await num(ENGINE_KEYS.replyWindowHours),
      maxLengthDays: await num(ENGINE_KEYS.maxLengthDays),
      maxSteps: await num(ENGINE_KEYS.maxSteps),
      blockedClinical: await w(ENGINE_KEYS.blockedClinical),
      blockedAdvice: await w(ENGINE_KEYS.blockedAdvice),
      templateApproved: (n) => approved.has(n),
    });
    // --- am-journey-gaps --- Flow 3.6: a clinical cohort's wording is reviewed once before approval
    if ((await reviewNeeded(spec)) && !(await reviews.find(spec))) {
      r.failures.push({
        code: "clinical_review_required",
        step: null,
        message:
          "This audience is a clinical cohort (it names specialties), so a clinical lead or the medical director must review the wording once before it can be approved or launched.",
      });
      r.ok = false;
    }
    // --- end am-journey-gaps ---
    return r;
  }

  // --- am-journey-gaps ---
  const reviews = new ReviewStore(d.db, d.table);
  async function reviewNeeded(spec: JourneySpec): Promise<boolean> {
    return (
      isClinicalCohort(spec) &&
      (await journeyOn(d.settings, ENGINE_KEYS.clinicalReview, today()))
    );
  }
  /** Validation for a test run or an edit: everything but the clinical review, which approval needs. */
  async function validateForTest(spec: JourneySpec): Promise<ValidationResult> {
    const v = await validate(spec);
    const failures = v.failures.filter(
      (f) => f.code !== "clinical_review_required",
    );
    return { ...v, failures, ok: failures.length === 0 };
  }
  // --- end am-journey-gaps ---

  async function current(
    journeyId: string,
  ): Promise<{ j: Journey; v: JourneyVersion } | null> {
    const j = await store.journey(journeyId);
    if (!j) return null;
    const v = await store.version(journeyId, j.version);
    return v ? { j, v } : null;
  }

  /** Whether the journey's current version holds a current approval (US-3.8, 3.9). */
  const approvedNow = (j: Journey, v: JourneyVersion) =>
    !!j.approval &&
    j.approval.wordingHash === wordingHash(v.spec) &&
    j.status !== "stopped";

  async function isApproved(journeyId: string): Promise<boolean> {
    const c = await current(baseJourneyId(journeyId));
    return !!c && approvedNow(c.j, c.v);
  }

  // ---------------------------------------------------------------- draft and edit

  async function draft(p: Principal, spec: JourneySpec) {
    const journeyId = newId();
    const at = iso();
    const j: Journey = {
      journeyId,
      name: spec.name,
      ownerId: p.userId,
      unitKeys: [...spec.unitKeys],
      status: "draft",
      version: 1,
      approval: null,
      launchedAt: null,
      pausedFor: null,
      audienceFrom: null,
      audienceTo: null,
      stuck: null,
      updatedAt: at,
      rev: 1,
    };
    const v: JourneyVersion = {
      journeyId,
      version: 1,
      spec,
      createdBy: p.userId,
      createdAt: at,
      changed: spec.steps.map((s) => s.id),
      testedAt: null,
    };
    if (!(await store.create(j, v))) throw new Error("journey id collision");
    log({ status: "drafted", journeyId, steps: spec.steps.length });
    return { journey: j, flow: flowOf(spec), validation: await validate(spec) };
  }

  /** US-3.21: a new version; patients who have not reached a changed step move to it, the rest stay pinned. */
  async function applyEdit(
    p: Principal,
    journeyId: string,
    fromVersion: number,
    spec: JourneySpec,
  ): Promise<Outcome> {
    const c = await current(journeyId);
    if (!c) return no("not_found", "No such journey.");
    if (c.j.version !== fromVersion)
      return no("conflict", "The journey changed since the preview.");
    if (c.j.status === "stopped")
      return no("stopped", "A stopped journey cannot be edited.");
    const check = await validateForTest(spec);
    if (!check.ok)
      return no("invalid", "The edit does not pass validation.", {
        failures: check.failures,
      });
    const changed = changedSteps(c.v.spec, spec);
    const v: JourneyVersion = {
      journeyId,
      version: c.j.version + 1,
      spec,
      createdBy: p.userId,
      createdAt: iso(),
      changed,
      testedAt: null,
    };
    const wordingChanged = wordingHash(spec) !== wordingHash(c.v.spec);
    const after: Journey = {
      ...c.j,
      name: spec.name,
      version: v.version,
      status: wordingChanged && c.j.status === "live" ? "paused" : c.j.status,
      pausedFor:
        wordingChanged && c.j.status === "live"
          ? "awaiting_approval"
          : c.j.pausedFor,
      updatedAt: iso(),
    };
    const saved = await store.save(c.j, after, { v, isNew: true });
    if (!saved) return no("conflict", "The journey changed since the preview.");
    if (saved.status === "paused") await unqueue(journeyId);
    // Re-pin: only patients who have not reached a changed step, and whose step exists in the new version.
    const ids = new Set(spec.steps.map((s) => s.id));
    let moved = 0;
    let kept = 0;
    for (const e of await store.enrolments(journeyId)) {
      if (e.closure || e.group !== "messaged") continue;
      const reached = [...e.visited, e.stepId].some((s) => changed.includes(s));
      if (reached || !ids.has(e.stepId)) {
        kept++;
        continue;
      }
      if (await store.saveEnrolment(e, { ...e, version: v.version })) moved++;
    }
    await lock({
      at: iso(),
      kind: "write",
      actor: p.userId,
      ref: `journey:${journeyId}`,
      detail: {
        op: "edit",
        version: v.version,
        changed: changed.join(","),
        needsApproval: wordingChanged,
        moved,
        kept,
      },
    });
    return {
      ok: true,
      journeyId,
      version: v.version,
      changed,
      needsApproval: wordingChanged,
      status: saved.status,
      moved,
      kept,
    };
  }

  // ---------------------------------------------------------------- approval facts and approve

  /** What the approver sees: audience size, sample messages, schedule and cost. */
  async function approvalFacts(journeyId: string): Promise<Outcome> {
    const c = await current(journeyId);
    if (!c) return no("not_found", "No such journey.");
    const check = await validate(c.v.spec);
    if (!check.ok)
      return no("invalid", "The journey does not pass validation.", {
        failures: check.failures,
      });
    if (
      (await journeyOn(d.settings, ENGINE_KEYS.requireTest, today())) &&
      !c.v.testedAt
    )
      return no(
        "test_first",
        "Run a test on the test numbers before approval.",
      );
    const a = await d.audience(c.j.unitKeys, c.v.spec.audience);
    if (!a.ok) return no("audience_unavailable", a.reason);
    const size = a.byUnit.reduce((n, u) => n + u.members.length, 0);
    const max = await num(ENGINE_KEYS.maxAudience);
    if (size > max)
      return no(
        "audience_too_large",
        `The audience is ${size} patients; one approval covers at most ${max}. Split the journey.`,
        { audienceSize: size },
      );
    const holdoutPct = await num(ENGINE_KEYS.holdoutPct);
    const spec = c.v.spec;
    const lang = spec.languages[0]!;
    const review = (await reviewNeeded(spec)) ? await reviews.find(spec) : null;
    const byId = stepsById(spec);
    // Templates on the path of a patient who never replies: the most conversations one patient can cost.
    let templates = 0;
    const seen = new Set<string>();
    for (let s = byId.get(spec.start); s && !seen.has(s.id); ) {
      seen.add(s.id);
      if (s.kind === "message" && s.template) templates++;
      const nextId: string | null =
        s.kind === "choice" ? s.noReply : s.kind === "closure" ? null : s.next;
      s = nextId ? byId.get(nextId) : undefined;
    }
    const messaged = Math.round((size * (100 - holdoutPct)) / 100);
    const paise = await num(ENGINE_KEYS.templateCostPaise);
    return {
      ok: true,
      journeyId,
      version: c.j.version,
      wordingHash: wordingHash(spec),
      audienceSize: size,
      holdoutPct,
      messaged,
      samples: spec.steps
        .filter((s): s is MessageStep => s.kind === "message")
        .map((s) => ({
          step: s.id,
          text: s.text[lang],
          template: s.template?.name ?? null,
          buttons: (s.buttons ?? []).map((b) => b.label[lang]),
          // --- am-journey-gaps --- C-J3: the wording in every language
          byLanguage: Object.fromEntries(
            spec.languages.map((l) => [
              l,
              {
                text: s.text[l] ?? null,
                buttons: (s.buttons ?? []).map((b) => b.label[l] ?? null),
              },
            ]),
          ),
          // --- end am-journey-gaps ---
        })),
      // --- am-journey-gaps --- C-J2: who the audience leaves out; Flow 3.6: the clinical lead's review
      languages: spec.languages,
      excluded: a.excluded ?? null,
      clinicalReview: review
        ? { by: review.by, role: review.role, at: review.at }
        : null,
      // --- end am-journey-gaps ---
      schedule: spec.steps
        .filter((s) => s.kind === "wait" || s.kind === "choice")
        .map((s) => ({
          step: s.id,
          hours: (s as { hours: number }).hours,
        })),
      longestDays: Math.round(check.longestHours / 24),
      cost: {
        templatesPerPatientAtMost: templates,
        rupeesAtMost: Math.round((messaged * templates * paise) / 100),
      },
    };
  }

  async function applyApprove(
    p: Principal,
    journeyId: string,
    expect: { version: number; wordingHash: string; audienceSize: number },
  ): Promise<Outcome> {
    const c = await current(journeyId);
    if (!c) return no("not_found", "No such journey.");
    if (
      c.j.version !== expect.version ||
      wordingHash(c.v.spec) !== expect.wordingHash
    )
      return no("conflict", "The journey changed since the preview.");
    const approval = {
      by: p.userId,
      at: iso(),
      version: c.j.version,
      wordingHash: expect.wordingHash,
      audienceSize: expect.audienceSize,
      consentConfirmed: true as const,
    };
    const saved = await store.save(c.j, {
      ...c.j,
      approval,
      updatedAt: iso(),
    });
    if (!saved) return no("conflict", "The journey changed since the preview.");
    await lock({
      at: iso(),
      kind: "approval",
      actor: p.userId,
      ref: `journey:${journeyId}`,
      detail: {
        version: approval.version,
        audienceSize: approval.audienceSize,
        consentConfirmed: true,
        wordingHash: approval.wordingHash,
      },
    });
    log({ status: "approved", journeyId, version: approval.version });
    return { ok: true, journeyId, approval };
  }

  // ---------------------------------------------------------------- enrolment

  function newEnrolment(
    journeyId: string,
    patientId: string,
    unitKey: string,
    group: Group,
    v: JourneyVersion,
  ): Enrolment {
    const at = iso();
    const holdout = group === "holdout";
    return {
      journeyId,
      patientId,
      ref: patientHash(patientId),
      unitKey,
      group,
      version: v.version,
      stepId: v.spec.start,
      dueAt: holdout ? null : at,
      closure: null,
      closedAt: null,
      visited: [],
      seq: 0,
      awaiting: null,
      lastInboundAt: null,
      lastChoice: null,
      converted: null,
      sent: 0,
      failed: 0,
      enrolledAt: at,
      rev: 1,
    };
  }

  /** Enrols an audience with the holdout split; returns counts. A patient already enrolled is skipped. */
  async function enrolAudience(
    j: Journey,
    v: JourneyVersion,
    byUnit: { unitKey: string; members: string[] }[],
    room: number,
  ) {
    const pct = await num(ENGINE_KEYS.holdoutPct);
    let messaged = 0;
    let holdout = 0;
    for (const u of byUnit)
      for (const id of u.members) {
        if (messaged + holdout >= room) break;
        const group: Group = inHoldout(j.journeyId, patientHash(id), pct)
          ? "holdout"
          : "messaged";
        if (
          await store.enrol(newEnrolment(j.journeyId, id, u.unitKey, group, v))
        ) {
          if (group === "holdout") holdout++;
          else messaged++;
        }
      }
    return { messaged, holdout };
  }

  async function launchFacts(journeyId: string): Promise<Outcome> {
    const c = await current(journeyId);
    if (!c) return no("not_found", "No such journey.");
    if (c.j.status !== "draft")
      return no(
        "not_draft",
        c.j.status === "paused"
          ? "The journey is paused: resume it instead."
          : `The journey is ${c.j.status}.`,
      );
    if (!approvedNow(c.j, c.v))
      return no(
        "not_approved",
        "The journey has no current approval, so it cannot be launched.",
      );
    // --- am-journey-gaps --- Flow 3.6: never the first launch to a clinical cohort without the review
    if ((await reviewNeeded(c.v.spec)) && !(await reviews.find(c.v.spec)))
      return no(
        "clinical_review_required",
        "A clinical lead or the medical director must review this cohort's wording before launch.",
      );
    // --- end am-journey-gaps ---
    const a = await d.audience(c.j.unitKeys, c.v.spec.audience);
    if (!a.ok) return no("audience_unavailable", a.reason);
    const size = a.byUnit.reduce((n, u) => n + u.members.length, 0);
    const tol = await num(ENGINE_KEYS.launchTolerancePct);
    const allowed = Math.floor(
      (c.j.approval!.audienceSize * (100 + tol)) / 100,
    );
    if (size > allowed)
      return no(
        "audience_grew",
        `The audience grew to ${size} patients, past the ${allowed} the approval covers. Approve it again.`,
      );
    return { ok: true, journeyId, version: c.j.version, audienceSize: size };
  }

  async function applyLaunch(
    p: Principal,
    journeyId: string,
  ): Promise<Outcome> {
    const f = await launchFacts(journeyId);
    if (!f.ok) return f;
    const c = (await current(journeyId))!;
    const a = await d.audience(c.j.unitKeys, c.v.spec.audience);
    if (!a.ok) return no("audience_unavailable", a.reason);
    const saved = await store.save(c.j, {
      ...c.j,
      status: "live",
      launchedAt: iso(),
      pausedFor: null,
      audienceFrom: a.from,
      audienceTo: a.to,
      updatedAt: iso(),
    });
    if (!saved) return no("conflict", "The journey changed since the preview.");
    const counts = await enrolAudience(
      saved,
      c.v,
      a.byUnit,
      Math.floor(
        (c.j.approval!.audienceSize *
          (100 + (await num(ENGINE_KEYS.launchTolerancePct)))) /
          100,
      ),
    );
    await lock({
      at: iso(),
      kind: "write",
      actor: p.userId,
      ref: `journey:${journeyId}`,
      detail: { op: "launch", version: c.j.version, ...counts },
    });
    log({ status: "launched", journeyId, ...counts });
    return { ok: true, journeyId, status: "live", ...counts };
  }

  // ---------------------------------------------------------------- pause, resume, stop

  /** Takes this journey's messages out of the patient queue, so nothing it queued goes while it is paused. */
  async function unqueue(journeyId: string): Promise<number> {
    let n = 0;
    let cursor: string | undefined;
    do {
      const page = await d.db.query(d.table, PATIENT_SEND_KEYS.queue, {
        limit: 500,
        ...(cursor ? { cursor } : {}),
      });
      for (const i of page.items) {
        const m = i.message as PatientMessage | undefined;
        if (m && baseJourneyId(m.ref.journeyId) === journeyId) {
          await d.db.delete(d.table, PATIENT_SEND_KEYS.queue, i.sk);
          n++;
        }
      }
      cursor = page.cursor;
    } while (cursor);
    return n;
  }

  async function setStatus(
    actor: string,
    journeyId: string,
    to: "paused" | "live" | "stopped",
    why: string,
  ): Promise<Outcome> {
    const c = await current(journeyId);
    if (!c) return no("not_found", "No such journey.");
    const from = c.j.status;
    const allowed =
      (to === "paused" && from === "live") ||
      (to === "live" && from === "paused") ||
      (to === "stopped" && from !== "stopped");
    if (!allowed) return no("invalid_transition", `The journey is ${from}.`);
    if (to === "live" && !approvedNow(c.j, c.v))
      return no(
        "not_approved",
        "This version has no current approval, so it cannot run.",
      );
    const saved = await store.save(c.j, {
      ...c.j,
      status: to,
      pausedFor: to === "paused" ? why : null,
      updatedAt: iso(),
    });
    if (!saved) return no("conflict", "The journey changed since the preview.");
    const unqueued = to === "live" ? 0 : await unqueue(journeyId);
    let closed = 0;
    if (to === "stopped")
      for (const e of await store.enrolments(journeyId))
        if (!e.closure && (await close(e, "stopped"))) closed++;
    await lock({
      at: iso(),
      kind: "write",
      actor,
      ref: `journey:${journeyId}`,
      detail: { op: to, reason: why, unqueued, closed },
    });
    log({ status: to, journeyId, reason: why, unqueued, closed });
    return { ok: true, journeyId, status: to, unqueued, closed };
  }

  // ---------------------------------------------------------------- test run (US-3.7)

  async function applyTest(p: Principal, journeyId: string): Promise<Outcome> {
    const c = await current(journeyId);
    if (!c) return no("not_found", "No such journey.");
    const check = await validateForTest(c.v.spec);
    if (!check.ok)
      return no("invalid", "The journey does not pass validation.", {
        failures: check.failures,
      });
    const ids = (await journeyWords(d.settings, ENGINE_KEYS.testIds, today()))
      .map((x) => x.toUpperCase())
      .filter((x) => x !== "NONE"); // the best practice: no test contacts registered yet
    if (!ids.length)
      return no(
        "no_test_numbers",
        "No test numbers are registered (setting journeys.test_patient_ids).",
      );
    const runId = `${journeyId}~t${randomBytes(3).toString("hex")}`;
    let enrolled = 0;
    for (const id of ids) {
      const e = newEnrolment(runId, id, c.j.unitKeys[0]!, "test", c.v);
      if (await store.enrol(e)) {
        enrolled++;
        await step(e);
      }
    }
    await store.save(
      c.j,
      { ...c.j, updatedAt: iso() },
      {
        v: { ...c.v, testedAt: iso() },
        isNew: false,
      },
    );
    await lock({
      at: iso(),
      kind: "send",
      actor: p.userId,
      ref: `journey:${journeyId}`,
      detail: { op: "test", version: c.j.version, testRun: runId, enrolled },
    });
    return { ok: true, journeyId, testRun: runId, enrolled };
  }

  // ---------------------------------------------------------------- closing and advancing

  async function save(
    e: Enrolment,
    after: Omit<Enrolment, "rev">,
  ): Promise<Enrolment | null> {
    return store.saveEnrolment(e, after);
  }

  async function close(
    e: Enrolment,
    closure: Closure,
  ): Promise<Enrolment | null> {
    const r = await save(e, {
      ...e,
      closure,
      closedAt: iso(),
      dueAt: null,
      awaiting: null,
    });
    if (r) log({ status: "closed", journeyId: e.journeyId, closure });
    return r;
  }

  async function stepOf(
    e: Enrolment,
  ): Promise<{ spec: JourneySpec; s: Step | undefined } | null> {
    const v = await store.version(baseJourneyId(e.journeyId), e.version);
    return v ? { spec: v.spec, s: stepsById(v.spec).get(e.stepId) } : null;
  }

  /** Moves the patient to `to`; a wait or a choice starts its clock now (test runs: shortened). */
  async function advance(
    e: Enrolment,
    spec: JourneySpec,
    to: string,
    extra: Partial<Enrolment> = {},
  ): Promise<Enrolment | null> {
    const s = stepsById(spec).get(to);
    let dueAt = iso();
    if (s && (s.kind === "wait" || s.kind === "choice")) {
      const ms =
        e.group === "test"
          ? (await num(ENGINE_KEYS.testWaitMinutes)) * 60_000
          : s.hours * 3_600_000;
      dueAt = new Date(d.now().getTime() + ms).toISOString();
    }
    return save(e, {
      ...e,
      ...extra,
      stepId: to,
      visited: [...e.visited, e.stepId],
      seq: e.seq + 1,
      dueAt,
      awaiting: null,
    });
  }

  async function logEntry(e: Enrolment, c: Partial<ConversationEntry>) {
    await store.log(e.ref, {
      at: iso(),
      dir: "out",
      journeyId: e.journeyId,
      stepId: e.stepId,
      version: e.version,
      number: "patient",
      kind: "system",
      status: "",
      text: null,
      choice: null,
      intent: null,
      optOut: null,
      ...c,
    });
  }

  /** The conversation so far as text for an SLM: the patient's words with numbers masked. */
  async function transcript(ref: string): Promise<string> {
    return (await store.conversation(ref))
      .filter((c) => c.text || c.choice)
      .slice(-20)
      .map(
        (c) =>
          `${c.at.slice(0, 16).replace("T", " ")} ${c.dir === "in" ? "Patient" : "CARE"}: ${c.text ?? `tapped ${c.choice}`}`,
      )
      .join("\n");
  }

  async function handOff(
    e: Enrolment,
    reason: string,
    urgent: boolean,
  ): Promise<HandOffRecord> {
    const at = iso();
    const due = istDay(
      new Date(
        d.now().getTime() +
          (urgent ? 0 : (await num(ENGINE_KEYS.handoffDueHours)) * 3_600_000),
      ),
    );
    const conversation = await transcript(e.ref);
    const base: HandOffRecord = {
      journeyId: e.journeyId,
      ref: e.ref,
      unitKey: e.unitKey,
      at,
      urgent,
      reason,
      worklistItemId: null,
      slmId: null,
      crmStatus: null,
      conversation,
      note: null,
    };
    let rec: HandOffRecord;
    if (e.group === "test") rec = { ...base, note: "test run: no SLM task" };
    else
      try {
        rec = {
          ...base,
          ...(await d.handOff({
            journeyId: e.journeyId,
            unitKey: e.unitKey,
            patientId: e.patientId,
            ref: e.ref,
            urgent,
            reason,
            conversation,
            due,
          })),
        };
      } catch {
        rec = { ...base, note: "hand-off failed; listed for the owner" };
        log({ status: "handoff_failed", journeyId: e.journeyId });
      }
    await store.putHandOff(rec);
    await logEntry(e, {
      kind: "system",
      status: urgent ? "urgent_handoff" : "handoff",
    });
    log({
      status: "handoff",
      journeyId: e.journeyId,
      urgent,
      reason,
      worklist: !!rec.worklistItemId,
    });
    return rec;
  }

  // ---------------------------------------------------------------- the step runner

  function contentFor(
    s: MessageStep,
    spec: JourneySpec,
    windowOpen: boolean,
  ): PatientContent | null {
    const lang = spec.languages[0]!;
    const buttons = (s.buttons ?? []).map((b) => ({
      id: b.id,
      label: b.label[lang] ?? b.id,
    }));
    if (windowOpen)
      return { text: s.text[lang]!, ...(buttons.length ? { buttons } : {}) };
    if (!s.template) return null;
    return {
      template: { name: s.template.name, params: s.template.params },
      ...(buttons.length ? { buttons } : {}),
    };
  }

  /** When a step may go, by quiet hours and the per-patient caps; null = now. */
  async function waitUntil(
    e: Enrolment,
    template: boolean,
  ): Promise<string | null> {
    const now = d.now();
    const from = await num(ENGINE_KEYS.quietFrom);
    const to = await num(ENGINE_KEYS.quietTo);
    const h = istHour(now);
    const exempt = await num(ENGINE_KEYS.replyQuietExemptMinutes);
    const recent =
      e.lastInboundAt &&
      now.getTime() - Date.parse(e.lastInboundAt) < exempt * 60_000;
    if ((h >= from || h < to) && !recent && e.group !== "test") {
      const day = h >= from ? addDays(today(), 1) : today();
      return istAt(day, to).toISOString();
    }
    if (!template || e.group === "test") return null;
    const sent = (await store.conversation(e.ref))
      .filter(
        (c) => c.dir === "out" && c.kind === "template" && c.status === "sent",
      )
      .map((c) => c.at)
      .sort();
    const dayCap = await num(ENGINE_KEYS.capDay);
    const weekCap = await num(ENGINE_KEYS.capWeek);
    const todays = sent.filter((a) => istDay(new Date(a)) === today());
    if (todays.length >= dayCap)
      return istAt(addDays(today(), 1), to).toISOString();
    const week = sent.filter(
      (a) => now.getTime() - Date.parse(a) < 7 * 86_400_000,
    );
    if (week.length >= weekCap)
      return new Date(Date.parse(week[0]!) + 7 * 86_400_000).toISOString();
    return null;
  }

  /** Whether the message `key` is still in the patient queue. */
  async function queued(key: string): Promise<boolean> {
    let cursor: string | undefined;
    do {
      const page = await d.db.query(d.table, PATIENT_SEND_KEYS.queue, {
        limit: 500,
        ...(cursor ? { cursor } : {}),
      });
      if (page.items.some((i) => i.key === key)) return true;
      cursor = page.cursor;
    } while (cursor);
    return false;
  }

  /** Runs one patient's due steps until they wait, close or are blocked. */
  async function step(start: Enrolment): Promise<Enrolment> {
    let e: Enrolment | null = start;
    for (let guard = 0; e && guard < 25; guard++) {
      if (e.closure || !e.dueAt || e.group === "holdout") return e;
      if (Date.parse(e.dueAt) > d.now().getTime()) return e;
      const j = await store.journey(baseJourneyId(e.journeyId));
      if (!j) return e;
      if (e.group !== "test" && j.status !== "live") return e;
      if (await d.register.isOptedOut(e.patientId)) {
        e = (await close(e, "opted_out")) ?? e;
        return e;
      }
      const at = await stepOf(e);
      if (!at?.s) return e; // listed by the stuck check
      const { spec, s } = at;
      let next: Enrolment | null;
      switch (s.kind) {
        case "closure":
          return (await close(e, s.outcome)) ?? e;
        case "handoff":
          await handOff(e, "step", false);
          next = await advance(e, spec, s.next);
          break;
        case "wait":
          next = await advance(e, spec, s.next);
          break;
        case "choice":
          next = await advance(e, spec, s.noReply);
          break;
        case "message":
          next = await message(e, spec, s);
          if (next && next.stepId === e.stepId && !next.closure) return next;
          break;
      }
      if (!next) return e; // someone else moved it; the next run picks it up
      e = next;
    }
    return e ?? start;
  }

  async function message(
    e: Enrolment,
    spec: JourneySpec,
    s: MessageStep,
  ): Promise<Enrolment | null> {
    const windowHours = await num(ENGINE_KEYS.replyWindowHours);
    // A message handed to the sender earlier: settle it.
    if (e.awaiting) {
      const claim = await d.db.get(
        d.table,
        PATIENT_SEND_KEYS.claim,
        e.awaiting.key,
      );
      if (claim?.status === "sent") {
        await logEntry(e, {
          kind: e.awaiting.template ? "template" : "text",
          status: "sent",
          text: s.text[spec.languages[0]!] ?? null,
        });
        return advance(e, spec, s.next, { sent: e.sent + 1 });
      }
      if (claim?.status === "failed") {
        await logEntry(e, {
          kind: e.awaiting.template ? "template" : "text",
          status: "failed",
        });
        return close({ ...e }, "send_failed").then(async (r) =>
          r ? save(r, { ...r, failed: r.failed + 1 }) : r,
        );
      }
      if (claim || (await queued(e.awaiting.key))) return e; // still waiting for the patient share
      const maxDays = await journeyNumber(
        d.settings,
        JOURNEY_KEYS.queueMaxDays,
        today(),
      );
      if (istDay(new Date(e.awaiting.since)) < addDays(today(), -maxDays))
        return close(e, "expired");
      // Taken out of the queue (a pause) or dropped: send again with the same key.
    }
    const windowOpen =
      !!e.lastInboundAt &&
      d.now().getTime() - Date.parse(e.lastInboundAt) < windowHours * 3_600_000;
    const content = contentFor(s, spec, windowOpen);
    if (!content) {
      // The window shut while the step waited and the step has no template: a person takes over.
      await handOff(e, "window_closed", false);
      return close(e, "handed_off");
    }
    const template = !!content.template;
    const until = await waitUntil(e, template);
    if (until) return save(e, { ...e, dueAt: until });
    const m: PatientMessage = {
      patientId: e.patientId,
      content,
      priority: e.group === "test" ? 1 : 5,
      ref: { journeyId: e.journeyId, stepId: s.id },
      key: `${e.journeyId}|${e.ref}|${e.version}|${s.id}|${e.seq}`,
    };
    const status = await d.sender.send(m);
    const kind = template ? "template" : "text";
    const text = s.text[spec.languages[0]!] ?? null;
    switch (status) {
      case "sent":
        await logEntry(e, { kind, status: "sent", text });
        return advance(e, spec, s.next, { sent: e.sent + 1 });
      case "queued_limit":
      case "duplicate":
        return save(e, {
          ...e,
          awaiting: {
            key: patientMessageKey(m),
            stepId: s.id,
            since: e.awaiting?.since ?? iso(),
            template,
          },
        });
      case "opted_out":
        return close(e, "opted_out");
      case "expired":
        return close(e, "expired");
      case "failed": {
        await logEntry(e, { kind, status: "failed" });
        const r = await close(e, "send_failed");
        return r ? save(r, { ...r, failed: r.failed + 1 }) : r;
      }
    }
  }

  /** The scheduled run: due steps, then the patient queue, then auto-pause. */
  async function runDue(): Promise<{
    due: number;
    stepped: number;
    drained: number;
    paused: string[];
  }> {
    const batch = await num(ENGINE_KEYS.runnerBatch);
    const rows = await store.due(iso(), batch);
    let stepped = 0;
    for (const r of rows) {
      const e = await store.enrolment(r.journeyId, r.ref);
      if (!e || !e.dueAt || r.sk !== `${e.dueAt}#${e.journeyId}#${e.ref}`) {
        await store.dropDue(r.sk);
        continue;
      }
      const after = await step(e);
      if (after.rev !== e.rev) stepped++;
    }
    // The patient queue: never in quiet hours.
    const h = istHour(d.now());
    const quiet =
      h >= (await num(ENGINE_KEYS.quietFrom)) ||
      h < (await num(ENGINE_KEYS.quietTo));
    const drained = quiet ? 0 : (await d.sender.drain()).size;
    const paused = await autoPause();
    log({ status: "run", due: rows.length, stepped, drained });
    return { due: rows.length, stepped, drained, paused };
  }

  // ---------------------------------------------------------------- auto-pause (US-3.22)

  function rates(es: readonly Enrolment[]) {
    const m = es.filter((e) => e.group === "messaged");
    const messaged = m.filter((e) => e.sent > 0 || e.closure === "opted_out");
    const optedOut = m.filter((e) => e.closure === "opted_out").length;
    const sent = m.reduce((n, e) => n + e.sent, 0);
    const failed = m.reduce((n, e) => n + e.failed, 0);
    return {
      messaged: messaged.length,
      optedOut,
      tried: sent + failed,
      failed,
      optOutPct: messaged.length ? (optedOut * 100) / messaged.length : 0,
      failurePct: sent + failed ? (failed * 100) / (sent + failed) : 0,
    };
  }

  async function autoPause(): Promise<string[]> {
    const paused: string[] = [];
    const min = await num(ENGINE_KEYS.pauseMinSends);
    const optPct = await num(ENGINE_KEYS.pauseOptOutPct);
    const failPct = await num(ENGINE_KEYS.pauseFailurePct);
    for (const j of await store.journeys()) {
      if (j.status !== "live") continue;
      const r = rates(await store.enrolments(j.journeyId));
      if (r.tried < min) continue;
      const why =
        r.optOutPct > optPct
          ? "auto_opt_out"
          : r.failurePct > failPct
            ? "auto_failure"
            : null;
      if (!why) continue;
      const out = await setStatus(
        "system:journeys",
        j.journeyId,
        "paused",
        why,
      );
      if (!out.ok) continue;
      paused.push(j.journeyId);
      const summary =
        why === "auto_opt_out"
          ? `Journey "${j.name}" paused itself: ${Math.round(r.optOutPct)}% of ${r.messaged} patients messaged opted out (limit ${optPct}%).`
          : `Journey "${j.name}" paused itself: ${Math.round(r.failurePct)}% of ${r.tried} messages failed (limit ${failPct}%).`;
      for (const to of new Set(
        [j.ownerId, j.approval?.by].filter((x): x is string => !!x),
      ))
        try {
          await d.notify({
            kind: "alarm",
            toUserId: to,
            link: `/octa/ws/journeys/${j.journeyId}`,
            summary,
          });
        } catch {
          log({ status: "notify_failed", journeyId: j.journeyId });
        }
    }
    return paused;
  }

  // ---------------------------------------------------------------- the daily pass

  async function runDaily(): Promise<{
    ran: boolean;
    converted: number;
    stuck: Record<string, number>;
    enrolled: number;
  }> {
    const day = today();
    if (istHour(d.now()) < (await num(ENGINE_KEYS.dailyHour)))
      return { ran: false, converted: 0, stuck: {}, enrolled: 0 };
    if (!(await store.claim(`daily#${day}`, iso())))
      return { ran: false, converted: 0, stuck: {}, enrolled: 0 };
    let converted = 0;
    let enrolled = 0;
    const stuck: Record<string, number> = {};
    const grace = (await num(ENGINE_KEYS.stuckGraceHours)) * 3_600_000;
    for (const j of await store.journeys()) {
      if (j.status !== "live" && j.status !== "paused") continue;
      const es = await store.enrolments(j.journeyId);
      // US-3.20: converted patients leave, on complete data days only.
      for (const unitKey of j.unitKeys) {
        const inUnit = es.filter((e) => e.unitKey === unitKey && !e.converted);
        if (!inUnit.length) continue;
        const hit = await d.conversions(
          unitKey,
          inUnit.map((e) => e.patientId),
          j.audienceFrom ?? addDays(day, -90),
        );
        if (!hit) continue;
        for (const e of inUnit) {
          if (!hit.has(e.patientId)) continue;
          const r = await save(e, {
            ...e,
            converted: "admitted",
            ...(e.closure || e.group === "holdout"
              ? {}
              : {
                  closure: "admitted" as const,
                  closedAt: iso(),
                  dueAt: null,
                  awaiting: null,
                }),
          });
          if (r) converted++;
        }
      }
      // US-3.19: anyone with no next step and no closure.
      const now = d.now().getTime();
      const ids = new Map<number, Set<string>>();
      let count = 0;
      for (const e of await store.enrolments(j.journeyId)) {
        if (e.closure || e.group !== "messaged" || j.status !== "live")
          continue;
        let known = ids.get(e.version);
        if (!known) {
          const v = await store.version(j.journeyId, e.version);
          known = new Set(v?.spec.steps.map((s) => s.id) ?? []);
          ids.set(e.version, known);
        }
        if (
          !e.dueAt ||
          Date.parse(e.dueAt) < now - grace ||
          !known.has(e.stepId)
        )
          count++;
      }
      stuck[j.journeyId] = count;
      const fresh = await store.journey(j.journeyId);
      if (fresh) await store.save(fresh, { ...fresh, stuck: { day, count } });
      if (count)
        try {
          await d.notify({
            kind: "alarm",
            toUserId: j.ownerId,
            link: `/octa/ws/journeys/${j.journeyId}`,
            summary: `Journey "${j.name}": ${count} patient${count === 1 ? " has" : "s have"} no next step and no closure.`,
          });
        } catch {
          log({ status: "notify_failed", journeyId: j.journeyId });
        }
      // Trigger journeys add newly qualifying patients once a day.
      if (
        j.status === "live" &&
        j.approval &&
        (await journeyOn(d.settings, ENGINE_KEYS.triggerEnrol, day))
      ) {
        const v = await store.version(j.journeyId, j.version);
        if (v?.spec.audience.kind === "trigger") {
          const a = await d.audience(j.unitKeys, v.spec.audience);
          if (a.ok) {
            const tol = await num(ENGINE_KEYS.launchTolerancePct);
            const room =
              Math.floor((j.approval.audienceSize * (100 + tol)) / 100) -
              es.filter((e) => e.group !== "test").length;
            if (room > 0) {
              const c = await enrolAudience(j, v, a.byUnit, room);
              enrolled += c.messaged + c.holdout;
            }
          }
        }
      }
    }
    log({ status: "daily", converted, enrolled });
    return { ran: true, converted, stuck, enrolled };
  }

  // ---------------------------------------------------------------- inbound (US-3.12-3.15, 3.17)

  async function removeFromJourneys(patientId: string): Promise<number> {
    const ref = patientHash(patientId);
    let n = 0;
    for (const jid of await store.journeysOf(ref)) {
      const e = await store.enrolment(jid, ref);
      if (
        e &&
        !e.closure &&
        e.group !== "holdout" &&
        (await close(e, "opted_out"))
      )
        n++;
    }
    return n;
  }

  async function sendText(
    e: Enrolment,
    text: string,
    tag: string,
    status: string,
  ) {
    const r = await d.sender.send({
      patientId: e.patientId,
      content: { text },
      priority: 1,
      ref: { journeyId: e.journeyId, stepId: tag },
      key: `${e.journeyId}|${e.ref}|${tag}|${e.seq}`,
    });
    await logEntry(e, {
      kind: "text",
      status: r === "sent" ? status : r,
      text,
    });
    return r;
  }

  async function holdingLine(e: Enrolment) {
    const line = String(
      await journeySetting(d.settings, ENGINE_KEYS.holdingLine, today()),
    ) as keyof typeof HOLDING_LINES;
    await sendText(
      e,
      HOLDING_LINES[line] ?? HOLDING_LINES.team_will_call,
      "hold",
      "sent",
    );
  }

  /** The default for an intent the journey does not route (US-3.14). */
  async function onIntent(e: Enrolment, intent: Intent, clinical: boolean) {
    if (intent === "stop") return close(e, "declined");
    if (intent === "already_treated") return close(e, "already_treated");
    await holdingLine(e);
    await handOff(e, clinical ? "clinical_reply" : intent, false);
    return close(e, "handed_off");
  }

  async function onInbound(
    m: PatientInbound,
  ): Promise<
    { handled: false } | { handled: true; outcome: string; journeyId?: string }
  > {
    const ref = patientHash(m.patientId);
    const at = m.at ?? iso();
    const opt = await onPatientInbound(
      {
        register: d.register,
        settings: d.settings,
        now: d.now,
        removeFromJourneys,
        confirm: (id, text, key) => d.sender.confirmation(id, text, key),
      },
      m,
    );
    if (opt.handled) {
      await store.log(ref, {
        at,
        dir: "in",
        journeyId: "-",
        stepId: null,
        version: null,
        number: "patient",
        kind: m.buttonId !== undefined ? "button" : "reply",
        status: "received",
        text: m.text ? cleanReply(m.text) : null,
        choice: m.buttonId ?? null,
        intent: null,
        optOut: opt.action,
      });
      if (opt.confirmation)
        await store.log(ref, {
          at: iso(),
          dir: "out",
          journeyId: "-",
          stepId: null,
          version: null,
          number: "patient",
          kind: "text",
          status: opt.confirmation,
          text: null,
          choice: null,
          intent: null,
          optOut: opt.action,
        });
      return { handled: true, outcome: opt.action };
    }
    // The patient's open enrolment: the latest one still running.
    const open: Enrolment[] = [];
    for (const jid of await store.journeysOf(ref)) {
      const e = await store.enrolment(jid, ref);
      if (e && !e.closure && e.group !== "holdout") open.push(e);
    }
    const e0 = open.sort((a, b) => (a.enrolledAt < b.enrolledAt ? 1 : -1))[0];
    if (!e0) return { handled: false };
    const at0 = await stepOf(e0);
    if (!at0) return { handled: false };
    const { spec, s } = at0;
    const day = today();
    const text = m.text ?? "";
    const option =
      m.buttonId !== undefined && s?.kind === "choice"
        ? s.options.find((o) => o.button === m.buttonId)
        : undefined;
    const sorted =
      option || (!text && m.buttonId === undefined)
        ? null
        : await sortReply(d.settings, text || String(m.buttonId), day);
    await store.log(ref, {
      at,
      dir: "in",
      journeyId: e0.journeyId,
      stepId: e0.stepId,
      version: e0.version,
      number: "patient",
      kind: m.buttonId !== undefined ? "button" : "reply",
      status: "received",
      text: text ? cleanReply(text) : null,
      choice: m.buttonId ?? null,
      intent: sorted
        ? sorted.kind === "emergency"
          ? "emergency"
          : sorted.intent
        : null,
      optOut: null,
    });
    const e1 = await save(e0, { ...e0, lastInboundAt: at });
    if (!e1) return { handled: true, outcome: "conflict" };
    if (option) {
      const moved = await advance(e1, spec, option.next, {
        lastChoice: option.button,
      });
      if (moved) await step(moved);
      return { handled: true, outcome: "choice", journeyId: e0.journeyId };
    }
    if (!sorted) return { handled: true, outcome: "ignored" };
    if (sorted.kind === "emergency") {
      const number = await unitSetting(ENGINE_KEYS.emergencyNumber, e1.unitKey);
      await sendText(
        e1,
        `If this is an emergency, please call ${number} now.`,
        "emergency",
        "sent",
      );
      await handOff(e1, "emergency", true);
      await close(e1, "handed_off");
      return { handled: true, outcome: "emergency", journeyId: e0.journeyId };
    }
    const target = spec.intents?.[sorted.intent];
    if (target && !sorted.clinical) {
      const moved = await advance(e1, spec, target);
      if (moved) await step(moved);
    } else await onIntent(e1, sorted.intent, sorted.clinical);
    return {
      handled: true,
      outcome: sorted.clinical ? "clinical" : sorted.intent,
      journeyId: e0.journeyId,
    };
  }

  // ---------------------------------------------------------------- reads

  async function liveJourneys(
    patientIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    const active = new Set<string>();
    for (const j of await store.journeys()) {
      if (j.status !== "live" && j.status !== "paused") continue;
      for (const e of await store.enrolments(j.journeyId))
        if (!e.closure && e.group !== "test") active.add(e.patientId);
    }
    return new Set(patientIds.filter((id) => active.has(id)));
  }

  const summary = (j: Journey) => ({
    journeyId: j.journeyId,
    name: j.name,
    status: j.status,
    pausedFor: j.pausedFor,
    owner: j.ownerId,
    units: j.unitKeys,
    version: j.version,
    approvedBy: j.approval?.by ?? null,
    approvedVersion: j.approval?.version ?? null,
    launchedAt: j.launchedAt,
    stuck: j.stuck,
  });

  /** One patient's status, as the journey page shows it (ref only). */
  const patientRow = (e: Enrolment) => ({
    patientRef: e.ref,
    group: e.group,
    version: e.version,
    step: e.closure ? null : e.stepId,
    dueAt: e.dueAt,
    waitingForShare: !!e.awaiting,
    closure: e.closure,
    lastChoice: e.lastChoice,
    replied: !!e.lastInboundAt,
    converted: e.converted,
  });

  async function status(journeyId: string, limit = 200) {
    const c = await current(journeyId);
    if (!c) return null;
    const es = (await store.enrolments(journeyId)).filter(
      (e) => e.group !== "test",
    );
    const atStep: Record<string, number> = {};
    const closures: Record<string, number> = {};
    for (const e of es) {
      if (e.group === "holdout") continue;
      if (e.closure) closures[e.closure] = (closures[e.closure] ?? 0) + 1;
      else atStep[e.stepId] = (atStep[e.stepId] ?? 0) + 1;
    }
    return {
      journey: summary(c.j),
      approvedNow: approvedNow(c.j, c.v),
      flow: flowOf(c.v.spec),
      atStep,
      closures,
      counts: {
        messaged: es.filter((e) => e.group === "messaged").length,
        holdout: es.filter((e) => e.group === "holdout").length,
        open: es.filter((e) => e.group === "messaged" && !e.closure).length,
      },
      patients: es.slice(0, limit).map(patientRow),
      versions: (await store.versions(journeyId)).map((v) => ({
        version: v.version,
        createdBy: v.createdBy,
        createdAt: v.createdAt,
        changed: v.changed,
        testedAt: v.testedAt,
      })),
      handOffs: (await store.handOffs(journeyId)).map((h) => ({
        patientRef: h.ref,
        at: h.at,
        urgent: h.urgent,
        reason: h.reason,
        worklistItemId: h.worklistItemId,
        slm: h.slmId,
        crmStatus: h.crmStatus,
        note: h.note,
      })),
      sharesToday: await d.sender.today(),
      validation: await validate(c.v.spec),
      // --- am-journey-gaps --- C-J4: the current version's spec (for an edit); Flow 3.6: the review
      spec: c.v.spec,
      clinicalReview: await reviewState(c.v.spec),
      // --- end am-journey-gaps ---
    };
  }

  /** US-3.23: replies, bookings and admissions for the messaged group and the holdout. */
  async function results(journeyId: string) {
    const c = await current(journeyId);
    if (!c) return null;
    const es = (await store.enrolments(journeyId)).filter(
      (e) => e.group !== "test",
    );
    const group = (g: Group) => {
      const x = es.filter((e) => e.group === g);
      const admitted = x.filter((e) => e.converted === "admitted").length;
      return {
        patients: x.length,
        messaged: x.filter((e) => e.sent > 0).length,
        replied: x.filter((e) => !!e.lastInboundAt).length,
        booked: x.filter((e) => e.closure === "booked").length,
        admitted,
        admittedPct: x.length
          ? Math.round((admitted * 1000) / x.length) / 10
          : null,
        optedOut: x.filter((e) => e.closure === "opted_out").length,
      };
    };
    const messaged = group("messaged");
    const holdout = group("holdout");
    // --- am-journey-gaps --- C-J5: groups under the minimum are too few to compare
    const minGroup = await num(ENGINE_KEYS.resultsMinGroup);
    const tooFew = messaged.patients < minGroup || holdout.patients < minGroup;
    // --- end am-journey-gaps ---
    return {
      journey: summary(c.j),
      messaged,
      holdout,
      minGroup,
      tooFew,
      admittedPctDifference:
        messaged.admittedPct !== null && holdout.admittedPct !== null
          ? Math.round((messaged.admittedPct - holdout.admittedPct) * 10) / 10
          : null,
      rates: rates(es),
      notes: [
        "Admissions are Command Center's own conversion on complete data days.",
        "Bookings are patients who chose a booking ending in the journey; the holdout gets no messages, so its replies and bookings are zero by design.",
      ],
    };
  }

  /** US-3.24: every message in both directions, ref only. */
  async function conversation(ref: string) {
    return (await store.conversation(ref)).map((c) => ({
      at: c.at,
      direction: c.dir,
      journeyId: c.journeyId,
      step: c.stepId,
      version: c.version,
      number: c.number,
      kind: c.kind,
      status: c.status,
      text: c.text,
      choice: c.choice,
      intent: c.intent,
      optOut: c.optOut,
    }));
  }

  // ---------------------------------------------------------------- am-journey-gaps

  /** Flow 3.6: whether this version needs the clinical lead's review, and the review that stands. */
  async function reviewState(spec: JourneySpec) {
    if (!(await reviewNeeded(spec))) return { required: false, review: null };
    const r = await reviews.find(spec);
    return {
      required: true,
      specialties: spec.audience.specialties ?? [],
      review: r
        ? { by: r.by, role: r.role, at: r.at, journeyId: r.journeyId }
        : null,
    };
  }

  /** What a reviewer is asked to confirm: the cohort and every message's wording. */
  async function reviewFacts(journeyId: string): Promise<Outcome> {
    const c = await current(journeyId);
    if (!c) return no("not_found", "No such journey.");
    if (!(await reviewNeeded(c.v.spec)))
      return no(
        "review_not_needed",
        "This journey's audience is not a clinical cohort (or the review is switched off), so no review is needed.",
      );
    if (await reviews.find(c.v.spec))
      return no(
        "already_reviewed",
        "This cohort's wording has already been reviewed.",
      );
    const spec = c.v.spec;
    return {
      ok: true,
      journeyId,
      version: c.j.version,
      cohort: cohortKey(spec),
      wordingHash: reviewWordingHash(spec),
      units: spec.unitKeys,
      specialties: spec.audience.specialties ?? [],
      messages: spec.steps
        .filter((s): s is MessageStep => s.kind === "message")
        .map((s) => ({
          step: s.id,
          template: s.template?.name ?? null,
          byLanguage: Object.fromEntries(
            spec.languages.map((l) => [
              l,
              {
                text: s.text[l] ?? null,
                buttons: (s.buttons ?? []).map((b) => b.label[l] ?? null),
              },
            ]),
          ),
        })),
    };
  }

  async function applyReview(
    p: Principal,
    journeyId: string,
    expect: { version: number; wordingHash: string },
    note: string | null,
  ): Promise<Outcome> {
    if (!REVIEW_ROLES.includes(p.role))
      return no(
        "role_not_allowed",
        "Only a clinical lead or the medical director reviews the wording.",
      );
    const c = await current(journeyId);
    if (!c) return no("not_found", "No such journey.");
    if (
      c.j.version !== expect.version ||
      reviewWordingHash(c.v.spec) !== expect.wordingHash
    )
      return no("conflict", "The journey changed since the preview.");
    const spec = c.v.spec;
    const at = iso();
    const written = await reviews.put({
      cohortKey: cohortKey(spec),
      wordingHash: expect.wordingHash,
      by: p.userId,
      role: p.role,
      at,
      journeyId,
      version: c.j.version,
      units: [...spec.unitKeys],
      specialties: [...(spec.audience.specialties ?? [])],
      note,
    });
    if (!written)
      return no(
        "already_reviewed",
        "This cohort's wording has already been reviewed.",
      );
    await lock({
      at,
      kind: "approval",
      actor: p.userId,
      ref: `journey:${journeyId}`,
      detail: {
        op: "clinical_review",
        version: c.j.version,
        role: p.role,
        wordingHash: expect.wordingHash,
        specialties: (spec.audience.specialties ?? []).join(","),
      },
    });
    log({ status: "clinical_reviewed", journeyId, version: c.j.version });
    return { ok: true, journeyId, version: c.j.version, reviewedAt: at };
  }

  /** C-J1: list rows with counts and rates. */
  async function listRows(js: readonly Journey[]) {
    const out = [];
    for (const j of js)
      out.push({
        ...summary(j),
        ...listStats(await store.enrolments(j.journeyId)),
      });
    return out;
  }

  async function nonResponderRead(journeyId: string) {
    const c = await current(journeyId);
    if (!c) return null;
    return {
      journey: summary(c.j),
      ...nonResponders(c.v.spec, await store.enrolments(journeyId)),
    };
  }

  async function choiceRead(journeyId: string) {
    const c = await current(journeyId);
    if (!c) return null;
    return {
      journey: summary(c.j),
      ...(await choiceAnalysis(
        store,
        journeyId,
        c.v.spec,
        await store.enrolments(journeyId),
      )),
    };
  }

  async function weekly(js: readonly Journey[]) {
    return weeklyReview(store, js, {
      now: d.now(),
      days: await num(ENGINE_KEYS.weeklyDays),
      handoffDueHours: await num(ENGINE_KEYS.handoffDueHours),
    });
  }

  /** The templates store, or null when it cannot be read (never guessed). */
  async function templates(): Promise<JourneyTemplate[] | null> {
    if (!d.templates) return null;
    try {
      return await d.templates();
    } catch {
      log({ status: "templates_unreadable" });
      return null;
    }
  }

  /** The approved (and paused or rejected) patient templates with the journeys that use each (K5). */
  async function templateStatus(js: readonly Journey[]) {
    const prefix = String(
      await journeySetting(d.settings, ENGINE_KEYS.templatePrefix, today()),
    ).trim();
    const all = await templates();
    const uses = new Map<
      string,
      { journeyId: string; name: string; status: string }[]
    >();
    for (const j of js) {
      const v = await store.version(j.journeyId, j.version);
      for (const s of v?.spec.steps ?? [])
        if (s.kind === "message" && s.template) {
          const list = uses.get(s.template.name) ?? [];
          if (!list.some((x) => x.journeyId === j.journeyId))
            list.push({
              journeyId: j.journeyId,
              name: j.name,
              status: j.status,
            });
          uses.set(s.template.name, list);
        }
    }
    if (!all)
      return {
        available: false as const,
        prefix,
        reason: "The WhatsApp templates store could not be read.",
        usedBy: Object.fromEntries(uses),
      };
    const ours = all.filter((t) => t.metaName.startsWith(`${prefix}_`));
    const blocked = ours
      .filter((t) => !t.sendable && uses.has(t.metaName))
      .map((t) => t.metaName);
    return {
      available: true as const,
      prefix,
      templates: ours.map((t) => ({
        ...t,
        usedBy: uses.get(t.metaName) ?? [],
      })),
      /** K5: templates a journey uses that cannot be sent now: those journeys cannot launch or hold there. */
      blocked,
      missing: [...uses.keys()].filter(
        (n) =>
          n.startsWith(`${prefix}_`) && !ours.some((t) => t.metaName === n),
      ),
    };
  }

  /** Flow 3.3: an opt-out a patient gave on a call, by ref (the patient ID stays in the enrolment). */
  async function enrolmentOf(ref: string, units: readonly string[]) {
    for (const jid of await store.journeysOf(ref)) {
      const e = await store.enrolment(jid, ref);
      if (e && units.includes(e.unitKey)) return e;
    }
    return null;
  }

  async function applyCallOptOut(
    p: Principal,
    ref: string,
    units: readonly string[],
  ): Promise<Outcome> {
    const e = await enrolmentOf(ref, units);
    if (!e) return no("not_found", "No such patient in your units.");
    const r = await recordCallOptOut(
      { register: d.register, removeFromJourneys },
      p,
      { patientId: e.patientId, unitKey: e.unitKey },
    );
    if (!r.ok)
      return no(
        r.reason,
        r.reason === "role_not_allowed"
          ? "Only an SLM or a Unit Head records an opt-out given on a call."
          : r.reason === "out_of_scope"
            ? "That patient is outside your units."
            : "The opt-out register changed at the same time; try again.",
      );
    const at = iso();
    if (r.changed)
      await store.log(ref, {
        at,
        dir: "in",
        journeyId: "-",
        stepId: null,
        version: null,
        number: "patient",
        kind: "system",
        status: "opt_out_on_call",
        text: null,
        choice: null,
        intent: null,
        optOut: "opt_out",
      });
    await lock({
      at,
      kind: "write",
      actor: p.userId,
      ref: `optout:${ref}`,
      detail: {
        op: "call_opt_out",
        changed: r.changed,
        removedFrom: r.removedFrom,
      },
    });
    log({
      status: "call_opt_out",
      changed: r.changed,
      removedFrom: r.removedFrom,
    });
    return {
      ok: true,
      patientRef: ref,
      changed: r.changed,
      removedFrom: r.removedFrom,
    };
  }

  return {
    // --- am-journey-gaps ---
    register: d.register,
    applyCallOptOut,
    reviews,
    reviewState,
    reviewFacts,
    applyReview,
    validateForTest,
    listRows,
    nonResponderRead,
    choiceRead,
    weekly,
    templates,
    templateStatus,
    enrolmentOf,
    // --- end am-journey-gaps ---
    store,
    validate,
    current,
    isApproved,
    approvedNow,
    draft,
    applyEdit,
    approvalFacts,
    applyApprove,
    launchFacts,
    applyLaunch,
    setStatus,
    applyTest,
    runDue,
    runDaily,
    onInbound,
    removeFromJourneys,
    liveJourneys,
    status,
    results,
    conversation,
    summary,
  };
}
export type JourneyEngine = ReturnType<typeof journeyEngine>;
