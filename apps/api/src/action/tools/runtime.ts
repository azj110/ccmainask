/**
 * Production wiring for the ledger tools (lane am-ledger-tools): ToolsDeps on the platform config table,
 * the email Notify of am-review (master switch notify.email_enabled, off by default), Command Center's
 * user records as the people book, the feed gate on cc_ai and the masked warehouse. Built once per
 * process and refreshed when the people list is older than PEOPLE_TTL_MS. Tests never load this file.
 */
import { randomBytes } from "node:crypto";
import type { ActionTarget, Principal } from "../contracts.js";
import { PROCESS_ADMIN_ROLES } from "../contracts.js";
import { Ledger } from "../ledger/service.js";
import { SettingsService } from "../settings/service.js";
import {
  checkScope,
  loadPrincipal,
  scopePolicyFrom,
  toActionRole,
} from "../scope.js";
import { createFeedGate, readFeedSnapshot } from "../feed-gate.js";
import { readFeedGateSettings } from "../feed-alarm.js";
import { ccAiConfig, redshiftData } from "../../talk/cc-ai.js";
import { deps as platform } from "../../octa/platform/store.js";
import { listUsers, userUnits } from "../../octa/platform/users.js";
import { UNIT_BY_KEY } from "../../octa/units.js";
import { OVERVIEW_LINES } from "../../octa/data/overview.js";
import { peopleBook, type PersonRecord, type ToolsDeps } from "./deps.js";
// --- am-optout-audience ---
import { sqlAudienceSource } from "../journeys/audience-source.js";
// --- end am-optout-audience ---
// --- am-admin-gaps --- the settings simulation's replay, on the detection job's counts and the feed table
import { createSettingsReplay } from "../admin/settings-replay.js";
import { sqlCountSource } from "../detection/measures.js";
import { UNITS } from "../../octa/units.js";
// --- end am-admin-gaps ---

/** How long the people list is reused; a role change shows within this time. */
const PEOPLE_TTL_MS = 60_000;

/** Short readable ids the pages can link to (ws-app.js matches [A-Za-z0-9-]). */
export const newActionId = () =>
  `A-${randomBytes(5).toString("hex").toUpperCase()}`;

async function loadPeople(): Promise<PersonRecord[]> {
  const out: PersonRecord[] = [];
  for (const u of await listUsers()) {
    if (u.disabled) continue;
    out.push({
      userId: u.userId,
      name: u.displayName,
      role: toActionRole(u.role),
      unitKeys: await userUnits(u),
      reportsTo: u.reportsTo ?? null,
      channel: u.channel ?? "email",
    });
  }
  return out;
}

function warehouse(): ToolsDeps["warehouse"] {
  const c = ccAiConfig(process.env);
  if (!c) return null;
  const masked = redshiftData({
    ...c,
    dbUser: c.maskedDbUser ?? "cc_ai_reader_m",
  });
  return { run: masked.run, schema: "cc_ai_m" };
}

// --- am-optout-audience --- audiences read lead rows on the server's cc_ai reader, as the worklist job does;
// only counts leave build_audience. No live-journey lookup until am-journey-engine connects one.
function journeys(): ToolsDeps["journeys"] {
  const c = ccAiConfig(process.env);
  return c
    ? { source: sqlAudienceSource(redshiftData(c, undefined, 120_000).run) }
    : {};
}
// --- end am-optout-audience ---

function dayStatus(): ToolsDeps["dayStatus"] {
  const c = ccAiConfig(process.env);
  if (!c) return async () => [];
  const run = redshiftData(
    { ...c, dbUser: c.maskedDbUser ?? "cc_ai_reader_m" },
    undefined,
    120_000,
  ).run;
  const gate = createFeedGate({
    load: () => readFeedSnapshot(run, "cc_ai_m"),
    settings: readFeedGateSettings,
  });
  return async (unitKeys, day) => {
    const read = await gate.read();
    return read.ok
      ? read.evaluation.statuses.filter(
          (s) => s.day === day && unitKeys.includes(s.unitKey),
        )
      : [];
  };
}

// --- am-admin-gaps --- counts by unit, department and doctor on the server's cc_ai reader (the detection
// job's own read, aggregates only), and the feed gate's table on the masked reader; null when not configured
function countSource() {
  const c = ccAiConfig(process.env);
  return c ? sqlCountSource(redshiftData(c, undefined, 120_000).run) : null;
}
function feedSnapshotRead() {
  const c = ccAiConfig(process.env);
  if (!c) return null;
  const run = redshiftData(
    { ...c, dbUser: c.maskedDbUser ?? "cc_ai_reader_m" },
    undefined,
    120_000,
  ).run;
  return () => readFeedSnapshot(run, "cc_ai_m");
}
// --- end am-admin-gaps ---

