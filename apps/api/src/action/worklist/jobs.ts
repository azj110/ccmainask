/**
 * The worklist jobs (lane am-worklist; PRD Flows 2.1 and 2.3). EventBridge wakes `runWorklist` hourly; every
 * time it acts on is a setting, as the digest does. For each unit with `worklist.enabled` on, in order:
 *
 *  1. verify   (US-2.9, 2.10) once per data day, when the data day is complete: an item sent before a CRM
 *              call or note on its lead is verified; a "done" without one is not verified, the SLM is told once
 *              and the lead goes back on the list; a lead no longer open is dropped (expired).
 *  2. escalate (US-2.11) right after: a lead first sent `worklist.escalation_hours` ago and still untouched
 *              is recorded for the Unit Head's digest with the SLM's name.
 *  3. build    (US-2.4, 2.12) once per IST day, when the data day is complete: rank each SLM's qualifying
 *              leads, keep the top up to the cap; above the backlog threshold, one review action.
 *     carry    (US-2.13) instead, when the data day is not complete (checked and short, or still unknown at
 *              `worklist.data_wait_until`): no new ranking; the last list's unfinished items again, with a notice.
 *  4. send     (US-2.5) at `worklist.send_time`: the worklist template with the count, once per SLM and day.
 *  5. remind   (Flow 2.1, am-worklist-ui) at `worklist.reminder_time`: once, to an SLM whose sent list is not
 *              opened or answered yet.
 *  0. silent   (Flow 2.1, am-worklist-ui) on the first wake of a working day: an SLM whose last
 *              `worklist.silent_days` sent lists were neither opened nor answered is flagged for the Unit Head
 *              (digest and unit worklist), once per SLM and day.
 *
 * Each step is idempotent on its own (items are written ifNew, changed by version, claims ifNew), and a day's
 * build and send are claimed, so re-running the job on the same day changes nothing. Logs carry unit keys,
 * days, codes and counts only.
 */
import type {
  IsActionable,
  StaffMessenger,
  StaffSendStatus,
  WorklistItem,
  WorklistItemStatus,
} from "../contracts.js";
import type { Ledger } from "../ledger/service.js";
import type { RaiseInput } from "../ledger/types.js";
import type { SettingsReader } from "../detection/settings-reader.js";
import {
  addDays,
  isWorkingDay,
  istDay,
  parseHolidays,
} from "../settings/calendar.js";
import { itemId } from "./keys.js";
import {
  CARRIED_NOTICE,
  notVerifiedMessage,
  worklistMessage,
} from "./messages.js";
// --- am-worklist-ui ---
import { reminderMessage } from "./messages.js";
import { listEngagement, silentListDays } from "./engagement.js";
// --- end am-worklist-ui ---
import { rankLeads, type RankSettings } from "./rank.js";
import { istMs, lastTouch, type LeadRow, type LeadSource } from "./source.js";
import type { ItemRecord, ListSummary, WorklistStore } from "./store.js";
import {
  WORKLIST_KEYS,
  WORKLIST_SETTING_DEFINITIONS,
} from "./settings-defs.js";

/** An SLM as the worklist needs them: the user, and the name their leads carry in the CRM. */
export interface SlmPerson {
  userId: string;
  slmName: string;
  unitKeys: readonly string[];
}

export interface WorklistDeps {
  store: WorklistStore;
  settings: SettingsReader;
  isActionable: IsActionable;
  leads: LeadSource;
  slms: () => Promise<readonly SlmPerson[]>;
  ledger: Pick<Ledger, "propose" | "nearDuplicates">;
  /** The Unit Head who owns a backlog review (detection's People.ownerFor). */
  ownerFor: (
    unitKey: string,
    roles: readonly ["unit-head"],
  ) => Promise<string | null>;
  messenger: StaffMessenger;
  unitKeys: readonly string[];
  now: () => Date;
  log?: (entry: Record<string, unknown>) => void;
}

