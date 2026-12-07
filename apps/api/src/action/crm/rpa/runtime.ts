/**
 * Production wiring for the OCTA robot (lane am-rpa). Loaded only by the scheduled `crm-robot-smoke` job.
 *
 * There is no production robot yet: OCTA's screen details, a service login in the secret store and an
 * approved OCTA address are outside dependencies. Until they exist `productionRobot()` answers null, so the
 * adapter keeps `robot: null` (crm/runtime.ts) and the smoke test reports "not configured" and changes
 * nothing. Nothing here opens a browser, reads a secret or sends a message by itself; alarms go through
 * productionNotify(), which obeys `notify.email_enabled`.
 */
import type { OctaCrm } from "../octa-api.js";
import { runRobotSmoke, type SmokeReport } from "./smoke.js";

/** The production robot: none until OCTA's screens, a service login and an approved address exist. */
export async function productionRobot(): Promise<OctaCrm | null> {
  return null;
}

/** Command Center user ids for these addresses (case-insensitive; disabled users are skipped). */
export async function usersByEmail(
  emails: readonly string[],
): Promise<string[]> {
  const { listUsers } = await import("../../../octa/platform/users.js");
  const wanted = new Set(emails.map((e) => e.trim().toLowerCase()));
  return (await listUsers())
    .filter((u) => !u.disabled && u.email && wanted.has(u.email.toLowerCase()))
    .map((u) => u.userId);
}

/** The scheduled job: hourly wake-up, runs once a day at `crm.robot.smoke_hour` (IST). */
export async function runRobotSmokeJob(): Promise<SmokeReport> {
  const [{ productionToolsDeps }, { productionNotify }] = await Promise.all([
    import("../../tools/runtime.js"),
    import("../../wiring.js"),
  ]);
  const d = await productionToolsDeps();
  return runRobotSmoke({
    settings: d.settings,
    robot: await productionRobot(),
    notify: await productionNotify(),
    usersByEmail,
    db: d.db,
    table: d.table,
    now: d.now,
    log: (e) => console.log(JSON.stringify({ event: "crm_robot", ...e })),
  });
}
