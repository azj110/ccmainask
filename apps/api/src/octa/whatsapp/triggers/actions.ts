import { createHash, randomUUID } from "node:crypto";
import { automaticEmailsOn } from "../../platform/scheduler.js";
import { MailUnavailableError, type Mail } from "../../platform/smtp.js";
import {
  deps,
  escapeHtml,
  istDate,
  queryAll,
  type Put,
} from "../../platform/store.js";
import { linkBase } from "../catalogue.js";
import { waHooks } from "../hooks.js";
import type { SendOutcome, SendReason } from "../types.js";
import { reportDeps, reportTarget } from "./actions-report.js";
import {
  emailLines,
  formatDate,
  listEntry,
  oneLine,
  summaryLines,
  templateValues,
  type ComposeInput,
  type FieldSource,
} from "./compose.js";
import {
  alertFor,
  processEscalations,
  scheduleEscalations,
  type EscalationRow,
} from "./escalation.js";
import {
  readMessage,
  writeMessage,
  writeRunDetail,
  writeRunRow,
  type MessageRow,
  type MessageStatus,
} from "./firing-log.js";
import { trgHooks } from "./hooks.js";
import { TRG_KEYS } from "./keys.js";
import {
  ACT_KEYS,
  activeOn,
  claimFiring,
  digestDay,
  followsQuietHours,
  gate,
  inQuietHours,
  istClock,
  loadLimits,
  markClear,
  quietEnds,
  takeCap,
  type LimitsSetting,
  type ScopeState,
} from "./limits.js";
import {
  loadDirectory,
  resolveRecipients,
  type Directory,
  type StaffUser,
} from "./recipients.js";
import type {
  Action,
  Recipients,
  RunResult,
  ScopeVerdict,
  TriggerVersion,
} from "./schema.js";

/**
 * THEN (PRD T5) and LIMITS (T6) for a run the engine produced. WhatsApp goes only through
 * `waHooks.send` (switch, consent, approved template, budget, request key); email through a
 * once-only claim like the scheduler's (sent / failed / uncertain, never resent). Every request
 * key is deterministic, so a retried run never sends twice. Audit rows carry ids and counts only.
 */

// ---------- keys ----------

