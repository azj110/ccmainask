/**
 * Read handlers (lane am-ledger-tools): one per read, shared by the MCP tools and the REST routes. Every
 * read starts from the caller's Principal; an action outside it answers the same as one that does not
 * exist. Unknown numbers are null with a reason, never 0.
 */
import {
  CLAIM_REJECT_REASONS,
  MEASURE_CATALOGUE,
  REJECT_REASONS,
  type Action,
  type ActionView,
  type ChangesSince,
  type MyDay,
  type PersonEntry,
  type Principal,
  type ReviewPackUnitView,
  type ReviewPackView,
  type SavedView,
  type UnitDayStatus,
} from "../contracts.js";
import { auditPk, isOpen, unitAllPk } from "../ledger/keys.js";
import { readReviewPack, type ReviewPack } from "../review/pack.js";
import { addDays, istDay, weekday } from "../settings/calendar.js";
import type { ToolsDeps } from "./deps.js";
import {
  escalationOf,
  isLeader,
  isProcessAdmin,
  Viewer,
  visible,
} from "./access.js";
import { settingNumber, settingText } from "./settings-read.js";
import { definitionFor } from "../settings/definitions.js"; // am-actions-ux
import { TOOL_KEYS } from "./settings-defs.js";

const SYSTEM_NAMES: Record<string, string> = {
  "system:detection": "Detection job",
  "system:verify": "Verification job",
  "system:verification": "Verification job",
  "system:escalate": "Escalation job",
  "system:escalation": "Escalation job",
  "system:digest": "Daily digest",
};

export const today = (d: ToolsDeps) => istDay(d.now());

export async function names(d: ToolsDeps): Promise<Record<string, string>> {
  const out: Record<string, string> = { ...SYSTEM_NAMES };
  for (const p of await d.people.all()) out[p.userId] = p.name;
  return out;
}

export async function nameOf(d: ToolsDeps, userId: string | null) {
  if (!userId) return "someone";
  return (await names(d))[userId] ?? userId;
}

// ------------------------------------------------------------------ me

export async function me(d: ToolsDeps, p: Principal) {
  const self = (await d.people.all()).find((x) => x.userId === p.userId);
  return {
    userId: p.userId,
    name: self?.name ?? p.userId,
    role: p.role,
    unitKeys: [...p.unitKeys],
    reportsTo: p.reportsTo ?? null,
    channel: p.channel,
    isLeader: isLeader(p),
    isProcessAdmin: isProcessAdmin(p),
    isAdmin: p.role === "prodigy-admin",
    seesRealPatientIds: p.seesRealPatientIds,
    mock: false,
    workspaceEnabled:
      (await settingText(d, TOOL_KEYS.workspaceEnabled)) === "on",
  };
}

// ------------------------------------------------------------------ loading what a person may see

async function loadIds(d: ToolsDeps, pk: string, limit: number) {
  const page = await d.db.query(d.table, pk, { desc: true, limit });
  return page.items.map((i) => String(i.actionId));
}

/** Every action the person may see: their units' actions, and what they raised or own elsewhere. */
export async function visibleActions(
  d: ToolsDeps,
  p: Principal,
): Promise<Action[]> {
  const limit = await settingNumber(d, TOOL_KEYS.listLimit);
  const ids = new Set<string>();
  for (const u of p.unitKeys)
    for (const id of await loadIds(d, unitAllPk(u), limit)) ids.add(id);
  const out = new Map<string, Action>();
  for (const id of ids) {
    const a = await d.ledger.store.get(id);
    if (a) out.set(id, a);
  }
  for (const a of [
    ...(await d.ledger.store.raisedBy(p.userId)),
    ...(await d.ledger.store.ownerOpen(p.userId)),
  ])
    out.set(a.actionId, a);
  return [...out.values()]
    .filter((a) => visible(p, a))
    .sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) ||
        a.actionId.localeCompare(b.actionId),
    )
    .slice(-limit);
}

async function views(
  v: Viewer,
  list: readonly Action[],
  all: readonly Action[],
) {
  const kids = new Map<string, number>();
  for (const a of all)
    if (a.parentId) kids.set(a.parentId, (kids.get(a.parentId) ?? 0) + 1);
  const out: ActionView[] = [];
  for (const a of list) out.push(await v.view(a, kids.get(a.actionId) ?? 0));
  return out;
}

