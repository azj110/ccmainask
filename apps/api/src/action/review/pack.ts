/**
 * The weekly review pack (lane am-review; US-1.20, PRD Flow 1.6, playbook H3). For each unit, in order:
 *  1. last week's actions and where each stands;
 *  2. the bottleneck;
 *  3. the cause by specialty and doctor;
 *  4. the open proposals (status proposed, raised by detection).
 *
 * The bottleneck and the cause are Command Center's own Insights (octa/data/insights.ts, read through the
 * dashboard's "insights" section): compliance, advice and admission, each with its target (an approved
 * Settings target, else the page's benchmark) and its top specialties with two doctors each. The only choice
 * made here is which stage is the bottleneck: the one whose rate is furthest below its target (now ÷ target),
 * recorded in the lane's decisions for the owner.
 *
 * The feed gate is checked for every day of the week. A day that is not actionable is named in one line and
 * the unit's figures are not available (null with the reason, never estimated); its actions and proposals are
 * still shown (playbook H3: "reviewed on actions only").
 *
 * Stored as JSON at pk REVIEW#<unit>#<week start> sk PACK for the workspace's Review pack page. Aggregates and
 * action text only: never a patient name, phone or UHID.
 */
import type { Action, IsActionable } from "../contracts.js";
import { auditPk, isOpen } from "../ledger/keys.js";
import type { ActionStore } from "../ledger/store.js";
import { addDays } from "../settings/calendar.js";
import { redact, unitLabel } from "../notify/email.js";
import {
  INSIGHT_BENCHMARK,
  type InsightRow,
} from "../../octa/data/insights.js";
import type { Db, Item } from "../../octa/platform/store.js";

export const PACK_SCHEMA = "review-pack/1";
export const packPk = (unitKey: string, weekFrom: string) =>
  `REVIEW#${unitKey}#${weekFrom}`;
export const PACK_SK = "PACK";

export type Stage = "compliance" | "advice" | "admission";
export const STAGE_LABEL: Record<Stage, string> = {
  compliance: "Compliance",
  advice: "Advise %",
  admission: "Advised to IP (surgical)",
};

/** One Insights table as the dashboard's "insights" section returns it (sections.ts). */
export type InsightStage = {
  now: number | null;
  /** Per cent; absent for advice, which is measured against each specialty's organization average. */
  target?: number;
  approved?: boolean;
  rows: InsightRow[];
};
export type InsightsResult =
  | {
      ok: true;
      compliance?: InsightStage;
      advice?: InsightStage;
      admission?: InsightStage;
      /** Why a stage did not load, keyed insightCompliance / insightAdvice / insightAdmission. */
      unavailable: Record<string, string>;
    }
  | { ok: false; reason: string };
/** Command Center's Insights for one unit and dates (inclusive). */
export type InsightsRead = (
  unitKey: string,
  from: string,
  to: string,
) => Promise<InsightsResult>;

export type PackDeps = {
  store: ActionStore;
  /** The ledger's table, for its audit partitions (what moved last week). */
  db: Db;
  table: string;
  insights: InsightsRead;
  isActionable: IsActionable;
  now?: () => Date;
};

export type PackAction = {
  actionId: string;
  title: string;
  type: Action["type"];
  status: Action["status"];
  ownerId: string;
  raisedBy: string;
  dueDate: string;
  checkDate: string | null;
  overdue: boolean;
  /** Something happened to it during the week (a ledger event). */
  movedLastWeek: boolean;
  escalatedTo: string | null;
};
export type PackStage = {
  stage: Stage;
  label: string;
  /** Per cent; null with `reason` when not available. */
  now: number | null;
  target: number | null;
  targetKind: "approved" | "benchmark" | null;
  reason: string | null;
  note: string | null;
};
export type PackSpecialty = Omit<InsightRow, "steps">;
export type PackProposal = {
  actionId: string;
  title: string;
  target: Action["target"];
  evidence: Action["evidence"];
  ownerId: string;
  dueDate: string;
  checkDate: string | null;
  createdAt: string;
  rule: string | null;
};
export type ReviewPack = {
  schema: typeof PACK_SCHEMA;
  unitKey: string;
  unitLabel: string;
  week: { from: string; to: string };
  builtAt: string;
  /** The one line about incomplete data, or null when every day was complete. */
  dataNote: string | null;
  actions: PackAction[];
  bottleneck: {
    stage: Stage;
    label: string;
    now: number;
    target: number;
    targetKind: "approved" | "benchmark";
  } | null;
  bottleneckReason: string | null;
  stages: PackStage[];
  cause: { stage: Stage; specialties: PackSpecialty[] } | null;
  causeReason: string | null;
  proposals: PackProposal[];
};

