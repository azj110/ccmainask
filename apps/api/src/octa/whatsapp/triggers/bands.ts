import {
  normalizeConfiguration,
  type EffectiveConfiguration,
} from "../../platform/configuration.js";
import { deps, type Item } from "../../platform/store.js";
import { UNIT_BY_KEY } from "../../units.js";
import type { Kpi } from "./schema.js";

/**
 * Lane trg-engine: the status band (On / Watch / Off track) and the approved target, on the server.
 * `kpiStatusOf` is a straight port of the screen's rule (apps/web/public/octa/octa-app.js
 * statusAttainment + kpiStatusOf); test/trg-engine-bands.test.ts runs both on the same inputs.
 * No rule changes (PRD gap 7).
 */

export type Band = "on" | "watch" | "off" | "neutral";
/** Fractions of the target, as Settings → KPI status bands stores them divided by 100. */
export type Bands = { on: number | null; watch: number | null };

export function statusAttainment(
  curr: number | null | undefined,
  target: number | null | undefined,
  goodDir: "up" | "down",
): number | null {
  if (
    curr == null ||
    target == null ||
    !Number.isFinite(curr) ||
    !Number.isFinite(target) ||
    target <= 0
  )
    return null;
  return goodDir === "down"
    ? curr > 0
      ? (target / curr) * 100
      : null
    : (curr / target) * 100;
}

/** The screen's `kpiStatusOf`, with its `P.config.targetApproved` passed in. */
export function kpiStatusOf(
  curr: number | null | undefined,
  target: number | null | undefined,
  goodDir: "up" | "down",
  bands: Bands | null | undefined,
  targetApproved: boolean,
): { key: Band; att: number | null } {
  if (targetApproved !== true) return { key: "neutral", att: null };
  const att = statusAttainment(curr, target, goodDir);
  if (att == null || !bands || bands.on == null || bands.watch == null)
    return { key: "neutral", att: null };
  return {
    key:
      att >= bands.on * 100 ? "on" : att >= bands.watch * 100 ? "watch" : "off",
    att,
  };
}

/** Settings target keys behind a KPI's rate (platform/configuration.ts TARGETS). Others have none. */
export const TARGET_KEY: Partial<Record<Kpi, string>> = {
  compliance: "COMPLIANCE_TARGET",
  advice: "ADVISED_TARGET",
  advip: "ADVISED_TO_IP_TARGET",
  opip: "OPIP_TARGET",
};

/** Approved targets (percent, 0–100) and bands for a set of units. Null: none that all units share. */
export type ScopeTargets = {
  targets: Partial<Record<Kpi, number | null>>;
  bands: Bands;
  approved: boolean;
};
export type TargetSource = {
  forUnits(unitKeys: string[]): Promise<ScopeTargets>;
};

/**
 * payload.ts `approvedTarget` and `bandsFor`: a pooled scope has a target only when every unit's is
 * approved and equal; the same for each band. Never an average of differing targets.
 */
export function shared(configs: EffectiveConfiguration[]): ScopeTargets {
  const targets: Partial<Record<Kpi, number | null>> = {};
  for (const [kpi, key] of Object.entries(TARGET_KEY) as [Kpi, string][]) {
    const values = configs.map((c) => c.targets[key]);
    targets[kpi] =
      values.length &&
      values.every(
        (v) =>
          v?.approval === "approved" &&
          v.value !== null &&
          v.value === values[0]?.value,
      )
        ? (values[0]!.value as number) * 100
        : null;
  }
  const band = (name: "on" | "watch") => {
    const values = configs.map((c) => c.statusBands[name]?.value);
    return values.length &&
      values.every((v) => typeof v === "number" && v === values[0])
      ? (values[0] as number)
      : null;
  };
  return {
    targets,
    bands: { on: band("on"), watch: band("watch") },
    approved: configs.length > 0 && configs.every((c) => c.targetApproved),
  };
}

const SETTINGS = ["targets", "clusters", "octaStatusBands"] as const;

/** Reads the three Settings records once and resolves each unit as the Command Center page does. */
export function settingsTargets(): TargetSource {
  let records: Promise<Record<string, Item | undefined>> | undefined;
  const load = () =>
    (records ??= (async () => {
      const out: Record<string, Item | undefined> = {};
      for (const key of SETTINGS)
        out[key] = await deps.db.get(
          deps.tables.config,
          `OCTA#SETTING#${key}`,
          "CURRENT",
        );
      return out;
    })());
  const memo = new Map<string, EffectiveConfiguration | null>();
  return {
    async forUnits(unitKeys) {
      const all = await load();
      const configs: EffectiveConfiguration[] = [];
      for (const unitKey of unitKeys) {
        if (!memo.has(unitKey)) {
          let config: EffectiveConfiguration | null;
          try {
            config = normalizeConfiguration(all, {
              page: "command-center",
              unitKey,
              clusterKey:
                (all.clusters?.value as Record<string, string> | undefined)?.[
                  unitKey
                ] ??
                UNIT_BY_KEY.get(unitKey)?.cluster ??
                "",
            });
          } catch {
            // An invalid saved setting gives no target, as the screen shows none.
            config = null;
          }
          memo.set(unitKey, config);
        }
        const config = memo.get(unitKey);
        if (!config)
          return {
            targets: {},
            bands: { on: null, watch: null },
            approved: false,
          };
        configs.push(config);
      }
      return shared(configs);
    },
  };
}
