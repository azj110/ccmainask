/**
 * What the ledger's front doors (MCP tools and REST routes, lane am-ledger-tools) run on. One object,
 * built once per request in production (`runtime.ts`) and from memoryDb in tests and the dev server.
 */
import type {
  ActionRole,
  ActionTarget,
  Principal,
  ChannelPreference,
  PersonEntry,
  UnitDayStatus,
} from "../contracts.js";
import type { Ledger } from "../ledger/service.js";
import type { Directory, Person } from "../ledger/types.js";
import type { SettingsService } from "../settings/service.js";
import type { Db } from "../../octa/platform/store.js";
import type { Runner } from "../../talk/cc-ai.js";
// --- am-optout-audience --- the audience's lead read and live-journey lookup
import type { JourneyAudienceDeps } from "../journeys/audience-tool.js";
// --- end am-optout-audience ---
// --- am-audit-rules ---
import type { LockedRecord } from "../contracts.js";
import type { CountSource } from "../detection/measures.js";
// --- end am-audit-rules ---
// --- am-admin-gaps ---
import type { JobDeps } from "../jobs/common.js";
import type { FeedSnapshot } from "../feed-gate.js";
// --- end am-admin-gaps ---

/** A person in the directory: the PersonEntry the pages see, plus the channel notices go to. */
export type PersonRecord = PersonEntry & { channel: ChannelPreference };

/** The people book: the ledger's Directory plus the list the pickers and names read. */
export interface PeopleBook extends Directory {
  all(): Promise<readonly PersonRecord[]>;
}

export function peopleBook(
  list: readonly PersonRecord[],
  groupCeo: string | null,
): PeopleBook {
  const byId = new Map(list.map((p) => [p.userId, p]));
  return {
    all: async () => list,
    groupCeo: async () => groupCeo,
    async person(userId): Promise<Person | null> {
      const p = byId.get(userId);
      return p
        ? {
            userId: p.userId,
            role: p.role as ActionRole,
            unitKeys: p.unitKeys,
            ...(p.reportsTo ? { reportsTo: p.reportsTo } : {}),
          }
        : null;
    },
  };
}

/** Unit-day statuses for these units on a day; a unit with no status is shown as not known. */
export type DayStatusRead = (
  unitKeys: readonly string[],
  day: string,
) => Promise<UnitDayStatus[]>;

/** What an action can be about, for the raise form's picker. */
export type TargetCatalogue = (p: Principal) => Promise<ActionTarget[]>;

/** A measure's baseline from Command Center; null with a reason when it is not known. */
export type BaselineRead = (
  measure: string,
  unitKey: string,
  targetKey: string,
) => Promise<{ value: number | null; reason: string | null }>;

export interface ToolsDeps {
  ledger: Ledger;
  settings: SettingsService;
  people: PeopleBook;
  db: Db;
  table: string;
  now: () => Date;
  dayStatus: DayStatusRead;
  /** The warehouse read for payor_split; null when it is not configured. */
  warehouse: { run: Runner; schema: "cc_ai" | "cc_ai_m" } | null;
  /** Unit labels (Command Center's own list in production). */
  unitLabel: (unitKey: string) => string;
  targets: TargetCatalogue;
  /** Absent until a baseline read is connected: the raise form then says so. */
  baseline?: BaselineRead;
  // --- am-optout-audience --- absent until connected: build_audience then says so
  journeys?: JourneyAudienceDeps;
  // --- end am-optout-audience ---
  // --- am-audit-rules --- counts for a CARE rule's simulation (absent = "unavailable"), and the locked record
  ruleCounts?: CountSource;
  lockedRecord?: LockedRecord;
  // --- end am-audit-rules ---
  // --- am-admin-gaps --- the detection job's own deps for "Run detection now" (absent: built from the
  // environment as the scheduled job builds them; null: not configured), and the feed table for the replay
  detectJob?: () => Promise<JobDeps | null>;
  feedSnapshot?: () => Promise<FeedSnapshot>;
  // --- end am-admin-gaps ---
  // --- am-actions-ux --- a person's own channel (absent: read-only preferences), evidence file storage
  profiles?: ProfileStore;
  files?: FileStore;
  // --- end am-actions-ux ---
}

// --- am-actions-ux ---
/** The part of a person's Command Center record they may change themselves (US-2.1). */
export interface ProfileStore {
  get(userId: string): Promise<{
    channel: ChannelPreference;
    hasPhone: boolean;
    version: number;
  } | null>;
  /** false = the record changed since `expectedVersion` (someone else saved it). */
  setChannel(
    userId: string,
    channel: ChannelPreference,
    expectedVersion: number,
  ): Promise<boolean>;
}

/** Evidence files: bytes under an object key; never patient data by policy, never in DynamoDB above `maxBytes`. */
export interface FileStore {
  /** Largest file this store holds (the setting may ask for less, never more). */
  maxBytes: number;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ body: Uint8Array; contentType: string } | null>;
}
// --- end am-actions-ux ---
