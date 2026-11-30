import { deps, type Item, type Put } from "../../platform/store.js";
import { CLUSTERS, UNITS } from "../../units.js";
import type { WaCaller } from "../tools.js";
import type { AlertRecord, AlertStatus } from "./hooks.js";
import { TRG_KEYS } from "./keys.js";
import type { ScopeRef } from "./schema.js";

/**
 * In-app alerts (PRD-phase2 T5.6, lane trg-alerts). One partition per alert keeps `CURRENT`
 * (versioned) and an `H#<at>#<version>` row for every change. Each alert is also copied into an
 * index partition per "pseudo-unit" it belongs to, so a screen reads one partition per unit it can
 * see. Every change rewrites the index copies in the same transaction, with an audit row.
 * Audit rows never carry free text: an acknowledgement reason or a resolve note stays on the alert.
 */

export type AuditWrite = (event: {
  actor: string;
  action: string;
  detail: Record<string, unknown>;
}) => Put;

/** Group-wide alerts, and combined scopes with no single unit: admins and CXO only. */
export const GROUP_PSEUDO = "_group";
export const clusterPseudo = (clusterKey: string) => `_cluster_${clusterKey}`;

/** Alert ids are made by the actions lane; keep them to safe key characters. */
export const ALERT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** Index rows read per pseudo-unit when listing (newest first). */
export const SCAN_PER_UNIT = 500;
export const LIST_MAX = 200;

const UNIT_KEYS = new Set(UNITS.map((u) => u.key));
const CLUSTER_KEYS = new Set<string>(CLUSTERS.map((c) => c.key));

/**
 * Which pseudo-units an alert belongs to. Unit, department and doctor scopes go under their unit;
 * a cluster under `_cluster_<key>`; the group, and anything we cannot place on one unit (a combined
 * scope across hospitals), under `_group`, so it is never shown wider than admins and CXO.
 */
export function alertUnits(scope: ScopeRef): string[] {
  if (scope.level === "group") return [GROUP_PSEUDO];
  if (scope.level === "cluster")
    return scope.clusterKey && CLUSTER_KEYS.has(scope.clusterKey)
      ? [clusterPseudo(scope.clusterKey)]
      : [GROUP_PSEUDO];
  if (scope.unitKey && UNIT_KEYS.has(scope.unitKey)) return [scope.unitKey];
  // A combined scope (e.g. Hitech + Banjara): indexed under each unit; only someone who can see
  // every one of them sees it (canSee checks all).
  if (scope.unitKeys?.length && scope.unitKeys.every((u) => UNIT_KEYS.has(u)))
    return [...new Set(scope.unitKeys)];
  return [GROUP_PSEUDO];
}

/** What the caller may see, from the profile the platform already worked out. */
export type Viewer = {
  userId: string;
  role: string;
  /** Pseudo-units whose index the caller may read. */
  keys: Set<string>;
  doctorName?: string;
};

export async function viewerOf(
  caller: WaCaller,
  clusterOf: (userId: string) => Promise<string | undefined>,
): Promise<Viewer> {
  const { profile, userId } = caller;
  const role = profile.role;
  const keys = new Set<string>();
  // An SLM with unit totals switched off sees own-lead pages only, so no unit-wide alerts.
  const unitWide =
    role !== "none" && !(role === "slm" && profile.slmUnitTotals !== true);
  if (unitWide) for (const u of profile.unitKeys) keys.add(u);
  if (role === "admin" || role === "cxo") {
    keys.add(GROUP_PSEUDO);
    for (const c of CLUSTERS) keys.add(clusterPseudo(c.key));
  }
  if (role === "cluster-head") {
    const cluster = await clusterOf(userId);
    if (cluster) keys.add(clusterPseudo(cluster));
  }
  return {
    userId,
    role,
    keys,
    ...(profile.doctorName ? { doctorName: profile.doctorName } : {}),
  };
}

const sameName = (a?: string, b?: string) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Every pseudo-unit of the alert must be visible; a doctor sees only their own doctor alerts. */
export function canSee(viewer: Viewer, alert: AlertRecord): boolean {
  if (viewer.role === "doctor")
    return (
      alert.scope.level === "doctor" &&
      sameName(alert.scope.doctor, viewer.doctorName) &&
      alertUnits(alert.scope).every((u) => viewer.keys.has(u))
    );
  return alertUnits(alert.scope).every((u) => viewer.keys.has(u));
}