const targets = async (p: Principal): Promise<ActionTarget[]> => [
  ...p.unitKeys.map((k) => ({
    kind: "unit" as const,
    key: k,
    label: UNIT_BY_KEY.get(k)?.label ?? k,
  })),
  ...OVERVIEW_LINES.filter((l) => l.group === "congo").map((l) => ({
    kind: "specialty" as const,
    key: l.key,
    label: l.label,
  })),
];

let cached: { at: number; deps: ToolsDeps } | null = null;

/** The ledger tools' dependencies in production. */
export async function productionToolsDeps(): Promise<ToolsDeps> {
  const t = Date.now();
  if (cached && t - cached.at < PEOPLE_TTL_MS) return cached.deps;
  const list = await loadPeople();
  const people = peopleBook(
    list,
    list.find((p) => p.role === "group-ceo")?.userId ?? null,
  );
  const db = platform.db;
  const table = platform.tables.config;
  const now = () => platform.now();
  const notify = await (await import("../wiring.js")).productionNotify(); // integrator: email + WhatsApp
  // --- am-admin-gaps --- US-1.18: the replay reads settings through the service it serves
  const counts = countSource();
  const snapshot = feedSnapshotRead();
  let reader: SettingsService | null = null;
  const replay = createSettingsReplay({
    settings: { get: (k, u, day) => reader!.get(k, u, day) },
    counts,
    feedSnapshot: snapshot,
    db,
    table,
    unitKeys: UNITS.map((u) => u.key),
    now,
  });
  // --- end am-admin-gaps ---
  const settings = new SettingsService({
    db,
    table,
    scopeCheck: checkScope,
    notify,
    processAdmins: async () =>
      list
        .filter((p) => PROCESS_ADMIN_ROLES.includes(p.role))
        .map((p) => p.userId),
    now,
    replay, // am-admin-gaps
  });
  reader = settings; // am-admin-gaps
  const deps: ToolsDeps = {
    ledger: new Ledger({
      db,
      table,
      scopeCheck: checkScope,
      notify,
      directory: people,
      now,
      newId: newActionId,
    }),
    settings,
    people,
    db,
    table,
    now,
    dayStatus: dayStatus(),
    warehouse: warehouse(),
    unitLabel: (k) => UNIT_BY_KEY.get(k)?.label ?? k,
    targets,
    // --- am-optout-audience ---
    journeys: journeys(),
    // --- end am-optout-audience ---
    // --- am-admin-gaps --- CARE rules simulate on the same counts; the replay's feed table
    ...(counts ? { ruleCounts: counts } : {}),
    ...(snapshot ? { feedSnapshot: snapshot } : {}),
    // --- end am-admin-gaps ---
  };
  // --- am-journey-engine --- audiences leave out patients already in a live journey (US-3.2)
  deps.journeys = {
    ...deps.journeys,
    liveJourneys: async (ids) =>
      (
        await (await import("../journeys/engine/tools.js")).journeysFor(deps)
      ).liveJourneys(ids),
  };
  // --- end am-journey-engine ---
  // --- am-actions-ux --- own channel on the user record; evidence files in the stack's bucket when it has one
  deps.profiles = (await import("../profiles.js")).userRecordProfiles(
    db,
    table,
    now,
  );
  {
    const f = await import("../files.js");
    const bucket = (process.env.EVIDENCE_FILES_BUCKET ?? "").trim();
    deps.files = bucket ? f.s3FileStore(bucket) : f.dbFileStore(db, table);
  }
  // --- end am-actions-ux ---
  // --- integrator --- the locked record (US-4.19) in the stack's Object Lock bucket, when it has one
  const locked = (
    await import("../audit/s3-runtime.js")
  ).productionLockedRecord(settings);
  if (locked) deps.lockedRecord = locked;
  // --- end integrator ---
  cached = { at: t, deps };
  return deps;
}

/**
 * The scope policy (combined units read together or apart) from the settings store. Reads only, so it
 * needs no people list: the connector and the routes call it once per request.
 */
export async function productionScopePolicy() {
  const settings = new SettingsService({
    db: platform.db,
    table: platform.tables.config,
    scopeCheck: checkScope,
    notify: async () => ({ delivered: [], failed: [] }),
    processAdmins: async () => [],
  });
  return scopePolicyFrom((k) => settings.get(k, null));
}

/** The caller's Principal with the scope policy read from settings. */
export async function productionPrincipal(
  userId: string,
  opts: { sessionAdmin: boolean; analyst: boolean },
): Promise<Principal | null> {
  return loadPrincipal(userId, opts, await productionScopePolicy());
}
