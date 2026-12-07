/**
 * The journey model (lane am-journey-engine, US-3.3). A journey has versions; each version is a spec: steps,
 * timings, wording per language and closures. A patient's enrolment is pinned to one version.
 *
 * Steps:
 *  - message: wording per language (`text`), an optional approved template (name and params) for when the reply
 *    window is shut, optional buttons (labels per language), then `next`;
 *  - wait: `hours`, then `next` (the no-reply rule: a reminder, a hand-off or a closure);
 *  - choice: waits `hours` for a button tap; each option's button leads to its `next`; no tap leads to `noReply`;
 *  - handoff: a worklist item and a CRM call task for the lead's SLM, then `next`;
 *  - closure: the named end.
 * A free-text reply during a wait or a choice is sorted into an intent (replies.ts); the journey may route an
 * intent to a step (`intents`), otherwise the engine's default applies.
 *
 * No patient data lives in a spec: it is wording and timings only.
 */
import { z } from "zod";
import { audienceDefinitionSchema } from "../audience.js";

export const STEP_KINDS = [
  "message",
  "wait",
  "choice",
  "handoff",
  "closure",
] as const;

/** Ends an author may name. */
export const AUTHOR_CLOSURES = [
  "completed",
  "booked",
  "declined",
  "unreachable",
  "handed_off",
  "already_treated",
] as const;
/** Ends only the engine sets. */
export const SYSTEM_CLOSURES = [
  "admitted",
  "opted_out",
  "stopped",
  "send_failed",
  "expired",
] as const;
export const CLOSURES = [...AUTHOR_CLOSURES, ...SYSTEM_CLOSURES] as const;
export type Closure = (typeof CLOSURES)[number];

export const INTENTS = [
  "wants_call",
  "cost_question",
  "already_treated",
  "stop",
  "other",
] as const;
export type Intent = (typeof INTENTS)[number];

const stepId = z
  .string()
  .regex(/^[a-z0-9_-]{1,30}$/, "step ids are a-z, 0-9, _ and -");
const lang = z.string().regex(/^[a-z]{2}$/, "a two-letter language code");
const wording = z.record(lang, z.string().min(1).max(1000));

const templateRef = z
  .object({
    name: z.string().regex(/^[a-z0-9_]{1,60}$/, "a template's Meta name"),
    params: z.array(z.string().min(1).max(200)).max(10).default([]),
  })
  .strict();

const messageStep = z
  .object({
    id: stepId,
    kind: z.literal("message"),
    text: wording,
    template: templateRef.optional(),
    buttons: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z0-9_]{1,30}$/),
            label: wording,
          })
          .strict(),
      )
      .max(3)
      .optional(),
    next: stepId,
  })
  .strict();
const waitStep = z
  .object({
    id: stepId,
    kind: z.literal("wait"),
    hours: z
      .number()
      .positive()
      .max(24 * 120),
    next: stepId,
  })
  .strict();
const choiceStep = z
  .object({
    id: stepId,
    kind: z.literal("choice"),
    hours: z
      .number()
      .positive()
      .max(24 * 120),
    options: z
      .array(
        z
          .object({
            button: z.string().regex(/^[a-z0-9_]{1,30}$/),
            next: stepId,
          })
          .strict(),
      )
      .min(1)
      .max(3),
    noReply: stepId,
  })
  .strict();
const handoffStep = z
  .object({ id: stepId, kind: z.literal("handoff"), next: stepId })
  .strict();
const closureStep = z
  .object({
    id: stepId,
    kind: z.literal("closure"),
    outcome: z.enum(AUTHOR_CLOSURES),
  })
  .strict();

export const stepSchema = z.discriminatedUnion("kind", [
  messageStep,
  waitStep,
  choiceStep,
  handoffStep,
  closureStep,
]);
export type Step = z.infer<typeof stepSchema>;
export type MessageStep = z.infer<typeof messageStep>;