const UNKNOWN_FEEDS: UnitDayStatus["feeds"] = {
  opd: { rows: 0, floor: null, ok: false },
  admission: { rows: 0, floor: null, ok: false },
  advice: { rows: 0, floor: null, ok: false },
  crm: { rows: 0, floor: null, ok: false },
};

/** Yesterday's status for each unit; a unit the gate has not judged reads as not known. */
export async function dataDays(
  d: ToolsDeps,
  unitKeys: readonly string[],
): Promise<UnitDayStatus[]> {
  const day = addDays(today(d), -1);
  let got: UnitDayStatus[] = [];
  try {
    got = await d.dayStatus(unitKeys, day);
  } catch {
    got = [];
  }
  return unitKeys.map(
    (unitKey) =>
      got.find((s) => s.unitKey === unitKey && s.day === day) ?? {
        unitKey,
        day,
        complete: false,
        feeds: UNKNOWN_FEEDS,
        reason: "data status could not be read",
        checkedAt: d.now().toISOString(),
      },
  );
}

const unitList = (d: ToolsDeps, p: Principal) =>
  p.unitKeys.map((key) => ({ key, label: d.unitLabel(key) }));

// ------------------------------------------------------------------ the board (US-1.22)

export type ListFilter = {
  unit?: string;
  owner?: string;
  type?: string;
  status?: string;
  mine?: boolean;
  due?: "overdue" | "week" | "month";
  q?: string;
  // --- am-actions-ux ---
  /** owned = I own it; raised = I raised it; verify = a claim waits for my confirmation. */
  who?: "owned" | "raised" | "verify";
  /** Process admins only: the deleted actions (restorable within actions.restore_days). */
  deleted?: boolean;
  /** due (default: overdue first), updated (latest change first), created (newest first), status. */
  sort?: "due" | "updated" | "created" | "status";
  // --- end am-actions-ux ---
};

export async function listActions(
  d: ToolsDeps,
  p: Principal,
  filter: ListFilter = {},
) {
  const all = await visibleActions(d, p);
  const t = today(d);
  // --- am-actions-ux --- deleted actions only in the admins' Deleted filter; never in counts
  let list = all.filter((a) =>
    filter.deleted && isProcessAdmin(p)
      ? a.status === "deleted"
      : a.status !== "deleted",
  );
  if (filter.who === "owned") list = list.filter((a) => a.ownerId === p.userId);
  if (filter.who === "raised")
    list = list.filter((a) => a.raisedBy === p.userId);
  if (filter.who === "verify")
    list = list.filter(
      (a) =>
        a.status === "done_claimed" &&
        a.verification === "raiser" &&
        a.raisedBy === p.userId,
    );
  // --- end am-actions-ux ---
  if (filter.unit) list = list.filter((a) => a.unitKey === filter.unit);
  if (filter.owner) list = list.filter((a) => a.ownerId === filter.owner);
  if (filter.type) list = list.filter((a) => a.type === filter.type);
  if (filter.status) list = list.filter((a) => a.status === filter.status);
  if (filter.mine)
    list = list.filter(
      (a) => a.ownerId === p.userId || a.raisedBy === p.userId,
    );
  if (filter.due)
    list = list.filter((a) =>
      filter.due === "overdue"
        ? isOpen(a.status) && a.dueDate < t
        : filter.due === "week"
          ? a.dueDate >= t && a.dueDate <= addDays(t, 7)
          : a.dueDate >= t && a.dueDate <= addDays(t, 30),
    );
  if (filter.q) {
    const q = filter.q.toLowerCase();
    list = list.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.actionId.toLowerCase().includes(q) ||
        a.target.label.toLowerCase().includes(q),
    );
  }
  // --- am-actions-ux --- sort
  const STATUS_ORDER = [
    "escalated",
    "slipped",
    "proposed",
    "done_claimed",
    "awaiting_data",
    "in_progress",
    "accepted",
    "landed",
    "closed",
    "cancelled",
    "rejected",
    "deleted",
  ];
  const sort = filter.sort ?? "due";
  list = [...list].sort((a, b) =>
    sort === "updated"
      ? b.updatedAt.localeCompare(a.updatedAt)
      : sort === "created"
        ? b.createdAt.localeCompare(a.createdAt)
        : sort === "status"
          ? STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
            a.dueDate.localeCompare(b.dueDate)
          : Number(isOpen(b.status)) - Number(isOpen(a.status)) ||
            a.dueDate.localeCompare(b.dueDate),
  );
  const shown = all.filter((a) => a.status !== "deleted");
  // --- end am-actions-ux ---
  const v = new Viewer(d, p);
  return {
    today: t,
    actions: await views(v, list, shown),
    all: shown.map((a) => ({ actionId: a.actionId, parentId: a.parentId })),
    units: unitList(d, p),
    dataDays: await dataDays(d, p.unitKeys),
    names: await names(d),
    cursor: d.now().getTime(),
  };
}

