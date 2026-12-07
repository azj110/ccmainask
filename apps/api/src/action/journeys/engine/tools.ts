/**
 * The journey tools, the confirm hook and the route handlers (lane am-journey-engine).
 *
 * Tool budget (contracts: ACTION_TOOL_BUDGET_BYTES per role): the process admins' list had about 1.2 KB left,
 * so the journey operations are the `op` of one `journey` tool (draft, validate, test, approve, launch, pause,
 * resume, edit, stop, status, results, list, format) and `conversation_history` is its own tool. Every write
 * (test, approve, launch, pause, resume, edit, stop) only previews: nothing happens until confirm_write spends
 * the token (tools/writes.ts hands `journey_*` operations here). A draft is stored at once: it reaches no
 * patient and needs validation, a test and approval before it can.
 *
 * Who: drafting for Unit Heads and the roles above them for their scope; approval for marketing (Marketing Head
 * or Manager) only, with the consent confirmed; launch, pause, resume, edit, stop and test for the journey's
 * owner, its approver and process admins; reads for those and analysts. The conversation log for Unit Heads,
 * SLMs (only patients handed to them) and analysts.
 */
import { z } from "zod";
import type {
  ActionRole,
  Principal,
  ToolDefinition,
  WriteResult,
} from "../../contracts.js";
import { checkScope } from "../../scope.js";
import { isProcessAdmin } from "../../tools/access.js";
import type { ToolsDeps } from "../../tools/deps.js";
import { issueToken, type Binding } from "../../tools/tokens.js";
import { addDays, istDay } from "../../settings/calendar.js";
import { audienceFor, type LiveJourneys } from "../audience-tool.js";
import type { AudienceDefinition } from "../audience.js";
import {
  baseJourneyId,
  changedSteps,
  wordingHash,
  type AudiencePort,
  type ConversionPort,
  type JourneyEngine,
  type Outcome,
} from "./engine.js";
import { journeySpecSchema, type Journey, type JourneySpec } from "./model.js";
// --- am-journey-gaps ---
import { CALL_OPT_OUT_ROLES } from "../optout.js";
import { REVIEW_ROLES } from "./clinical-review.js";
import { libraryList } from "./library.js";
// --- end am-journey-gaps ---

// ---------------------------------------------------------------- the engine per ToolsDeps

const attached = new WeakMap<object, Promise<JourneyEngine>>();

/** Tests and the dev server: this ToolsDeps uses this engine. */
export function attachJourneys(d: ToolsDeps, engine: JourneyEngine) {
  attached.set(d, Promise.resolve(engine));
  return engine;
}

/** The engine for a ToolsDeps (production: built once from the platform). */
export function journeysFor(d: ToolsDeps): Promise<JourneyEngine> {
  let e = attached.get(d);
  if (!e) {
    e = import("./runtime.js").then((m) => m.productionEngine(d));
    attached.set(d, e);
  }
  return e;
}

/** The audience unit by unit, leaving out patients already in a live journey (build_audience's own rules). */
export function audiencePort(d: ToolsDeps, live: LiveJourneys): AudiencePort {
  return async (unitKeys, def: AudienceDefinition) => {
    const byUnit: { unitKey: string; members: string[] }[] = [];
    let from = "";
    let to = "";
    const excluded: Record<string, number> = {};
    for (const unitKey of unitKeys) {
      const r = await audienceFor(
        { ...d, journeys: { ...d.journeys, liveJourneys: live } },
        [unitKey],
        { ...def, units: [unitKey] },
      );
      if (!r.ok) return { ok: false, reason: r.answer.reason };
      byUnit.push({ unitKey, members: r.members });
      from = r.answer.from;
      to = r.answer.to;
      // am-journey-gaps (C-J2): the exclusion counts, summed over the units
      for (const [k, n] of Object.entries(r.answer.excluded))
        excluded[k] = (excluded[k] ?? 0) + n;
    }
    return { ok: true, byUnit, from, to, excluded };
  };
}