export const journeySpecSchema = z
  .object({
    name: z.string().trim().min(3).max(80),
    unitKeys: z.array(z.string().min(1).max(64)).min(1).max(20),
    audience: audienceDefinitionSchema,
    languages: z.array(lang).min(1).max(5).default(["en"]),
    start: stepId,
    steps: z.array(stepSchema).min(2).max(60),
    /** Where a free-text intent goes; absent = the engine's default (replies.ts). */
    intents: z.partialRecord(z.enum(INTENTS), stepId).optional(),
  })
  .strict();
export type JourneySpec = z.infer<typeof journeySpecSchema>;

export const JOURNEY_STATUSES = ["draft", "live", "paused", "stopped"] as const;
export type JourneyStatus = (typeof JOURNEY_STATUSES)[number];

export interface Approval {
  by: string;
  at: string;
  version: number;
  /** Hash of the wording (texts, templates, labels) and audience approved; a timing-only edit keeps it. */
  wordingHash: string;
  audienceSize: number;
  consentConfirmed: true;
}

export interface JourneyVersion {
  journeyId: string;
  version: number;
  spec: JourneySpec;
  createdBy: string;
  createdAt: string;
  /** Steps that changed from the previous version (an edit applies to patients who have not reached them). */
  changed: string[];
  testedAt: string | null;
}

export interface Journey {
  journeyId: string;
  name: string;
  ownerId: string;
  unitKeys: string[];
  status: JourneyStatus;
  /** The version new enrolments get. */
  version: number;
  approval: Approval | null;
  launchedAt: string | null;
  /** Why it is paused: owner, auto_opt_out, auto_failure, awaiting_approval. */
  pausedFor: string | null;
  /** The audience window read at launch, for results and conversions. */
  audienceFrom: string | null;
  audienceTo: string | null;
  /** The last daily stuck check. */
  stuck: { day: string; count: number } | null;
  updatedAt: string;
  rev: number;
}

export type Group = "messaged" | "holdout" | "test";

/** One patient in one journey. `patientId` is server only: never in a tool answer, log or page. */
export interface Enrolment {
  journeyId: string;
  patientId: string;
  /** patientHash(patientId): the handle answers and logs carry. */
  ref: string;
  unitKey: string;
  group: Group;
  version: number;
  stepId: string;
  /** When the current step is due (ISO); null once closed. */
  dueAt: string | null;
  closure: Closure | null;
  closedAt: string | null;
  visited: string[];
  /** Steps taken: part of each message key, so a step never sends twice. */
  seq: number;
  /** A message handed to the sender and not settled yet. */
  awaiting: {
    key: string;
    stepId: string;
    since: string;
    template: boolean;
  } | null;
  lastInboundAt: string | null;
  lastChoice: string | null;
  /** Set by the daily pass when complete-day data shows the patient converted (holdout too). */
  converted: "admitted" | null;
  /** Messages sent and failed, for the auto-pause rates and results. */
  sent: number;
  failed: number;
  enrolledAt: string;
  rev: number;
}

export interface ConversationEntry {
  at: string;
  dir: "out" | "in";
  journeyId: string;
  stepId: string | null;
  version: number | null;
  /** Which number: the patient number (journeys) or "opt" for opt-out confirmations. */
  number: "patient";
  kind: "template" | "text" | "reply" | "button" | "system";
  status: string;
  text: string | null;
  choice: string | null;
  intent: Intent | "emergency" | null;
  optOut: "opt_out" | "opt_in" | null;
}

/** Steps by id. */
export const stepsById = (spec: JourneySpec) =>
  new Map(spec.steps.map((s) => [s.id, s]));

/** Every step id a step leads to, with the edge's kind. */
export function edgesOf(
  s: Step,
): { to: string; kind: "next" | "no_reply" | "button" }[] {
  switch (s.kind) {
    case "message":
    case "handoff":
      return [{ to: s.next, kind: "next" }];
    case "wait":
      return [{ to: s.next, kind: "no_reply" }];
    case "choice":
      return [
        ...s.options.map((o) => ({ to: o.next, kind: "button" as const })),
        { to: s.noReply, kind: "no_reply" },
      ];
    case "closure":
      return [];
  }
}
