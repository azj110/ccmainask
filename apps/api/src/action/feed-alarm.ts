/**
 * Data alarms (lane am-feedgate; US-0.11). When the check runs, a failed (stale) morning refresh, a parity gap
 * or an incomplete feed for yesterday emails the named recipients at once (well inside 5 minutes).
 *
 * Copies scheduler.ts: each problem is claimed once per day in the config table (ifNew), then sent, then the
 * outcome is written (sent / failed / uncertain) with an audit entry. An uncertain send is never resent.
 * Recipients come from the feedGate setting, which is empty by default: then nothing is sent and the gap is
 * logged. Messages hold unit names, days, feed names and counts only: never patient data.
 */
import { randomUUID } from "node:crypto";
import {
  DEFAULT_FEED_GATE_SETTINGS,
  FEED_LABEL,
  feedGateSettingsSchema,
  type Evaluation,
  type FeedGateSettings,
} from "./feed-gate.js";
import { FEEDS } from "./contracts.js";
import { UNIT_BY_KEY } from "../octa/units.js";
import { MailUnavailableError, type Mail } from "../octa/platform/smtp.js";
import { deps, escapeHtml, type Item } from "../octa/platform/store.js";
// --- am-detection ---
import { SettingsService } from "./settings/service.js";
import { checkScope } from "./scope.js";
import { feedGateSettingsFrom } from "./detection/settings-reader.js";
// --- end am-detection ---

export const FEED_GATE_SETTING_PK = "OCTA#SETTING#feedGate";
export const ALARM_PK = "OCTA#ALARM#FEEDGATE";

// --- am-detection --- the feed gate's settings live on SettingsService (one versioned settings system);
// the older single item is still read for any value that has no stored version yet.
/** The feed gate settings: versioned settings first, then the older item, then the defaults. */
export async function readFeedGateSettings(): Promise<FeedGateSettings> {
  const legacy = await readLegacyFeedGateSettings();
  try {
    const service = new SettingsService({
      db: deps.db,
      table: deps.tables.config,
      scopeCheck: checkScope,
      notify: async () => ({ delivered: [], failed: [] }),
      processAdmins: async () => [],
      now: deps.now,
    });
    return await feedGateSettingsFrom(service, legacy);
  } catch {
    console.log(
      JSON.stringify({
        event: "action_feed_settings_unreadable",
        using: "legacy",
      }),
    );
    return legacy;
  }
}
// --- end am-detection ---

/** Reads the older feedGate item; a missing or invalid item gives the defaults (and logs why, without values). */
async function readLegacyFeedGateSettings(): Promise<FeedGateSettings> {
  try {
    const item = await deps.db.get(
      deps.tables.config,
      FEED_GATE_SETTING_PK,
      "CURRENT",
    );
    if (!item?.value) return DEFAULT_FEED_GATE_SETTINGS;
    const parsed = feedGateSettingsSchema.safeParse(item.value);
    if (parsed.success) return parsed.data;
    console.log(
      JSON.stringify({
        event: "action_feed_settings_invalid",
        using: "defaults",
      }),
    );
  } catch {
    console.log(
      JSON.stringify({
        event: "action_feed_settings_unreadable",
        using: "defaults",
      }),
    );
  }
  return DEFAULT_FEED_GATE_SETTINGS;
}

export type ParityOutcome = {
  gaps: number;
  stale: boolean;
  from?: string;
  to?: string;
  differences?: { unit: string; field: string; payor?: string }[];
};

export type AlarmProblem =
  | { kind: "refresh"; detail: string }
  | { kind: "parity"; detail: string }
  | { kind: "feed"; detail: string; units: string[] }
  | { kind: "unreadable"; detail: string };

const label = (k: string) => UNIT_BY_KEY.get(k)?.label ?? k;

/** What is wrong right now, from the gate's evaluation (or its read failure) and the parity result. */
export function alarmProblems(input: {
  evaluation: Evaluation | null;
  unreadableReason?: string;
  parity?: ParityOutcome | null;
}): AlarmProblem[] {
  const out: AlarmProblem[] = [];
  const e = input.evaluation;
  if (!e) {
    out.push({
      kind: "unreadable",
      detail: `Feed completeness could not be read (${input.unreadableReason ?? "unknown reason"}). Every unit and day is treated as not actionable.`,
    });
  } else if (!e.refreshRanToday) {
    out.push({
      kind: "refresh",
      detail: `The morning refresh did not run on ${e.today} (last run: ${e.refreshedAt ?? "never"}). Every unit is marked incomplete for ${e.expectedDay}.`,
    });
  } else {
    const bad = e.statuses.filter(
      (s) => s.day === e.expectedDay && !s.complete,
    );
    if (bad.length)
      out.push({
        kind: "feed",
        units: bad.map((s) => s.unitKey).sort(),
        detail: bad
          .map(
            (s) =>
              `${label(s.unitKey)} on ${s.day}: ${s.reason ?? "incomplete"}`,
          )
          .join("\n"),
      });
  }
  const p = input.parity;
  if (p && p.gaps > 0)
    out.push({
      kind: "parity",
      detail:
        `${p.gaps} parity gap(s) between the connector and Command Center` +
        (p.from ? ` for ${p.from} to ${p.to}` : "") +
        (p.differences?.length
          ? `: ${p.differences
              .slice(0, 10)
              .map(
                (d) =>
                  `${label(d.unit)} ${d.field}${d.payor ? ` (${d.payor})` : ""}`,
              )
              .join(", ")}${p.differences.length > 10 ? ", ..." : ""}`
          : "."),
    });
  return out;
}

