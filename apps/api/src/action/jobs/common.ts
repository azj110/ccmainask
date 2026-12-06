/**
 * What the Action MCP jobs share (lane am-detection): their dependencies, the IST data day, the
 * once-per-day run record (as the feed alarm claims an occurrence) and the skip log. Logs carry unit
 * keys, days, codes and counts only: never patient data, names or free text from the data.
 */
import type { IsActionable, Notify } from "../contracts.js";
import type { Ledger } from "../ledger/service.js";
import type { Db } from "../../octa/platform/store.js";
import type { CountSource } from "../detection/measures.js";
import type { People } from "../detection/people.js";
import type { SettingsReader } from "../detection/settings-reader.js";
import { addDays, istDay } from "../settings/calendar.js";

export interface JobDeps {
  ledger: Ledger;
  settings: SettingsReader;
  isActionable: IsActionable;
  source: CountSource;
  people: People;
  notify: Notify;
  db: Db;
  table: string;
  /** Units the jobs run for (production: every Command Center unit). */
  unitKeys: readonly string[];
  now: () => Date;
  log?: (entry: Record<string, unknown>) => void;
}

export type JobName = "detect" | "escalate" | "verify";
export const jobActor = (job: JobName) => `system:${job}`;

export const log = (d: JobDeps, entry: Record<string, unknown>) =>
  (d.log ?? ((e) => console.log(JSON.stringify(e))))(entry);

/** Today in IST and the data day the morning refresh covers (yesterday). */
export function days(d: JobDeps) {
  const today = istDay(d.now());
  return { today, dataDay: addDays(today, -1) };
}

export const RUN_PK = "ACTIONJOB#RUN";
const runSk = (job: JobName, day: string, unitKey: string) =>
  `${job}#${day}#${unitKey}`;

/** true when this job already finished this unit and day (a re-run then writes nothing). */
export async function ranAlready(
  d: JobDeps,
  job: JobName,
  day: string,
  unitKey: string,
): Promise<boolean> {
  return Boolean(await d.db.get(d.table, RUN_PK, runSk(job, day, unitKey)));
}

/** Records that the job finished a unit and day, with its counts. ifNew: a second record never lands. */
export async function markRan(
  d: JobDeps,
  job: JobName,
  day: string,
  unitKey: string,
  counts: Record<string, number>,
): Promise<boolean> {
  return d.db.transact([
    {
      table: d.table,
      item: {
        pk: RUN_PK,
        sk: runSk(job, day, unitKey),
        entity: "job_run",
        at: d.now().toISOString(),
        counts,
      },
      ifNew: true,
    },
  ]);
}

/** US-1.6, US-0.6: a unit-day that is not actionable gets one skip line and nothing else. */
export async function gate(
  d: JobDeps,
  job: JobName,
  unitKey: string,
  day: string,
): Promise<boolean> {
  let r: Awaited<ReturnType<IsActionable>>;
  try {
    r = await d.isActionable(unitKey, day);
  } catch {
    r = {
      actionable: false,
      reason: "data status could not be read",
      kind: "unreadable",
    };
  }
  if (r.actionable) return true;
  log(d, {
    event: "action_job_skip",
    job,
    unit: unitKey,
    day,
    reason: r.reason,
    ...(r.kind ? { kind: r.kind } : {}),
  });
  return false;
}