export const WORKLIST_JOB = "system:worklist";
/** Days back the jobs look for an earlier list or unverified items (as jobs.catchup_days). */
const LOOKBACK_SETTING = "jobs.catchup_days";

export type UnitReport = {
  status: "off" | "ran";
  verified: number;
  notVerified: number;
  dropped: number;
  escalated: number;
  built: number;
  carried: number;
  sent: number;
  backlogReviews: number;
  // --- am-worklist-ui ---
  reminded: number;
  silent: number;
  // --- end am-worklist-ui ---
  /** Why nothing new was ranked, when it was not. */
  waiting?: string;
};
export type WorklistReport = {
  today: string;
  dataDay: string;
  units: Record<string, UnitReport>;
};

const log = (d: WorklistDeps, e: Record<string, unknown>) =>
  (d.log ?? ((x) => console.log(JSON.stringify(x))))({
    event: "action_worklist",
    ...e,
  });

// ---------------------------------------------------------------- settings

export interface WorklistSettings {
  enabled: boolean;
  sendTime: string;
  dataWaitUntil: string;
  workingDaysOnly: boolean;
  holidays: ReadonlySet<string>;
  rank: RankSettings;
  backlogThreshold: number;
  backlogDueDays: number;
  escalationHours: number;
  lookbackDays: number;
  // --- am-worklist-ui ---
  reminder: boolean;
  reminderTime: string;
  silentFlag: boolean;
  silentDays: number;
  // --- end am-worklist-ui ---
  version: number;
}

export async function readWorklistSettings(
  reader: SettingsReader,
  unitKey: string,
  day: string,
): Promise<WorklistSettings> {
  let version = 0;
  const raw = async (key: string, fallback?: number | string) => {
    try {
      const r = await reader.get(key, unitKey, day);
      if (r) {
        if (r.version !== null) version = Math.max(version, r.version);
        return r.value;
      }
    } catch {
      // Unreadable: the best practice, logged by the caller's skip line if it matters.
    }
    const def = WORKLIST_SETTING_DEFINITIONS.find((x) => x.key === key);
    if (def) return def.bestPractice;
    if (fallback !== undefined) return fallback;
    throw new Error(`unknown setting ${key}`);
  };
  const n = async (k: string, f?: number) => Number(await raw(k, f));
  const s: WorklistSettings = {
    enabled: (await raw(WORKLIST_KEYS.enabled)) === "on",
    sendTime: String(await raw(WORKLIST_KEYS.sendTime)),
    dataWaitUntil: String(await raw(WORKLIST_KEYS.dataWaitUntil)),
    workingDaysOnly: (await raw(WORKLIST_KEYS.workingDaysOnly)) === "on",
    holidays: parseHolidays(await raw("calendar.holidays", "")),
    rank: {
      cap: await n(WORKLIST_KEYS.cap),
      maxLeadAgeDays: await n(WORKLIST_KEYS.maxLeadAgeDays),
      waitingFullDays: await n(WORKLIST_KEYS.waitingFullDays),
      weights: {
        value: await n(WORKLIST_KEYS.weightValue),
        likelihood: await n(WORKLIST_KEYS.weightLikelihood),
        waiting: await n(WORKLIST_KEYS.weightWaiting),
        overdue: await n(WORKLIST_KEYS.weightOverdue),
      },
    },
    backlogThreshold: await n(WORKLIST_KEYS.backlogThreshold),
    backlogDueDays: await n(WORKLIST_KEYS.backlogDueDays),
    escalationHours: await n(WORKLIST_KEYS.escalationHours),
    lookbackDays: await n(LOOKBACK_SETTING, 14),
    // --- am-worklist-ui ---
    reminder: (await raw(WORKLIST_KEYS.reminder)) === "on",
    reminderTime: String(await raw(WORKLIST_KEYS.reminderTime)),
    silentFlag: (await raw(WORKLIST_KEYS.silentFlag)) === "on",
    silentDays: await n(WORKLIST_KEYS.silentDays),
    // --- end am-worklist-ui ---
    version: 0,
  };
  return { ...s, version };
}