// ------------------------------------------------------------------ one action

export async function getAction(d: ToolsDeps, p: Principal, actionId: string) {
  const found = await d.ledger.get(actionId);
  if (!found || !visible(p, found.action))
    return { ok: false as const, reason: "not_found_or_out_of_scope" };
  const a = found.action;
  const v = new Viewer(d, p);
  const parents: {
    actionId: string | null;
    title: string;
    visible: boolean;
  }[] = [];
  let parentId = a.parentId;
  for (let i = 0; parentId && i < 12; i += 1) {
    const parent = await d.ledger.store.get(parentId);
    if (!parent) break;
    parents.unshift(
      visible(p, parent)
        ? { actionId: parent.actionId, title: parent.title, visible: true }
        : {
            actionId: null,
            title: "An action outside your units",
            visible: false,
          },
    );
    parentId = parent.parentId;
  }
  const kids = (await d.ledger.store.children(a.actionId)).filter((c) =>
    visible(p, c),
  );
  const children: ActionView[] = [];
  for (const c of kids) children.push(await v.view(c));
  return {
    ok: true as const,
    today: today(d),
    action: await v.view(a),
    parents,
    children,
    thread: found.thread,
    dataDay: (await dataDays(d, [a.unitKey]))[0]!,
    names: await names(d),
    mentionable: (await people(d, p, a.unitKey)).map((x) => ({
      userId: x.userId,
      name: x.name,
    })),
    cursor: d.now().getTime(),
  };
}

/** A raiser's tree, limited to what the caller may see (US-1.3). */
export async function tree(d: ToolsDeps, p: Principal, raiserId?: string) {
  const roots = await d.ledger.tree(raiserId ?? p.userId);
  type Node = { action: Action; children: Node[] };
  const prune = (n: Node): Node | null =>
    visible(p, n.action)
      ? {
          action: n.action,
          children: n.children.map(prune).filter((x): x is Node => !!x),
        }
      : null;
  const brief = (n: Node): unknown => ({
    actionId: n.action.actionId,
    title: n.action.title,
    status: n.action.status,
    ownerId: n.action.ownerId,
    unitKey: n.action.unitKey,
    dueDate: n.action.dueDate,
    children: n.children.map(brief),
  });
  return roots
    .map(prune)
    .filter((x): x is Node => !!x)
    .map(brief);
}

// ------------------------------------------------------------------ people, units, targets

export async function people(
  d: ToolsDeps,
  p: Principal,
  unitKey?: string,
): Promise<PersonEntry[]> {
  return (await d.people.all())
    .filter(
      (x) =>
        x.unitKeys.some((k) => p.unitKeys.includes(k)) &&
        (!unitKey || x.unitKeys.includes(unitKey)),
    )
    .map((x) => ({
      userId: x.userId,
      name: x.name,
      role: x.role,
      unitKeys: x.unitKeys.filter((k) => p.unitKeys.includes(k)),
      reportsTo: x.reportsTo,
    }));
}

export const units = (d: ToolsDeps, p: Principal) => unitList(d, p);

