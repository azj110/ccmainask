import { masterUhid, SERVICES } from "./cohort.js";
import { normalizeConfiguration } from "../platform/configuration.js";
import { deps, type Item } from "../platform/store.js";
import { UNITS, UNIT_BY_KEY, canonicalCluster } from "../units.js";

/**
 * Admin-saved values the figures are computed from (owner decision 2026-11-07), read fresh on every
 * load and bound into the statements, so a save changes the cache key and shows at once.
 * Effective immediately for every window: the PRD has no effective dating (Settings table: "Immediate").
 *
 * These are not the viewer's settings. A Banjara-only user's figures include COPC, so this reads
 * without an actor and hands the numbers nothing but what the statements need. COPC's conversion is
 * Banjara's and care.arpd has no COPC rows, so COPC follows Banjara's saved values.
 */
export const SERVICE_FLAGS = [
  "pet",
  "ct",
  "mri",
  "pharmacy",
  "lab",
  "usg",
  "linac",
] as const;
export type ServiceFlag = (typeof SERVICE_FLAGS)[number];
export const DEFAULT_SERVICE_DAYS = 7;
/**
 * Owner decision 2026-11-19: radiotherapy starts after simulation and planning, so a LINAC advice
 * converts on a radiotherapy bill within 15 days by default. A unit can still save its own window.
 */
export const LINAC_DEFAULT_DAYS = 15;
/** A service's conversion window when nothing is saved for it. */
export const defaultServiceDays = (flag: ServiceFlag): number =>
  flag === "linac" ? LINAC_DEFAULT_DAYS : DEFAULT_SERVICE_DAYS;

type Saved = { version: number | null; scope: string | null };
export type SavedInputs = {
  arpd: Record<string, Record<string, Saved & { price: number }>>;
  windows: Record<
    string,
    Partial<Record<ServiceFlag, Saved & { days: number }>>
  >;
};
/** Which value each figure used. Labels only: never a saved amount. */
export type InputSource = {
  arpd: {
    source: "saved" | "database";
    departments?: number;
    version?: number;
  };
  serviceWindows: Record<
    ServiceFlag,
    { source: "saved" | "default"; days: number; version?: number }
  >;
};

const owner = (key: string) => UNIT_BY_KEY.get(key)?.conversionInto ?? key;
const SETTING = (key: string) => `OCTA#SETTING#${key}`;

export async function savedInputs(
  unitKeys: string[],
): Promise<SavedInputs | undefined> {
  if (!deps.tables.config) return undefined;
  const records: Record<string, Item | undefined> = {};
  for (const key of ["arpd", "serviceWindows", "clusters"])
    records[key] = await deps.db.get(
      deps.tables.config,
      SETTING(key),
      "CURRENT",
    );
  const inputs: SavedInputs = { arpd: {}, windows: {} };
  for (const unitKey of new Set(unitKeys.map(owner))) {
    // Same projection as Settings: unit, then its cluster, then group, per field. Corrupt throws.
    const effective = normalizeConfiguration(records, {
      page: "settings",
      unitKey,
      clusterKey: canonicalCluster(
        (records.clusters?.value as Record<string, string> | undefined)?.[
          unitKey
        ] ?? UNIT_BY_KEY.get(unitKey)!.cluster,
      ),
    });
    const arpd: SavedInputs["arpd"][string] = {};
    for (const [department, v] of Object.entries(effective.arpd))
      if (v.value !== null)
        arpd[department] = {
          price: v.value,
          version: v.version,
          scope: v.scope,
        };
    inputs.arpd[unitKey] = arpd;
    const windows: SavedInputs["windows"][string] = {};
    for (const flag of SERVICE_FLAGS) {
      const v = effective.serviceWindows[flag];
      if (v && v.value !== null)
        windows[flag] = { days: v.value, version: v.version, scope: v.scope };
    }
    inputs.windows[unitKey] = windows;
  }
  return inputs;
}

export function inputSource(inputs: SavedInputs, unitKey: string): InputSource {
  const saved = Object.values(inputs.arpd[owner(unitKey)] ?? {});
  const windows = inputs.windows[owner(unitKey)] ?? {};
  return {
    arpd: saved.length
      ? {
          source: "saved",
          departments: saved.length,
          ...(saved[0]!.version === null ? {} : { version: saved[0]!.version }),
        }
      : { source: "database" },
    serviceWindows: Object.fromEntries(
      SERVICE_FLAGS.map((flag) => {
        const w = windows[flag];
        return [
          flag,
          w
            ? {
                source: "saved" as const,
                days: w.days,
                ...(w.version === null ? {} : { version: w.version }),
              }
            : { source: "default" as const, days: defaultServiceDays(flag) },
        ];
      }),
    ) as InputSource["serviceWindows"],
  };
}
export const inputSources = (
  inputs: SavedInputs | undefined,
  unitKeys: string[],
): Record<string, InputSource> | undefined =>
  inputs &&
  Object.fromEntries(unitKeys.map((k) => [k, inputSource(inputs, k)]));

/**
 * ARPD for a statement. A saved department for a unit replaces its care.arpd row; every other
 * department keeps care.arpd; a department in neither stays unpriced, so its value stays Not available.
 * With nothing saved this returns the database select unchanged, so the statement is today's, byte for byte.
 * Matched as care.arpd.odep is: trimmed and lower case.
 */
