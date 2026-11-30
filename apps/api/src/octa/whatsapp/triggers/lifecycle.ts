import { randomBytes } from "node:crypto";
import { deps, type Put } from "../../platform/store.js";
import { versionSk } from "../keys.js";
import type { WaTools } from "../tools.js";
import { checkRules, type Fields } from "./lifecycle-check.js";
import { whenSummary } from "./lifecycle-summary.js";
import { TRG_KEYS } from "./keys.js";
import type {
  Level,
  TriggerBody,
  TriggerStatus,
  TriggerVersion,
} from "./schema.js";

/**
 * Triggers (PRD-phase2 T1): drafts, maker-checker between two admins, states and versions.
 * Storage copies phase 1 templates: the whole trigger in `TRG_KEYS.trigger(id)` / CURRENT
 * (optimistic `version`, a `V#` snapshot per write), its trail as TRAIL# rows in the same partition,
 * the index in `TRG_KEYS.triggers` (T#id, NAME#<lowercase name>). Every write carries its audit row
 * in the same transaction.
 */

export type TriggerDoc = {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  versions: TriggerVersion[];
  retiredAt?: string;
  retiredBy?: string;
};
export type TrailEntry = {
  at: string;
  by: string;
  action:
    | "created"
    | "edited"
    | "new_version"
    | "submitted"
    | "approved"
    | "rejected"
    | "activated"
    | "replaced"
    | "superseded"
    | "paused"
    | "resumed"
    | "retired";
  version: number;
  status?: TriggerStatus;
  comment?: string;
};
export type Fail = {
  ok: false;
  status: number;
  error: string;
  message: string;
  fields?: Fields;
};
export type Outcome = Fail | { ok: true; doc: TriggerDoc; version: number };

const fail = (
  status: number,
  error: string,
  message: string,
  fields?: Fields,
): Fail => ({
  ok: false,
  status,
  error,
  message,
  ...(fields ? { fields } : {}),
});
const invalid = (fields: Fields) =>
  fail(400, "invalid", "Some fields need fixing.", fields);
const conflict = () =>
  fail(409, "version_conflict", "Someone changed this trigger. Reload it.");
const notFound = () => fail(404, "not_found", "There is no such trigger.");
const nameTaken = () =>
  fail(409, "name_taken", "A trigger with this name already exists.", {
    name: "A trigger with this name already exists.",
  });

const ID_RE = /^g_[0-9a-f]{16}$/;
export const isTriggerId = (id: string) => ID_RE.test(id);
export const COMMENT_MAX = 500;

const table = () => deps.tables.config;
const nowIso = () => deps.now().toISOString();
const nameKey = (name: string) => `NAME#${name.trim().toLowerCase()}`;

type Auditor = WaTools["auditWrite"];
let auditor: Auditor | null = null;
/** lifecycle-routes.ts hands over the platform's audit writer when it mounts. */
export const useAuditor = (a: Auditor) => void (auditor = a);
export function auditPut(
  actor: string,
  action: string,
  detail: Record<string, unknown>,
): Put {
  if (!auditor) throw new Error("audit unavailable");
  return auditor({ actor, action: "whatsapp.trigger." + action, detail });
}

/* ---------- reads ---------- */

export type Loaded = {
  doc: TriggerDoc;
  version: number;
  updatedAt: string;
  updatedBy: string;
};
export async function loadTrigger(id: string): Promise<Loaded | null> {
  if (!isTriggerId(id)) return null;
  const item = await deps.db.get(table(), TRG_KEYS.trigger(id), "CURRENT");
  if (!item) return null;
  return {
    doc: item.value as TriggerDoc,
    version: Number(item.version),
    updatedAt: String(item.updatedAt),
    updatedBy: String(item.updatedBy),
  };
}

async function queryAll(pk: string, prefix?: string) {
  const out = [];
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(table(), pk, {
      ...(prefix ? { prefix } : {}),
      ...(cursor ? { cursor } : {}),
    });
    out.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return out;
}

export async function loadTrail(id: string): Promise<TrailEntry[]> {
  return (await queryAll(TRG_KEYS.trigger(id), "TRAIL#")).map(
    (i) => i.entry as TrailEntry,
  );
}
export async function triggerIds(): Promise<string[]> {
  return (await queryAll(TRG_KEYS.triggers, "T#")).map((i) => i.sk.slice(2));
}

export const latest = (doc: TriggerDoc) =>
  doc.versions[doc.versions.length - 1]!;
/** The version that runs (or would run when resumed): active or paused. */
export const liveVersion = (doc: TriggerDoc) =>
  doc.retiredAt
    ? null
    : (doc.versions.find(
        (v) => v.status === "active" || v.status === "paused",
      ) ?? null);