export async function baselineFor(
  d: ToolsDeps,
  p: Principal,
  measure: string,
  unitKey: string,
  targetKey: string,
) {
  if (!MEASURE_CATALOGUE[measure])
    return { value: null, reason: "Unknown measure" };
  if (!p.unitKeys.includes(unitKey))
    return { value: null, reason: "That unit is outside your units." };
  const day = (await dataDays(d, [unitKey]))[0]!;
  if (!day.complete)
    return {
      value: null,
      reason: `Not available: ${d.unitLabel(unitKey)}'s data for ${day.day} is incomplete (${day.reason ?? "incomplete"}).`,
    };
  if (!d.baseline)
    return {
      value: null,
      reason:
        "No baseline from Command Center for this measure yet: verification compares against the value on the day it is accepted.",
    };
  return d.baseline(measure, unitKey, targetKey);
}

// ------------------------------------------------------------------ My day

export async function myDay(d: ToolsDeps, p: Principal): Promise<MyDay> {
  const t = today(d);
  const all = await visibleActions(d, p);
  const v = new Viewer(d, p);
  const book = await d.people.all();
  const below = new Set<string>();
  const walk = (id: string) => {
    for (const x of book)
      if (x.reportsTo === id && !below.has(x.userId)) {
        below.add(x.userId);
        walk(x.userId);
      }
  };
  walk(p.userId);
  const dueSoon = await settingNumber(d, TOOL_KEYS.dueSoonDays);
  const byDue = (a: Action, b: Action) =>
    a.dueDate.localeCompare(b.dueDate) || a.actionId.localeCompare(b.actionId);
  const decider = (a: Action) => a.ownerId === p.userId || below.has(a.ownerId);
  const proposals = all
    .filter((a) => a.status === "proposed" && decider(a))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const due = all
    .filter(
      (a) =>
        a.ownerId === p.userId &&
        ["accepted", "in_progress", "slipped"].includes(a.status) &&
        a.dueDate <= addDays(t, dueSoon),
    )
    .sort(byDue);
  const claims = all
    .filter(
      (a) =>
        a.status === "done_claimed" &&
        a.raisedBy === p.userId &&
        a.verification === "raiser",
    )
    .sort(byDue);
  const escalations: Action[] = [];
  for (const a of all.filter((x) => x.status === "escalated")) {
    const to = escalationOf(await v.thread(a.actionId));
    if (to === p.userId || (!to && p.role === "group-ceo")) escalations.push(a);
  }
  escalations.sort(byDue);
  const taken = new Set(
    [...proposals, ...due, ...claims, ...escalations].map((a) => a.actionId),
  );
  const other = all
    .filter(
      (a) =>
        !taken.has(a.actionId) &&
        isOpen(a.status) &&
        (a.ownerId === p.userId || a.raisedBy === p.userId),
    )
    .sort(byDue);
  const asViews = (list: Action[]) => views(v, list, all);
  return {
    today: t,
    dataDays: await dataDays(d, p.unitKeys),
    lastDetection: await lastDetection(d),
    nextRefresh: await nextRefresh(d),
    sections: {
      proposals: await asViews(proposals),
      due: await asViews(due),
      claims: await asViews(claims),
      escalations: await asViews(escalations),
      other: await asViews(other),
    },
    names: await names(d),
  };
}

async function lastDetection(d: ToolsDeps): Promise<string | null> {
  for (const day of [today(d), addDays(today(d), -1)]) {
    const page = await d.db.query(d.table, "ACTIONJOB#RUN", {
      prefix: `detect#${day}#`,
    });
    const at = page.items
      .map((i) => String(i.at ?? ""))
      .filter(Boolean)
      .sort()
      .at(-1);
    if (at) return at;
  }
  return null;
}

/** The next morning refresh (setting workspace.refresh_time), Monday to Saturday. */
async function nextRefresh(d: ToolsDeps): Promise<string> {
  const time = await settingText(d, TOOL_KEYS.refreshTime);
  const [hh, mm] = time.split(":").map(Number);
  const ist = new Date(d.now().getTime() + 330 * 60_000);
  let day = today(d);
  if (ist.getUTCHours() * 60 + ist.getUTCMinutes() >= hh! * 60 + mm!)
    day = addDays(day, 1);
  if (weekday(day) === 0) day = addDays(day, 1);
  return `${day}T${time}`;
}