const SAFE = /^[A-Za-z0-9:_.#-]+$/;
const short = (s: string) =>
  "h" + createHash("sha256").update(s).digest("hex").slice(0, 16);
const safePart = (s: string, max: number) =>
  SAFE.test(s) && s.length <= max ? s : short(s);

/** trg:<triggerId>:<version>:<runId>:<userId>:<scopeKey | list>, within the send path's 160. */
export function requestKey(
  triggerId: string,
  version: number,
  runId: string,
  userId: string,
  part: string,
): string {
  const head = `trg:${triggerId}:${version}:${safePart(runId, 40)}:${userId}:`;
  const key = head + safePart(part, 160 - head.length);
  return key.length <= 160 ? key : `trg:${short(key)}`;
}

// ---------- plans: one message to one person ----------

type Plan = {
  user: StaffUser;
  verdicts: ScopeVerdict[];
  /** Scope key, "list" for one_list, or "esc<step>.<scope>" for an escalation. */
  part: string;
};

type Ctx = {
  trigger: TriggerVersion;
  run: Pick<RunResult, "runId" | "at" | "periodLabel">;
  dir: Directory;
  limits: LimitsSetting;
  now: Date;
  testBy?: string;
  tally: { messages: number; held: number };
};

const firstName = (u: StaffUser) => u.displayName.trim().split(/\s+/)[0] ?? "";

async function buildPlans(
  trigger: TriggerVersion,
  verdicts: ScopeVerdict[],
  recipients: Recipients,
  dir: Directory,
  opts: { testTo?: string; listMode: boolean; prefix?: string },
): Promise<{
  plans: Plan[];
  dropped: { userId: string; reason: string; scopeKey: string }[];
}> {
  const plans: Plan[] = [];
  const dropped: { userId: string; reason: string; scopeKey: string }[] = [];
  const lists = new Map<string, Plan>();
  for (const v of verdicts) {
    const r = await resolveRecipients(recipients, v.scope, trigger, dir, {
      ...(opts.testTo ? { testTo: opts.testTo } : {}),
    });
    for (const d of r.dropped) dropped.push({ ...d, scopeKey: v.scope.key });
    for (const { user } of r.to) {
      if (opts.listMode) {
        const plan = lists.get(user.userId) ?? {
          user,
          verdicts: [],
          part: `${opts.prefix ?? ""}list`,
        };
        plan.verdicts.push(v);
        lists.set(user.userId, plan);
      } else
        plans.push({
          user,
          verdicts: [v],
          part: `${opts.prefix ?? ""}${v.scope.key}`,
        });
    }
  }
  return { plans: [...plans, ...lists.values()], dropped };
}

// ---------- email, once ----------

const auditPut = (action: string, detail: Record<string, unknown>): Put => {
  const now = deps.now();
  return {
    table: deps.tables.config,
    item: {
      pk: `OCTA#AUDIT#${istDate(now)}`,
      sk: `${now.toISOString()}#${randomUUID()}`,
      at: now.toISOString(),
      actor: String(
        detail.triggerId ? `trigger:${detail.triggerId}` : "trigger",
      ),
      action,
      detail,
    },
    ifNew: true,
  };
};

type MailStatus = "sent" | "failed" | "uncertain";
/** Claimed before sending; a claimed key is never sent again, whatever happened to it. */
export async function sendMailOnce(
  owner: string,
  key: string,
  userId: string,
  mail: Mail,
): Promise<MailStatus> {
  const pk = ACT_KEYS.trigger(owner);
  const sk = ACT_KEYS.mailSk(key);
  const at = deps.now().toISOString();
  const claimed = await deps.db.transact([
    {
      table: deps.tables.config,
      item: { pk, sk, status: "claimed", version: 1, at },
      ifNew: true,
    },
    auditPut("whatsapp.trigger.email", {
      triggerId: owner,
      key,
      userId,
      status: "claimed",
    }),
  ]);
  if (!claimed) {
    const prior = await deps.db.get(deps.tables.config, pk, sk);
    // Still "claimed" means an earlier attempt may have sent: uncertain, never resent.
    return prior?.status === "sent" || prior?.status === "failed"
      ? (prior.status as MailStatus)
      : "uncertain";
  }
  let status: MailStatus;
  try {
    await deps.sendMail(mail);
    status = "sent";
  } catch (e) {
    status = e instanceof MailUnavailableError ? "failed" : "uncertain";
  }
  await deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk,
        sk,
        status,
        version: 2,
        at,
        completedAt: deps.now().toISOString(),
      },
      ifVersion: 1,
    },
    auditPut("whatsapp.trigger.email", {
      triggerId: owner,
      key,
      userId,
      status,
    }),
  ]);
  return status;
}

const mailHtml = (lines: string[]) =>
  lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("");

// ---------- one plan ----------

const SENT_LIKE = new Set<MessageStatus>(["sent"]);
const FALLBACK_ON = new Set<string>(["refused", "failed", "switched_off"]);

async function logMessage(
  ctx: Ctx,
  key: string,
  row: Omit<MessageRow, "at" | "name">,
  user: StaffUser,
): Promise<MessageRow> {
  const message: MessageRow = {
    ...row,
    name: user.displayName,
    at: deps.now().toISOString(),
  };
  await writeMessage(ctx.run.runId, key, message);
  if (SENT_LIKE.has(message.status)) ctx.tally.messages++;
  if (message.status === "held" || message.status === "digest")
    ctx.tally.held++;
  return message;
}

const reason = (ctx: Ctx): SendReason =>
  ctx.testBy
    ? { kind: "test", by: ctx.testBy }
    : {
        kind: "trigger",
        triggerId: ctx.trigger.triggerId,
        version: ctx.trigger.version,
      };

const planUnit = (plan: Plan) => {
  const units = new Set(plan.verdicts.map((v) => v.scope.unitKey));
  return units.size === 1 ? [...units][0] : undefined;
};