const DETECTION = "system:detection";
/** Statuses where nothing is waiting on the owner, so a passed due date is not "overdue". */
const NOT_OWED: readonly Action["status"][] = [
  "done_claimed",
  "awaiting_data",
  "landed",
];
const UNAVAILABLE_KEY: Record<Stage, string> = {
  compliance: "insightCompliance",
  advice: "insightAdvice",
  admission: "insightAdmission",
};
const MATURITY_NOTE =
  "Advice from the last few weeks has not had its 90 days to convert, so this rate is not final.";

/** The seven days ending the day before `runDay`. */
export const weekBefore = (runDay: string) => ({
  from: addDays(runDay, -7),
  to: addDays(runDay, -1),
});

const days = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

/** Action ids with a ledger event on any day of the week (the ledger's audit partitions). */
async function movedIn(
  deps: Pick<PackDeps, "db" | "table">,
  from: string,
  to: string,
): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const d of days(from, to)) {
    let cursor: string | undefined;
    do {
      const page = await deps.db.query(deps.table, auditPk(d), {
        ...(cursor ? { cursor } : {}),
      });
      for (const i of page.items) {
        const detail = i.detail as { actionId?: unknown } | undefined;
        if (String(i.action ?? "").startsWith("action.") && detail?.actionId)
          ids.add(String(detail.actionId));
      }
      cursor = page.cursor;
    } while (cursor);
  }
  return ids;
}

const rank = (a: PackAction) =>
  a.status === "escalated" ? 0 : a.overdue ? 1 : isOpen(a.status) ? 2 : 3;

/** Stages from the Insights read, and the bottleneck among them. */
export function stagesFrom(read: InsightsResult): {
  stages: PackStage[];
  bottleneck: ReviewPack["bottleneck"];
  bottleneckReason: string | null;
} {
  const order: Stage[] = ["compliance", "advice", "admission"];
  const stages = order.map((stage): PackStage => {
    const base = {
      stage,
      label: STAGE_LABEL[stage],
      note: stage === "admission" ? MATURITY_NOTE : null,
    };
    if (!read.ok)
      return {
        ...base,
        now: null,
        target: null,
        targetKind: null,
        reason: read.reason,
      };
    const s = read[stage];
    if (!s || s.now === null || s.now === undefined)
      return {
        ...base,
        now: null,
        target: null,
        targetKind: null,
        reason:
          read.unavailable[UNAVAILABLE_KEY[stage]] ??
          "No figures for this stage in the week",
      };
    // Advice is judged per specialty against the organization's average; the unit line uses the page's benchmark.
    const target =
      stage === "advice" ? INSIGHT_BENCHMARK.advice * 100 : (s.target ?? null);
    return {
      ...base,
      now: round1(s.now),
      target: round1(target),
      targetKind:
        target === null ? null : s.approved ? "approved" : "benchmark",
      reason: null,
    };
  });
  let best: PackStage | null = null;
  let bestRatio = 1;
  for (const s of stages)
    if (s.now !== null && s.target) {
      const ratio = s.now / s.target;
      if (ratio < bestRatio) {
        best = s;
        bestRatio = ratio;
      }
    }
  const measured = stages.filter((s) => s.now !== null && s.target);
  return {
    stages,
    bottleneck: best
      ? {
          stage: best.stage,
          label: best.label,
          now: best.now!,
          target: best.target!,
          targetKind: best.targetKind ?? "benchmark",
        }
      : null,
    bottleneckReason: best
      ? null
      : measured.length
        ? "Every stage with figures is at or above its target."
        : "No stage has figures for the week.",
  };
}

/** Per cent to one decimal, as the dashboard shows it; null stays null. */
export const round1 = (n: number | null): number | null =>
  n === null ? null : Math.round(n * 10) / 10;
const strip = (r: InsightRow): PackSpecialty => ({
  dept: r.dept,
  val: round1(r.val),
  bench: round1(r.bench)!,
  base: r.base,
  share: round1(r.share),
  gapN: r.gapN,
  pts: round1(r.pts),
  docs: r.docs.map((d) => ({ ...d, val: round1(d.val) })),
  opp: r.opp === null ? null : Math.round(r.opp),
  oppWhy: r.oppWhy,
});