/** What Test now and Backtest use: the newest approved version, else the live one. */
export const testableVersion = (doc: TriggerDoc) =>
  doc.retiredAt
    ? null
    : latest(doc).status === "approved"
      ? latest(doc)
      : liveVersion(doc);

/** The body of a version, without its lifecycle fields. */
export function bodyOf(v: TriggerVersion): TriggerBody {
  const {
    triggerId: _t,
    version: _v,
    status: _s,
    madeBy: _m,
    madeAt: _a,
    decidedBy: _d,
    decidedAt: _da,
    decisionComment: _c,
    ...body
  } = v;
  void [_t, _v, _s, _m, _a, _d, _da, _c];
  return body;
}

/* ---------- hooks for the other lanes ---------- */

export async function activeVersions(): Promise<TriggerVersion[]> {
  const out: TriggerVersion[] = [];
  for (const id of await triggerIds()) {
    const cur = await loadTrigger(id);
    const live = cur && liveVersion(cur.doc);
    if (live?.status === "active") out.push(live);
  }
  return out;
}
export async function getVersion(
  id: string,
  version?: number,
): Promise<TriggerVersion | null> {
  const cur = await loadTrigger(id);
  if (!cur) return null;
  if (version !== undefined)
    return cur.doc.versions.find((v) => v.version === version) ?? null;
  return liveVersion(cur.doc) ?? latest(cur.doc);
}

/* ---------- writes ---------- */

async function save(input: {
  doc: TriggerDoc;
  from: number;
  actor: string;
  action: string;
  detail: Record<string, unknown>;
  trail: Omit<TrailEntry, "at" | "by">[];
  extra?: Put[];
}): Promise<boolean> {
  const at = nowIso();
  const version = input.from + 1;
  const record = {
    value: input.doc,
    version,
    updatedBy: input.actor,
    updatedAt: at,
  };
  const pk = TRG_KEYS.trigger(input.doc.id);
  return deps.db.transact([
    auditPut(input.actor, input.action, {
      // Ids and codes only: the name is typed free text.
      triggerId: input.doc.id,
      ...input.detail,
    }),
    {
      table: table(),
      item: { pk, sk: "CURRENT", ...record },
      ...(input.from === 0 ? { ifNew: true } : { ifVersion: input.from }),
    },
    {
      table: table(),
      item: { pk, sk: versionSk(version), ...record },
      ifNew: true,
    },
    ...input.trail.map(
      (t, i): Put => ({
        table: table(),
        item: {
          pk,
          sk: `TRAIL#${at}#${versionSk(version)}#${String(i).padStart(2, "0")}`,
          entry: { at, by: input.actor, ...t },
        },
        ifNew: true,
      }),
    ),
    ...(input.extra ?? []),
  ]);
}

const nameRow = (name: string, triggerId: string): Put => ({
  table: table(),
  item: { pk: TRG_KEYS.triggers, sk: nameKey(name), triggerId },
  ifNew: true,
});
async function nameIsTaken(name: string, exceptId?: string) {
  const row = await deps.db.get(table(), TRG_KEYS.triggers, nameKey(name));
  return !!row && row.triggerId !== exceptId;
}

const EDITABLE: TriggerStatus[] = ["draft", "rejected_by_admin"];
const NEW_VERSION_FROM: TriggerStatus[] = ["approved", "active", "paused"];

async function rules(body: TriggerBody): Promise<Fail | null> {
  const fields = await checkRules(body, deps.now());
  return Object.keys(fields).length ? invalid(fields) : null;
}

/** Load, check the version the caller read, and hand over a copy to change. */
async function open(
  id: string,
  expectedVersion: number,
): Promise<Fail | { doc: TriggerDoc; from: number }> {
  const cur = await loadTrigger(id);
  if (!cur) return notFound();
  if (cur.version !== expectedVersion) return conflict();
  return { doc: structuredClone(cur.doc), from: cur.version };
}
const retired = () =>
  fail(409, "retired", "This trigger is retired; it can't change.");

