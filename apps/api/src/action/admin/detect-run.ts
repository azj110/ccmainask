/**
 * Run detection now (lane am-admin-gaps). A leader asks for the daily detection run on one of their units and
 * a data day (yesterday by default, back to jobs.catchup_days) without waiting for the 10:30 job. It is the
 * same run the scheduled job makes (`runDetect` on the job's own deps), so it is:
 * - idempotent: a unit and day the job already finished writes nothing (the job's once-per-day record);
 * - gated: a day whose data is incomplete is refused with the feed gate's reason (US-0.6);
 * - rate-limited: detection.run_now_per_hour runs per unit and IST hour;
 * - two-step: the preview checks all of that and returns a token; confirm_write (or POST /confirm) runs it;
 * - audited: one audit row and one locked-record entry per run, with counts only.
 * Ids, days and counts only: never a patient detail.
 */
import type { Principal, Preview, WriteResult } from "../contracts.js";
import { auditPk } from "../ledger/keys.js";
import { recordSafely } from "../audit/locked-record.js";
import { RULES } from "../detection/rules/index.js";
import { RUN_PK, type JobDeps } from "../jobs/common.js";
import { runDetect } from "../jobs/detect.js";
import { LEADER_ROLES } from "../tools/access.js";
import type { ToolsDeps } from "../tools/deps.js";
import { settingNumber } from "../tools/settings-read.js";
import { issueToken, type Binding } from "../tools/tokens.js";
import { addDays, istDay } from "../settings/calendar.js";
import { ADMIN_KEYS } from "./settings-defs.js";

export const DETECT_RUN_OP = "detect_run";

type Refusal = Extract<WriteResult<unknown>, { ok: false }>;
const refuse = (
  reason: Refusal["reason"],
  code: string,
  message: string,
): Refusal => ({ ok: false, reason, code, message });

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const RUN_NOW_PK = (unitKey: string) => `ACTION#RUNNOW#${unitKey}`;
/** The IST hour a run is counted in. */
const hourOf = (at: Date) =>
  new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 13);

/** The job's deps: the request's own (tests, dev) or the scheduled job's, built from the environment. */
async function jobFor(d: ToolsDeps): Promise<JobDeps | null> {
  if (d.detectJob) return d.detectJob();
  const [{ jobDeps }, { productionNotify }] = await Promise.all([
    import("../jobs/run.js"),
    import("../wiring.js"),
  ]);
  return jobDeps(process.env, await productionNotify());
}

type Checked = { job: JobDeps; unitKey: string; day: string };

/** Everything the preview and the confirm both check; the run itself re-checks the day and the gate. */
async function check(
  d: ToolsDeps,
  p: Principal,
  a: { unitKey: string; day?: string | undefined },
): Promise<Checked | Refusal> {
  if (!LEADER_ROLES.includes(p.role))
    return refuse(
      "refused",
      "role_not_allowed",
      "Only a leader can run detection now.",
    );
  if (!p.unitKeys.includes(a.unitKey))
    return refuse(
      "out_of_scope",
      "out_of_scope",
      `That unit is not yours. You may run: ${p.unitKeys.map(d.unitLabel).join(", ")}.`,
    );
  const yesterday = addDays(istDay(d.now()), -1);
  const day = a.day ?? yesterday;
  const back = await settingNumber(d, "jobs.catchup_days");
  const first = addDays(yesterday, 1 - back);
  if (!DAY.test(day) || day > yesterday || day < first)
    return refuse(
      "refused",
      "invalid_day",
      `Pick a data day from ${first} to ${yesterday} (YYYY-MM-DD): today's data is not in yet, and older days are past the catch-up window.`,
    );
  let job: JobDeps | null;
  try {
    job = await jobFor(d);
  } catch {
    job = null;
  }
  if (!job)
    return refuse(
      "refused",
      "not_configured",
      "Detection cannot run on this server: the warehouse is not connected.",
    );
  if (!job.unitKeys.includes(a.unitKey))
    return refuse(
      "refused",
      "unit_not_detected",
      `Detection does not cover ${d.unitLabel(a.unitKey)}.`,
    );
  return { job, unitKey: a.unitKey, day };
}

/** The job's record of a finished unit and day, when there is one. */
async function lastRun(job: JobDeps, unitKey: string, day: string) {
  const i = await job.db.get(job.table, RUN_PK, `detect#${day}#${unitKey}`);
  return i
    ? {
        at: String(i.at ?? ""),
        counts: (i.counts ?? {}) as Record<string, number>,
      }
    : null;
}