// ---------------------------------------------------------------- helpers

/** "HH:MM" of an instant in IST. */
export const istTime = (at: Date) =>
  new Date(at.getTime() + 330 * 60_000).toISOString().slice(11, 16);

/** Statuses still waiting for the CRM's proof. */
const AWAITING: readonly WorklistItemStatus[] = [
  "sent",
  "replied",
  "escalated",
];
/** Unfinished on a list: what a carried list sends again (US-2.13). */
const unfinished = (i: WorklistItem) =>
  ["queued", "sent", "not_verified", "escalated"].includes(i.status) ||
  (i.status === "replied" &&
    (i.code === "not_reachable" || i.code === "call_back"));

async function slmsOf(d: WorklistDeps, unitKey: string) {
  return (await d.slms())
    .filter((s) => s.unitKeys.includes(unitKey) && s.slmName.trim())
    .sort((a, b) => a.userId.localeCompare(b.userId));
}

const sameSlm = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

async function readLeads(
  d: WorklistDeps,
  unitKey: string,
  dataDay: string,
  s: WorklistSettings,
): Promise<Map<string, LeadRow>> {
  const rows = await d.leads.leads({
    unitKeys: [unitKey],
    from: addDays(dataDay, -(s.rank.maxLeadAgeDays + s.lookbackDays)),
    to: dataDay,
  });
  return new Map(
    rows.filter((r) => r.unitKey === unitKey).map((r) => [r.crmLeadId, r]),
  );
}

/** Marks a list's items that were never answered as expired, once a newer list replaces it. */
async function expireOld(d: WorklistDeps, records: readonly ItemRecord[]) {
  for (const r of records)
    if (r.item.status === "queued" || r.item.status === "sent")
      await d.store.saveItem(r, {
        ...r,
        item: { ...r.item, status: "expired" },
      });
}

// ---------------------------------------------------------------- 1. verify (US-2.9, US-2.10)

async function verify(
  d: WorklistDeps,
  unitKey: string,
  dataDay: string,
  leads: Map<string, LeadRow>,
  s: WorklistSettings,
  r: UnitReport,
) {
  const escalations = await d.store.escalations(unitKey);
  for (const slm of await slmsOf(d, unitKey))
    for (let i = 0; i <= s.lookbackDays; i += 1) {
      const day = addDays(dataDay, -i);
      for (const rec of await d.store.items(slm.userId, day)) {
        const it = rec.item;
        if (
          it.unitKey !== unitKey ||
          !AWAITING.includes(it.status) ||
          !it.sentAt
        )
          continue;
        const lead = leads.get(it.crmLeadId);
        const touch = lead ? lastTouch(lead) : null;
        let next: WorklistItem | null = null;
        let tell = false;
        if (touch && istMs(touch) > Date.parse(it.sentAt)) {
          next = { ...it, status: "verified", verifiedOn: dataDay };
          r.verified += 1;
          await d.store.endEpisode(unitKey, it.crmLeadId);
          for (const e of escalations)
            if (e.crmLeadId === it.crmLeadId && !e.resolvedOn)
              await d.store.resolveEscalation(e, dataDay);
        } else if (lead && lead.outcome !== "Open") {
          // A lead that converted (or closed) is dropped from the list.
          next = { ...it, status: "expired" };
          r.dropped += 1;
          await d.store.endEpisode(unitKey, it.crmLeadId);
        } else if (it.status === "replied" && it.code === "done") {
          next = { ...it, status: "not_verified" };
          tell = !rec.toldNotVerified;
          r.notVerified += 1;
        }
        if (!next) continue;
        const saved = await d.store.saveItem(rec, {
          ...rec,
          item: next,
          ...(tell ? { toldNotVerified: true } : {}),
        });
        if (saved && tell) {
          const out = await d.messenger(notVerifiedMessage(saved.item));
          log(d, {
            step: "not_verified_notice",
            unit: unitKey,
            day: it.day,
            status: out.status,
          });
        }
      }
    }
}

