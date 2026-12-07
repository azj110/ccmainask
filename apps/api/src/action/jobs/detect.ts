/**
 * The detection job (lane am-detection; US-1.5, US-1.6, US-1.7). Daily after the 10:00 IST feed check.
 *
 * For each unit whose data day (yesterday, IST) is actionable: read the counts for the detection window
 * (every unit, so a rule can compare with peers), run each switched-on rule, and turn findings into
 * proposals through `Ledger.propose`, stamped with the rule and the settings version. A finding that
 * already has an open action on the same unit, specialty and measure is not proposed again.
 * Performance proposals stop at the unit's cap (unit.open_performance_cap); the rest wait in a ranked
 * backlog, rebuilt on each actionable run, and the top of it is proposed as soon as a slot is open.
 * A unit-day that is not actionable, or already done, writes nothing.
 */
import type { Action, ActionType } from "../contracts.js";
import type { RaiseInput } from "../ledger/types.js";
import type { CountRow } from "../detection/measures.js";
import { RULES } from "../detection/rules/index.js";
import type { Finding, RuleSettings } from "../detection/rules/types.js";
import { SettingsSnapshot } from "../detection/settings-reader.js";
import { addDays, istDay } from "../settings/calendar.js";
// --- am-audit-rules ---
import { CareRules } from "../audit/care-rules.js";
// --- end am-audit-rules ---
import {
  days,
  gate,
  jobActor,
  log,
  markRan,
  ranAlready,
  type JobDeps,
} from "./common.js";

export const BACKLOG_PK = "ACTIONJOB#BACKLOG";
/** The last action proposed for a finding (unit, rule, specialty, measure): pk per unit, sk the finding. */
export const PROPOSED_PK = (unitKey: string) => `ACTIONJOB#PROPOSED#${unitKey}`;
const findingKey = (f: Finding) => `${f.rule}|${f.measure}|${f.department}`;
const JOB = "detect" as const;

export type BacklogEntry = {
  rank: number;
  rule: string;
  department: string;
  measure: string;
  admissions: number | null;
  input: RaiseInput;
  source: NonNullable<Action["source"]>;
};

export type UnitOutcome =
  | { status: "skipped" | "already_ran" | "unreadable" }
  | {
      status: "ran";
      proposed: string[];
      backlog: number;
      duplicates: number;
      /** Findings whose last proposal was rejected within detection.reject_quiet_days. */
      quiet: number;
      noOwner: number;
      failed: number;
    };

export type DetectReport = { day: string; units: Record<string, UnitOutcome> };

/** The ranked backlog of one unit (US-1.7), as the last actionable run left it. */
export async function readBacklog(
  d: Pick<JobDeps, "db" | "table">,
  unitKey: string,
): Promise<BacklogEntry[]> {
  const item = await d.db.get(d.table, BACKLOG_PK, unitKey);
  return (item?.entries as BacklogEntry[] | undefined) ?? [];
}

/** Bigger admissions first; unknown worth after known; then shortfall, then name, so the order is stable. */
const byWorth = (a: Finding, b: Finding) =>
  (b.admissions ?? -1) - (a.admissions ?? -1) ||
  b.gapN - a.gapN ||
  a.department.localeCompare(b.department) ||
  a.rule.localeCompare(b.rule);

// --- am-admin-gaps --- "Run detection now": the same run for some units and an earlier data day; counts are
// still read for every unit, so a rule compares with the same peers as the daily job.
export type DetectOnly = { unitKeys?: readonly string[]; dataDay?: string };
// --- end am-admin-gaps ---

