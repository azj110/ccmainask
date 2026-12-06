/**
 * Process settings and the best-practice starting set (US-1.17, Flow 1.5).
 *
 * `SettingDefinition.allowed` in the contracts has no kind for a list of days, which the holiday
 * calendar needs. Until the integrator adds one (requested in .factory/decisions.md), the ledger
 * uses this local superset; every other definition is a plain contract `SettingDefinition`.
 */
import type { SettingDefinition } from "../contracts.js";
import { isDay } from "./calendar.js";
import { UNIT_GROUPS } from "../../octa/units.js";
// --- am-review ---
import { REVIEW_SETTING_DEFINITIONS } from "../review/settings-defs.js";
// --- end am-review ---

export type LedgerSettingDefinition = Omit<SettingDefinition, "allowed"> & {
  allowed: SettingDefinition["allowed"] | { kind: "days" };
};

/**
 * Combined units (Banjara Hills = Banjara IP + COPC, Vizag = Health City + Ramnagar): whether a user who
 * holds one member also reads the others. Owner 2026-12-07: Banjara users see COPC; everything is a
 * setting. Vizag keeps today's rule (separate) until the owner says otherwise.
 */
export const COMBINED_ACCESS_DEFAULTS: Record<string, "together" | "separate"> =
  { "banjara-hills": "together" };
export const combinedAccessKey = (groupKey: string) =>
  `scope.combined_access.${groupKey}`;

export const SETTING_DEFINITIONS: readonly LedgerSettingDefinition[] = [
  // --- integrator: scope policy (owner 2026-12-07) ---
  ...UNIT_GROUPS.map(
    (g): LedgerSettingDefinition => ({
      key: combinedAccessKey(g.key),
      level: "group",
      description: `${g.label}: a user who holds one of ${g.members.map((m) => m.label).join(" or ")} also reads the other ("together"), or only their own ("separate").`,
      allowed: { kind: "enum", values: ["together", "separate"] },
      bestPractice: COMBINED_ACCESS_DEFAULTS[g.key] ?? "separate",
    }),
  ),
  // --- end integrator: scope policy ---
  {
    key: "unit.open_performance_cap",
    level: "unit",
    description:
      "Most open performance actions a unit holds; new proposals beyond it wait in a ranked backlog.",
    allowed: { kind: "int", min: 1, max: 10 },
    bestPractice: 3,
  },
  {
    key: "proposal.answer_working_days",
    level: "unit",
    description:
      "Working days a Unit Head has to answer a proposal before being reminded.",
    allowed: { kind: "int", min: 1, max: 5 },
    bestPractice: 1,
  },
  {
    key: "proposal.manager_working_days",
    level: "unit",
    description:
      "Working days without an answer before the Unit Head's manager is told.",
    allowed: { kind: "int", min: 1, max: 10 },
    bestPractice: 2,
  },
  {
    key: "raiser.confirm_working_days",
    level: "group",
    description:
      "Working days the raiser has to confirm or reject a claim before being reminded; the same again goes to their manager.",
    allowed: { kind: "int", min: 1, max: 10 },
    bestPractice: 2,
  },
  {
    key: "overdue.owner_days",
    level: "group",
    description: "Days after the due date that the owner is reminded.",
    allowed: { kind: "int", min: 0, max: 30 },
    bestPractice: 0,
  },
  {
    key: "overdue.raiser_days",
    level: "group",
    description: "Days after the due date that the raiser is told.",
    allowed: { kind: "int", min: 0, max: 30 },
    bestPractice: 2,
  },
  {
    key: "overdue.raiser_manager_days",
    level: "group",
    description: "Days after the due date that the raiser's manager is told.",
    allowed: { kind: "int", min: 0, max: 60 },
    bestPractice: 5,
  },
  {
    key: "verification.leading_check_days",
    level: "group",
    description:
      "Days after a claim that leading indicators are checked for a data-linked action.",
    allowed: { kind: "int", min: 1, max: 30 },
    bestPractice: 7,
  },
  {
    key: "verification.window_days",
    level: "group",
    description:
      "Days a conversion window needs before it is mature enough to verify.",
    allowed: { kind: "int", min: 30, max: 180 },
    bestPractice: 90,
  },
  {
    key: "digest.send_hour",
    level: "group",
    description: "IST hour the daily digest email goes out.",
    allowed: { kind: "hours", min: 6, max: 12 },
    bestPractice: 9,
  },
  {
    key: "calendar.holidays",
    level: "group",
    description:
      "Holidays (YYYY-MM-DD, comma separated) that are not working days; Sunday is always off.",
    allowed: { kind: "days" },
    bestPractice: "",
  },
  // --- am-review --- digest, review pack and email notices (owner decision 2026-12-07: all configurable)
  ...REVIEW_SETTING_DEFINITIONS,
  // --- end am-review ---
];

export const definitionFor = (key: string) =>
  SETTING_DEFINITIONS.find((d) => d.key === key);

/** null = allowed; otherwise the plain-language reason it is refused. */
export function checkAllowed(
  def: LedgerSettingDefinition,
  value: number | string,
): string | null {
  const a = def.allowed;
  if (a.kind === "int" || a.kind === "hours") {
    if (typeof value !== "number" || !Number.isInteger(value))
      return `${def.key} must be a whole number`;
    if (value < a.min || value > a.max)
      return `${def.key} must be between ${a.min} and ${a.max}`;
    return null;
  }
  if (a.kind === "enum") {
    return typeof value === "string" && a.values.includes(value)
      ? null
      : `${def.key} must be one of ${a.values.join(", ")}`;
  }
  if (typeof value !== "string") return `${def.key} must be a list of days`;
  const parts = value.split(",").map((s) => s.trim());
  if (value.trim() === "") return null;
  return parts.every((p) => isDay(p))
    ? null
    : `${def.key} must be days as YYYY-MM-DD, comma separated`;
}