const ranText = (
  label: string,
  day: string,
  r: { at: string; counts: Record<string, number> },
) =>
  `Detection already ran for ${label} on ${day}` +
  (r.at ? ` (at ${r.at.slice(11, 16)} UTC)` : "") +
  `: ${r.counts.proposed ?? 0} proposed, ${r.counts.backlog ?? 0} waiting in the backlog. A second run writes nothing.`;

async function gateOf(c: Checked) {
  try {
    return await c.job.isActionable(c.unitKey, c.day);
  } catch {
    return {
      actionable: false,
      reason: "data status could not be read",
      kind: "unreadable" as const,
    };
  }
}

async function used(d: ToolsDeps, unitKey: string) {
  const i = await d.db.get(d.table, RUN_NOW_PK(unitKey), hourOf(d.now()));
  return Number(i?.count ?? 0);
}

/** The preview: what would run, or why not. Nothing is written but the token. */
export async function previewDetectRun(
  d: ToolsDeps,
  p: Principal,
  a: { unitKey: string; day?: string | undefined },
): Promise<{ ok: true; preview: Preview<unknown> } | Refusal> {
  const c = await check(d, p, a);
  if ("ok" in c) return c;
  const label = d.unitLabel(c.unitKey);
  const prior = await lastRun(c.job, c.unitKey, c.day);
  if (prior)
    return refuse("refused", "already_ran", ranText(label, c.day, prior));
  const g = await gateOf(c);
  if (!g.actionable)
    return refuse(
      "not_actionable_day",
      "not_actionable_day",
      `The data for ${label} on ${c.day} is not complete (${g.reason}). Detection runs once it is.`,
    );
  const max = await settingNumber(d, ADMIN_KEYS.runNowPerHour);
  if ((await used(d, c.unitKey)) >= max)
    return refuse(
      "refused",
      "rate_limited",
      `${label} has had ${max} on-demand run${max > 1 ? "s" : ""} this hour (setting ${ADMIN_KEYS.runNowPerHour}). Try again next hour.`,
    );
  const rules: string[] = [];
  for (const r of RULES)
    if ((await c.job.settings.get(r.setting, null))?.value === "on")
      rules.push(r.name);
  const tok = await issueToken(d, {
    userId: p.userId,
    operation: DETECT_RUN_OP,
    args: { unitKey: c.unitKey, day: c.day },
    actionId: null,
    version: null,
  });
  return {
    ok: true,
    preview: {
      ...tok,
      operation: DETECT_RUN_OP,
      current: { lastRun: null },
      proposed: { unitKey: c.unitKey, unit: label, day: c.day, rules },
      warnings: [
        "Proposals go to the unit's owners, exactly as the daily run's do, and the daily run then skips this unit and day.",
      ],
    },
  };
}

