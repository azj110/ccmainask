/**
 * Settings that need an address only the owner can give (lane am-admin-gaps). Their best practice is empty on
 * purpose: the server never invents a recipient. While one is empty the Settings page shows a plain warning,
 * so nobody believes an alarm or a ticket reaches a person when it is only logged.
 */
import { CRM_KEYS } from "../crm/settings-defs.js";
import { ROBOT_KEYS } from "../crm/rpa/settings-defs.js";

export const OWNER_ADDRESS_WARNINGS: Readonly<Record<string, string>> = {
  "feed.alarm_recipients":
    "Not set: alarms are only logged. A missing or short data feed, or a refresh that did not run, is recorded but nobody is emailed. The owner names the data lead's address here.",
  [CRM_KEYS.supportEmails]:
    "Not set: alarms are only logged. A CRM change made by hand, or one that failed or did not read back, gets a stored ticket but Prodigy CRM support is not emailed. The owner names the support address here.",
  [ROBOT_KEYS.dataLeadEmails]:
    "Not set: alarms are only logged. A failed robot smoke test still switches the robot off, but the data lead is not emailed. The owner names the data lead's address here.",
};

/** The warning for a setting whose value is still empty, else null. */
export function ownerAddressWarning(
  key: string,
  value: number | string | null | undefined,
): string | null {
  const w = OWNER_ADDRESS_WARNINGS[key];
  if (!w) return null;
  return String(value ?? "").trim() ? null : w;
}