/** Build one unit's pack for the week (inclusive). A read only: storing and emailing are the job's. */
export async function buildReviewPack(
  deps: PackDeps,
  unitKey: string,
  week: { from: string; to: string },
  moved?: Set<string>,
): Promise<ReviewPack> {
  const now = (deps.now ?? (() => new Date()))();
  const packDay = addDays(week.to, 1);
  const movedIds = moved ?? (await movedIn(deps, week.from, week.to));

  // 1. Last week's actions: open now, or moved during the week; detection proposals go to section 4.
  const open = await deps.store.unitOpen(unitKey);
  const seen = new Map(open.map((a) => [a.actionId, a]));
  for (const id of movedIds)
    if (!seen.has(id)) {
      const a = await deps.store.get(id);
      if (a && a.unitKey === unitKey) seen.set(id, a);
    }
  const all = [...seen.values()];
  const isProposal = (a: Action) =>
    a.status === "proposed" && a.raisedBy === DETECTION;
  const actions = all
    .filter((a) => !isProposal(a))
    .map(
      (a): PackAction => ({
        actionId: a.actionId,
        title: redact(a.title),
        type: a.type,
        status: a.status,
        ownerId: a.ownerId,
        raisedBy: a.raisedBy,
        dueDate: a.dueDate,
        checkDate: a.checkDate,
        overdue:
          isOpen(a.status) &&
          !NOT_OWED.includes(a.status) &&
          a.dueDate < packDay,
        movedLastWeek: movedIds.has(a.actionId),
        escalatedTo: a.escalatedTo ?? null,
      }),
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0),
    );

  // 2–3. Figures, only when every day of the week is actionable.
  const short: string[] = [];
  for (const d of days(week.from, week.to)) {
    const r = await deps.isActionable(unitKey, d);
    if (!r.actionable) short.push(`${d} (${r.reason})`);
  }
  const dataNote = short.length
    ? `Data for ${unitLabel(unitKey)} is not complete on ${short.join(", ")}: the bottleneck and cause are not available this week; actions and proposals are shown.`
    : null;
  let read: InsightsResult;
  if (short.length)
    read = { ok: false, reason: "Not available: incomplete data in the week" };
  else {
    try {
      read = await deps.insights(unitKey, week.from, week.to);
    } catch {
      read = { ok: false, reason: "The figures could not be read" };
    }
  }
  const { stages, bottleneck, bottleneckReason } = stagesFrom(read);
  const causeStage = bottleneck?.stage;
  const rows = causeStage && read.ok ? read[causeStage]?.rows : undefined;
  const cause =
    causeStage && rows
      ? { stage: causeStage, specialties: rows.map(strip) }
      : null;

  // 4. Open proposals from detection.
  const proposals = all
    .filter(isProposal)
    .map(
      (a): PackProposal => ({
        actionId: a.actionId,
        title: redact(a.title),
        target: a.target,
        evidence: a.evidence.map((e) => ({
          label: redact(e.label),
          value: redact(e.value),
        })),
        ownerId: a.ownerId,
        dueDate: a.dueDate,
        checkDate: a.checkDate,
        createdAt: a.createdAt,
        rule: a.source?.rule ?? null,
      }),
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));

  return {
    schema: PACK_SCHEMA,
    unitKey,
    unitLabel: unitLabel(unitKey),
    week,
    builtAt: now.toISOString(),
    dataNote,
    actions,
    bottleneck,
    bottleneckReason: short.length
      ? "Not available: incomplete data in the week"
      : bottleneckReason,
    stages,
    cause,
    causeReason: cause
      ? null
      : short.length
        ? "Not available: incomplete data in the week"
        : bottleneck
          ? "No specialty rows for the bottleneck stage"
          : "No bottleneck, so no cause",
    proposals,
  };
}

/** A stored pack, or null (for am-ledger-tools' route; the route applies scope first). */
export async function readReviewPack(
  db: Db,
  table: string,
  unitKey: string,
  weekFrom: string,
): Promise<ReviewPack | null> {
  const item = await db.get(table, packPk(unitKey, weekFrom), PACK_SK);
  return item?.pack ? (item.pack as ReviewPack) : null;
}

/** Store a pack once (ifNew). Returns the stored pack: this one, or the one already there. */
export async function storeReviewPack(
  db: Db,
  table: string,
  pack: ReviewPack,
): Promise<ReviewPack> {
  const item: Item = {
    pk: packPk(pack.unitKey, pack.week.from),
    sk: PACK_SK,
    entity: "review_pack",
    version: 1,
    pack: JSON.parse(JSON.stringify(pack)) as Record<string, unknown>,
  };
  if (await db.transact([{ table, item, ifNew: true }])) return pack;
  return (
    (await readReviewPack(db, table, pack.unitKey, pack.week.from)) ?? pack
  );
}

export { movedIn as actionsMovedIn };