export async function createTrigger(
  userId: string,
  body: TriggerBody,
): Promise<Outcome> {
  const bad = await rules(body);
  if (bad) return bad;
  if (await nameIsTaken(body.name)) return nameTaken();
  const at = nowIso();
  const id = "g_" + randomBytes(8).toString("hex");
  const doc: TriggerDoc = {
    id,
    name: body.name,
    createdBy: userId,
    createdAt: at,
    versions: [
      {
        ...body,
        triggerId: id,
        version: 1,
        status: "draft",
        madeBy: userId,
        madeAt: at,
      },
    ],
  };
  const ok = await save({
    doc,
    from: 0,
    actor: userId,
    action: "create",
    detail: { version: 1 },
    trail: [{ action: "created", version: 1, status: "draft" }],
    extra: [
      {
        table: table(),
        item: { pk: TRG_KEYS.triggers, sk: `T#${id}`, name: body.name },
        ifNew: true,
      },
      nameRow(body.name, id),
    ],
  });
  return ok ? { ok: true, doc, version: 1 } : nameTaken();
}

/** The maker changes their draft (or the one an admin rejected) in place; it is a draft again. */
export async function updateTrigger(
  userId: string,
  id: string,
  body: TriggerBody,
  expectedVersion: number,
): Promise<Outcome> {
  const o = await open(id, expectedVersion);
  if (!("doc" in o)) return o;
  const { doc, from } = o;
  if (doc.retiredAt) return retired();
  const last = latest(doc);
  if (!EDITABLE.includes(last.status))
    return last.status === "awaiting_admin"
      ? fail(
          409,
          "locked",
          "It is waiting for approval, so it can't change now.",
        )
      : fail(
          409,
          "locked",
          "Make a new version to change an approved trigger.",
        );
  if (last.madeBy !== userId)
    return fail(
      403,
      "not_maker",
      "Only the admin who made this draft can change it.",
    );
  const bad = await rules(body);
  if (bad) return bad;
  const renamed = nameKey(body.name) !== nameKey(doc.name);
  if (renamed && (await nameIsTaken(body.name, id))) return nameTaken();
  const oldName = doc.name;
  doc.name = body.name;
  doc.versions[doc.versions.length - 1] = {
    ...body,
    triggerId: id,
    version: last.version,
    status: "draft",
    madeBy: userId,
    madeAt: nowIso(),
  };
  const ok = await save({
    doc,
    from,
    actor: userId,
    action: "edit",
    detail: { version: last.version, ...(renamed ? { renamed: true } : {}) },
    trail: [{ action: "edited", version: last.version, status: "draft" }],
    extra: [
      ...(renamed ? [nameRow(body.name, id)] : []),
      {
        table: table(),
        item: { pk: TRG_KEYS.triggers, sk: `T#${id}`, name: body.name },
      },
    ],
  });
  if (!ok) return (await nameIsTaken(body.name, id)) ? nameTaken() : conflict();
  if (renamed)
    await deps.db.delete(table(), TRG_KEYS.triggers, nameKey(oldName));
  return { ok: true, doc, version: from + 1 };
}

/** A new draft copied from the latest approved / active / paused version; the live one keeps running. */
export async function newVersion(
  userId: string,
  id: string,
  expectedVersion: number,
): Promise<Outcome> {
  const o = await open(id, expectedVersion);
  if (!("doc" in o)) return o;
  const { doc, from } = o;
  if (doc.retiredAt) return retired();
  const last = latest(doc);
  if (!NEW_VERSION_FROM.includes(last.status))
    return fail(
      409,
      "draft_open",
      "There is already a version in progress: change that one instead.",
    );
  const trail: Omit<TrailEntry, "at" | "by">[] = [];
  if (last.status === "approved") {
    // Approved but never switched on: the new version replaces it.
    last.status = "retired";
    trail.push({
      action: "superseded",
      version: last.version,
      status: "retired",
    });
  }
  const n = last.version + 1;
  doc.versions.push({
    ...bodyOf(last),
    triggerId: id,
    version: n,
    status: "draft",
    madeBy: userId,
    madeAt: nowIso(),
  });
  trail.push({ action: "new_version", version: n, status: "draft" });
  const ok = await save({
    doc,
    from,
    actor: userId,
    action: "new_version",
    detail: { version: n },
    trail,
  });
  return ok ? { ok: true, doc, version: from + 1 } : conflict();
}

export async function submitTrigger(
  userId: string,
  id: string,
  expectedVersion: number,
): Promise<Outcome> {
  const o = await open(id, expectedVersion);
  if (!("doc" in o)) return o;
  const { doc, from } = o;
  const last = latest(doc);
  if (doc.retiredAt || last.status !== "draft")
    return fail(409, "not_draft", "Only a draft can be sent for approval.");
  if (last.madeBy !== userId)
    return fail(
      403,
      "not_maker",
      "Only the admin who made this draft can send it for approval.",
    );
  const bad = await rules(bodyOf(last));
  if (bad) return bad;
  last.status = "awaiting_admin";
  const ok = await save({
    doc,
    from,
    actor: userId,
    action: "submit",
    detail: { version: last.version },
    trail: [
      { action: "submitted", version: last.version, status: "awaiting_admin" },
    ],
  });
  return ok ? { ok: true, doc, version: from + 1 } : conflict();
}