// ------------------------------------------------------------------ review pack (US-1.20 view)

const STAGE_MEASURE: Record<string, string> = {
  compliance: "compliance_pct",
  advice: "advice_capture_pct",
  admission: "advised_to_ip_pct",
};
const pct = (n: number | null) => (n === null ? "not known" : `${n}%`);

function packUnit(
  d: ToolsDeps,
  unitKey: string,
  pack: ReviewPack | null,
  proposals: ActionView[],
  weekFrom: string,
): ReviewPackUnitView {
  const label = d.unitLabel(unitKey);
  if (!pack)
    return {
      unitKey,
      label,
      available: false,
      reason: `Not available: the pack for the week from ${weekFrom} has not been built yet`,
      proposals,
    };
  if (!pack.bottleneck)
    return {
      unitKey,
      label,
      available: false,
      day: pack.week.to,
      reason:
        pack.bottleneckReason ??
        pack.dataNote ??
        "Not available: no bottleneck in the week",
      proposals,
    };
  return {
    unitKey,
    label,
    available: true,
    bottleneck: {
      measure: STAGE_MEASURE[pack.bottleneck.stage] ?? pack.bottleneck.stage,
      label: pack.bottleneck.label,
      value: pack.bottleneck.now,
      target: pack.bottleneck.target,
      previous: null,
    },
    causes: (pack.cause?.specialties ?? []).map((s) => ({
      kind: "specialty" as const,
      label: s.dept,
      text: `${pct(s.val)} against ${s.bench}%; base ${s.base}, ${s.gapN} short.`,
    })),
    proposals,
  };
}

export async function reviewPack(
  d: ToolsDeps,
  p: Principal,
): Promise<ReviewPackView> {
  const t = today(d);
  const monday = addDays(t, -((weekday(t) + 6) % 7));
  const all = await visibleActions(d, p);
  const v = new Viewer(d, p);
  let weekFrom = addDays(monday, -7);
  const packs = new Map<string, ReviewPack | null>();
  for (const from of [weekFrom, addDays(monday, -14)]) {
    for (const u of p.unitKeys)
      packs.set(u, await readReviewPack(d.db, d.table, u, from));
    if ([...packs.values()].some(Boolean)) {
      weekFrom = from;
      break;
    }
  }
  const weekTo = addDays(weekFrom, 6);
  const lastWeek = all
    .filter(
      (a) =>
        a.status !== "proposed" &&
        a.status !== "rejected" &&
        a.status !== "deleted" && // am-actions-ux
        (a.updatedAt.slice(0, 10) >= weekFrom || isOpen(a.status)),
    )
    .sort(
      (a, b) =>
        a.unitKey.localeCompare(b.unitKey) ||
        a.dueDate.localeCompare(b.dueDate),
    );
  const unitsOut: ReviewPackUnitView[] = [];
  for (const u of p.unitKeys) {
    const proposals = await views(
      v,
      all.filter((a) => a.unitKey === u && a.status === "proposed"),
      all,
    );
    unitsOut.push(packUnit(d, u, packs.get(u) ?? null, proposals, weekFrom));
  }
  const built = [...packs.values()]
    .filter((x): x is ReviewPack => !!x)
    .map((x) => x.builtAt)
    .sort()
    .at(-1);
  return {
    weekFrom,
    weekTo,
    generatedAt: built ?? null,
    meetingOn: addDays(monday, 1),
    lastWeek: await views(v, lastWeek, all),
    units: unitsOut,
    names: await names(d),
    today: t,
  };
}

// ------------------------------------------------------------------ preferences and saved views

