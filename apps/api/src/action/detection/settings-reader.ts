/**
 * Reading versioned settings for the Action MCP jobs (lane am-detection). Every number a job uses is a
 * setting (owner decision 2026-12-07); this resolves them through `SettingsService.get` and keeps the
 * highest version seen, which is stamped on every proposal as `settingsVersion` (0 = best practice only).
 */
import { FEEDS } from "../contracts.js";
import { feedGateSettingsSchema, type FeedGateSettings } from "../feed-gate.js";

/** The part of SettingsService the jobs need (tests pass the real service on a memory table). */
export interface SettingsReader {
  get(
    key: string,
    unitKey: string | null,
    day?: string,
  ): Promise<{
    value: number | string;
    source: "unit" | "group" | "best_practice";
    version: number | null;
  } | null>;
}

/** Reads settings for one unit and day, remembering the highest version used. */
export class SettingsSnapshot {
  private maxVersion = 0;
  constructor(
    private readonly reader: SettingsReader,
    private readonly unitKey: string | null,
    private readonly day?: string,
  ) {}

  private async raw(key: string) {
    const r = await this.reader.get(key, this.unitKey, this.day);
    if (!r) throw new Error(`unknown setting ${key}`);
    if (r.version !== null)
      this.maxVersion = Math.max(this.maxVersion, r.version);
    return r.value;
  }

  async num(key: string): Promise<number> {
    const v = Number(await this.raw(key));
    if (!Number.isFinite(v)) throw new Error(`setting ${key} is not a number`);
    return v;
  }

  async on(key: string): Promise<boolean> {
    return (await this.raw(key)) === "on";
  }

  async text(key: string): Promise<string> {
    return String(await this.raw(key));
  }

  /** The highest stored version among the settings read; 0 when every value was the best practice. */
  get version(): number {
    return this.maxVersion;
  }
}

/**
 * The feed gate's settings from SettingsService (brief item 4). A value with a stored version wins;
 * a value still at best practice keeps what the older single item said (`legacy`), so nothing an admin
 * set before the move is lost.
 */
export async function feedGateSettingsFrom(
  reader: SettingsReader,
  legacy: FeedGateSettings,
): Promise<FeedGateSettings> {
  const stored = async (key: string) => {
    const r = await reader.get(key, null);
    return r && r.source !== "best_practice" ? r.value : null;
  };
  const floorPct = { ...legacy.floorPct };
  for (const f of FEEDS) {
    const v = await stored(`feed.floor_pct.${f}`);
    if (v !== null) floorPct[f] = Number(v);
  }
  const recipients = await stored("feed.alarm_recipients");
  const minRows = await stored("feed.min_rows");
  const out = {
    floorPct,
    alarmRecipients:
      recipients === null
        ? legacy.alarmRecipients
        : String(recipients)
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
    ...(minRows !== null
      ? { minRows: Number(minRows) }
      : legacy.minRows !== undefined
        ? { minRows: legacy.minRows }
        : {}),
  };
  const parsed = feedGateSettingsSchema.safeParse(out);
  return parsed.success ? parsed.data : legacy;
}