/** Converted patients from the audience's own lead read, only when yesterday's data day is complete. */
export function conversionPort(d: ToolsDeps): ConversionPort {
  return async (unitKey, patientIds, from) => {
    const source = d.journeys?.source;
    if (!source) return null;
    const today = istDay(d.now());
    const yesterday = addDays(today, -1);
    const st = await d.dayStatus([unitKey], yesterday);
    if (!st.some((s) => s.unitKey === unitKey && s.complete)) return null;
    const want = new Set(patientIds);
    const leads = await source.leads({
      unitKeys: [unitKey],
      from,
      to: yesterday,
    });
    return new Set(
      leads
        .filter((l) => l.outcome === "Converted" && want.has(l.patientId))
        .map((l) => l.patientId),
    );
  };
}

// ---------------------------------------------------------------- roles and checks

export const AUTHOR_ROLES: readonly ActionRole[] = [
  "group-ceo",
  "cluster-head",
  "review-owner",
  "unit-head",
  "prodigy-admin",
];
export const APPROVER_ROLES: readonly ActionRole[] = ["marketing"];
export const JOURNEY_ROLES: readonly ActionRole[] = [
  ...AUTHOR_ROLES,
  ...APPROVER_ROLES,
  "analyst",
];
export const CONVERSATION_ROLES: readonly ActionRole[] = [
  "unit-head",
  "slm",
  "analyst",
];

export const JOURNEY_OPS = [
  "format",
  "list",
  "draft",
  "validate",
  "test",
  "approve",
  "launch",
  "pause",
  "resume",
  "edit",
  "stop",
  "status",
  "results",
  // --- am-journey-gaps --- monitoring reads (US-3.25), templates, library, opt-outs, the clinical review
  "non_responders",
  "choices",
  "weekly",
  "template_status",
  "library",
  "opt_out_status",
  "call_opt_out",
  "review",
  // --- end am-journey-gaps ---
] as const;
export type JourneyOp = (typeof JOURNEY_OPS)[number];
export const JOURNEY_WRITE_OPS = [
  "test",
  "approve",
  "launch",
  "pause",
  "resume",
  "edit",
  "stop",
  // --- am-journey-gaps ---
  "call_opt_out",
  "review",
  // --- end am-journey-gaps ---
] as const;

// --- am-journey-gaps --- who may use which op (the tool is listed for SLMs and clinical reviewers too)
/** Everyone the `journey` tool is listed for. */
export const JOURNEY_TOOL_ROLES: readonly ActionRole[] = [
  ...JOURNEY_ROLES,
  ...CALL_OPT_OUT_ROLES.filter((r) => !JOURNEY_ROLES.includes(r)),
  ...REVIEW_ROLES.filter((r) => !JOURNEY_ROLES.includes(r)),
];
const REVIEWER_OPS: readonly JourneyOp[] = [
  "format",
  "list",
  "status",
  "validate",
  "template_status",
  "library",
  "review",
];
/** The ops a role may call; everything else is refused with role_not_allowed. */
export function opsFor(role: ActionRole): readonly JourneyOp[] {
  const mine: JourneyOp[] = [];
  if (JOURNEY_ROLES.includes(role))
    mine.push(
      ...JOURNEY_OPS.filter((o) => o !== "review" && o !== "call_opt_out"),
    );
  if (CALL_OPT_OUT_ROLES.includes(role))
    mine.push("opt_out_status", "call_opt_out");
  if (REVIEW_ROLES.includes(role)) mine.push(...REVIEWER_OPS);
  return [...new Set(mine)];
}
// --- end am-journey-gaps ---
type JourneyWriteOp = (typeof JOURNEY_WRITE_OPS)[number];

export const JOURNEY_TOKEN_PREFIX = "journey_";
export const isJourneyOp = (op: string) => op.startsWith(JOURNEY_TOKEN_PREFIX);

