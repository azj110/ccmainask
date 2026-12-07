/**
 * Journey monitoring reads (lane am-journey-gaps, US-3.25; contract requests C-J1, C-J7): the numbers behind
 * the non-responder, choice-analysis and weekly-review prompts, and the rates on the journeys list. Pure reads
 * over the engine's store: every enrolment, not a page of them. Patients appear by ref only; there is no
 * patient ID, name or number in any answer.
 */
import type { Closure, Enrolment, Journey, JourneySpec } from "./model.js";
import { edgesOf, stepsById } from "./model.js";
import type { JourneyStore } from "./store.js";

/** One decimal: rates are shown as 14.3%, and a long fraction reads like a number in logs and scans. */
const r1 = (v: number) => Math.round(v * 10) / 10;

/** The opt-out and failure rates of a journey's messaged group (the auto-pause's own measure). */
export function ratesOf(es: readonly Enrolment[]) {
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
    optOutPct: messaged.length ? r1((optedOut * 100) / messaged.length) : 0,
    failurePct: sent + failed ? r1((failed * 100) / (sent + failed)) : 0,
  };
}

/** C-J1: counts and rates for one row of the journeys list. */
export function listStats(es: readonly Enrolment[]) {
  const real = es.filter((e) => e.group !== "test");
  return {
    counts: {
      messaged: real.filter((e) => e.group === "messaged").length,
      holdout: real.filter((e) => e.group === "holdout").length,
      open: real.filter((e) => e.group === "messaged" && !e.closure).length,
    },
    rates: ratesOf(real),
  };
}

const REF_LIMIT = 200;

/**
 * G6: messaged patients who never replied. Open ones by the step they wait at (and where silence takes them
 * next); closed ones by their ending. `refs` lists the open ones (at most 200) for the conversation page.
 */
export function nonResponders(spec: JourneySpec, es: readonly Enrolment[]) {
  const byId = stepsById(spec);
  const m = es.filter((e) => e.group === "messaged" && e.sent > 0);
  const silent = m.filter((e) => !e.lastInboundAt);
  const open = silent.filter((e) => !e.closure);
  const atStep = new Map<string, number>();
  for (const e of open) atStep.set(e.stepId, (atStep.get(e.stepId) ?? 0) + 1);
  const closed: Partial<Record<Closure, number>> = {};
  for (const e of silent)
    if (e.closure) closed[e.closure] = (closed[e.closure] ?? 0) + 1;
  return {
    messaged: m.length,
    silent: silent.length,
    open: open.length,
    byStep: [...atStep.entries()]
      .map(([step, patients]) => {
        const s = byId.get(step);
        const next = s
          ? (edgesOf(s).find((x) => x.kind === "no_reply")?.to ??
            (s.kind === "message" || s.kind === "handoff" ? s.next : null))
          : null;
        return {
          step,
          kind: s?.kind ?? null,
          patients,
          nextIfSilent: next,
          nextKind: next ? (byId.get(next)?.kind ?? null) : null,
        };
      })
      .sort((a, b) => b.patients - a.patients || a.step.localeCompare(b.step)),
    closed,
    refs: open.slice(0, REF_LIMIT).map((e) => e.ref),
    refsCapped: open.length > REF_LIMIT,
  };
}

/**
 * G4: which buttons patients tapped at each choice and how free-text replies were sorted, from the conversation
 * log (every tap, not only each patient's last one).
 */
export async function choiceAnalysis(
  store: JourneyStore,
  journeyId: string,
  spec: JourneySpec,
  es: readonly Enrolment[],
) {
  const byId = stepsById(spec);
  const m = es.filter((e) => e.group === "messaged");
  const taps = new Map<string, Map<string, number>>();
  const intents: Record<string, number> = {};
  let replied = 0;
  let tapped = 0;
  for (const e of m) {
    if (!e.lastInboundAt) continue;
    replied++;
    let any = false;
    for (const c of await store.conversation(e.ref)) {
      if (c.dir !== "in" || c.journeyId !== journeyId) continue;
      if (c.choice && c.stepId) {
        const t = taps.get(c.stepId) ?? new Map<string, number>();
        t.set(c.choice, (t.get(c.choice) ?? 0) + 1);
        taps.set(c.stepId, t);
        any = true;
      }
      if (c.intent) intents[c.intent] = (intents[c.intent] ?? 0) + 1;
    }
    if (any) tapped++;
  }
  return {
    messaged: m.filter((e) => e.sent > 0).length,
    replied,
    tapped,
    choices: [...taps.entries()].flatMap(([step, t]) => {
      const s = byId.get(step);
      return [...t.entries()].map(([button, patients]) => {
        const to =
          s?.kind === "choice"
            ? (s.options.find((o) => o.button === button)?.next ?? null)
            : null;
        const end = to ? byId.get(to) : undefined;
        return {
          step,
          button,
          patients,
          leadsTo: to,
          endsAs: end?.kind === "closure" ? end.outcome : null,
        };
      });
    }),
    intents,
    notes: [
      "Taps are counted from the conversation log; a patient who tapped twice at one step counts twice.",
      "By specialty and segment is not available: an enrolment does not keep the lead's specialty.",
    ],
  };
}

/**
 * G13: every launched journey in scope over the last `days`: reach, replies, opt-outs, hand-offs and their
 * timeliness, and what needs a decision. Holdout results come from each journey's own results read.
 */
export async function weeklyReview(
  store: JourneyStore,
  journeys: readonly Journey[],
  o: { now: Date; days: number; handoffDueHours: number },
) {
  const since = new Date(o.now.getTime() - o.days * 86_400_000).toISOString();
  const rows = [];
  for (const j of journeys) {
    if (j.status === "draft") continue;
    const es = (await store.enrolments(j.journeyId)).filter(
      (e) => e.group !== "test",
    );
    const hos = await store.handOffs(j.journeyId);
    const weekHos = hos.filter((h) => h.at >= since);
    const overdue = hos.filter(
      (h) =>
        h.crmStatus !== "done" &&
        Date.parse(h.at) + o.handoffDueHours * 3_600_000 < o.now.getTime(),
    ).length;
    const m = es.filter((e) => e.group === "messaged");
    const decision = j.pausedFor?.startsWith("auto_")
      ? "auto_paused"
      : j.status === "paused"
        ? "paused"
        : (j.stuck?.count ?? 0) > 0
          ? "stuck"
          : null;
    rows.push({
      journeyId: j.journeyId,
      name: j.name,
      status: j.status,
      pausedFor: j.pausedFor,
      units: j.unitKeys,
      owner: j.ownerId,
      enrolledThisWeek: es.filter((e) => e.enrolledAt >= since).length,
      repliedThisWeek: m.filter(
        (e) => e.lastInboundAt && e.lastInboundAt >= since,
      ).length,
      optedOutThisWeek: m.filter(
        (e) => e.closure === "opted_out" && (e.closedAt ?? "") >= since,
      ).length,
      closedThisWeek: m.filter((e) => e.closure && (e.closedAt ?? "") >= since)
        .length,
      handOffsThisWeek: weekHos.length,
      handOffsOverdue: overdue,
      open: m.filter((e) => !e.closure).length,
      rates: ratesOf(es),
      needsDecision: decision,
    });
  }
  return {
    since: since.slice(0, 10),
    days: o.days,
    journeys: rows,
    needDecision: rows.filter((r) => r.needsDecision).length,
  };
}
