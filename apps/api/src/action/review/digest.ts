/**
 * The daily digest (lane am-review; PRD Phase 1 "digest email", playbook B2 and K1). One email per person per
 * working day, listing what waits for them, instead of one email per minor update:
 *  - proposals waiting for their decision (a Unit Head's units; and any proposal they own);
 *  - their own actions due within `digest.due_within_days` (0 = due today or overdue);
 *  - claims they raised and must confirm (verification by the raiser);
 *  - minor updates queued by the email Notify (notify/email.ts).
 *
 * Every time and switch is a setting (owner decision 2026-12-07): `digest.enabled`, `digest.send_hour`,
 * `digest.due_within_days`, `calendar.holidays`. EventBridge wakes the job hourly; it sends once the IST hour
 * reaches the setting, on working days only, and claims each person once per day, so a re-run sends nothing twice.
 * When yesterday's data is not complete for one of a person's units, one line says so (playbook K1).
 */
import type {
  Action,
  ActionRole,
  ChannelPreference,
  IsActionable,
} from "../contracts.js";
import type { ActionStore } from "../ledger/store.js";
import {
  addDays,
  isWorkingDay,
  istDay,
  parseHolidays,
} from "../settings/calendar.js";
import {
  FOOTER,
  MAIL_FROM_NAME,
  digestQueuePk,
  linkHtml,
  oneLine,
  sendOnce,
  statusLabel,
  unitLabel,
  type MailDeps,
  type SendOutcome,
} from "../notify/email.js";
import {
  REVIEW_KEYS,
  settingValue,
  type SettingsReader,
} from "./settings-defs.js";
import { escapeHtml, type Item } from "../../octa/platform/store.js";
import type { Mail } from "../../octa/platform/smtp.js";
// --- am-worklist --- US-2.19: yesterday's worklist completion by SLM and the 48-hour untouched leads
import {
  worklistDigestHtml,
  worklistDigestSection,
  type WorklistDigestSection,
} from "../worklist/digest-section.js";
// --- end am-worklist ---

/** A person as the digest and the review pack need them. */
export type StaffPerson = {
  userId: string;
  role: ActionRole;
  unitKeys: readonly string[];
  email: string | null;
  channel: ChannelPreference;
  disabled?: boolean;
};

export type DigestDeps = MailDeps & {
  store: ActionStore;
  settings: SettingsReader;
  people: () => Promise<StaffPerson[]>;
  /** The feed gate; absent = no data line. */
  isActionable?: IsActionable;
  appUrl: string;
};

export type DigestItem = {
  actionId: string;
  title: string;
  unitKey: string;
  dueDate: string;
  status: Action["status"];
};
export type DigestContent = {
  proposals: DigestItem[];
  due: DigestItem[];
  confirm: DigestItem[];
  updates: { summary: string; link: string }[];
  dataLines: string[];
  // --- am-worklist ---
  worklist?: WorklistDigestSection | null;
  // --- end am-worklist ---
};

export type DigestRun = {
  outcome: "disabled" | "not_working_day" | "not_yet" | "ran";
  day: string;
  sent: number;
  nothing: number;
  failed: number;
  uncertain: number;
  already: number;
};

const SYSTEM = "system:";
const WORKING: readonly Action["status"][] = [
  "accepted",
  "in_progress",
  "slipped",
  "escalated",
];
const item = (a: Action): DigestItem => ({
  actionId: a.actionId,
  title: a.title,
  unitKey: a.unitKey,
  dueDate: a.dueDate,
  status: a.status,
});
const byDue = (a: DigestItem, b: DigestItem) =>
  a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0;

/** What waits for one person today. Reads the ledger only; `unitOpen` is shared across people in a run. */
export async function digestContent(
  deps: Pick<DigestDeps, "store" | "db" | "table" | "isActionable">,
  person: StaffPerson,
  day: string,
  dueWithinDays: number,
  unitOpen: (unitKey: string) => Promise<Action[]>,
): Promise<{ content: DigestContent; queued: Item[] }> {
  const own = await deps.store.ownerOpen(person.userId);
  const proposals = new Map<string, DigestItem>();
  for (const a of own)
    if (a.status === "proposed") proposals.set(a.actionId, item(a));
  if (person.role === "unit-head")
    for (const unit of person.unitKeys)
      for (const a of await unitOpen(unit))
        if (a.status === "proposed" && a.raisedBy.startsWith(SYSTEM))
          proposals.set(a.actionId, item(a));
  const horizon = addDays(day, dueWithinDays);
  const due = own
    .filter((a) => WORKING.includes(a.status) && a.dueDate <= horizon)
    .map(item);
  const confirm = (await deps.store.raisedBy(person.userId))
    .filter((a) => a.status === "done_claimed" && a.verification === "raiser")
    .map(item);
  const queued: Item[] = [];
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(deps.table, digestQueuePk(person.userId), {
      ...(cursor ? { cursor } : {}),
    });
    queued.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  const dataLines: string[] = [];
  if (deps.isActionable) {
    const yesterday = addDays(day, -1);
    for (const unit of person.unitKeys) {
      const r = await deps.isActionable(unit, yesterday);
      if (!r.actionable)
        dataLines.push(
          `${unitLabel(unit)}: data for ${yesterday} is not complete (${r.reason}). No proposals were made from it; this digest shows open actions only.`,
        );
    }
  }
  // --- am-worklist ---
  const worklist = await worklistDigestSection(deps, person, day);
  // --- end am-worklist ---
  return {
    content: {
      // --- am-worklist ---
      ...(worklist ? { worklist } : {}),
      // --- end am-worklist ---
      proposals: [...proposals.values()].sort(byDue),
      due: due.sort(byDue),
      confirm: confirm.sort(byDue),
      updates: queued.map((q) => ({
        summary: String(q.summary ?? ""),
        link: String(q.link ?? ""),
      })),
      dataLines,
    },
    queued,
  };
}

