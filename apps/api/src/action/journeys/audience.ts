/**
 * Patient audiences for journeys (lane am-optout-audience, US-3.1, US-3.2).
 *
 * A definition is a fixed cohort (advised leads by unit, specialty, outcome and consult dates) or a trigger
 * that adds patients as they qualify (untouched lead, win-back, estimate follow-up), evaluated on the
 * morning's data. The build is pure: lead rows in, one entry per patient out. Each patient is counted once,
 * on their latest lead in the definition, and left out by the first exclusion that applies, in this order:
 *
 *   converted → opted out → do not disturb → SLM contact in the last 48 hours → already in a live journey
 *
 * so the exclusion counts add up to (qualifying − included). Converted follows Command Center's own lead
 * outcome (v_advice `lead_outcome`); a patient with any converted lead in the window is converted.
 *
 * The answer Claude sees is counts only (by unit, specialty and segment). `members` (patient IDs) stays
 * inside the server for the journey engine and is never put in a tool answer, log line or page.
 */
import { z } from "zod";
import { istMs } from "../worklist/source.js";
import { normalise } from "./settings-defs.js";

/** One advised lead as the audience reads it. `patientId` is the UHID: server only. */
export interface AudienceLead {
  patientId: string;
  unitKey: string;
  consultDate: string;
  /** Command Center's department label (the specialty). */
  specialty: string;
  /** Medical, Surgical or Unclassified. */
  caseMix: string;
  /** CTI or Non-CTI. */
  payorGroup: string;
  /** Open, Converted, Lost, Aged out, Not counted (v_advice lead_outcome). */
  outcome: string;
  /** CRM lead and last call disposition, as the CRM gives them. */
  leadDisposition: string | null;
  callDisposition: string | null;
  /** IST "YYYY-MM-DD HH:MM:SS" or null. */
  lastCallAt: string | null;
  lastNoteAt: string | null;
  estimateValue: number | null;
}

export const SEGMENT_BY = ["case_mix", "lead_status", "payor_group"] as const;
export type SegmentBy = (typeof SEGMENT_BY)[number];

export const TRIGGERS = [
  "untouched_lead",
  "win_back",
  "estimate_follow_up",
] as const;
export type Trigger = (typeof TRIGGERS)[number];

export const LEAD_STATUSES = ["open", "lost"] as const;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** What Claude sends: a cohort or a trigger. Units are checked by the tool host before anything is read. */
export const audienceDefinitionSchema = z
  .object({
    kind: z.enum(["cohort", "trigger"]),
    trigger: z.enum(TRIGGERS).optional(),
    units: z.array(z.string().min(1).max(64)).max(20).optional(),
    specialties: z.array(z.string().min(1).max(80)).max(30).optional(),
    caseMix: z
      .array(z.enum(["Medical", "Surgical", "Unclassified"]))
      .optional(),
    leadStatus: z.array(z.enum(LEAD_STATUSES)).max(2).optional(),
    from: day.optional(),
    to: day.optional(),
    segmentBy: z.enum(SEGMENT_BY).default("case_mix"),
  })
  .strict()
  .refine((d) => d.kind === "cohort" || !!d.trigger, {
    message: "a trigger definition names its trigger",
    path: ["trigger"],
  });
export type AudienceDefinition = z.infer<typeof audienceDefinitionSchema>;

export const EXCLUSIONS = [
  "converted",
  "opted_out",
  "do_not_disturb",
  "slm_contacted_recently",
  "in_live_journey",
] as const;
export type Exclusion = (typeof EXCLUSIONS)[number];

export interface AudienceRules {
  /** The time the audience is built (exclusion windows count back from it). */
  now: Date;
  recentContactHours: number;
  untouchedHours: number;
  /** Lower-case phrases; a disposition containing one is do-not-disturb. */
  dndPhrases: readonly string[];
  isOptedOut: (patientId: string) => boolean;
  /** null = the live-journey exclusion is switched off. */
  inLiveJourney: ((patientId: string) => boolean) | null;
}

export interface AudienceCell {
  unit: string;
  specialty: string;
  segment: string;
  patients: number;
}

export interface AudienceBuild {
  /** Patients the definition selects before exclusions. */
  qualifying: number;
  included: number;
  excluded: Record<Exclusion, number>;
  cells: AudienceCell[];
  /** Patient IDs included, server only. */
  members: string[];
}

const isLost = (o: string) => o === "Lost" || o === "Aged out";