// ---------------------------------------------------------------- 2. escalate (US-2.11)

async function escalate(
  d: WorklistDeps,
  unitKey: string,
  today: string,
  at: Date,
  leads: Map<string, LeadRow>,
  s: WorklistSettings,
  r: UnitReport,
) {
  for (const e of await d.store.episodes(unitKey)) {
    if (!e.firstSentAt) continue;
    const hours = (at.getTime() - Date.parse(e.firstSentAt)) / 3_600_000;
    if (hours < s.escalationHours) continue;
    const lead = leads.get(e.crmLeadId);
    if (!lead || lead.outcome !== "Open") continue;
    const touch = lastTouch(lead);
    if (touch && istMs(touch) > Date.parse(e.firstSentAt)) continue;
    const isNew = await d.store.escalate({
      unitKey,
      crmLeadId: e.crmLeadId,
      slmId: e.slmId,
      slmName: e.slmName,
      firstListedOn: e.firstListedOn,
      escalatedOn: today,
      hours: Math.floor(hours),
      department: lead.department,
      resolvedOn: null,
    });
    if (!isNew) continue;
    r.escalated += 1;
    // The lead's latest item shows it, on the SLM's list and the unit's view.
    for (let i = 0; i <= s.lookbackDays; i += 1) {
      const recs = await d.store.items(e.slmId, addDays(today, -i));
      const rec = recs.find(
        (x) =>
          x.item.crmLeadId === e.crmLeadId &&
          ["sent", "replied", "queued"].includes(x.item.status),
      );
      if (rec) {
        await d.store.saveItem(rec, {
          ...rec,
          item: { ...rec.item, status: "escalated" },
        });
        break;
      }
    }
  }
}

// ---------------------------------------------------------------- 3. build (US-2.4, US-2.12) or carry (US-2.13)

function newItem(
  slm: SlmPerson,
  unitKey: string,
  day: string,
  rank: number,
  base: Omit<
    WorklistItem,
    "id" | "slmId" | "unitKey" | "day" | "rank" | "status" | "version"
  >,
): WorklistItem {
  return {
    id: itemId(slm.userId, day, rank),
    slmId: slm.userId,
    unitKey,
    day,
    rank,
    status: "queued",
    version: 1,
    ...base,
  };
}

async function build(
  d: WorklistDeps,
  unitKey: string,
  today: string,
  dataDay: string,
  leads: Map<string, LeadRow>,
  s: WorklistSettings,
  r: UnitReport,
) {
  const all = [...leads.values()];
  for (const slm of await slmsOf(d, unitKey)) {
    if (await d.store.summary(unitKey, today, slm.userId)) continue;
    const prevDay = await d.store.previousListDay(
      slm.userId,
      today,
      s.lookbackDays,
    );
    const prev = prevDay ? await d.store.items(slm.userId, prevDay) : [];
    const returned = new Set(
      prev
        .filter(
          (p) => p.item.status === "not_verified" && p.item.unitKey === unitKey,
        )
        .map((p) => p.item.crmLeadId),
    );
    const mine = all.filter((l) => sameSlm(l.slm, slm.slmName));
    const { ranked, qualifying } = rankLeads(mine, dataDay, s.rank, returned);
    const records: ItemRecord[] = [];
    for (const x of ranked) {
      const ep = await d.store.episode(unitKey, x.lead.crmLeadId);
      records.push({
        slmName: slm.slmName,
        carried: false,
        item: newItem(slm, unitKey, today, x.rank, {
          crmLeadId: x.lead.crmLeadId,
          department: x.lead.department,
          doctor: x.lead.doctor,
          advisedService: x.lead.advisedService,
          daysSinceContact: x.daysSinceContact,
          firstListedOn:
            ep && ep.slmId === slm.userId ? ep.firstListedOn : today,
        }),
      });
      if (!ep || ep.slmId !== slm.userId)
        await d.store.putEpisode({
          unitKey,
          crmLeadId: x.lead.crmLeadId,
          slmId: slm.userId,
          slmName: slm.slmName,
          firstListedOn: today,
          firstSentAt: null,
        });
    }
    await expireOld(d, prev);
    await d.store.putList(
      {
        unitKey,
        slmId: slm.userId,
        slmName: slm.slmName,
        day: today,
        count: records.length,
        qualifying,
        carried: false,
        notice: null,
        sentAt: null,
        sendStatus: null,
      },
      records,
    );
    r.built += 1;
    if (qualifying > s.backlogThreshold)
      r.backlogReviews += await backlogReview(
        d,
        unitKey,
        today,
        slm,
        qualifying,
        s,
      );
  }
}