async function pdfFor(
  ctx: Ctx,
  plan: Plan,
  key: string,
): Promise<{ filename: string; bytes: Uint8Array } | undefined> {
  const action = ctx.trigger.actions.find(
    (a): a is Extract<Action, { kind: "report" }> =>
      a.kind === "report" && a.via === "whatsapp_pdf",
  );
  if (!action) return undefined;
  const target = await reportTarget(
    action.reportId,
    planUnit(plan),
    plan.user,
    "whatsapp_pdf",
  );
  if (!target.ok) {
    await logMessage(
      ctx,
      `report#${key}`,
      {
        userId: plan.user.userId,
        channel: "report",
        status: "refused",
        scopeKey: plan.part,
        reasonCode: target.reason,
      },
      plan.user,
    );
    return undefined;
  }
  try {
    return await reportDeps.pdf(target.target.report, target.target.unitKey, {
      ...plan.user,
      email: plan.user.email!,
    });
  } catch {
    await logMessage(
      ctx,
      `report#${key}`,
      {
        userId: plan.user.userId,
        channel: "report",
        status: "failed",
        scopeKey: plan.part,
        reasonCode: "report_failed",
      },
      plan.user,
    );
    return undefined;
  }
}

/** Queues a line for the person's digest (Low in quiet hours, or over the daily cap). */
async function queueDigest(ctx: Ctx, plan: Plan, key: string) {
  const day = digestDay(ctx.now, ctx.limits);
  const line = oneLine(
    `${ctx.trigger.name}: ${plan.verdicts.map((v) => listEntry(ctx.trigger, v)).join(", ")}`,
    120,
  );
  await deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: TRG_KEYS.personDay(plan.user.userId, day),
        sk: `D#${ctx.now.toISOString()}#${key}`,
        line,
        triggerId: ctx.trigger.triggerId,
        version: ctx.trigger.version,
      },
    },
  ]);
  await deps.db.transact([
    {
      table: deps.tables.config,
      item: {
        pk: ACT_KEYS.digest(day),
        sk: plan.user.userId,
        status: "queued",
        version: 1,
      },
      ifNew: true,
    },
  ]);
}

type WaResult = { status: MessageStatus };

async function whatsappStep(
  ctx: Ctx,
  plan: Plan,
  action: Extract<Action, { kind: "whatsapp" }>,
): Promise<WaResult> {
  const key = requestKey(
    ctx.trigger.triggerId,
    ctx.trigger.version,
    ctx.run.runId,
    plan.user.userId,
    plan.part,
  );
  const msgKey = `wa#${key}`;
  const prior = await readMessage(ctx.run.runId, msgKey);
  if (prior) return { status: prior.status };
  const base = {
    userId: plan.user.userId,
    channel: "whatsapp" as const,
    scopeKey: plan.part,
  };
  const template = await waHooks.templates.sendable(action.templateId);
  if (!template)
    return logMessage(
      ctx,
      msgKey,
      { ...base, status: "refused", reasonCode: "template_not_sendable" },
      plan.user,
    );
  const input: ComposeInput = {
    trigger: ctx.trigger,
    run: ctx.run,
    verdicts: plan.verdicts,
    firstName: firstName(plan.user),
  };
  const composed = templateValues(
    template,
    action.fields as Record<string, FieldSource>,
    input,
  );
  if (!composed.ok)
    return logMessage(
      ctx,
      msgKey,
      { ...base, status: "refused", reasonCode: "field_unmapped" },
      plan.user,
    );

  if (!ctx.testBy) {
    if (followsQuietHours(ctx.trigger) && inQuietHours(ctx.now, ctx.limits)) {
      if (ctx.trigger.priority === "low") {
        await queueDigest(ctx, plan, msgKey);
        return logMessage(
          ctx,
          msgKey,
          { ...base, status: "digest", heldReason: "quiet_hours" },
          plan.user,
        );
      }
      const releaseAt = quietEnds(ctx.now, ctx.limits).toISOString();
      await deps.db.transact([
        {
          table: deps.tables.config,
          item: {
            pk: ACT_KEYS.held,
            sk: `${releaseAt}#${msgKey}`,
            releaseAt,
            runId: ctx.run.runId,
            triggerId: ctx.trigger.triggerId,
            version: ctx.trigger.version,
            userId: plan.user.userId,
            part: plan.part,
            unitKey: planUnit(plan) ?? null,
            requestKey: key,
            msgKey,
            runAt: ctx.run.at,
            periodLabel: ctx.run.periodLabel,
            templateId: action.templateId,
            values: composed.values,
            verdicts: plan.verdicts,
          },
          ifNew: true,
        },
      ]);
      return logMessage(
        ctx,
        msgKey,
        { ...base, status: "held", heldReason: "quiet_hours" },
        plan.user,
      );
    }
    // High priority goes immediately (PRD T6.3): it counts towards the cap but is never held by it.
    const withinCap = await takeCap(
      plan.user.userId,
      ctx.now,
      ctx.limits.dailyCap,
    );
    if (!withinCap && ctx.trigger.priority !== "high") {
      await queueDigest(ctx, plan, msgKey);
      return logMessage(
        ctx,
        msgKey,
        { ...base, status: "digest", heldReason: "daily_cap" },
        plan.user,
      );
    }
  }

  const document = await pdfFor(ctx, plan, key);
  const outcome: SendOutcome = await waHooks.send({
    userId: plan.user.userId,
    templateId: action.templateId,
    values: composed.values,
    ...(document ? { document } : {}),
    reason: reason(ctx),
    requestKey: key,
  });
  return logMessage(
    ctx,
    msgKey,
    {
      ...base,
      status: outcome.status,
      ...(outcome.deliveryId ? { deliveryId: outcome.deliveryId } : {}),
      ...(outcome.status !== "sent" ? { reasonCode: outcome.reasonCode } : {}),
    },
    plan.user,
  );
}