/** The stored row: the contract's AlertRecord plus its record version. */
type Stored = AlertRecord & { version: number };

const STATUSES: readonly AlertStatus[] = ["open", "acknowledged", "resolved"];

/** The public shape: the stored row without its keys and version. */
function fromItem(item: Item | undefined): Stored | null {
  if (!item || typeof item.alertId !== "string") return null;
  const rest: Record<string, unknown> = { ...item };
  delete rest.pk;
  delete rest.sk;
  const out = rest as Stored;
  if (!STATUSES.includes(out.status)) return null;
  return { ...out, version: Number(item.version ?? 0) };
}
const publicAlert = (s: Stored): AlertRecord => {
  const { version, ...rest } = s;
  void version;
  return rest;
};

async function readStored(alertId: string): Promise<Stored | null> {
  if (!ALERT_ID.test(alertId)) return null;
  return fromItem(
    await deps.db.get(deps.tables.config, TRG_KEYS.alert(alertId), "CURRENT"),
  );
}

export async function getAlert(alertId: string): Promise<AlertRecord | null> {
  const s = await readStored(alertId);
  return s ? publicAlert(s) : null;
}

/** CURRENT (conditioned), its history row and the index copies, for one stored state. */
function rowsFor(record: Stored, at: string, condition: Partial<Put>): Put[] {
  const pk = TRG_KEYS.alert(record.alertId);
  return [
    {
      table: deps.tables.config,
      item: { pk, sk: "CURRENT", ...record },
      ...condition,
    },
    {
      table: deps.tables.config,
      item: {
        pk,
        sk: `H#${at}#${String(record.version).padStart(10, "0")}`,
        ...record,
      },
      ifNew: true,
    },
    ...alertUnits(record.scope).map(
      (u): Put => ({
        table: deps.tables.config,
        item: {
          pk: TRG_KEYS.alerts(u),
          sk: `${record.at}#${record.alertId}`,
          ...record,
        },
      }),
    ),
  ];
}

const shapeOk = (a: AlertRecord) =>
  !!a &&
  typeof a.alertId === "string" &&
  ALERT_ID.test(a.alertId) &&
  typeof a.at === "string" &&
  !Number.isNaN(Date.parse(a.at)) &&
  !!a.scope &&
  typeof a.scope.key === "string" &&
  Array.isArray(a.summary);

/**
 * trgHooks.alerts.record: writes a new alert once. A second call with the same alertId (a retried
 * run) changes nothing. A new alert always starts open at the step it was given.
 */
export async function recordAlert(
  alert: AlertRecord,
  audit: AuditWrite,
): Promise<void> {
  if (!shapeOk(alert)) throw new Error("invalid_alert");
  if (await readStored(alert.alertId)) return;
  const record: Stored = {
    alertId: alert.alertId,
    triggerId: alert.triggerId,
    triggerVersion: alert.triggerVersion,
    triggerName: alert.triggerName,
    priority: alert.priority,
    runId: alert.runId,
    at: alert.at,
    scope: alert.scope,
    summary: alert.summary.map(String),
    status: "open",
    step: Math.max(0, Math.trunc(Number(alert.step) || 0)),
    version: 1,
  };
  // false = recorded by a concurrent retry first: same id, nothing more to do.
  await deps.db.transact([
    audit({
      actor: "system",
      action: "whatsapp.alert.record",
      detail: {
        alertId: record.alertId,
        triggerId: record.triggerId,
        triggerVersion: record.triggerVersion,
        runId: record.runId,
        scopeKey: record.scope.key,
        level: record.scope.level,
        units: alertUnits(record.scope),
        priority: record.priority,
      },
    }),
    ...rowsFor(record, deps.now().toISOString(), { ifNew: true }),
  ]);
}

export type Change =
  | { ok: true; alert: AlertRecord }
  | {
      ok: false;
      error:
        | "not_found"
        | "conflict"
        | "not_open"
        | "already_resolved"
        | "unchanged";
    };