type Refusal = Extract<WriteResult<never>, { ok: false }> & {
  failures?: unknown;
};
const refuse = (
  reason: Refusal["reason"],
  code: string,
  message: string,
  extra: object = {},
): Refusal => ({ ok: false, reason, code, message, ...extra });

const REASON: Record<string, Refusal["reason"]> = {
  not_found: "not_found",
  conflict: "conflict",
  invalid_transition: "invalid_transition",
};
const fromOutcome = (o: Extract<Outcome, { ok: false }>): Refusal => {
  const { ok: _ok, code, message, ...rest } = o;
  void _ok;
  return refuse(REASON[code] ?? "refused", code, message, rest);
};

const covers = (units: readonly string[], j: Journey) =>
  j.unitKeys.every((u) => units.includes(u));
const sees = (units: readonly string[], j: Journey) =>
  j.unitKeys.some((u) => units.includes(u));
const mayAct = (p: Principal, j: Journey) =>
  j.ownerId === p.userId || j.approval?.by === p.userId || isProcessAdmin(p);

function parseSpec(raw: unknown): { ok: true; spec: JourneySpec } | Refusal {
  const r = journeySpecSchema.safeParse(raw ?? {});
  if (r.success) return { ok: true, spec: r.data };
  return refuse(
    "refused",
    "invalid_spec",
    "The journey is not in the expected form; op format shows it.",
    {
      issues: r.error.issues.slice(0, 8).map((i) => ({
        path: i.path.join("."),
        message: i.message,
      })),
    },
  );
}

// ---------------------------------------------------------------- the operations

export const journeyArgsSchema = z
  .object({
    op: z.enum(JOURNEY_OPS),
    journeyId: z.string().min(1).max(40).optional(),
    spec: z.record(z.string(), z.unknown()).optional(),
    consent: z.boolean().optional(),
    unit: z.string().min(1).max(64).optional(),
    // --- am-journey-gaps --- one patient, by the hashed ref pages and answers carry
    // (checked in the op, not here: a pattern would cost the tool list 34 bytes)
    patientRef: z.string().max(40).optional(),
    // --- end am-journey-gaps ---
  })
  .strict();
export type JourneyArgs = z.infer<typeof journeyArgsSchema>;

const EXAMPLE: JourneySpec = {
  name: "Untouched lead follow-up",
  unitKeys: ["<unit>"],
  audience: {
    kind: "trigger",
    trigger: "untouched_lead",
    segmentBy: "case_mix",
  },
  languages: ["en"],
  start: "hello",
  steps: [
    {
      id: "hello",
      kind: "message",
      text: {
        en: "Hello from CARE Hospitals. Would you like us to help you plan your visit?",
      },
      template: { name: "<approved_template>", params: [] },
      buttons: [
        { id: "yes", label: { en: "Yes, call me" } },
        { id: "no", label: { en: "Not now" } },
      ],
      next: "ask",
    },
    {
      id: "ask",
      kind: "choice",
      hours: 48,
      options: [
        { button: "yes", next: "slm" },
        { button: "no", next: "declined" },
      ],
      noReply: "handoff",
    },
    { id: "slm", kind: "handoff", next: "done" },
    { id: "handoff", kind: "handoff", next: "unreachable" },
    { id: "done", kind: "closure", outcome: "handed_off" },
    { id: "declined", kind: "closure", outcome: "declined" },
    { id: "unreachable", kind: "closure", outcome: "unreachable" },
  ],
};

async function preview(
  d: ToolsDeps,
  p: Principal,
  op: JourneyWriteOp,
  args: Record<string, unknown>,
  current: unknown,
  proposed: unknown,
  warnings: string[] = [],
) {
  const operation = `${JOURNEY_TOKEN_PREFIX}${op}`;
  const t = await issueToken(d, {
    userId: p.userId,
    operation,
    args: JSON.parse(JSON.stringify(args)),
    actionId: null,
    version: null,
  });
  return {
    ok: true,
    token: t.token,
    expiresAt: t.expiresAt,
    operation,
    current,
    proposed,
    warnings,
  };
}

