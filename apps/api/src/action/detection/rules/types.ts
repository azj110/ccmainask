/** What a detection rule takes and returns (lane am-detection). Rules are pure: no reads, no clock. */
import type { ActionRole, ActionType } from "../../contracts.js";
import type { CountRow } from "../measures.js";

export interface RuleSettings {
  minBase: number;
  top: number;
  /** Fractions, e.g. 0.95. */
  targets: { compliance: number; advisedToIp: number };
}

export interface RuleInput {
  unitKey: string;
  /** The data day (IST) the run is for, and the window the counts cover. */
  day: string;
  window: { from: string; to: string };
  /** Counts for every unit read (the unit itself and its peers), by department and doctor. */
  rows: readonly CountRow[];
  settings: RuleSettings;
}

export interface Finding {
  rule: string;
  type: ActionType;
  measure: string;
  /** The department label, as Command Center shows it. */
  department: string;
  /** Current value, per cent: the action's baseline. */
  current: number | null;
  /** The value to reach, per cent. */
  targetValue: number;
  /** The same specialty in the other units read, per cent; null when none has a base. */
  peer: number | null;
  /** Base and shortfall, as the Insights page counts them. */
  base: number;
  gapN: number;
  /** Admissions the gap is worth on Command Center's own chain (no ARPD); null when a rate is missing. */
  admissions: number | null;
  /** Roles to suggest as owner, in order. */
  ownerRoles: readonly ActionRole[];
  title: string;
  expectedResult: string;
  evidence: { label: string; value: string }[];
}

export type Rule = (input: RuleInput) => Finding[];