async function emailStep(
  ctx: Ctx,
  plan: Plan,
  action: Extract<Action, { kind: "email" }>,
  wa: WaResult | undefined,
) {
  if (action.fallbackOnly && wa && !FALLBACK_ON.has(wa.status)) return;
  const key = requestKey(
    ctx.trigger.triggerId,
    ctx.trigger.version,
    ctx.run.runId,
    plan.user.userId,
    plan.part,
  );
  const msgKey = `email#${key}`;
  if (await readMessage(ctx.run.runId, msgKey)) return;
  const base = {
    userId: plan.user.userId,
    channel: "email" as const,
    scopeKey: plan.part,
  };
  if (!plan.user.email)
    return logMessage(
      ctx,
      msgKey,
      { ...base, status: "refused", reasonCode: "no_email" },
      plan.user,
    );
  if (!ctx.testBy && !(await automaticEmailsOn()))
    return logMessage(
      ctx,
      msgKey,
      { ...base, status: "refused", reasonCode: "automatic_emails_off" },
      plan.user,
    );
  const input: ComposeInput = {
    trigger: ctx.trigger,
    run: ctx.run,
    verdicts: plan.verdicts,
    firstName: firstName(plan.user),
  };
  const subject = oneLine(
    action.subject ??
      `${ctx.trigger.name}: ${plan.verdicts.length === 1 ? plan.verdicts[0]!.scope.label : `${plan.verdicts.length} matches`}`,
    150,
  );
  const status = await sendMailOnce(
    ctx.trigger.triggerId,
    key,
    plan.user.userId,
    {
      to: [plan.user.email],
      subject,
      html: mailHtml(emailLines(input)),
      fromName: "Command Center",
    },
  );
  return logMessage(ctx, msgKey, { ...base, status }, plan.user);
}