/** Whether one lead fits the definition (before exclusions). */
export function leadFits(
  d: AudienceDefinition,
  l: AudienceLead,
  rules: Pick<AudienceRules, "now" | "untouchedHours">,
): boolean {
  if (d.specialties?.length) {
    const want = d.specialties.map((s) => s.toLowerCase());
    if (!want.includes(l.specialty.toLowerCase())) return false;
  }
  if (d.caseMix?.length && !d.caseMix.includes(l.caseMix as never))
    return false;
  // A converted lead of the same specialty and case mix qualifies, so it is counted as left out (US-3.2).
  if (l.outcome === "Converted") return true;
  if (d.kind === "trigger") {
    if (d.trigger === "win_back") return isLost(l.outcome);
    if (l.outcome !== "Open") return false;
    if (d.trigger === "estimate_follow_up") return (l.estimateValue ?? 0) > 0;
    // untouched_lead: no call and no note, and the consult is at least the set hours ago.
    const age = rules.now.getTime() - istMs(l.consultDate);
    return (
      !l.lastCallAt && !l.lastNoteAt && age >= rules.untouchedHours * 3_600_000
    );
  }
  const statuses = d.leadStatus?.length ? d.leadStatus : ["open"];
  return (
    (statuses.includes("open") && l.outcome === "Open") ||
    (statuses.includes("lost") && isLost(l.outcome))
  );
}

const segmentOf = (by: SegmentBy, l: AudienceLead) =>
  by === "case_mix"
    ? l.caseMix
    : by === "payor_group"
      ? l.payorGroup
      : isLost(l.outcome)
        ? "Lost"
        : l.outcome;

function exclusionFor(
  l: AudienceLead,
  converted: boolean,
  r: AudienceRules,
): Exclusion | null {
  if (converted) return "converted";
  if (r.isOptedOut(l.patientId)) return "opted_out";
  const dispositions = [l.leadDisposition, l.callDisposition]
    .filter((x): x is string => !!x)
    .map(normalise);
  if (
    r.dndPhrases.length &&
    dispositions.some((d) =>
      r.dndPhrases.some((p) => ` ${d} `.includes(` ${p} `)),
    )
  )
    return "do_not_disturb";
  const since = r.now.getTime() - r.recentContactHours * 3_600_000;
  const touched = [l.lastCallAt, l.lastNoteAt]
    .filter((x): x is string => !!x)
    .some((t) => istMs(t) >= since);
  if (r.recentContactHours > 0 && touched) return "slm_contacted_recently";
  if (r.inLiveJourney?.(l.patientId)) return "in_live_journey";
  return null;
}

/** Builds the audience from lead rows already limited to the caller's units and the definition's dates. */
export function buildAudience(
  d: AudienceDefinition,
  leads: readonly AudienceLead[],
  rules: AudienceRules,
): AudienceBuild {
  const convertedPatients = new Set(
    leads.filter((l) => l.outcome === "Converted").map((l) => l.patientId),
  );
  // Each patient once: their latest fitting lead (then unit and specialty, for a stable answer).
  const latest = new Map<string, AudienceLead>();
  for (const l of leads) {
    if (!leadFits(d, l, rules)) continue;
    const cur = latest.get(l.patientId);
    if (
      !cur ||
      l.consultDate > cur.consultDate ||
      (l.consultDate === cur.consultDate &&
        `${l.unitKey}|${l.specialty}` < `${cur.unitKey}|${cur.specialty}`)
    )
      latest.set(l.patientId, l);
  }
  // A patient converted on any lead in the window is converted.
  const excluded = Object.fromEntries(EXCLUSIONS.map((e) => [e, 0])) as Record<
    Exclusion,
    number
  >;
  const cells = new Map<string, AudienceCell>();
  const members: string[] = [];
  for (const l of latest.values()) {
    const why = exclusionFor(l, convertedPatients.has(l.patientId), rules);
    if (why) {
      excluded[why]++;
      continue;
    }
    members.push(l.patientId);
    const seg = segmentOf(d.segmentBy, l);
    const k = `${l.unitKey}\u0000${l.specialty}\u0000${seg}`;
    const c = cells.get(k) ?? {
      unit: l.unitKey,
      specialty: l.specialty,
      segment: seg,
      patients: 0,
    };
    c.patients++;
    cells.set(k, c);
  }
  return {
    qualifying: latest.size,
    included: members.length,
    excluded,
    cells: [...cells.values()].sort(
      (a, b) =>
        a.unit.localeCompare(b.unit) ||
        b.patients - a.patients ||
        a.specialty.localeCompare(b.specialty) ||
        a.segment.localeCompare(b.segment),
    ),
    members: members.sort(),
  };
}