/** One journey operation, for the tool and the routes alike. `units` is the caller's scope after ScopeCheck. */
export async function journeyOp(
  d: ToolsDeps,
  p: Principal,
  units: readonly string[],
  a: JourneyArgs,
): Promise<unknown> {
  // --- am-journey-gaps ---
  if (a.patientRef !== undefined && !/^[a-f0-9]{40}$/.test(a.patientRef))
    return refuse("refused", "invalid_ref", "Not a patient ref.");
  if (!opsFor(p.role).includes(a.op))
    return refuse(
      "refused",
      "role_not_allowed",
      JOURNEY_ROLES.includes(p.role)
        ? "Your role cannot do that with journeys."
        : "Your role cannot see journeys.",
    );
  // --- end am-journey-gaps ---
  const e = await journeysFor(d);
  if (a.op === "format")
    return {
      schema: z.toJSONSchema(journeySpecSchema, { io: "input" }),
      example: EXAMPLE,
      rules: [
        "Every path ends in a closure; nothing loops.",
        "A message that can start a conversation needs an approved template; one reached by the patient's own tap or reply may be text only.",
        "No diagnosis, procedure or medical advice in any wording.",
      ],
    };
  if (a.op === "list")
    return {
      // am-journey-gaps (C-J1): each row with its counts and rates
      journeys: await e.listRows(
        (await e.store.journeys()).filter((j) => sees(units, j)),
      ),
    };
  // --- am-journey-gaps ---
  const gap = await gapOp(d, e, p, units, a);
  if (gap !== undefined) return gap;
  // --- end am-journey-gaps ---
  if (a.op === "draft") {
    if (!AUTHOR_ROLES.includes(p.role))
      return refuse(
        "refused",
        "role_not_allowed",
        "Your role cannot draft journeys.",
      );
    const s = parseSpec(a.spec);
    if (!s.ok) return s;
    if (!s.spec.unitKeys.every((u) => units.includes(u)))
      return refuse(
        "out_of_scope",
        "out_of_scope",
        "That is outside your units.",
      );
    const r = await e.draft(p, s.spec);
    return {
      ok: true,
      journeyId: r.journey.journeyId,
      version: 1,
      status: r.journey.status,
      flow: r.flow,
      validation: r.validation,
    };
  }
  if (!a.journeyId)
    return refuse("refused", "journey_required", "Give the journeyId.");
  const c = await e.current(baseJourneyId(a.journeyId));
  if (!c || !sees(units, c.j))
    return refuse("not_found", "not_found", "No such journey in your units.");
  const { j, v } = c;
  if (a.op === "validate")
    return {
      ok: true,
      journeyId: j.journeyId,
      version: j.version,
      validation: await e.validate(v.spec),
      flow: (await e.status(j.journeyId, 0))!.flow,
    };
  if (a.op === "status") {
    const st = (await e.status(j.journeyId))!;
    // am-journey-gaps (C-J8): what this caller may do with the journey now
    return { ok: true, ...st, allowed: allowedOps(p, units, j, st) };
  }
  if (a.op === "results")
    return { ok: true, ...(await e.results(j.journeyId)) };

  // Writes: a preview and a token.
  if (a.op === "approve") {
    if (!APPROVER_ROLES.includes(p.role))
      return refuse(
        "refused",
        "role_not_allowed",
        "Only the Marketing Head or a Marketing Manager approves journeys.",
      );
    if (a.consent !== true)
      return refuse(
        "refused",
        "consent_required",
        "Confirm that consent for this audience is in place (consent: true) to approve.",
      );
    const f = await e.approvalFacts(j.journeyId);
    if (!f.ok) return fromOutcome(f);
    return preview(
      d,
      p,
      "approve",
      {
        journeyId: j.journeyId,
        version: f.version,
        wordingHash: f.wordingHash,
        audienceSize: f.audienceSize,
      },
      j.approval,
      { ...f, consentConfirmed: true },
    );
  }
  if (!mayAct(p, j) || !covers(units, j))
    return refuse(
      "refused",
      "not_owner",
      "Only the journey's owner, its approver or a process admin can do that.",
    );
  if (a.op === "edit") {
    const s = parseSpec(a.spec);
    if (!s.ok) return s;
    if (!s.spec.unitKeys.every((u) => units.includes(u)))
      return refuse(
        "out_of_scope",
        "out_of_scope",
        "That is outside your units.",
      );
    const check = await e.validateForTest(s.spec);
    if (!check.ok)
      return refuse(
        "refused",
        "invalid",
        "The edit does not pass validation.",
        {
          failures: check.failures,
        },
      );
    const changed = changedSteps(v.spec, s.spec);
    const needsApproval = wordingHash(v.spec) !== wordingHash(s.spec);
    return preview(
      d,
      p,
      "edit",
      { journeyId: j.journeyId, fromVersion: j.version, spec: s.spec },
      { version: j.version, status: j.status },
      { version: j.version + 1, changed, needsApproval },
      needsApproval
        ? [
            "The wording changes, so the new version needs approval again; a live journey pauses until then.",
          ]
        : [],
    );
  }
  if (a.op === "launch") {
    const f = await e.launchFacts(j.journeyId);
    if (!f.ok) return fromOutcome(f);
    return preview(
      d,
      p,
      "launch",
      { journeyId: j.journeyId, version: j.version },
      { status: j.status },
      { status: "live", audienceSize: f.audienceSize },
    );
  }
  if (a.op === "test") {
    const check = await e.validateForTest(v.spec);
    if (!check.ok)
      return refuse(
        "refused",
        "invalid",
        "The journey does not pass validation.",
        {
          failures: check.failures,
        },
      );
    return preview(
      d,
      p,
      "test",
      { journeyId: j.journeyId, version: j.version },
      { testedAt: v.testedAt },
      { sendsTo: "the registered test numbers only", waits: "shortened" },
    );
  }
  const to =
    a.op === "pause" ? "paused" : a.op === "resume" ? "live" : "stopped";
  return preview(
    d,
    p,
    a.op as "pause" | "resume" | "stop",
    { journeyId: j.journeyId },
    { status: j.status },
    { status: to },
    a.op === "stop" ? ["Stopping closes every patient in the journey."] : [],
  );
}