export async function preferences(d: ToolsDeps, p: Principal) {
  const hh = (n: number) => `${String(n).padStart(2, "0")}:00`;
  // --- am-actions-ux --- the channel is the person's own choice (US-2.1); quiet hours stay group-wide
  const profile = d.profiles ? await d.profiles.get(p.userId) : null;
  const channels = await liveChannels(d);
  return {
    channel: profile?.channel ?? p.channel,
    quietHours: {
      from: hh(await settingNumber(d, TOOL_KEYS.quietFrom)),
      to: hh(await settingNumber(d, TOOL_KEYS.quietTo)),
    },
    readOnly: !profile,
    reason: profile
      ? "Quiet hours are the same for everyone; a process admin sets them in Settings."
      : "Prodigy sets these during onboarding for now. Ask support to change them.",
    hasPhone: profile?.hasPhone ?? false,
    version: profile?.version ?? null,
    emailOn: channels.email,
    whatsappOn: channels.whatsapp,
    digest: await digestChannels(d, profile?.channel ?? p.channel),
    digestAt: hh(await settingNumber(d, "digest.send_hour")),
  };
  // --- end am-actions-ux ---
}

// --- am-actions-ux --- which channels really send now, and where this person's digest goes
async function liveChannels(d: ToolsDeps) {
  const on = async (key: string) =>
    definitionFor(key) ? (await settingText(d, key)) === "on" : false;
  return {
    email: await on("notify.email_enabled"),
    whatsapp: await on("staff_wa.enabled"),
  };
}

/** The channels the daily digest reaches this person on: their choice, else the other one if theirs is off. */
export async function digestChannels(
  d: ToolsDeps,
  channel: Principal["channel"],
): Promise<("email" | "whatsapp")[]> {
  if (
    definitionFor("digest.enabled") &&
    (await settingText(d, "digest.enabled")) !== "on"
  )
    return [];
  const live = await liveChannels(d);
  const wanted: ("email" | "whatsapp")[] =
    channel === "both" ? ["whatsapp", "email"] : [channel];
  const got = wanted.filter((c) => live[c]);
  if (got.length) return got;
  return live.whatsapp ? ["whatsapp"] : live.email ? ["email"] : [];
}
// --- end am-actions-ux ---

export const viewsPk = (userId: string) => `ACTION#VIEWS#${userId}`;
const BUILT_IN_VIEWS: SavedView[] = [
  {
    id: "mine",
    name: "Raised or owned by me",
    filter: { mine: true },
    builtIn: true,
  },
  { id: "overdue", name: "Overdue", filter: { due: "overdue" }, builtIn: true },
  {
    id: "proposals",
    name: "Waiting for an answer",
    filter: { status: "proposed" },
    builtIn: true,
  },
];

export async function savedViews(d: ToolsDeps, p: Principal) {
  const page = await d.db.query(d.table, viewsPk(p.userId), { prefix: "V#" });
  const own = page.items.map((i) => i.view as SavedView);
  return [...BUILT_IN_VIEWS, ...own];
}

// ------------------------------------------------------------------ changes since a cursor

export async function changes(
  d: ToolsDeps,
  p: Principal,
  since: number,
): Promise<ChangesSince> {
  const nowMs = d.now().getTime();
  if (!since || !Number.isFinite(since) || since > nowMs)
    return { cursor: nowMs, changed: [] };
  const from = new Date(since).toISOString();
  const ids = new Set<string>();
  let cursor = since;
  for (
    let day = istDay(new Date(since));
    day <= today(d);
    day = addDays(day, 1)
  ) {
    let next: string | undefined;
    do {
      const page = await d.db.query(d.table, auditPk(day), {
        ...(next ? { cursor: next } : {}),
      });
      for (const i of page.items) {
        if (
          i.sk <= from ||
          Date.parse(String(i.at)) <= since ||
          !String(i.action ?? "").startsWith("action.")
        )
          continue;
        const id = (i.detail as { actionId?: unknown } | undefined)?.actionId;
        if (typeof id === "string") ids.add(id);
        cursor = Math.max(cursor, Date.parse(String(i.at)));
      }
      next = page.cursor;
    } while (next);
  }
  const changed: ChangesSince["changed"] = [];
  for (const id of ids) {
    const found = await d.ledger.get(id);
    if (!found || !visible(p, found.action)) continue;
    changed.push({
      actionId: id,
      version: found.action.version,
      updatedBy: found.thread.at(-1)?.actor ?? null,
    });
  }
  return { cursor, changed };
}

export const constants = {
  REJECT_REASONS,
  CLAIM_REJECT_REASONS,
  MEASURES: MEASURE_CATALOGUE,
};