/** Maker-checker (T1.2): an admin who did not make it approves or rejects (with a reason). */
export async function decideTrigger(
  userId: string,
  id: string,
  expectedVersion: number,
  decision: "approve" | "reject",
  comment: string | undefined,
): Promise<Outcome> {
  const o = await open(id, expectedVersion);
  if (!("doc" in o)) return o;
  const { doc, from } = o;
  const last = latest(doc);
  if (doc.retiredAt || last.status !== "awaiting_admin")
    return fail(
      409,
      "not_awaiting",
      "It is not waiting for an admin's approval.",
    );
  if (last.madeBy === userId)
    return fail(
      403,
      "maker_cannot_decide",
      "Another admin must approve or reject it: you made it.",
    );
  const text = comment?.trim() ?? "";
  if (text.length > COMMENT_MAX)
    return invalid({
      comment: `The comment is ${text.length} characters; keep it to ${COMMENT_MAX}.`,
    });
  if (decision === "reject" && !text)
    return invalid({
      comment: "Say why it is rejected, so its maker can fix it.",
    });
  if (decision === "approve") {
    const bad = await rules(bodyOf(last));
    if (bad) return bad;
  }
  last.status = decision === "approve" ? "approved" : "rejected_by_admin";
  last.decidedBy = userId;
  last.decidedAt = nowIso();
  if (text) last.decisionComment = text;
  else delete last.decisionComment;
  const ok = await save({
    doc,
    from,
    actor: userId,
    action: decision,
    detail: { version: last.version, comment: !!text },
    trail: [
      {
        action: decision === "approve" ? "approved" : "rejected",
        version: last.version,
        status: last.status,
        ...(text ? { comment: text } : {}),
      },
    ],
  });
  return ok ? { ok: true, doc, version: from + 1 } : conflict();
}

/** Switch on the approved version; the version it replaces (if any) is retired in the same write. */
export async function activateTrigger(
  userId: string,
  id: string,
  expectedVersion: number,
): Promise<Outcome> {
  const o = await open(id, expectedVersion);
  if (!("doc" in o)) return o;
  const { doc, from } = o;
  if (doc.retiredAt) return retired();
  const last = latest(doc);
  if (last.status !== "approved")
    return fail(
      409,
      "not_approved",
      "Only an approved version can be switched on.",
    );
  const bad = await rules(bodyOf(last));
  if (bad) return bad;
  const trail: Omit<TrailEntry, "at" | "by">[] = [];
  const old = liveVersion(doc);
  if (old) {
    old.status = "retired";
    trail.push({ action: "replaced", version: old.version, status: "retired" });
  }
  last.status = "active";
  trail.push({ action: "activated", version: last.version, status: "active" });
  const ok = await save({
    doc,
    from,
    actor: userId,
    action: "activate",
    detail: {
      version: last.version,
      ...(old ? { replaced: old.version } : {}),
    },
    trail,
  });
  return ok ? { ok: true, doc, version: from + 1 } : conflict();
}

/** Pause or resume the live version. */
export async function pauseResume(
  userId: string,
  id: string,
  expectedVersion: number,
  to: "paused" | "active",
): Promise<Outcome> {
  const o = await open(id, expectedVersion);
  if (!("doc" in o)) return o;
  const { doc, from } = o;
  if (doc.retiredAt) return retired();
  const live = liveVersion(doc);
  const need = to === "paused" ? "active" : "paused";
  if (live?.status !== need)
    return to === "paused"
      ? fail(409, "not_active", "Only a trigger that is on can be paused.")
      : fail(409, "not_paused", "Only a paused trigger can be resumed.");
  live.status = to;
  const ok = await save({
    doc,
    from,
    actor: userId,
    action: to === "paused" ? "pause" : "resume",
    detail: { version: live.version },
    trail: [
      {
        action: to === "paused" ? "paused" : "resumed",
        version: live.version,
        status: to,
      },
    ],
  });
  return ok ? { ok: true, doc, version: from + 1 } : conflict();
}

/** Retire the trigger: every version stops; nothing is deleted. */
export async function retireTrigger(
  userId: string,
  id: string,
  expectedVersion: number,
): Promise<Outcome> {
  const o = await open(id, expectedVersion);
  if (!("doc" in o)) return o;
  const { doc, from } = o;
  if (doc.retiredAt) return retired();
  for (const v of doc.versions) v.status = "retired";
  doc.retiredAt = nowIso();
  doc.retiredBy = userId;
  const last = latest(doc);
  const ok = await save({
    doc,
    from,
    actor: userId,
    action: "retire",
    detail: { version: last.version },
    trail: [{ action: "retired", version: last.version, status: "retired" }],
  });
  return ok ? { ok: true, doc, version: from + 1 } : conflict();
}