async function reportEmailStep(
  ctx: Ctx,
  plan: Plan,
  action: Extract<Action, { kind: "report" }>,
) {
  const key = `${requestKey(
    ctx.trigger.triggerId,
    ctx.trigger.version,
    ctx.run.runId,
    plan.user.userId,
    plan.part,
  )}`;
  const msgKey = `report#${key}`;
  if (await readMessage(ctx.run.runId, msgKey)) return;
  const base = {
    userId: plan.user.userId,
    channel: "report" as const,
    scopeKey: plan.part,
  };
  const target = await reportTarget(
    action.reportId,
    planUnit(plan),
    plan.user,
    "email",
  );
  if (!target.ok)
    return logMessage(
      ctx,
      msgKey,
      { ...base, status: "refused", reasonCode: target.reason },
      plan.user,
    );
  if (!ctx.testBy && !(await automaticEmailsOn()))
    return logMessage(
      ctx,
      msgKey,
      { ...base, status: "refused", reasonCode: "automatic_emails_off" },
      plan.user,
    );
  let rendered: Awaited<ReturnType<typeof reportDeps.email>>;
  try {
    rendered = await reportDeps.email(
      target.target.report,
      target.target.unitKey,
      {
        ...plan.user,
        email: plan.user.email!,
      },
    );
  } catch {
    return logMessage(
      ctx,
      msgKey,
      { ...base, status: "failed", reasonCode: "report_failed" },
      plan.user,
    );
  }
  const status = await sendMailOnce(
    ctx.trigger.triggerId,
    `${key}:report`,
    plan.user.userId,
    {
      to: [plan.user.email!],
      subject: oneLine(
        `${target.target.report.name}: ${plan.verdicts.length === 1 ? plan.verdicts[0]!.scope.label : ctx.trigger.name}`,
        150,
      ),
      html: rendered.html,
      attachments: rendered.attachments,
      fromName: "Command Center",
    },
  );
  return logMessage(ctx, msgKey, { ...base, status }, plan.user);
}

async function dispatch(ctx: Ctx, plan: Plan): Promise<void> {
  let wa: WaResult | undefined;
  for (const action of ctx.trigger.actions)
    if (action.kind === "whatsapp") wa = await whatsappStep(ctx, plan, action);
  for (const action of ctx.trigger.actions) {
    if (action.kind === "email") await emailStep(ctx, plan, action, wa);
    if (action.kind === "report" && action.via === "email")
      await reportEmailStep(ctx, plan, action);
  }
}

async function safeDispatch(ctx: Ctx, plan: Plan): Promise<void> {
  try {
    await dispatch(ctx, plan);
  } catch {
    // Never retried automatically: whatever went out is under its request key already.
    console.warn(
      JSON.stringify({
        event: "octa_trigger_action",
        reason: "dispatch_failed",
        triggerId: ctx.trigger.triggerId,
        runId: ctx.run.runId,
        userId: plan.user.userId,
      }),
    );
  }
}

// ---------- act ----------