export const isEmpty = (c: DigestContent) =>
  // --- am-worklist ---
  !c.worklist &&
  // --- end am-worklist ---
  !c.proposals.length &&
  !c.due.length &&
  !c.confirm.length &&
  !c.updates.length;

/** The digest email. Pure, so every template is checked for patient detail. */
export function digestMail(
  content: DigestContent,
  to: string,
  day: string,
  appUrl: string,
): Mail {
  const count =
    content.proposals.length +
    content.due.length +
    content.confirm.length +
    content.updates.length;
  const list = (title: string, items: DigestItem[], what: string) =>
    items.length
      ? `<h3>${escapeHtml(title)} (${items.length})</h3><ul>${items
          .map(
            (i) =>
              `<li>${escapeHtml(oneLine(i.title, 200))}: ${escapeHtml(unitLabel(i.unitKey))}, ${escapeHtml(statusLabel(i.status))}, due ${escapeHtml(i.dueDate)}. ${escapeHtml(what)} ${linkHtml(appUrl, `/octa/actions/${encodeURIComponent(i.actionId)}`, "Open")}</li>`,
          )
          .join("")}</ul>`
      : "";
  const updates = content.updates.length
    ? `<h3>Updates (${content.updates.length})</h3><ul>${content.updates
        .map(
          (u) =>
            `<li>${escapeHtml(oneLine(u.summary, 200))} ${linkHtml(appUrl, u.link, "Open")}</li>`,
        )
        .join("")}</ul>`
    : "";
  const data = content.dataLines.length
    ? `<p><strong>Data:</strong> ${content.dataLines.map((l) => escapeHtml(l)).join("<br>")}</p>`
    : "";
  return {
    to: [to],
    subject: `Command Center: ${count} item${count === 1 ? "" : "s"} waiting for you (${day})`,
    html:
      `<p>What waits for you today.</p>${data}` +
      list(
        "Proposals to decide",
        content.proposals,
        "Accept, edit or reject.",
      ) +
      list("Your actions due", content.due, "Update it or claim it done.") +
      list(
        "Claims to confirm",
        content.confirm,
        "Confirm or reject the claim.",
      ) +
      updates +
      // --- am-worklist ---
      (content.worklist
        ? worklistDigestHtml(content.worklist, unitLabel)
        : "") +
      // --- end am-worklist ---
      `<p>${linkHtml(appUrl, "/octa/actions", "Open your actions")}</p>${FOOTER}`,
    fromName: MAIL_FROM_NAME,
  };
}

export async function runDigest(
  deps: DigestDeps,
  at: Date = (deps.now ?? (() => new Date()))(),
): Promise<DigestRun> {
  const day = istDay(at);
  const run: DigestRun = {
    outcome: "ran",
    day,
    sent: 0,
    nothing: 0,
    failed: 0,
    uncertain: 0,
    already: 0,
  };
  if (
    (await settingValue(deps.settings, REVIEW_KEYS.digestEnabled, day)) !== "on"
  )
    return { ...run, outcome: "disabled" };
  const holidays = parseHolidays(
    await settingValue(deps.settings, "calendar.holidays", day, ""),
  );
  if (!isWorkingDay(day, holidays))
    return { ...run, outcome: "not_working_day" };
  const hour = Number(
    await settingValue(deps.settings, REVIEW_KEYS.digestHour, day, 9),
  );
  const istHour = new Date(at.getTime() + 330 * 60_000).getUTCHours();
  if (istHour < hour) return { ...run, outcome: "not_yet" };
  const dueWithin = Number(
    await settingValue(deps.settings, REVIEW_KEYS.digestDueWithinDays, day),
  );
  const cache = new Map<string, Promise<Action[]>>();
  const unitOpen = (u: string) => {
    let p = cache.get(u);
    if (!p) cache.set(u, (p = deps.store.unitOpen(u)));
    return p;
  };
  for (const person of await deps.people()) {
    if (person.disabled || person.channel === "whatsapp" || !person.email)
      continue;
    const { content, queued } = await digestContent(
      deps,
      person,
      day,
      dueWithin,
      unitOpen,
    );
    if (isEmpty(content)) {
      run.nothing += 1;
      continue;
    }
    const outcome: SendOutcome = await sendOnce(
      deps,
      { pk: `ACTION#DIGEST#${day}`, sk: person.userId },
      digestMail(content, person.email, day, deps.appUrl),
      {
        actor: "system:digest",
        action: "digest.email",
        detail: {
          proposals: content.proposals.length,
          due: content.due.length,
          confirm: content.confirm.length,
          updates: content.updates.length,
        },
      },
    );
    if (outcome === "sent" || outcome === "uncertain") {
      // Listed once: the queued updates go with this digest, sent or uncertain (never resent).
      // DynamoDB takes at most 100 items a transaction: remove in chunks.
      for (let i = 0; i < queued.length; i += 25)
        await deps.db.transact(
          queued.slice(i, i + 25).map((q) => ({
            table: deps.table,
            item: { pk: q.pk, sk: q.sk },
            remove: true,
          })),
        );
    }
    if (outcome === "sent") run.sent += 1;
    else if (outcome === "failed") run.failed += 1;
    else if (outcome === "uncertain") run.uncertain += 1;
    else run.already += 1;
  }
  console.log(JSON.stringify({ event: "action_digest", ...run }));
  return run;
}