const KIND_TITLE: Record<AlarmProblem["kind"], string> = {
  refresh: "Morning refresh did not run",
  parity: "Parity gap",
  feed: "Incomplete feed",
  unreadable: "Feed status unreadable",
};

export function alarmMail(
  problems: AlarmProblem[],
  to: string[],
  day: string,
): Mail {
  const kinds = [...new Set(problems.map((p) => KIND_TITLE[p.kind]))];
  const sections = problems
    .map(
      (p) =>
        `<h3>${escapeHtml(KIND_TITLE[p.kind])}</h3><p>${escapeHtml(p.detail).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
  return {
    to,
    subject: `Command Center data alarm (${day}): ${kinds.join(", ")}`,
    html:
      `<p>The data check found a problem. Until it clears, Action MCP jobs will not act on the affected units and days, ` +
      `and connector answers that cover them carry a warning.</p>${sections}` +
      `<p>Feeds checked: ${FEEDS.map((f) => escapeHtml(FEED_LABEL[f])).join(", ")}.</p>`,
    fromName: "Command Center alarms",
  };
}

export type AlarmResult = {
  problems: AlarmProblem[];
  outcome:
    | "clear"
    | "no_recipients"
    | "sent"
    | "failed"
    | "uncertain"
    | "already_sent";
};

/** One occurrence key per day and problem, so a re-run of the check never sends the same alarm twice. */
const occurrence = (day: string, p: AlarmProblem) =>
  `${day}#${p.kind}${p.kind === "feed" ? `#${p.units.join(",")}` : ""}`;

export async function runFeedAlarm(input: {
  evaluation: Evaluation | null;
  unreadableReason?: string;
  parity?: ParityOutcome | null;
  settings?: FeedGateSettings;
  now?: Date;
}): Promise<AlarmResult> {
  const now = input.now ?? deps.now();
  const day = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  const problems = alarmProblems(input);
  if (!problems.length) return { problems, outcome: "clear" };
  const settings = input.settings ?? (await readFeedGateSettings());
  const kinds = problems.map((p) => p.kind);
  if (!settings.alarmRecipients.length) {
    // The owner has not named recipients yet: log the gap so CloudWatch still sees it.
    console.log(
      JSON.stringify({ event: "action_feed_alarm_no_recipients", day, kinds }),
    );
    return { problems, outcome: "no_recipients" };
  }
  const fresh: AlarmProblem[] = [];
  const claims: Item[] = [];
  for (const p of problems) {
    const claim: Item = {
      pk: ALARM_PK,
      sk: occurrence(day, p),
      status: "claimed",
      version: 1,
      at: now.toISOString(),
    };
    if (
      await deps.db.transact([
        { table: deps.tables.config, item: claim, ifNew: true },
      ])
    ) {
      fresh.push(p);
      claims.push(claim);
    }
  }
  if (!fresh.length) return { problems, outcome: "already_sent" };
  const audit = (status: string) => ({
    table: deps.tables.config,
    item: {
      pk: `OCTA#AUDIT#${day}`,
      sk: `${now.toISOString()}#${randomUUID()}`,
      at: now.toISOString(),
      actor: "system:feed-alarm",
      action: "feed_alarm.outcome",
      // Kinds and counts only: never addresses or patient data.
      detail: {
        status,
        kinds: fresh.map((p) => p.kind),
        recipients: settings.alarmRecipients.length,
      },
    },
    ifNew: true,
  });
  let outcome: "sent" | "failed" | "uncertain";
  let sending = false;
  try {
    const mail = alarmMail(fresh, settings.alarmRecipients, day);
    sending = true;
    await deps.sendMail(mail);
    outcome = "sent";
  } catch (error) {
    outcome =
      sending && !(error instanceof MailUnavailableError)
        ? "uncertain"
        : "failed";
  }
  await deps.db.transact([
    // Failed = certainly not sent: release the claim so the next check tries again. Sent and uncertain stay
    // claimed, so they are never sent twice.
    ...claims.map((c) =>
      outcome === "failed"
        ? { table: deps.tables.config, item: c, ifVersion: 1, remove: true }
        : {
            table: deps.tables.config,
            item: {
              ...c,
              status: outcome,
              version: 2,
              completedAt: deps.now().toISOString(),
            },
            ifVersion: 1,
          },
    ),
    audit(outcome),
  ]);
  console.log(
    JSON.stringify({
      event: "action_feed_alarm",
      day,
      kinds: fresh.map((p) => p.kind),
      outcome,
    }),
  );
  return { problems, outcome };
}