/** confirm_write's step: checked again, then the job's own run for this unit and day. */
export async function confirmDetectRun(
  d: ToolsDeps,
  p: Principal,
  b: Pick<Binding, "args">,
): Promise<WriteResult<unknown>> {
  const a = b.args as { unitKey: string; day: string };
  const c = await check(d, p, a);
  if ("ok" in c) return c;
  const label = d.unitLabel(c.unitKey);
  const prior = await lastRun(c.job, c.unitKey, c.day);
  if (prior)
    return refuse("refused", "already_ran", ranText(label, c.day, prior));
  const max = await settingNumber(d, ADMIN_KEYS.runNowPerHour);
  const now = d.now();
  if (
    !(await d.db.bump(
      d.table,
      RUN_NOW_PK(c.unitKey),
      hourOf(now),
      1,
      max,
      Math.floor(now.getTime() / 1000) + 2 * 3600,
    ))
  )
    return refuse(
      "refused",
      "rate_limited",
      `${label} has had ${max} on-demand run${max > 1 ? "s" : ""} this hour. Try again next hour.`,
    );
  const report = await runDetect(c.job, {
    unitKeys: [c.unitKey],
    dataDay: c.day,
  });
  const out = report.units[c.unitKey] ?? { status: "skipped" as const };
  const at = now.toISOString();
  const counts: Record<string, number> =
    out.status === "ran"
      ? {
          proposed: out.proposed.length,
          backlog: out.backlog,
          duplicates: out.duplicates,
          quiet: out.quiet,
          noOwner: out.noOwner,
          failed: out.failed,
        }
      : {};
  const auditId = `detect-run#${c.unitKey}#${c.day}#${hourOf(now)}`;
  await d.db.transact([
    {
      table: d.table,
      item: {
        pk: auditPk(istDay(now)),
        sk: `${at}#${auditId}#${Math.random().toString(36).slice(2, 8)}`,
        entity: "audit",
        at,
        actor: p.userId,
        action: "detection.run_now",
        detail: {
          unitKey: c.unitKey,
          day: c.day,
          status: out.status,
          ...counts,
        },
      },
      ifNew: true,
    },
  ]);
  await recordSafely(d.lockedRecord)({
    at,
    kind: "write",
    actor: p.userId,
    ref: `detect-run:${c.unitKey}:${c.day}`,
    detail: { unitKey: c.unitKey, day: c.day, status: out.status, ...counts },
  });
  console.log(
    JSON.stringify({
      event: "action_detect_run_now",
      unit: c.unitKey,
      day: c.day,
      status: out.status,
      ...counts,
    }),
  );
  if (out.status === "skipped")
    return refuse(
      "not_actionable_day",
      "not_actionable_day",
      `The data for ${label} on ${c.day} is not complete. Nothing was run.`,
    );
  if (out.status === "unreadable")
    return refuse(
      "refused",
      "counts_unreadable",
      "The counts could not be read, so nothing was proposed. Try again later.",
    );
  if (out.status === "already_ran")
    return {
      ok: true,
      result: { unitKey: c.unitKey, day: c.day, status: "already_ran" },
      auditId,
    };
  return {
    ok: true,
    result: {
      unitKey: c.unitKey,
      day: c.day,
      status: "ran",
      actionIds: out.status === "ran" ? out.proposed : [],
      ...counts,
    },
    auditId,
  };
}

/** The last days' runs of one unit: done or not, with counts, and whether the data day is complete. */
export async function detectRuns(d: ToolsDeps, p: Principal, unitKey: string) {
  if (!LEADER_ROLES.includes(p.role))
    return refuse(
      "refused",
      "role_not_allowed",
      "Only a leader can run detection now.",
    );
  if (!p.unitKeys.includes(unitKey))
    return refuse("out_of_scope", "out_of_scope", "That unit is not yours.");
  const back = Math.min(await settingNumber(d, "jobs.catchup_days"), 14);
  const yesterday = addDays(istDay(d.now()), -1);
  let job: JobDeps | null = null;
  try {
    job = await jobFor(d);
  } catch {
    job = null;
  }
  const out = [];
  for (let i = 0; i < back; i++) {
    const day = addDays(yesterday, -i);
    const run = job ? await lastRun(job, unitKey, day) : null;
    const status = (await d.dayStatus([unitKey], day))[0];
    out.push({
      day,
      ran: run ? { at: run.at, counts: run.counts } : null,
      data: status
        ? status.complete
          ? "complete"
          : `incomplete: ${status.reason ?? "a feed is short"}`
        : "not checked",
    });
  }
  return {
    ok: true as const,
    unitKey,
    unit: d.unitLabel(unitKey),
    configured: !!job,
    perHour: await settingNumber(d, ADMIN_KEYS.runNowPerHour),
    usedThisHour: await used(d, unitKey),
    days: out,
  };
}

/**
 * Claude's door (lane am-admin-gaps): data_status with op "run" previews a run for one unit (`units`, after
 * the connector's scope guard) and a day; confirm_write runs it. Refusals answer as the Action tools do.
 */
export async function dataStatusRun(
  d: ToolsDeps,
  p: Principal | null,
  args: Record<string, unknown>,
) {
  if (!p)
    return refuse(
      "refused",
      "role_not_allowed",
      "You have no Command Center record, so detection cannot run for you.",
    );
  const units = Array.isArray(args.units)
    ? args.units.filter((u): u is string => typeof u === "string")
    : [];
  if (units.length !== 1)
    return refuse(
      "refused",
      "invalid_input",
      `Name one unit in units. You may run: ${p.unitKeys.map(d.unitLabel).join(", ")}.`,
    );
  const day = typeof args.day === "string" ? args.day : undefined;
  return previewDetectRun(d, p, { unitKey: units[0]!, day });
}

/** true when a data_status call asks to run detection. */
export const isDataStatusRun = (args: Record<string, unknown>) =>
  args.op === "run";
