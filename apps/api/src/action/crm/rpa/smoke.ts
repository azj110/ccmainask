/**
 * The robot's nightly smoke test (lane am-rpa, PRD Phase 4 US-4.17). EventBridge wakes the job hourly; once
 * the IST hour reaches `crm.robot.smoke_hour` it claims the day once and makes one harmless change on the
 * test lead (`crm.robot.test_lead_id`): a note carrying the day's smoke reference, read back.
 *
 * If it fails:
 *  - every `crm.robot_fallback.<type>` that is on is switched off, and every `crm.route.<type>` set to the
 *    robot goes to the API, through SettingsService.apply as the system (versions, audit, admins told);
 *  - the data lead (`crm.robot.data_lead_emails`) is alarmed through Notify;
 *  - from then on changes use the API only, until a process admin turns the fallback back on.
 *
 * With no test lead, or no robot / robot switched off, the job reports "not configured" and changes nothing.
 * The report and the stored run hold ids, codes and counts only.
 */
import {
  CRM_CHANGE_TYPES,
  type Notify,
  type Principal,
} from "../../contracts.js";
import { istDay } from "../../settings/calendar.js";
import type { SettingsService } from "../../settings/service.js";
import { settingValue } from "../../tools/settings-read.js";
import type { Db } from "../../../octa/platform/store.js";
import { CRM_KEYS } from "../settings-defs.js";
import { OctaError, shows, type OctaCrm, type OctaWrite } from "../octa-api.js";
import { ROBOT_KEYS } from "./settings-defs.js";

export const SMOKE_PK = "CRM#ROBOT#SMOKE";
export const SMOKE_NOTE = "Robot smoke test";

/** The system, as recorded on the settings versions the smoke test applies. */
export const SMOKE_PRINCIPAL: Principal = {
  userId: "system:crm-robot-smoke",
  role: "prodigy-admin",
  unitKeys: [],
  seesRealPatientIds: false,
  channel: "email",
};

export interface SmokeDeps {
  settings: SettingsService;
  /** The robot; null when it is not built for this environment. */
  robot: OctaCrm | null;
  notify: Notify;
  /** Command Center user ids for the data lead addresses (unknown addresses are dropped). */
  usersByEmail: (emails: readonly string[]) => Promise<string[]>;
  db: Db;
  table: string;
  now: () => Date;
  log?: (e: Record<string, unknown>) => void;
}

export type SmokeOutcome =
  | "not_due"
  | "already_ran"
  | "not_configured"
  | "passed"
  | "failed";

export interface SmokeReport {
  day: string;
  outcome: SmokeOutcome;
  /** Why not configured, or the failure kind (timeout, failed, not_found, not_shown, ...). */
  reason?: string;
  /** Settings the failure changed, as key=value. */
  switched?: string[];
  /** Data lead notices delivered (any channel). */
  alarmed?: number;
}

const istHour = (at: Date) =>
  new Date(at.getTime() + 330 * 60_000).getUTCHours();

/** The harmless change: one note with the day's reference. */
export const smokeWrite = (crmLeadId: string, day: string): OctaWrite => ({
  type: "add_note",
  crmLeadId,
  note: `${SMOKE_NOTE} ${day}`,
  outcome: null,
  ref: `robot-smoke-${day}`,
});

export async function runRobotSmoke(
  d: SmokeDeps,
  opts: { force?: boolean } = {},
): Promise<SmokeReport> {
  const at = d.now();
  const day = istDay(at);
  const read = (key: string) => settingValue(d, key);
  const log = d.log ?? (() => {});
  if (!opts.force && istHour(at) < Number(await read(ROBOT_KEYS.smokeHour)))
    return { day, outcome: "not_due" };
  const testLead = Number(await read(ROBOT_KEYS.testLeadId));
  if (!Number.isInteger(testLead) || testLead <= 0)
    return { day, outcome: "not_configured", reason: "no_test_lead" };
  if (!d.robot) return { day, outcome: "not_configured", reason: "no_robot" };
  if ((await read(ROBOT_KEYS.enabled)) !== "on")
    return { day, outcome: "not_configured", reason: "robot_switched_off" };
  const claimed = await d.db.transact([
    {
      table: d.table,
      item: {
        pk: SMOKE_PK,
        sk: day,
        entity: "crm_robot_smoke",
        status: "running",
        at: at.toISOString(),
      },
      ifNew: true,
    },
  ]);
  if (!claimed) return { day, outcome: "already_ran" };

  const w = smokeWrite(String(testLead), day);
  const timeoutMs = Number(await read(CRM_KEYS.apiTimeoutSeconds)) * 1000;
  let failure: string | null = null;
  try {
    await d.robot.write(w, { timeoutMs });
    if (!shows(w, await d.robot.read(w.crmLeadId))) failure = "not_shown";
  } catch (e) {
    failure = e instanceof OctaError ? e.kind : "failed";
  }

  const report: SmokeReport = failure
    ? {
        day,
        outcome: "failed",
        reason: failure,
        ...(await onFailure(d, day, failure)),
      }
    : { day, outcome: "passed" };
  await d.db.transact([
    {
      table: d.table,
      item: {
        pk: SMOKE_PK,
        sk: day,
        entity: "crm_robot_smoke",
        status: report.outcome,
        at: at.toISOString(),
        finishedAt: d.now().toISOString(),
        ...(report.reason ? { reason: report.reason } : {}),
        ...(report.switched ? { switched: report.switched } : {}),
        ...(report.alarmed !== undefined ? { alarmed: report.alarmed } : {}),
      },
    },
  ]);
  log({ step: "robot_smoke", ...report });
  return report;
}

/** US-4.17: the robot route off, the data lead alarmed. */
async function onFailure(
  d: SmokeDeps,
  day: string,
  failure: string,
): Promise<{ switched: string[]; alarmed: number }> {
  const switched: string[] = [];
  const note = `Robot smoke test failed on ${day} (${failure}): the robot route is switched off and changes use the API only.`;
  for (const t of CRM_CHANGE_TYPES) {
    const changes: [string, string][] = [];
    if ((await settingValue(d, CRM_KEYS.robotFallback(t))) === "on")
      changes.push([CRM_KEYS.robotFallback(t), "off"]);
    if ((await settingValue(d, CRM_KEYS.route(t))) === "robot")
      changes.push([CRM_KEYS.route(t), "api"]);
    for (const [key, value] of changes) {
      const r = await d.settings.apply(SMOKE_PRINCIPAL, {
        key,
        unitKey: null,
        value,
        startsOn: day,
        note,
      });
      if (r.ok) switched.push(`${key}=${value}`);
      else d.log?.({ step: "robot_smoke_switch_failed", key, code: r.code });
    }
  }
  const emails = String(await settingValue(d, ROBOT_KEYS.dataLeadEmails))
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const users = emails.length ? await d.usersByEmail(emails) : [];
  if (!users.length) d.log?.({ step: "robot_smoke_no_data_lead", day });
  let alarmed = 0;
  for (const toUserId of users) {
    try {
      const r = await d.notify({
        kind: "alarm",
        toUserId,
        link: `/octa/settings/${encodeURIComponent(CRM_KEYS.robotFallback("reassign_lead"))}`,
        summary: `The OCTA robot's nightly smoke test failed on ${day} (${failure}). The robot fallback is switched off (${switched.length} settings) and CRM changes use the API only until a process admin turns it back on.`,
      });
      if (r.delivered.length) alarmed += 1;
    } catch {
      d.log?.({ step: "robot_smoke_alarm_failed", day });
    }
  }
  return { switched, alarmed };
}
