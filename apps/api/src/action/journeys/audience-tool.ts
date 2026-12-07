/**
 * `build_audience` (lane am-optout-audience, US-3.1, US-3.2): an Action MCP tool in the ledger-tools pattern
 * (contract ToolDefinition, listed per role, scope-checked by the host before the handler runs).
 *
 * The answer is counts only: qualifying, included, each exclusion, and patients by unit, specialty and
 * segment, limited to the caller's units. No patient ID, name or phone ever reaches it; the members stay on
 * the server for the journey engine (`audienceFor`).
 */
import type { ActionRole, Principal, ToolDefinition } from "../contracts.js";
import type { ToolsDeps } from "../tools/deps.js";
import { addDays, istDay } from "../settings/calendar.js";
import type { SettingsReader } from "../review/settings-defs.js";
import {
  audienceDefinitionSchema,
  buildAudience,
  type AudienceBuild,
  type AudienceDefinition,
} from "./audience.js";
import type { AudienceSource } from "./audience-source.js";
import { OptOutRegister } from "./optout.js";
import {
  JOURNEY_KEYS,
  journeyNumber,
  journeyOn,
  journeyWords,
} from "./settings-defs.js";

/** Which patients are in a live journey now (am-journey-engine implements it). */
export type LiveJourneys = (
  patientIds: readonly string[],
) => Promise<ReadonlySet<string>>;

/** What the audience needs beyond the ledger's deps; absent pieces are reported, never guessed. */
export interface JourneyAudienceDeps {
  source?: AudienceSource;
  liveJourneys?: LiveJourneys;
}

/** Who may build an audience: Unit Head and the roles above for their scope, marketing and analysts. */
export const AUDIENCE_ROLES: readonly ActionRole[] = [
  "group-ceo",
  "cluster-head",
  "review-owner",
  "unit-head",
  "prodigy-admin",
  "marketing",
  "analyst",
];

/** The most consult days one audience reads. */
const MAX_SPAN_DAYS = 366;

export type AudienceAnswer =
  | {
      status: "ok";
      kind: AudienceDefinition["kind"];
      trigger?: string;
      from: string;
      to: string;
      units: string[];
      segmentBy: string;
      qualifying: number;
      included: number;
      excluded: AudienceBuild["excluded"];
      byUnit: { unit: string; patients: number }[];
      cells: AudienceBuild["cells"];
      rules: string[];
      notes: string[];
    }
  | { status: "unavailable"; reason: string };

/**
 * Builds the audience for the caller's units. `members` is for the server only: the tool drops it.
 */
export async function audienceFor(
  d: Pick<ToolsDeps, "db" | "table" | "now"> & {
    settings: SettingsReader;
    journeys?: JourneyAudienceDeps;
  },
  units: readonly string[],
  def: AudienceDefinition,
): Promise<
  | {
      ok: true;
      answer: Extract<AudienceAnswer, { status: "ok" }>;
      members: string[];
    }
  | { ok: false; answer: Extract<AudienceAnswer, { status: "unavailable" }> }
> {
  const unavailable = (reason: string) => ({
    ok: false as const,
    answer: { status: "unavailable" as const, reason },
  });
  const source = d.journeys?.source;
  if (!source) return unavailable("The lead data is not connected yet.");
  const now = d.now();
  const today = istDay(now);
  const windowDays = await journeyNumber(
    d.settings,
    JOURNEY_KEYS.windowDays,
    today,
  );
  const to = def.to ?? today;
  const from = def.from ?? addDays(to, -(windowDays - 1));
  if (to < from) return unavailable("to is before from.");
  if (addDays(from, MAX_SPAN_DAYS) <= to)
    return unavailable(`At most ${MAX_SPAN_DAYS} days of consults at a time.`);

  let isOptedOut: (id: string) => boolean;
  try {
    isOptedOut = await new OptOutRegister(d.db, d.table, d.now).snapshot();
  } catch {
    // Never build an audience without the opt-out register.
    return unavailable("The opt-out register could not be read.");
  }
  const recentContactHours = await journeyNumber(
    d.settings,
    JOURNEY_KEYS.recentContactHours,
    today,
  );
  const untouchedHours = await journeyNumber(
    d.settings,
    JOURNEY_KEYS.untouchedHours,
    today,
  );
  const dndPhrases = await journeyWords(
    d.settings,
    JOURNEY_KEYS.dndDispositions,
    today,
  );
  const liveOn = await journeyOn(
    d.settings,
    JOURNEY_KEYS.excludeLiveJourney,
    today,
  );

  const leads = await source.leads({ unitKeys: units, from, to });
  const notes: string[] = [];
  let inLive: ((id: string) => boolean) | null = null;
  if (liveOn) {
    if (d.journeys?.liveJourneys) {
      const live = await d.journeys.liveJourneys([
        ...new Set(leads.map((l) => l.patientId)),
      ]);
      inLive = (id) => live.has(id);
    } else {
      inLive = () => false;
      notes.push("No journey is running yet, so none is in a live journey.");
    }
  } else
    notes.push(
      "Patients already in a live journey are not left out (setting off).",
    );

  const b = buildAudience(def, leads, {
    now,
    recentContactHours,
    untouchedHours,
    dndPhrases,
    isOptedOut,
    inLiveJourney: inLive,
  });
  const byUnit = new Map<string, number>();
  for (const c of b.cells)
    byUnit.set(c.unit, (byUnit.get(c.unit) ?? 0) + c.patients);
  console.log(
    JSON.stringify({
      event: "journey_audience_built",
      kind: def.kind,
      units: units.length,
      qualifying: b.qualifying,
      included: b.included,
    }),
  );
  return {
    ok: true,
    members: b.members,
    answer: {
      status: "ok",
      kind: def.kind,
      ...(def.trigger ? { trigger: def.trigger } : {}),
      from,
      to,
      units: [...units],
      segmentBy: def.segmentBy,
      qualifying: b.qualifying,
      included: b.included,
      excluded: b.excluded,
      byUnit: [...byUnit.entries()].map(([unit, patients]) => ({
        unit,
        patients,
      })),
      cells: b.cells,
      rules: [
        "Patients, each counted once on their latest advised lead (duplicates out).",
        "Left out in order: converted (any lead in the window, Command Center's outcome), opted out, do-not-disturb disposition, SLM call or note in the last " +
          `${recentContactHours} hours, already in a live journey.`,
        "Counts only: no patient name, phone or ID.",
      ],
      notes,
    },
  };
}

type Def = ToolDefinition<never, ToolsDeps>;

export const buildAudienceTool = {
  name: "build_audience",
  description:
    // Tightened by am-worklist-ui (tool budget): the triggers are in the schema's enum.
    "Patient audience for a journey (cohort or trigger): counts only, by unit, specialty and segment, each exclusion counted.",
  input: audienceDefinitionSchema,
  roles: AUDIENCE_ROLES,
  units: (a: AudienceDefinition) => a.units ?? "all",
  kind: "read",
  async handler(
    d: ToolsDeps,
    ctx: { principal: Principal; units: readonly string[]; now: () => Date },
    a: AudienceDefinition,
  ) {
    const r = await audienceFor(d, ctx.units, a);
    return r.answer;
  },
} as unknown as Def;
