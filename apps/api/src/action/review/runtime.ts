/**
 * Production wiring for lane am-review: the email Notify, the digest job and the review-pack job on the
 * stack's config table (the ledger's table: claims, queue and packs sit beside it), the platform mailer
 * (platform/smtp.ts), Command Center's user records, the feed gate on cc_ai and the dashboard's own Insights.
 * Loaded only by the scheduled entry and, later, by am-ledger-tools; tests never load it.
 */
import type { Notify } from "../contracts.js";
import { checkScope, toActionRole } from "../scope.js";
import { ActionStore } from "../ledger/store.js";
import { SettingsService } from "../settings/service.js";
import { createFeedGate, readFeedSnapshot } from "../feed-gate.js";
import { readFeedGateSettings } from "../feed-alarm.js";
import { createEmailNotify } from "../notify/email.js";
import { runDigest, type DigestRun, type StaffPerson } from "./digest.js";
import { runReviewPack, type ReviewRun } from "./job.js";
import type { InsightStage, InsightsRead } from "./pack.js";
import { ccAiConfig, redshiftData } from "../../talk/cc-ai.js";
import { deps as platform } from "../../octa/platform/store.js";
import {
  getOctaUser,
  listUsers,
  userUnits,
} from "../../octa/platform/users.js";
import { UNITS } from "../../octa/units.js";

const noNotify: Notify = async () => ({ delivered: [], failed: [] });

function base() {
  const db = platform.db;
  const table = platform.tables.config;
  const settings = new SettingsService({
    db,
    table,
    scopeCheck: checkScope,
    // Reads only here: no setting is changed by these jobs.
    notify: noNotify,
    processAdmins: async () => [],
  });
  return {
    db,
    table,
    store: new ActionStore(db, table),
    settings,
    sendMail: platform.sendMail,
    appUrl: platform.appUrl,
    now: () => platform.now(),
  };
}

/** The email Notify for the ledger (am-ledger-tools wires it in; combineNotify adds WhatsApp later). */
export function productionEmailNotify(): Notify {
  const b = base();
  return createEmailNotify({
    ...b,
    recipient: async (userId) => {
      const u = await getOctaUser(userId);
      return u
        ? {
            userId,
            email: u.email ?? null,
            channel: u.channel ?? "email",
            disabled: u.disabled === true,
          }
        : null;
    },
    action: (id) => b.store.get(id),
  });
}

async function people(): Promise<StaffPerson[]> {
  const out: StaffPerson[] = [];
  for (const u of await listUsers())
    out.push({
      userId: u.userId,
      role: toActionRole(u.role),
      unitKeys: await userUnits(u),
      email: u.email ?? null,
      channel: u.channel ?? "email",
      disabled: u.disabled === true,
    });
  return out;
}

function gate(env: NodeJS.ProcessEnv) {
  const config = ccAiConfig(env);
  if (!config)
    return {
      isActionable: async () => ({
        actionable: false as const,
        reason: "cc_ai is not configured",
        kind: "unreadable" as const,
      }),
    };
  const run = redshiftData(config, undefined, 120_000).run;
  return createFeedGate({
    load: () => readFeedSnapshot(run, "cc_ai"),
    settings: readFeedGateSettings,
  });
}

/** The dashboard's own Insights section for one unit and dates (benchmarks; approved targets: see decisions). */
const insights: InsightsRead = async (unitKey, from, to) => {
  const { loadSection } = await import("../../octa/data/sections.js");
  const r = await loadSection("insights", {
    from,
    to,
    unitKeys: [unitKey],
    payor: "All",
    casemix: "All",
    base: "advised",
  });
  const patch = (r.patch.insights ?? {}) as Record<string, InsightStage>;
  return {
    ok: true,
    ...(patch.compliance ? { compliance: patch.compliance } : {}),
    ...(patch.advice ? { advice: patch.advice } : {}),
    ...(patch.admission ? { admission: patch.admission } : {}),
    unavailable: r.unavailable,
  };
};

export async function runDigestJob(env: NodeJS.ProcessEnv): Promise<DigestRun> {
  const b = base();
  return runDigest({ ...b, people, isActionable: gate(env).isActionable });
}

export async function runReviewPackJob(
  env: NodeJS.ProcessEnv,
): Promise<ReviewRun> {
  const b = base();
  return runReviewPack({
    ...b,
    people,
    units: async () => UNITS.map((u) => u.key),
    insights,
    isActionable: gate(env).isActionable,
  });
}