/** US-2.12: one review action for the Unit Head while one is open for this SLM. 1 when raised. */
async function backlogReview(
  d: WorklistDeps,
  unitKey: string,
  today: string,
  slm: SlmPerson,
  qualifying: number,
  s: WorklistSettings,
): Promise<number> {
  const target = { kind: "slm" as const, key: slm.slmName, label: slm.slmName };
  const open = await d.ledger.nearDuplicates({ unitKey, target, metric: null });
  if (open.some((a) => a.type === "review")) return 0;
  const owner = await d.ownerFor(unitKey, ["unit-head"]);
  if (!owner) {
    log(d, { step: "backlog_no_owner", unit: unitKey, day: today });
    return 0;
  }
  const input: RaiseInput = {
    type: "review",
    title: `Review ${slm.slmName}'s lead backlog`,
    expectedResult: `Qualifying leads back under ${s.backlogThreshold}, by working them or asking Prodigy support to reassign some.`,
    ownerId: owner,
    unitKey,
    target,
    metric: null,
    verification: "raiser",
    dueDate: addDays(today, s.backlogDueDays),
    checkDate: null,
    evidence: [
      { label: "Qualifying leads", value: String(qualifying) },
      { label: "Backlog threshold", value: String(s.backlogThreshold) },
      { label: "Daily cap", value: String(s.rank.cap) },
    ],
  };
  const res = await d.ledger.propose(WORKLIST_JOB, input, {
    rule: "worklist-backlog",
    settingsVersion: s.version,
  });
  log(d, {
    step: "backlog_review",
    unit: unitKey,
    day: today,
    outcome: res.ok ? "raised" : res.reason,
  });
  return res.ok ? 1 : 0;
}

async function carry(
  d: WorklistDeps,
  unitKey: string,
  today: string,
  s: WorklistSettings,
  r: UnitReport,
) {
  for (const slm of await slmsOf(d, unitKey)) {
    if (await d.store.summary(unitKey, today, slm.userId)) continue;
    const prevDay = await d.store.previousListDay(
      slm.userId,
      today,
      s.lookbackDays,
    );
    const prev = prevDay ? await d.store.items(slm.userId, prevDay) : [];
    const keep = prev.filter(
      (p) => p.item.unitKey === unitKey && unfinished(p.item),
    );
    const records: ItemRecord[] = keep.map((p, i) => ({
      slmName: slm.slmName,
      carried: true,
      item: newItem(slm, unitKey, today, i + 1, {
        crmLeadId: p.item.crmLeadId,
        department: p.item.department,
        doctor: p.item.doctor,
        advisedService: p.item.advisedService,
        daysSinceContact: p.item.daysSinceContact,
        firstListedOn: p.item.firstListedOn,
      }),
    }));
    await expireOld(d, prev);
    await d.store.putList(
      {
        unitKey,
        slmId: slm.userId,
        slmName: slm.slmName,
        day: today,
        count: records.length,
        qualifying: null,
        carried: true,
        notice: CARRIED_NOTICE,
        sentAt: null,
        sendStatus: null,
      },
      records,
    );
    r.carried += 1;
  }
}

