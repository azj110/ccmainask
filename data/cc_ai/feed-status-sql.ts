/**
 * The feed completeness block of cc_ai.refresh_daily() (lane am-feedgate, US-0.4), from feed_status.sql with the
 * default floor % per feed filled in. build-sql.ts places it after data_status, before the swap. Pure: reads the
 * file, writes nothing, so tests can check it without a database.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FEEDS } from "../../apps/api/src/action/contracts.js";
import {
  DEFAULT_FEED_GATE_SETTINGS,
  type FeedGateSettings,
} from "../../apps/api/src/action/feed-gate.js";

export const FEED_STATUS_TABLE = "feed_status";

export function feedStatusBlock(
  floorPct: FeedGateSettings["floorPct"] = DEFAULT_FEED_GATE_SETTINGS.floorPct,
): string {
  const text = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "feed_status.sql"),
    "utf8",
  ).trimEnd();
  const cases = FEEDS.map((f) => {
    const pct = floorPct[f];
    if (!Number.isInteger(pct) || pct < 0 || pct > 100)
      throw new Error(`floor % for ${f} must be an integer 0-100`);
    return `WHEN '${f}' THEN ${pct}`;
  }).join(" ");
  if (!text.includes("{{FLOOR_PCT_CASES}}"))
    throw new Error("feed_status.sql changed: update feed-status-sql.ts");
  return text.replace("{{FLOOR_PCT_CASES}}", cases);
}
