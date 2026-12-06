/**
 * The review-pack job (lane am-review, US-1.20). EventBridge wakes it hourly; it runs on the IST day and hour
 * the settings name (`review.pack_weekday`, `review.pack_hour`; best practice Monday 18:00, the PRD), when
 * `review.pack_enabled` is on. It builds and stores each unit's pack for the seven days before, then emails
 * each recipient once a week with links to the packs of their units. Who gets it is a setting per role
 * (review owner, unit head, cluster head). Re-running the same week rebuilds nothing and sends nothing twice.
 */
import type { ActionRole } from "../contracts.js";
import { istDay } from "../settings/calendar.js";
import {
  FOOTER,
  MAIL_FROM_NAME,
  linkHtml,
  sendOnce,
  type MailDeps,
} from "../notify/email.js";
import {
  actionsMovedIn,
  buildReviewPack,
  readReviewPack,
  storeReviewPack,
  weekBefore,
  type PackDeps,
  type ReviewPack,
} from "./pack.js";
import type { StaffPerson } from "./digest.js";
import {
  REVIEW_KEYS,
  WEEKDAYS,
  settingValue,
  type SettingsReader,
} from "./settings-defs.js";
import { escapeHtml } from "../../octa/platform/store.js";
import type { Mail } from "../../octa/platform/smtp.js";

export type ReviewJobDeps = PackDeps &
  MailDeps & {
    settings: SettingsReader;
    people: () => Promise<StaffPerson[]>;
    /** Units to build packs for. */
    units: () => Promise<readonly string[]>;
    appUrl: string;
  };

export type ReviewRun = {
  outcome: "disabled" | "not_due" | "ran";
  week: { from: string; to: string } | null;
  built: number;
  kept: number;
  failedUnits: number;
  sent: number;
  failed: number;
  uncertain: number;
  already: number;
};

export const packPath = (unitKey: string, weekFrom: string) =>
  `/octa/review/${encodeURIComponent(unitKey)}/${weekFrom}`;

/** The roles a pack goes to, from the settings. */
async function packRoles(
  settings: SettingsReader,
  day: string,
): Promise<ActionRole[]> {
  const roles: ActionRole[] = [];
  const on = async (key: string) =>
    (await settingValue(settings, key, day)) === "on";
  if (await on(REVIEW_KEYS.packToReviewOwner)) roles.push("review-owner");
  if (await on(REVIEW_KEYS.packToUnitHead)) roles.push("unit-head");
  if (await on(REVIEW_KEYS.packToClusterHead)) roles.push("cluster-head");
  return roles;
}

/** The weekly email: one line per unit, with its link. Aggregates only. Pure. */
export function packMail(
  packs: ReviewPack[],
  to: string,
  appUrl: string,
): Mail {
  const week = packs[0]!.week;
  const line = (p: ReviewPack) => {
    const open = p.actions.filter(
      (a) => !["closed", "rejected"].includes(a.status),
    ).length;
    const overdue = p.actions.filter((a) => a.overdue).length;
    const neck = p.bottleneck
      ? `bottleneck ${p.bottleneck.label} ${p.bottleneck.now.toFixed(1)}% against ${p.bottleneck.target.toFixed(1)}%`
      : `bottleneck: ${p.bottleneckReason ?? "not available"}`;
    return (
      `<li><strong>${escapeHtml(p.unitLabel)}</strong>: ${open} open action${open === 1 ? "" : "s"}, ${overdue} overdue, ` +
      `${p.proposals.length} proposal${p.proposals.length === 1 ? "" : "s"}; ${escapeHtml(neck)}.` +
      (p.dataNote ? ` ${escapeHtml(p.dataNote)}` : "") +
      ` ${linkHtml(appUrl, packPath(p.unitKey, p.week.from), "Open the pack")}</li>`
    );
  };
  return {
    to: [to],
    subject: `Review pack ready: ${week.from} to ${week.to}`,
    html:
      `<p>The review pack for ${escapeHtml(week.from)} to ${escapeHtml(week.to)} is ready.</p>` +
      `<ul>${packs.map(line).join("")}</ul>${FOOTER}`,
    fromName: MAIL_FROM_NAME,
  };
}

export async function runReviewPack(
  deps: ReviewJobDeps,
  at: Date = (deps.now ?? (() => new Date()))(),
): Promise<ReviewRun> {
  const day = istDay(at);
  const run: ReviewRun = {
    outcome: "ran",
    week: null,
    built: 0,
    kept: 0,
    failedUnits: 0,
    sent: 0,
    failed: 0,
    uncertain: 0,
    already: 0,
  };
  if (
    (await settingValue(deps.settings, REVIEW_KEYS.packEnabled, day)) !== "on"
  )
    return { ...run, outcome: "disabled" };
  const ist = new Date(at.getTime() + 330 * 60_000);
  const weekday = await settingValue(
    deps.settings,
    REVIEW_KEYS.packWeekday,
    day,
  );
  const hour = Number(
    await settingValue(deps.settings, REVIEW_KEYS.packHour, day),
  );
  if (WEEKDAYS[ist.getUTCDay()] !== weekday || ist.getUTCHours() < hour)
    return { ...run, outcome: "not_due" };
  const week = weekBefore(day);
  run.week = week;

  const moved = await actionsMovedIn(deps, week.from, week.to);
  const packs = new Map<string, ReviewPack>();
  for (const unit of await deps.units()) {
    try {
      const stored = await readReviewPack(deps.db, deps.table, unit, week.from);
      if (stored) {
        packs.set(unit, stored);
        run.kept += 1;
        continue;
      }
      const pack = await buildReviewPack(deps, unit, week, moved);
      packs.set(unit, await storeReviewPack(deps.db, deps.table, pack));
      run.built += 1;
    } catch {
      run.failedUnits += 1;
      console.log(
        JSON.stringify({ event: "action_review_pack_unit_failed", unit }),
      );
    }
  }

  const roles = await packRoles(deps.settings, day);
  for (const person of await deps.people()) {
    if (
      person.disabled ||
      person.channel === "whatsapp" ||
      !person.email ||
      !roles.includes(person.role)
    )
      continue;
    const mine = person.unitKeys
      .map((u) => packs.get(u))
      .filter((p): p is ReviewPack => !!p);
    if (!mine.length) continue;
    const outcome = await sendOnce(
      deps,
      { pk: `REVIEW#MAIL#${week.from}`, sk: person.userId },
      packMail(mine, person.email, deps.appUrl),
      {
        actor: "system:review-pack",
        action: "review_pack.email",
        detail: { units: mine.length },
      },
    );
    if (outcome === "sent") run.sent += 1;
    else if (outcome === "failed") run.failed += 1;
    else if (outcome === "uncertain") run.uncertain += 1;
    else run.already += 1;
  }
  console.log(JSON.stringify({ event: "action_review_pack", ...run }));
  return run;
}