// ---------------------------------------------------------------- 4. send (US-2.5)

/** Outcomes after which the list counts as sent; "held" and "failed" leave the items queued (carried next day). */
export const DELIVERED: readonly StaffSendStatus[] = [
  "sent",
  "queued_quiet_hours",
  "fell_back_email",
];

/**
 * Sends one built list's template now and marks its queued items sent (US-2.5). Used by the job and by a
 * Unit Head's "send now" (am-worklist-ui), so both mark items and episodes the same way. The caller claims
 * ("send", day, slmId) first, so a list is never sent twice.
 */
export async function deliverList(
  d: Pick<WorklistDeps, "store" | "messenger">,
  unitKey: string,
  sum: ListSummary,
  at: Date,
): Promise<StaffSendStatus> {
  const out = await d.messenger(
    worklistMessage(sum.slmId, sum.day, sum.count, sum.notice),
  );
  const sentAt = at.toISOString();
  const delivered = DELIVERED.includes(out.status);
  if (delivered)
    for (const rec of await d.store.items(sum.slmId, sum.day)) {
      if (rec.item.status !== "queued" || rec.item.unitKey !== unitKey)
        continue;
      await d.store.saveItem(rec, {
        ...rec,
        item: { ...rec.item, status: "sent", sentAt },
      });
      const ep = await d.store.episode(unitKey, rec.item.crmLeadId);
      if (ep && !ep.firstSentAt && ep.slmId === sum.slmId)
        await d.store.putEpisode({ ...ep, firstSentAt: sentAt });
    }
  await d.store.updateSummary({
    ...sum,
    sentAt: delivered ? sentAt : null,
    sendStatus: out.status,
  });
  return out.status;
}

async function send(
  d: WorklistDeps,
  unitKey: string,
  today: string,
  at: Date,
  r: UnitReport,
) {
  for (const sum of await d.store.summaries(unitKey, today)) {
    if (sum.sentAt || sum.sendStatus) continue;
    if (!sum.count) {
      await d.store.updateSummary({ ...sum, sendStatus: "nothing_to_send" });
      continue;
    }
    // Claimed before sending, so a crash or a second wake never sends twice.
    if (!(await d.store.claim("send", today, sum.slmId, at.toISOString())))
      continue;
    const status = await deliverList(d, unitKey, sum, at);
    if (DELIVERED.includes(status)) r.sent += 1;
    log(d, {
      step: "send",
      unit: unitKey,
      day: today,
      status,
      count: sum.count,
    });
  }
}

// --- am-worklist-ui ------------------------------------------------ 0. silent (Flow 2.1) and 5. remind

/** Flags each SLM whose last sent lists went unopened and unanswered, once per SLM and day. */
async function flagSilent(
  d: WorklistDeps,
  unitKey: string,
  today: string,
  s: WorklistSettings,
  r: UnitReport,
) {
  for (const slm of await slmsOf(d, unitKey)) {
    const days = await silentListDays(
      d.store,
      slm.userId,
      unitKey,
      today,
      s.silentDays,
      s.lookbackDays,
    );
    if (!days) continue;
    if (
      await d.store.flagSilent({
        unitKey,
        slmId: slm.userId,
        slmName: slm.slmName,
        day: today,
        listDays: days,
      })
    )
      r.silent += 1;
  }
  if (r.silent)
    log(d, { step: "silent", unit: unitKey, day: today, count: r.silent });
}

/** Once a day, the SLMs whose list went out but is not opened or answered get the reminder. */
async function remind(
  d: WorklistDeps,
  unitKey: string,
  today: string,
  at: Date,
  r: UnitReport,
) {
  for (const sum of await d.store.summaries(unitKey, today)) {
    if (!sum.sentAt || !sum.count) continue;
    if ((await listEngagement(d.store, sum.slmId, unitKey, today)).engaged)
      continue;
    if (!(await d.store.claim("remind", today, sum.slmId, at.toISOString())))
      continue;
    const out = await d.messenger(reminderMessage(sum.slmId, today, sum.count));
    if (["sent", "queued_quiet_hours", "fell_back_email"].includes(out.status))
      r.reminded += 1;
    log(d, { step: "remind", unit: unitKey, day: today, status: out.status });
  }
}
// --- end am-worklist-ui ---