/* ---------- what the caller may do, and the view ---------- */

export function permissions(doc: TriggerDoc, userId: string) {
  const last = latest(doc);
  const live = liveVersion(doc);
  const open = !doc.retiredAt;
  const maker = last.madeBy === userId;
  const testable = open && !!testableVersion(doc);
  return {
    edit: open && EDITABLE.includes(last.status) && maker,
    submit: open && last.status === "draft" && maker,
    decide: open && last.status === "awaiting_admin" && !maker,
    activate: open && last.status === "approved",
    pause: open && live?.status === "active",
    resume: open && live?.status === "paused",
    retire: open,
    newVersion: open && NEW_VERSION_FROM.includes(last.status),
    test: testable,
    backtest: testable,
  };
}

export async function triggerView(cur: Loaded, userId: string) {
  const { doc } = cur;
  return {
    id: doc.id,
    name: doc.name,
    /** The record version: send it back as `expectedVersion`. */
    version: cur.version,
    current: latest(doc),
    live: liveVersion(doc),
    versions: doc.versions.map((v) => ({
      version: v.version,
      status: v.status,
      madeBy: v.madeBy,
      madeAt: v.madeAt,
      ...(v.decidedBy
        ? { decidedBy: v.decidedBy, decidedAt: v.decidedAt }
        : {}),
    })),
    trail: await loadTrail(doc.id),
    can: permissions(doc, userId),
    createdBy: doc.createdBy,
    createdAt: doc.createdAt,
    updatedAt: cur.updatedAt,
    updatedBy: cur.updatedBy,
  };
}

/* ---------- list (T1.4) ---------- */

/** IST "YYYY-MM-DD" for an instant. */
export const istDay = (d: Date) =>
  new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

type RunRow = {
  at: string;
  triggerId: string;
  fired: number;
  messages: number;
};
/** Firing totals per trigger from the actions lane's run rows, for today and the 6 IST days before. */
async function firings7d() {
  const now = deps.now();
  const by = new Map<
    string,
    { last: string | null; fires: number; messages: number }
  >();
  for (let i = 0; i < 7; i++) {
    const day = istDay(new Date(now.getTime() - i * 86_400_000));
    for (const item of await queryAll(TRG_KEYS.runs(day))) {
      const r = item as unknown as RunRow;
      if (typeof r.triggerId !== "string") continue;
      const fired = Number(r.fired) || 0;
      const cur = by.get(r.triggerId) ?? { last: null, fires: 0, messages: 0 };
      cur.fires += fired;
      cur.messages += Number(r.messages) || 0;
      if (
        fired > 0 &&
        typeof r.at === "string" &&
        (!cur.last || r.at > cur.last)
      )
        cur.last = r.at;
      by.set(r.triggerId, cur);
    }
  }
  return by;
}

export type TriggerSummary = {
  id: string;
  name: string;
  version: number;
  status: TriggerStatus;
  /** A newer version in progress beside the live one, if any. */
  pending: { version: number; status: TriggerStatus } | null;
  priority: TriggerBody["priority"];
  whenSummary: string;
  level: Level;
  owner: string;
  lastFiredAt: string | null;
  fires7d: number;
  messages7d: number;
  updatedAt: string;
  updatedBy: string;
};

export async function listTriggers(
  status?: TriggerStatus,
): Promise<TriggerSummary[]> {
  const fires = await firings7d();
  const out: TriggerSummary[] = [];
  for (const id of await triggerIds()) {
    const cur = await loadTrigger(id);
    if (!cur) continue;
    const last = latest(cur.doc);
    const shown = liveVersion(cur.doc) ?? last;
    const pending =
      shown.version !== last.version
        ? { version: last.version, status: last.status }
        : null;
    if (status && shown.status !== status && pending?.status !== status)
      continue;
    const f = fires.get(id);
    out.push({
      id,
      name: cur.doc.name,
      version: shown.version,
      status: shown.status,
      pending,
      priority: shown.priority,
      whenSummary: whenSummary(shown.when),
      level: shown.scope.level,
      owner: cur.doc.createdBy,
      lastFiredAt: f?.last ?? null,
      fires7d: f?.fires ?? 0,
      messages7d: f?.messages ?? 0,
      updatedAt: cur.updatedAt,
      updatedBy: cur.updatedBy,
    });
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}
