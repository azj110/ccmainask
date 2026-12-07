/**
 * Journey validation (lane am-journey-engine, US-3.4, 3.5, 3.6). Pure: a spec and the rules in, a list of
 * failures out, each naming the step or branch and, for wording, quoting the phrase.
 *
 *  - Every path ends: every step a step leads to exists, nothing loops, and every step is reached; with those,
 *    every path from the start ends at a closure (US-3.4).
 *  - Templates: a message needs an approved template wherever the reply window may be shut when it is due:
 *    the first message, any message after a wait (or a choice's no-reply) longer than the window, adding waits
 *    along the way. A message reached only by the patient's own tap or reply goes as free text (US-3.5).
 *  - Wording: no text, button or template parameter names a diagnosis or procedure or gives medical advice;
 *    the word lists are settings (US-3.6).
 *  - The longest path stays within the maximum journey length; the step count within the maximum.
 */
import { normalise } from "../settings-defs.js";
import {
  edgesOf,
  stepsById,
  type JourneySpec,
  type MessageStep,
  type Step,
} from "./model.js";

export interface ValidationRules {
  replyWindowHours: number;
  maxLengthDays: number;
  maxSteps: number;
  blockedClinical: readonly string[];
  blockedAdvice: readonly string[];
  /** Whether a template name is approved for the patient number. */
  templateApproved: (name: string) => boolean;
}

export type ValidationCode =
  | "duplicate_step"
  | "missing_start"
  | "branch_without_closure"
  | "loop"
  | "unreached_step"
  | "button_not_offered"
  | "template_required"
  | "template_not_approved"
  | "wording_missing"
  | "clinical_wording"
  | "medical_advice"
  | "too_long"
  | "too_many_steps"
  // --- am-journey-gaps --- a clinical cohort's wording not yet reviewed by a clinical lead (Flow 3.6)
  | "clinical_review_required";

export interface ValidationFailure {
  code: ValidationCode;
  step: string | null;
  message: string;
  /** The phrase that failed, for wording. */
  phrase?: string;
}

export interface ValidationResult {
  ok: boolean;
  failures: ValidationFailure[];
  longestHours: number;
  templates: string[];
}

/** A phrase of `list` that `text` contains as whole words (normalised), or null. */
export function phraseIn(text: string, list: readonly string[]): string | null {
  const t = ` ${normalise(text)} `;
  for (const p of list) if (p && t.includes(` ${p} `)) return p;
  return null;
}