/** Reads, applies `next`, and writes with the version check; a stale write is retried. */
async function change(
  alertId: string,
  next: (
    current: Stored,
    at: string,
  ) =>
    | { record: Stored; audit: Parameters<AuditWrite>[0] }
    | Exclude<Change, { ok: true }>,
  audit: AuditWrite,
): Promise<Change> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readStored(alertId);
    if (!current) return { ok: false, error: "not_found" };
    const at = deps.now().toISOString();
    const out = next(current, at);
    if ("ok" in out) return out;
    const record = { ...out.record, version: current.version + 1 };
    const written = await deps.db.transact([
      audit(out.audit),
      ...rowsFor(record, at, { ifVersion: current.version }),
    ]);
    if (written) return { ok: true, alert: publicAlert(record) };
  }
  return { ok: false, error: "conflict" };
}

/**
 * trgHooks.alerts.escalated: the actions lane moved the alert to `step`. Only forward and only
 * while open: an acknowledged or resolved alert never escalates (gap 8).
 */
export async function escalateAlert(
  alertId: string,
  step: number,
  audit: AuditWrite,
): Promise<void> {
  await change(
    alertId,
    (current) => {
      if (current.status !== "open") return { ok: false, error: "not_open" };
      if (!Number.isInteger(step) || step <= current.step)
        return { ok: false, error: "unchanged" };
      return {
        record: { ...current, step },
        audit: {
          actor: "system",
          action: "whatsapp.alert.escalated",
          detail: { alertId, from: current.step, to: step },
        },
      };
    },
    audit,
  );
}

export async function acknowledgeAlert(
  alertId: string,
  userId: string,
  reason: string,
  audit: AuditWrite,
): Promise<Change> {
  return change(
    alertId,
    (current, at) => {
      if (current.status !== "open") return { ok: false, error: "not_open" };
      return {
        record: {
          ...current,
          status: "acknowledged",
          acknowledgedBy: userId,
          acknowledgedAt: at,
          reason,
        },
        audit: {
          actor: userId,
          action: "whatsapp.alert.acknowledge",
          detail: { alertId, before: "open", after: "acknowledged" },
        },
      };
    },
    audit,
  );
}

export async function resolveAlert(
  alertId: string,
  userId: string,
  note: string | undefined,
  audit: AuditWrite,
): Promise<Change> {
  return change(
    alertId,
    (current, at) => {
      if (current.status === "resolved")
        return { ok: false, error: "already_resolved" };
      const record: Stored = {
        ...current,
        status: "resolved",
        resolvedBy: userId,
        resolvedAt: at,
      };
      // A resolve without an acknowledgement still records who closed it and why, on the alert.
      if (note) record.resolveNote = note;
      return {
        record,
        audit: {
          actor: userId,
          action: "whatsapp.alert.resolve",
          detail: { alertId, before: current.status, after: "resolved" },
        },
      };
    },
    audit,
  );
}

/** Newest first, every alert the viewer can see in the given pseudo-units (deduplicated). */
export async function listAlerts(
  viewer: Viewer,
  opts: { status?: AlertStatus; unit?: string },
): Promise<AlertRecord[]> {
  const keys = [...viewer.keys].filter((k) => !opts.unit || k === opts.unit);
  const seen = new Map<string, AlertRecord>();
  for (const key of keys) {
    let cursor: string | undefined;
    let read = 0;
    do {
      const page = await deps.db.query(
        deps.tables.config,
        TRG_KEYS.alerts(key),
        { desc: true, limit: 100, ...(cursor ? { cursor } : {}) },
      );
      for (const item of page.items) {
        const s = fromItem(item);
        if (s && !seen.has(s.alertId)) seen.set(s.alertId, publicAlert(s));
      }
      read += page.items.length;
      cursor = page.cursor;
    } while (cursor && read < SCAN_PER_UNIT);
  }
  return [...seen.values()]
    .filter((a) => canSee(viewer, a))
    .filter((a) => !opts.status || a.status === opts.status)
    .sort((a, b) =>
      a.at === b.at ? (a.alertId < b.alertId ? 1 : -1) : a.at < b.at ? 1 : -1,
    );
}