export async function runDetect(
  d: JobDeps,
  only: DetectOnly = {}, // am-admin-gaps
): Promise<DetectReport> {
  const { today, dataDay: daily } = days(d);
  const dataDay = only.dataDay ?? daily; // am-admin-gaps
  const report: DetectReport = { day: dataDay, units: {} };
  const units: string[] = [];
  for (const unitKey of d.unitKeys.filter(
    (u) => !only.unitKeys || only.unitKeys.includes(u), // am-admin-gaps
  )) {
    if (await ranAlready(d, JOB, dataDay, unitKey))
      report.units[unitKey] = { status: "already_ran" };
    else if (await gate(d, JOB, unitKey, dataDay)) units.push(unitKey);
    else report.units[unitKey] = { status: "skipped" };
  }
  if (!units.length) return report;

  const g = new SettingsSnapshot(d.settings, null, today);
  const windowDays = await g.num("detection.window_days");
  const ruleSettings: RuleSettings = {
    minBase: await g.num("detection.min_base"),
    top: await g.num("detection.top_per_rule"),
    targets: {
      compliance: (await g.num("detection.target.compliance_pct")) / 100,
      advisedToIp: (await g.num("detection.target.advised_to_ip_pct")) / 100,
    },
  };
  const dueDays = await g.num("detection.due_days");
  const quietDays = await g.num("detection.reject_quiet_days");
  const rules = [];
  for (const r of RULES) if (await g.on(r.setting)) rules.push(r);
  // --- am-audit-rules --- CARE's applied rules run too (US-4.20); a retired rule is not read (US-4.21)
  rules.push(
    ...(await new CareRules({
      db: d.db,
      table: d.table,
      settings: d.settings,
      now: d.now,
      unitKeys: d.unitKeys,
    }).forDetection()),
  );
  // --- end am-audit-rules ---
  const window = { from: addDays(dataDay, 1 - windowDays), to: dataDay };

  let rows: CountRow[];
  try {
    rows = await d.source.counts({ unitKeys: d.unitKeys, ...window });
  } catch {
    // Codes only: the error could carry SQL or connection detail.
    for (const u of units) {
      report.units[u] = { status: "unreadable" };
      log(d, {
        event: "action_job_skip",
        job: JOB,
        unit: u,
        day: dataDay,
        reason: "counts could not be read",
      });
    }
    return report;
  }

  const due = addDays(today, dueDays);
  for (const unitKey of units) {
    const s = new SettingsSnapshot(d.settings, unitKey, today);
    const cap = await s.num("unit.open_performance_cap");
    const settingsVersion = Math.max(g.version, s.version);
    const out = {
      proposed: [] as string[],
      backlog: 0,
      duplicates: 0,
      quiet: 0,
      noOwner: 0,
      failed: 0,
    };
    const findings = rules
      .flatMap((r) =>
        r.run({ unitKey, day: dataDay, window, rows, settings: ruleSettings }),
      )
      .sort(byWorth);

    const ready: { f: Finding; input: RaiseInput }[] = [];
    for (const f of findings) {
      // A finding the Unit Head rejected is not raised again until the quiet period has passed.
      const last = await d.db.get(d.table, PROPOSED_PK(unitKey), findingKey(f));
      const prior = last
        ? await d.ledger.store.get(String(last.actionId))
        : null;
      if (
        prior?.status === "rejected" &&
        istDay(new Date(prior.updatedAt)) > addDays(today, -quietDays)
      ) {
        out.quiet += 1;
        continue;
      }
      const ownerId = await d.people.ownerFor(unitKey, f.ownerRoles);
      if (!ownerId) {
        out.noOwner += 1;
        log(d, {
          event: "action_detect_no_owner",
          unit: unitKey,
          rule: f.rule,
          roles: f.ownerRoles,
        });
        continue;
      }
      const input = toInput(unitKey, f, ownerId, due);
      const metric = {
        measure: f.measure,
        baseline: f.current,
        target: f.targetValue,
        measured: null,
      };
      if (
        (
          await d.ledger.nearDuplicates({
            unitKey,
            target: input.target,
            metric,
          })
        ).length
      ) {
        out.duplicates += 1;
        continue;
      }
      ready.push({ f, input });
    }

    const propose = async (f: Finding, input: RaiseInput) => {
      const r = await d.ledger.propose(jobActor(JOB), input, {
        rule: f.rule,
        settingsVersion,
      });
      if (r.ok) {
        out.proposed.push(r.action.actionId);
        await d.db.transact([
          {
            table: d.table,
            item: {
              pk: PROPOSED_PK(unitKey),
              sk: findingKey(f),
              entity: "detect_finding",
              actionId: r.action.actionId,
              day: dataDay,
            },
          },
        ]);
      } else {
        out.failed += 1;
        log(d, {
          event: "action_detect_refused",
          unit: unitKey,
          rule: f.rule,
          code: r.code,
        });
      }
    };
    const capped: ActionType = "performance";
    for (const x of ready.filter((x) => x.f.type !== capped))
      await propose(x.f, x.input);
    const perf = ready.filter((x) => x.f.type === capped);
    const open = await d.ledger.store.unitOpenCount(unitKey, capped);
    const slots = Math.max(0, cap - open);
    for (const x of perf.slice(0, slots)) await propose(x.f, x.input);
    const held: BacklogEntry[] = perf.slice(slots).map((x, i) => ({
      rank: i + 1,
      rule: x.f.rule,
      department: x.f.department,
      measure: x.f.measure,
      admissions: x.f.admissions,
      input: x.input,
      source: { rule: x.f.rule, settingsVersion },
    }));
    out.backlog = held.length;
    await d.db.transact([
      {
        table: d.table,
        item: {
          pk: BACKLOG_PK,
          sk: unitKey,
          entity: "backlog",
          day: dataDay,
          updatedAt: d.now().toISOString(),
          entries: JSON.parse(JSON.stringify(held)),
        },
      },
    ]);
    await markRan(d, JOB, dataDay, unitKey, {
      proposed: out.proposed.length,
      backlog: out.backlog,
      duplicates: out.duplicates,
      quiet: out.quiet,
      noOwner: out.noOwner,
      failed: out.failed,
    });
    log(d, {
      event: "action_detect",
      unit: unitKey,
      day: dataDay,
      proposed: out.proposed.length,
      backlog: out.backlog,
      duplicates: out.duplicates,
      failed: out.failed,
    });
    report.units[unitKey] = { status: "ran", ...out };
  }
  return report;
}

function toInput(
  unitKey: string,
  f: Finding,
  ownerId: string,
  due: string,
): RaiseInput {
  return {
    type: f.type,
    title: f.title.slice(0, 200),
    expectedResult: f.expectedResult.slice(0, 1000),
    ownerId,
    unitKey,
    target: {
      kind: "specialty",
      key: f.department.slice(0, 200),
      label: f.department.slice(0, 200),
    },
    metric: {
      measure: f.measure,
      baseline: f.current,
      target: f.targetValue,
      measured: null,
    },
    verification: "data",
    dueDate: due,
    checkDate: due,
    evidence: f.evidence.slice(0, 20).map((e) => ({
      label: e.label.slice(0, 200),
      value: e.value.slice(0, 200),
    })),
  };
}