export function validateSpec(
  spec: JourneySpec,
  r: ValidationRules,
): ValidationResult {
  const failures: ValidationFailure[] = [];
  const fail = (
    code: ValidationCode,
    step: string | null,
    message: string,
    phrase?: string,
  ) => failures.push({ code, step, message, ...(phrase ? { phrase } : {}) });

  const seen = new Set<string>();
  for (const s of spec.steps) {
    if (seen.has(s.id))
      fail("duplicate_step", s.id, `Step "${s.id}" is defined twice.`);
    seen.add(s.id);
  }
  if (spec.steps.length > r.maxSteps)
    fail(
      "too_many_steps",
      null,
      `The journey has ${spec.steps.length} steps; the most is ${r.maxSteps}.`,
    );
  const byId = stepsById(spec);
  if (!byId.has(spec.start))
    fail(
      "missing_start",
      null,
      `The start step "${spec.start}" does not exist.`,
    );

  // Every edge leads to a step that exists (US-3.4: the branch is named).
  const edgeName = (s: Step, kind: string, to: string) =>
    s.kind === "choice" && kind === "button"
      ? `choice "${s.id}" option "${s.options.find((o) => o.next === to)?.button}"`
      : kind === "no_reply"
        ? `the no-reply branch of "${s.id}"`
        : `"${s.id}"`;
  for (const s of spec.steps)
    for (const e of edgesOf(s))
      if (!byId.has(e.to))
        fail(
          "branch_without_closure",
          s.id,
          `${edgeName(s, e.kind, e.to)} leads to "${e.to}", which does not exist, so that branch has no closure.`,
        );
  for (const [intent, to] of Object.entries(spec.intents ?? {}))
    if (to && !byId.has(to))
      fail(
        "branch_without_closure",
        null,
        `The ${intent} reply leads to "${to}", which does not exist, so that branch has no closure.`,
      );

  // No loops, and every step reached (from the start or an intent's step).
  const entries = [
    spec.start,
    ...Object.values(spec.intents ?? {}).filter((x): x is string => !!x),
  ].filter((x) => byId.has(x));
  const state = new Map<string, "open" | "done">();
  const order: string[] = [];
  let looped = false;
  const visit = (id: string, path: string[]) => {
    const st = state.get(id);
    if (st === "done") return;
    if (st === "open") {
      if (!looped) {
        const cycle = [...path.slice(path.indexOf(id)), id];
        fail(
          "loop",
          id,
          `The path ${cycle.map((x) => `"${x}"`).join(" -> ")} loops, so a patient on it may never reach a closure.`,
        );
      }
      looped = true;
      return;
    }
    state.set(id, "open");
    const s = byId.get(id)!;
    for (const e of edgesOf(s)) if (byId.has(e.to)) visit(e.to, [...path, id]);
    state.set(id, "done");
    order.push(id);
  };
  for (const e of entries) visit(e, []);
  for (const s of spec.steps)
    if (!state.has(s.id))
      fail("unreached_step", s.id, `Step "${s.id}" is never reached.`);

  // Choice buttons must be offered by a message that leads to the choice.
  for (const s of spec.steps) {
    if (s.kind !== "choice") continue;
    const offered = new Set(
      spec.steps
        .filter(
          (m): m is MessageStep => m.kind === "message" && m.next === s.id,
        )
        .flatMap((m) => (m.buttons ?? []).map((b) => b.id)),
    );
    for (const o of s.options)
      if (!offered.has(o.button))
        fail(
          "button_not_offered",
          s.id,
          `Choice "${s.id}" waits for button "${o.button}", but no message before it offers that button.`,
        );
  }

  // Hours since the patient last wrote, at most, when each step is due (Infinity: never wrote).
  let longestHours = 0;
  if (!looped && byId.has(spec.start)) {
    const since = new Map<string, number>();
    const length = new Map<string, number>();
    const bump = (m: Map<string, number>, id: string, v: number) =>
      m.set(id, Math.max(m.get(id) ?? -1, v));
    bump(since, spec.start, Infinity);
    bump(length, spec.start, 0);
    for (const id of Object.values(spec.intents ?? {}))
      if (id && byId.has(id)) bump(since, id, 0);
    for (const id of [...order].reverse()) {
      const s = byId.get(id)!;
      const at = since.get(id) ?? Infinity;
      const len = length.get(id) ?? 0;
      for (const e of edgesOf(s)) {
        if (!byId.has(e.to)) continue;
        const delay =
          e.kind === "no_reply" && (s.kind === "wait" || s.kind === "choice")
            ? s.hours
            : 0;
        bump(since, e.to, e.kind === "button" ? 0 : at + delay);
        bump(length, e.to, len + delay);
      }
    }
    for (const s of spec.steps) {
      longestHours = Math.max(longestHours, length.get(s.id) ?? 0);
      if (s.kind !== "message") continue;
      const h = since.get(s.id) ?? Infinity;
      if (h >= r.replyWindowHours && !s.template)
        fail(
          "template_required",
          s.id,
          h === Infinity
            ? `Message "${s.id}" may start a conversation, so it needs an approved template.`
            : `Message "${s.id}" may come ${h} hours after the patient last wrote, past the ${r.replyWindowHours}-hour window, so it needs an approved template.`,
        );
    }
    if (longestHours > r.maxLengthDays * 24)
      fail(
        "too_long",
        null,
        `The longest path takes ${Math.round(longestHours / 24)} days; the most is ${r.maxLengthDays}.`,
      );
  }

  // Templates approved; wording present in every language and free of clinical detail and advice.
  const templates = new Set<string>();
  for (const s of spec.steps) {
    if (s.kind !== "message") continue;
    if (s.template) {
      templates.add(s.template.name);
      if (!r.templateApproved(s.template.name))
        fail(
          "template_not_approved",
          s.id,
          `Message "${s.id}" uses template "${s.template.name}", which is not an approved template.`,
        );
    }
    const texts: { where: string; text: string }[] = [];
    for (const l of spec.languages) {
      const t = s.text[l];
      if (!t)
        fail(
          "wording_missing",
          s.id,
          `Message "${s.id}" has no wording in "${l}".`,
        );
      else texts.push({ where: `(${l})`, text: t });
      for (const b of s.buttons ?? []) {
        const label = b.label[l];
        if (!label)
          fail(
            "wording_missing",
            s.id,
            `Button "${b.id}" of "${s.id}" has no label in "${l}".`,
          );
        else texts.push({ where: `button "${b.id}" (${l})`, text: label });
      }
    }
    for (const p of s.template?.params ?? [])
      texts.push({ where: "template parameter", text: p });
    for (const t of texts) {
      const clinical = phraseIn(t.text, r.blockedClinical);
      if (clinical)
        fail(
          "clinical_wording",
          s.id,
          `Message "${s.id}" ${t.where} names a diagnosis or procedure: "${clinical}".`,
          clinical,
        );
      const advice = phraseIn(t.text, r.blockedAdvice);
      if (advice)
        fail(
          "medical_advice",
          s.id,
          `Message "${s.id}" ${t.where} gives medical advice: "${advice}".`,
          advice,
        );
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    longestHours: Number.isFinite(longestHours) ? longestHours : 0,
    templates: [...templates].sort(),
  };
}