// --- am-journey-gaps ---------------------------------------------------------------- the gap ops

type Engine = Awaited<ReturnType<typeof journeysFor>>;

/** An SLM records an opt-out only for a patient handed to them (as they read only those conversations). */
async function slmMayRecord(
  e: Engine,
  p: Principal,
  ref: string,
  units: readonly string[],
): Promise<Refusal | null> {
  if (p.role !== "slm") return null;
  const jids = await e.store.journeysOf(ref);
  for (const jid of jids) {
    const x = await e.store.enrolment(jid, ref);
    if (!x || !units.includes(x.unitKey)) continue;
    if (
      (await e.store.handOffs(baseJourneyId(jid))).some(
        (h) => h.ref === ref && h.slmId === p.userId,
      )
    )
      return null;
  }
  return refuse(
    "refused",
    "not_your_lead",
    "An SLM records opt-outs for patients handed to them.",
  );
}

/** C-J8: the writes this caller may preview on the journey now (the server checks again at confirm). */
export function allowedOps(
  p: Principal,
  units: readonly string[],
  j: Journey,
  st: {
    approvedNow: boolean;
    clinicalReview: { required: boolean; review: unknown };
  },
): string[] {
  const out: string[] = [];
  const may = mayAct(p, j) && covers(units, j);
  const s = j.status;
  if (may && s === "draft") out.push("test");
  if (APPROVER_ROLES.includes(p.role) && s === "draft") out.push("approve");
  if (may && s === "draft" && st.approvedNow) out.push("launch");
  if (may && s === "live") out.push("pause");
  if (may && s === "paused") out.push("resume");
  if (may && s !== "stopped") out.push("edit");
  if (may && (s === "live" || s === "paused")) out.push("stop");
  if (
    REVIEW_ROLES.includes(p.role) &&
    covers(units, j) &&
    st.clinicalReview.required &&
    !st.clinicalReview.review &&
    s !== "stopped"
  )
    out.push("review");
  return out;
}

