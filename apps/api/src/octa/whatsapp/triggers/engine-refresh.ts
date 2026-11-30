import { deps } from "../../platform/store.js";
import { TRG_KEYS } from "./keys.js";

/**
 * Lane trg-engine: the "data refreshed" record (PRD T2.2, gap 2). The warm job calls noteDataRefresh
 * when a run ends on a data stamp; a stamp not recorded before writes CURRENT {stamp, at} plus an H#<at>
 * history row. Triggers with WHEN = data refreshed run once per new stamp. No figures, no patient data.
 */

export type DataRefresh = { stamp: string; at: string };
const HISTORY_TTL_S = 90 * 86_400;

export async function readDataRefresh(): Promise<DataRefresh | null> {
  if (!deps.tables.config) return null;
  const item = await deps.db.get(
    deps.tables.config,
    TRG_KEYS.dataRefresh,
    "CURRENT",
  );
  return typeof item?.stamp === "string" && typeof item.at === "string"
    ? { stamp: item.stamp, at: item.at }
    : null;
}

/** true when this stamp is new and was recorded; false when known already or another writer won. */
export async function recordDataRefresh(
  stamp: string,
  at: Date,
): Promise<boolean> {
  if (!deps.tables.config) return false;
  const table = deps.tables.config;
  const current = await deps.db.get(table, TRG_KEYS.dataRefresh, "CURRENT");
  if (current?.stamp === stamp) return false;
  const version = Number(current?.version ?? 0);
  const iso = at.toISOString();
  return deps.db.transact([
    {
      table,
      item: {
        pk: TRG_KEYS.dataRefresh,
        sk: "CURRENT",
        stamp,
        at: iso,
        version: version + 1,
      },
      ifVersion: version,
    },
    {
      table,
      item: {
        pk: TRG_KEYS.dataRefresh,
        sk: `H#${iso}`,
        stamp,
        at: iso,
        ttl: Math.floor(at.getTime() / 1000) + HISTORY_TTL_S,
      },
    },
  ]);
}

/** The warm job's hook: never throws, so the warm-up's own outcome is untouched. */
export async function noteDataRefresh(stamp: string, at: Date): Promise<void> {
  try {
    if (await recordDataRefresh(stamp, at))
      console.log(
        JSON.stringify({
          event: "octa_trigger_data_refreshed",
          at: at.toISOString(),
        }),
      );
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "octa_trigger_data_refresh_failed",
        message: String((error as Error)?.message ?? error).slice(0, 160),
      }),
    );
  }
}