export async function act(
  trigger: TriggerVersion,
  run: RunResult,
  opts: { testTo?: string },
): Promise<{ messages: number; alerts: number; held: number }> {
  const now = deps.now();
  const testTo = opts.testTo;
  const limits = (await loadLimits()).value;
  const dir = await loadDirectory();
  const ctx: Ctx = {
    trigger,
    run,
    dir,
    limits,
    now,
    ...(testTo ? { testBy: testTo } : {}),
    tally: { messages: 0, held: 0 },
  };
  const gates = new Map<string, string>();
  const allowed: ScopeVerdict[] = [];
  const active = !!testTo || activeOn(trigger, now);
  for (const v of run.verdicts) {
    if (v.verdict === "clear" && !testTo) await markClear(trigger, v.scope.key);
    if (v.verdict !== "fired") continue;
    if (testTo) {
      allowed.push(v);
      continue;
    }
    if (!active) {
      gates.set(v.scope.key, "outside_active_dates");
      continue;
    }
    const decision = await claimFiring(trigger, v.scope.key, now, run.runId);
    if (decision.ok) allowed.push(v);
    else gates.set(v.scope.key, decision.reason);
  }
  await writeRunDetail(trigger, run, gates);

  let alerts = 0;
  if (!testTo)
    for (const v of allowed) {
      const alert = alertFor(trigger, run, v, summaryLines(trigger, v));
      await trgHooks.alerts.record(alert);
      await scheduleEscalations(trigger, run, v, alert.alertId);
      alerts++;
    }

  const { plans, dropped } = await buildPlans(
    trigger,
    allowed,
    trigger.recipients,
    dir,
    {
      ...(testTo ? { testTo } : {}),
      listMode: trigger.scope.message === "one_list",
    },
  );
  for (const d of dropped)
    await writeMessage(
      run.runId,
      `drop#${d.userId}#${d.scopeKey}`.slice(0, 900),
      {
        userId: d.userId,
        name:
          dir.users.find((u) => u.userId === d.userId)?.displayName ?? d.userId,
        channel: "whatsapp",
        status: "dropped",
        scopeKey: d.scopeKey,
        reasonCode: d.reason,
        at: now.toISOString(),
      },
    );
  for (const plan of plans) await safeDispatch(ctx, plan);

  const fired = run.verdicts.filter((v) => v.verdict === "fired").length;
  const notChecked = run.verdicts.filter(
    (v) => v.verdict === "not_checked",
  ).length;
  await writeRunRow({
    runId: run.runId,
    at: run.at,
    triggerId: trigger.triggerId,
    name: trigger.name,
    version: trigger.version,
    cause: testTo ? "test" : run.cause,
    fired,
    notChecked,
    messages: ctx.tally.messages,
    held: ctx.tally.held,
  });
  await deps.db.transact([
    auditPut("whatsapp.trigger.run", {
      triggerId: trigger.triggerId,
      version: trigger.version,
      runId: run.runId,
      test: !!testTo,
      fired,
      notChecked,
      allowed: allowed.length,
      alerts,
      recipients: plans.length,
      messages: ctx.tally.messages,
      held: ctx.tally.held,
    }),
  ]);
  return { messages: ctx.tally.messages, alerts, held: ctx.tally.held };
}

// ---------- backtest ----------