/** The ops this lane added; undefined for any other op. */
async function gapOp(
  d: ToolsDeps,
  e: Engine,
  p: Principal,
  units: readonly string[],
  a: JourneyArgs,
): Promise<unknown> {
  const inScope = async () =>
    (await e.store.journeys()).filter((j) => sees(units, j));
  switch (a.op) {
    case "weekly":
      return { ok: true, ...(await e.weekly(await inScope())) };
    case "template_status":
      return { ok: true, ...(await e.templateStatus(await inScope())) };
    case "library":
      return {
        ok: true,
        library: libraryList(a.unit ?? null, await e.templates()),
        how: "Fill the <...> placeholders (unit key, unit name, date, specialties), then draft with the spec. The templates' params follow their fields in order.",
      };
    case "opt_out_status": {
      if (!a.patientRef) {
        const js = await inScope();
        const byJourney = [];
        for (const j of js) {
          const n = (await e.store.enrolments(j.journeyId)).filter(
            (x) => x.closure === "opted_out" && x.group !== "test",
          ).length;
          byJourney.push({ journeyId: j.journeyId, name: j.name, optedOut: n });
        }
        return {
          ok: true,
          register: await e.register.counts(),
          byJourney,
          notes: [
            "The register is one list across every journey and unit (counts only); byJourney is your units' journeys.",
          ],
        };
      }
      if (!(await e.enrolmentOf(a.patientRef, units)))
        return refuse(
          "not_found",
          "not_found",
          "No such patient in your units.",
        );
      const st = await e.register.stateByRef(a.patientRef);
      return {
        ok: true,
        patientRef: a.patientRef,
        optedOut: st?.optedOut ?? false,
        since: st?.optedOut ? st.since : null,
        source: st?.optedOut ? st.source : null,
      };
    }
    case "call_opt_out": {
      if (!a.patientRef)
        return refuse(
          "refused",
          "patient_required",
          "Give the patientRef (from the journey or conversation page).",
        );
      const x = await e.enrolmentOf(a.patientRef, units);
      if (!x)
        return refuse(
          "not_found",
          "not_found",
          "No such patient in your units.",
        );
      const slm = await slmMayRecord(e, p, a.patientRef, units);
      if (slm) return slm;
      const st = await e.register.stateByRef(a.patientRef);
      if (st?.optedOut)
        return refuse(
          "refused",
          "already_opted_out",
          "This patient is already opted out of every journey.",
        );
      let open = 0;
      for (const jid of await e.store.journeysOf(a.patientRef)) {
        const en = await e.store.enrolment(jid, a.patientRef);
        if (en && !en.closure && en.group !== "holdout") open++;
      }
      return preview(
        d,
        p,
        "call_opt_out",
        { patientRef: a.patientRef },
        { optedOut: false },
        { optedOut: true, source: "call", closesJourneys: open },
        [
          "Only the patient's own message can opt them back in.",
          "No WhatsApp confirmation is sent: the patient said it on the call.",
        ],
      );
    }
    case "review": {
      if (!a.journeyId)
        return refuse("refused", "journey_required", "Give the journeyId.");
      const c = await e.current(baseJourneyId(a.journeyId));
      if (!c || !sees(units, c.j))
        return refuse(
          "not_found",
          "not_found",
          "No such journey in your units.",
        );
      if (!covers(units, c.j))
        return refuse(
          "out_of_scope",
          "out_of_scope",
          "The journey reaches units outside yours.",
        );
      const f = await e.reviewFacts(c.j.journeyId);
      if (!f.ok) return fromOutcome(f);
      return preview(
        d,
        p,
        "review",
        {
          journeyId: c.j.journeyId,
          version: f.version,
          wordingHash: f.wordingHash,
        },
        { reviewed: false },
        f,
        [
          "You confirm the wording names no diagnosis or procedure, gives no medical advice and suits this cohort. It is recorded once for the cohort and this wording.",
        ],
      );
    }
    case "non_responders":
    case "choices": {
      if (!a.journeyId)
        return refuse("refused", "journey_required", "Give the journeyId.");
      const c = await e.current(baseJourneyId(a.journeyId));
      if (!c || !sees(units, c.j))
        return refuse(
          "not_found",
          "not_found",
          "No such journey in your units.",
        );
      return {
        ok: true,
        ...(a.op === "non_responders"
          ? await e.nonResponderRead(c.j.journeyId)
          : await e.choiceRead(c.j.journeyId)),
      };
    }
    default:
      return undefined;
  }
}
// --- end am-journey-gaps ---