// ---------------------------------------------------------------- the hourly wake

export async function runWorklist(d: WorklistDeps): Promise<WorklistReport> {
  const at = d.now();
  const today = istDay(at);
  const dataDay = addDays(today, -1);
  const time = istTime(at);
  const report: WorklistReport = { today, dataDay, units: {} };
  for (const unitKey of d.unitKeys) {
    const s = await readWorklistSettings(d.settings, unitKey, today);
    const r: UnitReport = {
      status: s.enabled ? "ran" : "off",
      verified: 0,
      notVerified: 0,
      dropped: 0,
      escalated: 0,
      built: 0,
      carried: 0,
      sent: 0,
      backlogReviews: 0,
      reminded: 0,
      silent: 0,
    };
    report.units[unitKey] = r;
    if (!s.enabled) continue;
    // --- am-worklist-ui --- the silent flag needs no CRM data: it reads the worklist's own records
    if (
      s.silentFlag &&
      (!s.workingDaysOnly || isWorkingDay(today, s.holidays)) &&
      !(await d.store.claimed("silent", today, unitKey))
    ) {
      await flagSilent(d, unitKey, today, s, r);
      await d.store.claim("silent", today, unitKey, at.toISOString(), {
        silent: r.silent,
      });
    }
    // --- end am-worklist-ui ---
    let gate: Awaited<ReturnType<IsActionable>>;
    try {
      gate = await d.isActionable(unitKey, dataDay);
    } catch {
      gate = {
        actionable: false,
        reason: "data status could not be read",
        kind: "unreadable",
      };
    }
    const workDay = !s.workingDaysOnly || isWorkingDay(today, s.holidays);
    let leads: Map<string, LeadRow> | null = null;
    if (gate.actionable) {
      if (!(await d.store.claimed("verify", dataDay, unitKey))) {
        leads = await readLeads(d, unitKey, dataDay, s);
        await verify(d, unitKey, dataDay, leads, s, r);
        await escalate(d, unitKey, today, at, leads, s, r);
        await d.store.claim("verify", dataDay, unitKey, at.toISOString(), {
          verified: r.verified,
          escalated: r.escalated,
        });
      }
      if (workDay && !(await d.store.claimed("build", today, unitKey))) {
        leads ??= await readLeads(d, unitKey, dataDay, s);
        await build(d, unitKey, today, dataDay, leads, s, r);
        await d.store.claim("build", today, unitKey, at.toISOString(), {
          built: r.built,
        });
      }
    } else {
      r.waiting = gate.reason;
      const giveUp =
        time >= s.dataWaitUntil ||
        (gate.kind === "incomplete" && time >= s.sendTime);
      if (
        workDay &&
        giveUp &&
        !(await d.store.claimed("build", today, unitKey))
      ) {
        await carry(d, unitKey, today, s, r);
        await d.store.claim("build", today, unitKey, at.toISOString(), {
          carried: r.carried,
        });
      }
      log(d, {
        step: "data_not_ready",
        unit: unitKey,
        day: dataDay,
        reason: gate.reason,
        ...(gate.kind ? { kind: gate.kind } : {}),
      });
    }
    if (workDay && time >= s.sendTime) await send(d, unitKey, today, at, r);
    // --- am-worklist-ui ---
    if (workDay && s.reminder && time >= s.reminderTime && time >= s.sendTime)
      await remind(d, unitKey, today, at, r);
    // --- end am-worklist-ui ---
  }
  log(d, { step: "run", today, units: Object.keys(report.units).length });
  return report;
}