/** Messages per user these runs would have produced after limits. Sends and stores nothing. */
export async function wouldSend(
  trigger: TriggerVersion,
  runs: RunResult[],
): Promise<Record<string, number>> {
  const limits = (await loadLimits()).value;
  const dir = await loadDirectory();
  const state = new Map<string, ScopeState>();
  const perDay = new Map<string, number>();
  const digests = new Set<string>();
  const out: Record<string, number> = {};
  const sorted = [...runs].sort((a, b) => (a.at < b.at ? -1 : 1));
  for (const run of sorted) {
    const now = new Date(run.at);
    if (!activeOn(trigger, now)) continue;
    const allowed: ScopeVerdict[] = [];
    for (const v of run.verdicts) {
      const s = state.get(v.scope.key);
      if (v.verdict === "clear" && s?.armed === false)
        state.set(v.scope.key, { ...s, armed: true });
      if (v.verdict !== "fired") continue;
      if (!gate(trigger, s, now, run.runId).ok) continue;
      state.set(v.scope.key, {
        lastFiredAt: run.at,
        lastRunId: run.runId,
        armed: false,
      });
      allowed.push(v);
    }
    const { plans } = await buildPlans(
      trigger,
      allowed,
      trigger.recipients,
      dir,
      { listMode: trigger.scope.message === "one_list" },
    );
    for (const plan of plans) {
      const id = plan.user.userId;
      const day = istClock(now).day;
      const quiet = followsQuietHours(trigger) && inQuietHours(now, limits);
      if (quiet && trigger.priority === "low") {
        digests.add(`${id}\u0000${digestDay(now, limits)}`);
        continue;
      }
      const capKey = `${id}\u0000${day}`;
      const used = perDay.get(capKey) ?? 0;
      if (used >= limits.dailyCap && trigger.priority !== "high") {
        digests.add(`${id}\u0000${digestDay(now, limits)}`);
        continue;
      }
      perDay.set(capKey, used + 1);
      out[id] = (out[id] ?? 0) + 1;
    }
  }
  for (const d of digests) {
    const id = d.split("\u0000")[0]!;
    out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

// ---------- the tick: held messages, escalations, digests ----------

async function releaseHeld(now: Date, limits: LimitsSetting): Promise<number> {
  const iso = now.toISOString();
  const due = (await queryAll(ACT_KEYS.held, "")).filter(
    (i) => i.sk.slice(0, iso.length) <= iso,
  );
  if (!due.length) return 0;
  const dir = await loadDirectory();
  let released = 0;
  for (const row of due) {
    const trigger = await trgHooks.triggers.get(
      String(row.triggerId),
      Number(row.version),
    );
    const user = dir.users.find((u) => u.userId === row.userId);
    if (!trigger || trigger.status !== "active" || !user || user.disabled)
      await writeMessage(String(row.runId), String(row.msgKey), {
        userId: String(row.userId),
        name: user?.displayName ?? String(row.userId),
        channel: "whatsapp",
        status: "dropped",
        scopeKey: String(row.part),
        heldReason: "quiet_hours",
        reasonCode: !user || user.disabled ? "inactive" : "trigger_not_active",
        at: iso,
      });
    else {
      const ctx: Ctx = {
        trigger,
        run: {
          runId: String(row.runId),
          at: String(row.runAt ?? iso),
          periodLabel: String(row.periodLabel ?? ""),
        },
        dir,
        limits,
        now,
        tally: { messages: 0, held: 0 },
      };
      const plan: Plan = {
        user,
        verdicts: (row.verdicts as ScopeVerdict[]) ?? [],
        part: String(row.part),
      };
      const msgKey = String(row.msgKey);
      const base = {
        userId: user.userId,
        channel: "whatsapp" as const,
        scopeKey: plan.part,
      };
      if (!(await takeCap(user.userId, now, limits.dailyCap))) {
        await queueDigest(ctx, plan, msgKey);
        await logMessage(
          ctx,
          msgKey,
          { ...base, status: "digest", heldReason: "daily_cap" },
          user,
        );
      } else {
        const document = await pdfFor(ctx, plan, String(row.requestKey));
        const outcome = await waHooks.send({
          userId: user.userId,
          templateId: String(row.templateId),
          values: row.values as Record<string, string>,
          ...(document ? { document } : {}),
          reason: reason(ctx),
          requestKey: String(row.requestKey),
        });
        await logMessage(
          ctx,
          msgKey,
          {
            ...base,
            status: outcome.status,
            heldReason: "quiet_hours",
            ...(outcome.deliveryId ? { deliveryId: outcome.deliveryId } : {}),
            ...(outcome.status !== "sent"
              ? { reasonCode: outcome.reasonCode }
              : {}),
          },
          user,
        );
        // Email fallback for a held WhatsApp that was refused or failed.
        for (const action of trigger.actions)
          if (action.kind === "email" && action.fallbackOnly)
            await emailStep(ctx, plan, action, { status: outcome.status });
      }
      released++;
    }
    await deps.db.delete(deps.tables.config, ACT_KEYS.held, row.sk);
  }
  return released;
}

async function sendEscalation(
  trigger: TriggerVersion,
  row: EscalationRow,
  limits: LimitsSetting,
  now: Date,
): Promise<void> {
  const step = trigger.escalation.steps[row.step - 1]!;
  const dir = await loadDirectory();
  const ctx: Ctx = {
    trigger,
    run: { runId: row.runId, at: row.at, periodLabel: row.periodLabel },
    dir,
    limits,
    now,
    tally: { messages: 0, held: 0 },
  };
  const { plans } = await buildPlans(
    trigger,
    [row.verdict],
    step.recipients,
    dir,
    { listMode: false, prefix: `esc${row.step}.` },
  );
  for (const plan of plans) await safeDispatch(ctx, plan);
}

const DIGEST_FIELDS: Partial<
  Record<string, (n: number, list: string, name: string, now: Date) => string>
> = {
  first_name: (_n, _l, name) => name || "there",
  kpi_name: (n) => `${n} ${n === 1 ? "alert" : "alerts"}`,
  kpi_value: (_n, list) => list,
  date: (_n, _l, _name, now) => formatDate(now),
  period: (_n, _l, _name, now) => formatDate(now),
  cc_link: () => linkBase() || "the Command Center",
  unit: () => "Your hospitals",
  cluster: () => "Your clusters",
};

async function sendDigests(now: Date, limits: LimitsSetting): Promise<number> {
  const { day, minute } = istClock(now);
  const yesterday = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const [h, m] = limits.digestAt.split(":").map(Number);
  const days = minute >= h! * 60 + m! ? [yesterday, day] : [yesterday];
  let sent = 0;
  const dir = await loadDirectory();
  for (const d of days) {
    for (const idx of await queryAll(ACT_KEYS.digest(d), "")) {
      if (idx.status !== "queued") continue;
      const claimed = await deps.db.transact([
        {
          table: deps.tables.config,
          item: { ...idx, status: "sending", version: 2 },
          ifVersion: 1,
        },
      ]);
      if (!claimed) continue;
      const user = dir.users.find((u) => u.userId === idx.sk);
      const items = await queryAll(TRG_KEYS.personDay(idx.sk, d), "D#");
      let outcome: string = "dropped";
      if (user && !user.disabled && items.length) {
        const lines = items.map((i) => String(i.line));
        const list = (() => {
          let n = lines.length;
          const text = (k: number) =>
            lines.slice(0, k).join("; ") +
            (lines.length > k ? ` +${lines.length - k} more` : "");
          while (n > 1 && text(n).length > 200) n--;
          return oneLine(text(n));
        })();
        let waStatus: string | undefined;
        if (limits.digestTemplateId) {
          const template = await waHooks.templates.sendable(
            limits.digestTemplateId,
          );
          if (template) {
            const suffix = template.buttons.find(
              (b) => b.type === "url" && b.suffixField,
            ) as { suffixField?: string } | undefined;
            const values: Record<string, string> = {};
            for (const f of [
              ...template.fields,
              ...(suffix?.suffixField ? [suffix.suffixField] : []),
            ])
              values[f] = oneLine(
                DIGEST_FIELDS[f]?.(lines.length, list, firstName(user), now) ??
                  "see list",
              );
            const first = items[0]!;
            const r = await waHooks.send({
              userId: user.userId,
              templateId: limits.digestTemplateId,
              values,
              reason: {
                kind: "trigger",
                triggerId: String(first.triggerId),
                version: Number(first.version),
              },
              requestKey: `trg:digest:${d}:${user.userId}`,
            });
            waStatus = r.status;
          } else waStatus = "refused";
        }
        outcome = waStatus ?? "none";
        if (
          (!waStatus || FALLBACK_ON.has(waStatus)) &&
          user.email &&
          (await automaticEmailsOn())
        )
          outcome = await sendMailOnce(
            "digest",
            `${d}:${user.userId}`,
            user.userId,
            {
              to: [user.email],
              subject: `Command Center digest: ${lines.length} ${lines.length === 1 ? "alert" : "alerts"}`,
              html: mailHtml([
                `Hello ${firstName(user) || "there"},`,
                ...lines,
                `Open the Command Center: ${deps.appUrl || "your usual address"}`,
              ]),
              fromName: "Command Center",
            },
          );
        if (outcome === "sent") sent++;
      }
      await deps.db.transact([
        {
          table: deps.tables.config,
          item: { ...idx, status: "done", outcome, version: 3 },
          ifVersion: 2,
        },
        auditPut("whatsapp.trigger.digest", {
          userId: idx.sk,
          day: d,
          items: items.length,
          outcome,
        }),
      ]);
    }
  }
  return sent;
}

/**
 * The 15-minute tick (the engine lane's runner calls it after evaluating triggers): releases
 * messages held for quiet hours, sends due escalation steps of open alerts, and sends each
 * person's digest once at digestAt.
 */
export async function runActionsTick(
  now: Date = deps.now(),
): Promise<{ released: number; escalated: number; digests: number }> {
  const limits = (await loadLimits()).value;
  const released = await releaseHeld(now, limits);
  const escalated = await processEscalations(now, (trigger, row) =>
    sendEscalation(trigger, row, limits, now),
  );
  const digests = await sendDigests(now, limits);
  return { released, escalated, digests };
}