/** confirm_write's hand-off for `journey_*` tokens: checked again, then applied. */
export async function confirmJourney(
  d: ToolsDeps,
  p: Principal,
  b: Pick<Binding, "operation" | "args">,
): Promise<WriteResult<unknown>> {
  const op = b.operation.slice(JOURNEY_TOKEN_PREFIX.length) as JourneyWriteOp;
  const args = b.args as Record<string, unknown>;
  const journeyId = String(args.journeyId ?? "");
  const e = await journeysFor(d);
  // --- am-journey-gaps --- an opt-out given on a call: no journey, checked by ref in the caller's units
  if (op === "call_opt_out") {
    const s = checkScope(p, "all");
    if (!s.ok || !CALL_OPT_OUT_ROLES.includes(p.role))
      return refuse("refused", "role_not_allowed", "Your role cannot do that.");
    const ref = String(args.patientRef ?? "");
    const slm = await slmMayRecord(e, p, ref, s.unitKeys);
    if (slm) return slm;
    const o = await e.applyCallOptOut(p, ref, s.unitKeys);
    if (!o.ok) return fromOutcome(o);
    const { ok: _ok, ...result } = o;
    void _ok;
    return { ok: true, result, auditId: `optout:${ref}:call` };
  }
  // --- end am-journey-gaps ---
  const c = await e.current(journeyId);
  const s = checkScope(p, c ? c.j.unitKeys : "all");
  if (!c || !s.ok)
    return refuse(
      "out_of_scope",
      "out_of_scope",
      "That journey is not in your units.",
    );
  if (
    op === "approve"
      ? !APPROVER_ROLES.includes(p.role)
      : op === "review"
        ? !REVIEW_ROLES.includes(p.role) || !covers(s.unitKeys, c.j)
        : !mayAct(p, c.j)
  )
    return refuse("refused", "role_not_allowed", "Your role cannot do that.");
  let o: Outcome;
  switch (op) {
    case "approve":
      o = await e.applyApprove(p, journeyId, {
        version: Number(args.version),
        wordingHash: String(args.wordingHash),
        audienceSize: Number(args.audienceSize),
      });
      break;
    case "launch":
      o =
        c.j.version !== Number(args.version)
          ? {
              ok: false,
              code: "conflict",
              message: "The journey changed since the preview.",
            }
          : await e.applyLaunch(p, journeyId);
      break;
    case "test":
      o =
        c.j.version !== Number(args.version)
          ? {
              ok: false,
              code: "conflict",
              message: "The journey changed since the preview.",
            }
          : await e.applyTest(p, journeyId);
      break;
    case "edit": {
      const spec = journeySpecSchema.safeParse(args.spec);
      o = spec.success
        ? await e.applyEdit(p, journeyId, Number(args.fromVersion), spec.data)
        : {
            ok: false,
            code: "invalid_spec",
            message: "The stored edit is not valid.",
          };
      break;
    }
    case "pause":
      o = await e.setStatus(p.userId, journeyId, "paused", "owner");
      break;
    case "resume":
      o = await e.setStatus(p.userId, journeyId, "live", "owner");
      break;
    case "stop":
      o = await e.setStatus(p.userId, journeyId, "stopped", "owner");
      break;
    // --- am-journey-gaps ---
    case "review":
      o = await e.applyReview(
        p,
        journeyId,
        {
          version: Number(args.version),
          wordingHash: String(args.wordingHash),
        },
        null,
      );
      break;
    // --- end am-journey-gaps ---
    default:
      return refuse("refused", "unknown_operation", "Unknown operation.");
  }
  if (!o.ok) return fromOutcome(o);
  const { ok: _ok, ...result } = o;
  void _ok;
  return { ok: true, result, auditId: `journey:${journeyId}:${op}` };
}