export function arpdCte(
  database: string,
  inputs: SavedInputs | undefined,
  unitKeys: string[],
  bind: (value: unknown) => string,
): string {
  const rows: string[] = [];
  const seen = new Set<string>();
  for (const unitKey of new Set(unitKeys.map(owner))) {
    const arpdUnit = UNIT_BY_KEY.get(unitKey)!.arpd.trim().toLowerCase();
    const saved = inputs?.arpd[unitKey] ?? {};
    for (const department of Object.keys(saved).sort()) {
      const dept = department.trim().toLowerCase();
      if (seen.has(`${arpdUnit}\u0000${dept}`)) continue;
      seen.add(`${arpdUnit}\u0000${dept}`);
      rows.push(
        `SELECT ${bind(arpdUnit)}::varchar arpd_unit,${bind(dept)}::varchar dept,${bind(saved[department]!.price)}::float price`,
      );
    }
  }
  if (!rows.length) return `ar AS (${database})`;
  return `saved_ar AS (${rows.join(" UNION ALL ")}),
 ar AS (SELECT arpd_unit,dept,price FROM saved_ar UNION ALL SELECT d.arpd_unit,d.dept,d.price FROM (${database}) d LEFT JOIN saved_ar x ON x.arpd_unit=d.arpd_unit AND x.dept=d.dept WHERE x.dept IS NULL)`;
}

/**
 * Days a bill still counts after the visit or advice, by service and unit: the saved window, else the
 * service's default (defaultServiceDays). Null when every one of the statement's services is at 7 days,
 * and the statement stays today's. flags: the services the statement matches; LINAC's 15-day default
 * makes a statement with LINAC always take its windows from here. days() is a validated integer from
 * 1 to 365 (see configuration.ts).
 */
export function serviceDays(
  inputs: SavedInputs | undefined,
  unitKeys: string[],
  flags: readonly ServiceFlag[] = SERVICE_FLAGS,
): null | {
  longest: number;
  limit: (
    flag: ServiceFlag,
    unitColumn: string,
    bind: (value: unknown) => string,
  ) => string;
} {
  const of = (key: string, flag: ServiceFlag) =>
    inputs?.windows[owner(key)]?.[flag]?.days ?? defaultServiceDays(flag);
  const all = unitKeys.flatMap((k) => flags.map((f) => of(k, f)));
  if (all.every((d) => d === DEFAULT_SERVICE_DAYS)) return null;
  return {
    longest: Math.max(...all),
    limit: (flag, unitColumn, bind) => {
      const days = unitKeys.map((k) => of(k, flag));
      if (days.every((d) => d === days[0])) return String(days[0]);
      return `CASE ${unitColumn} ${unitKeys.map((k) => `WHEN ${bind(k)}::varchar THEN ${of(k, flag)}`).join(" ")} ELSE ${defaultServiceDays(flag)} END`;
    },
  };
}

/**
 * One row per unit, patient and date, saying which advised service a bill then counts for: a bill on
 * day D covers advice from D back to D minus that service's saved window, as the service statement
 * matches them. Being unique per lead date, it joins a captured row by equality, without fan-out and
 * without a second read of the captured view. billingUnits lists unit_key and master facility pairs.
 */
export function serviceCoverage(
  billingUnits: { unitKey: string; master: string }[],
  inputs: SavedInputs | undefined,
  window: { from: string; to: string },
  bind: (value: unknown) => string,
  // The engine's services by default; the Conversion tabs add ultrasound and radiotherapy.
  services: readonly (readonly [string, string])[] = SERVICES.map(
    ([name, , predicate]) => [name, predicate] as const,
  ),
): string {
  const keys = [...new Set(billingUnits.map((u) => u.unitKey))];
  const saved = serviceDays(
    inputs,
    keys,
    SERVICE_FLAGS.filter((flag) => services.some(([name]) => name === flag)),
  );
  const longest = saved?.longest ?? DEFAULT_SERVICE_DAYS;
  const limit = (flag: ServiceFlag) =>
    saved
      ? saved.limit(flag, "b.unit_key", bind)
      : String(DEFAULT_SERVICE_DAYS);
  const days = Array.from(
    { length: longest + 1 },
    (_, d) => `SELECT ${d} d`,
  ).join(" UNION ALL ");
  const facilities = billingUnits
    .map(
      (u) =>
        `SELECT ${bind(u.unitKey)}::varchar unit_key,LOWER(${bind(u.master)}::varchar) mst`,
    )
    .join(" UNION ALL ");
  const bills = `SELECT bu.unit_key,${masterUhid()} r,m."invoice date"::date dt,${services.map(([name, predicate]) => `MAX(CASE WHEN ${predicate} THEN 1 ELSE 0 END) ${name}`).join(",")} FROM care.master m JOIN (${facilities}) bu ON LOWER(TRIM(m."facility name"))=bu.mst WHERE m."invoice date">=${bind(window.from)}::date AND m."invoice date"<${bind(window.to)}::date+${longest + 1} AND (${services.map(([, predicate]) => predicate).join(" OR ")}) GROUP BY bu.unit_key,${masterUhid()},m."invoice date"::date`;
  return `SELECT b.unit_key,b.r,b.dt-n.d dt,${services.map(([name]) => `MAX(CASE WHEN b.${name}=1 AND n.d<=${limit(name as ServiceFlag)} THEN 1 ELSE 0 END) ${name}`).join(",")} FROM (${bills}) b JOIN (${days}) n ON 1=1 GROUP BY b.unit_key,b.r,b.dt-n.d`;
}

/** One spelling of a unit list in the SQL, so the same units read the same cache entry in any order. */
export const canonicalUnits = (unitKeys: string[]): string[] =>
  UNITS.filter((u) => unitKeys.includes(u.key)).map((u) => u.key);