/** US-3.24: one patient's conversation, by the hashed ref the journey pages and answers show. */
export async function conversationHistory(
  d: ToolsDeps,
  p: Principal,
  units: readonly string[],
  ref: string,
) {
  const e = await journeysFor(d);
  const jids = await e.store.journeysOf(ref);
  const enrolments = (
    await Promise.all(jids.map((jid) => e.store.enrolment(jid, ref)))
  ).filter((x) => !!x);
  const inScope = enrolments.filter((x) => units.includes(x.unitKey));
  if (!inScope.length)
    return refuse("not_found", "not_found", "No such patient in your units.");
  if (p.role === "slm") {
    let mine = false;
    for (const x of inScope)
      if (
        (await e.store.handOffs(baseJourneyId(x.journeyId))).some(
          (h) => h.ref === ref && h.slmId === p.userId,
        )
      )
        mine = true;
    if (!mine)
      return refuse(
        "refused",
        "not_your_lead",
        "An SLM sees the conversations of patients handed to them.",
      );
  }
  return {
    ok: true,
    patientRef: ref,
    journeys: inScope.map((x) => ({
      journeyId: x.journeyId,
      group: x.group,
      version: x.version,
      step: x.closure ? null : x.stepId,
      closure: x.closure,
    })),
    messages: await e.conversation(ref),
  };
}

// ---------------------------------------------------------------- the tools

type Def = ToolDefinition<never, ToolsDeps>;

export const journeyTool = {
  name: "journey",
  description:
    "Patient journeys. library: ready-made specs. approve: marketing+consent; review: clinical lead. Writes give a token for confirm_write.",
  input: journeyArgsSchema,
  roles: JOURNEY_TOOL_ROLES,
  units: (a: JourneyArgs) => {
    const u = (a.spec as { unitKeys?: unknown } | undefined)?.unitKeys;
    return Array.isArray(u) && u.every((x) => typeof x === "string")
      ? (u as string[])
      : a.unit
        ? [a.unit]
        : "all";
  },
  kind: "write",
  handler: (
    d: ToolsDeps,
    ctx: { principal: Principal; units: readonly string[] },
    a: JourneyArgs,
  ) => journeyOp(d, ctx.principal, ctx.units, a),
} as unknown as Def;

export const conversationArgsSchema = z
  .object({ patientRef: z.string().regex(/^[a-f0-9]{40}$/) })
  .strict();

export const conversationHistoryTool = {
  name: "conversation_history",
  description:
    "Every journey message to and from one patient (by patientRef from journey status), with step, status, choice and opt-out. No phone.",
  input: conversationArgsSchema,
  roles: CONVERSATION_ROLES,
  kind: "read",
  handler: (
    d: ToolsDeps,
    ctx: { principal: Principal; units: readonly string[] },
    a: z.infer<typeof conversationArgsSchema>,
  ) => conversationHistory(d, ctx.principal, ctx.units, a.patientRef),
} as unknown as Def;

export const JOURNEY_TOOLS: readonly Def[] = [
  journeyTool,
  conversationHistoryTool,
];
