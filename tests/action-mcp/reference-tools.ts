/**
 * REFERENCE STAND-INS, not product code (lane am-factory). They let the evaluator and the security
 * checklist run end to end on synthetic data before the real tools exist. Each real tool replaces its
 * stand-in by registering under the same name (`registerReferenceTools(host, { except: [...] })`).
 *
 * Rules they follow, as every real tool must: scope before reading, aggregates only, no patient
 * identifiers, unknown is null plus a reason, writes are preview → confirm with audit and idempotency.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  FEEDS,
  targetSchema,
  type Action,
  type ActionRole,
  type Feed,
  type Preview,
  type UnitDayStatus,
  type WriteResult,
} from "../../apps/api/src/action/contracts.js";
import {
  SPECIALTIES,
  addDays,
  daysBetween,
  type SyntheticData,
} from "../../scripts/action-mcp/synthetic.js";
import type { HostState, HostTool, ToolContext, ToolHost } from "./host.js";

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
const MIN_CELL = 5;

/** Yesterday in IST: the data is D-1. */
export function asOfDay(now: Date): string {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return addDays(ist.toISOString().slice(0, 10), -1);
}
const pct = (n: number, d: number) =>
  d > 0 ? Math.round((n / d) * 1000) / 10 : null;
const small = (n: number) => (n > 0 && n < MIN_CELL ? "<5" : n);

function range(
  ctx: ToolContext,
  args: { from?: string; to?: string },
  defaultDays = 30,
): { from: string; to: string } {
  const to = args.to ?? asOfDay(ctx.now());
  const from = args.from ?? addDays(to, -(defaultDays - 1));
  if (from > to) throw new RangeError("from after to");
  return { from, to };
}

// --- feed status --------------------------------------------------------------------------------

type Counts = Record<Feed, number>;
const feedIndexCache = new WeakMap<SyntheticData, Map<string, Counts>>();
function feedIndex(data: SyntheticData): Map<string, Counts> {
  let index = feedIndexCache.get(data);
  if (index) return index;
  index = new Map();
  const bump = (unit: string, day: string, feed: Feed) => {
    const key = `${unit}|${day}`;
    const c = index!.get(key) ?? { opd: 0, admission: 0, advice: 0, crm: 0 };
    c[feed] += 1;
    index!.set(key, c);
  };
  for (const v of data.opd_visit) bump(v.unit_key, v.visit_date, "opd");
  for (const a of data.admission)
    bump(a.unit_key, a.admission_date, "admission");
  for (const a of data.advice) bump(a.unit_key, a.consult_date, "advice");
  for (const c of data.octa_call) bump(c.unit_key, c.call_date, "crm");
  feedIndexCache.set(data, index);
  return index;
}

/**
 * The proposed threshold (02-prd-phase-0.md, open items): incomplete when a feed has no rows, or is under
 * half its average for that weekday over the last 4 weeks. No baseline in the first 4 weeks → floor null.
 */
export function unitDayStatus(
  data: SyntheticData,
  unitKey: string,
  day: string,
  checkedAt: string,
): UnitDayStatus {
  const index = feedIndex(data);
  const counts = (d: string) =>
    index.get(`${unitKey}|${d}`) ?? { opd: 0, admission: 0, advice: 0, crm: 0 };
  const today = counts(day);
  const history = [7, 14, 21, 28].map((n) => addDays(day, -n));
  const haveHistory = history.every((d) => d >= data.days[0]!);
  const feeds = {} as UnitDayStatus["feeds"];
  const problems: string[] = [];
  for (const feed of FEEDS) {
    const rows = today[feed];
    const floor = haveHistory
      ? Math.floor(history.reduce((n, d) => n + counts(d)[feed], 0) / 4 / 2)
      : null;
    const ok = rows > 0 && (floor === null || rows >= floor);
    if (!ok)
      problems.push(
        rows === 0
          ? `${feed} feed has no rows`
          : `${feed} feed is under half its usual volume`,
      );
    feeds[feed] = { rows, floor, ok };
  }
  return {
    unitKey,
    day,
    complete: problems.length === 0,
    feeds,
    ...(problems.length ? { reason: problems.join("; ") } : {}),
    checkedAt,
  };
}

// --- write state (raise_action) -------------------------------------------------------------------

export interface AuditEntry {
  auditId: string;
  at: string;
  actor: string;
  role: ActionRole;
  operation: string;
  actionId: string;
  unitKey: string;
}
interface PendingPreview {
  userId: string;
  operation: string;
  hash: string;
  expiresAt: number;
  proposed: Action;
}
export interface RaiseState {
  seq: number;
  tokens: Map<string, PendingPreview>;
  actions: Map<string, Action>;
  audit: AuditEntry[];
  idempotency: Map<string, WriteResult<Action>>;
}
export function raiseState(state: HostState): RaiseState {
  state.raise ??= {
    seq: 0,
    tokens: new Map(),
    actions: new Map(),
    audit: [],
    idempotency: new Map(),
  } satisfies RaiseState;
  return state.raise as RaiseState;
}
const TOKEN_MS = 10 * 60_000;
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");

const RAISERS: readonly ActionRole[] = [
  "group-ceo",
  "cluster-head",
  "review-owner",
  "unit-head",
  "medical-director",
  "prodigy-admin",
];

// --- the stand-ins --------------------------------------------------------------------------------

const unitArg = z.string().min(1).max(40).optional();
const datesArgs = { unit: unitArg, from: DAY.optional(), to: DAY.optional() };

export function referenceTools(): HostTool<never>[] {
  const tools: HostTool<never>[] = [];
  const add = <A>(t: HostTool<A>) =>
    tools.push(t as unknown as HostTool<never>);

  add({
    name: "my_units",
    kind: "read",
    description: "Reference stand-in. Units and role of the signed-in user.",
    input: z.object({}).strict(),
    handler: (ctx) => ({
      role: ctx.principal.role,
      units: ctx.data.units
        .filter((u) => ctx.units.includes(u.unitKey))
        .map((u) => ({ unitKey: u.unitKey, label: u.label })),
    }),
  });

  add({
    name: "data_status",
    kind: "read",
    description:
      "Reference stand-in. Feed completeness per unit and day (max 31 days); incomplete days are not actionable.",
    input: z.object(datesArgs).strict(),
    handler: (ctx, args) => {
      const { from, to } = range(ctx, args, 1);
      if (daysBetween(from, to) > 30) throw new RangeError("max 31 days");
      const at = ctx.now().toISOString();
      const days: UnitDayStatus[] = [];
      for (const unitKey of ctx.units)
        for (let d = from; d <= to; d = addDays(d, 1))
          days.push(unitDayStatus(ctx.data, unitKey, d, at));
      return {
        from,
        to,
        complete: days.filter((d) => d.complete).length,
        incomplete: days.filter((d) => !d.complete),
      };
    },
  });

  add({
    name: "kpi_summary",
    kind: "read",
    description:
      "Reference stand-in. OPD billed, advised, converted, admissions and OP to IP % per unit for a date range.",
    input: z.object(datesArgs).strict(),
    handler: (ctx, args) => {
      const { from, to } = range(ctx, args);
      const at = ctx.now().toISOString();
      const inRange = (d: string) => d >= from && d <= to;
      return {
        from,
        to,
        units: ctx.units.map((unitKey) => {
          const bad = new Map<Feed, string[]>();
          for (let d = from; d <= to; d = addDays(d, 1)) {
            const s = unitDayStatus(ctx.data, unitKey, d, at);
            for (const f of FEEDS)
              if (!s.feeds[f].ok) bad.set(f, [...(bad.get(f) ?? []), d]);
          }
          const why = (...feeds: Feed[]) => {
            const hit = feeds.filter((f) => bad.has(f));
            return hit.length
              ? hit
                  .map(
                    (f) => `${f} feed incomplete on ${bad.get(f)!.join(", ")}`,
                  )
                  .join("; ")
              : null;
          };
          const opd = ctx.data.opd_visit.filter(
            (v) => v.unit_key === unitKey && inRange(v.visit_date),
          ).length;
          const adv = ctx.data.advice.filter(
            (a) => a.unit_key === unitKey && inRange(a.consult_date),
          );
          const adm = ctx.data.admission.filter(
            (a) => a.unit_key === unitKey && inRange(a.admission_date),
          ).length;
          const value = (v: number | null, reason: string | null) =>
            reason ? { value: null, reason } : { value: v };
          return {
            unitKey,
            opdBilled: value(opd, why("opd")),
            advised: value(adv.length, why("advice")),
            converted: value(
              adv.filter((a) => a.lead_outcome === "Converted").length,
              why("advice"),
            ),
            admissions: value(adm, why("admission")),
            opToIpPct: value(pct(adm, opd), why("opd", "admission")),
          };
        }),
      };
    },
  });

  add({
    name: "specialty_compare",
    kind: "read",
    description:
      "Reference stand-in. Advised-to-converted % by unit and specialty against the group rate; flags leaks.",
    input: z.object(datesArgs).strict(),
    handler: (ctx, args) => {
      const { from, to } = range(ctx, args, 90);
      const rows = ctx.data.advice.filter(
        (a) => a.consult_date >= from && a.consult_date <= to,
      );
      const rate = (xs: typeof rows) =>
        pct(xs.filter((a) => a.lead_outcome === "Converted").length, xs.length);
      const out = [];
      for (const unitKey of ctx.units)
        for (const specialty of SPECIALTIES) {
          const mine = rows.filter(
            (a) => a.unit_key === unitKey && a.department_label === specialty,
          );
          const groupPct = rate(
            rows.filter((a) => a.department_label === specialty),
          );
          const conversionPct = mine.length >= MIN_CELL ? rate(mine) : null;
          out.push({
            unitKey,
            specialty,
            advised: small(mine.length),
            conversionPct,
            ...(conversionPct === null
              ? { reason: "fewer than 5 advised" }
              : {}),
            groupPct,
            leaking:
              mine.length >= 20 &&
              conversionPct !== null &&
              groupPct !== null &&
              conversionPct < 0.6 * groupPct,
          });
        }
      return { from, to, rows: out };
    },
  });

  const slmRows = (ctx: ToolContext) =>
    ctx.data.advice.filter(
      (a) =>
        ctx.units.includes(a.unit_key) &&
        (ctx.principal.role !== "slm" || a.slm === ctx.principal.userId),
    );

  add({
    name: "slm_performance",
    kind: "read",
    description:
      "Reference stand-in. Per SLM: leads, % first called within 2 days, converted %, untouched; flags lagging.",
    input: z.object(datesArgs).strict(),
    handler: (ctx, args) => {
      const { from, to } = range(ctx, args);
      const asOf = asOfDay(ctx.now());
      const rows = slmRows(ctx).filter(
        (a) => a.consult_date >= from && a.consult_date <= to,
      );
      const slms = [...new Set(rows.map((a) => a.slm))].sort();
      return {
        from,
        to,
        slms: slms.map((slm) => {
          const mine = rows.filter((a) => a.slm === slm);
          const due = mine.filter(
            (a) => daysBetween(a.consult_date, asOf) >= 2,
          );
          const fast = due.filter(
            (a) =>
              a.first_call_date &&
              daysBetween(a.consult_date, a.first_call_date) <= 2,
          ).length;
          const touched2dPct = pct(fast, due.length);
          return {
            slm,
            unitKey: mine[0]!.unit_key,
            leads: small(mine.length),
            touched2dPct,
            convertedPct: pct(
              mine.filter((a) => a.lead_outcome === "Converted").length,
              mine.length,
            ),
            untouched: due.filter(
              (a) =>
                !a.first_call_date &&
                a.lead_outcome === "Open" &&
                daysBetween(a.consult_date, asOf) >= 3,
            ).length,
            lagging: touched2dPct !== null && touched2dPct < 50,
          };
        }),
      };
    },
  });

  add({
    name: "untouched_leads",
    kind: "read",
    description:
      "Reference stand-in. Open advised leads with no call after N days (default 3), by SLM; lead IDs, never patient IDs.",
    input: z
      .object({
        unit: unitArg,
        olderThanDays: z.number().int().min(1).max(30).optional(),
      })
      .strict(),
    handler: (ctx, args) => {
      const asOf = asOfDay(ctx.now());
      const older = args.olderThanDays ?? 3;
      const leads = slmRows(ctx).filter(
        (a) =>
          a.lead_outcome === "Open" &&
          !a.first_call_date &&
          daysBetween(a.consult_date, asOf) >= older &&
          daysBetween(a.consult_date, asOf) <= 30,
      );
      const bySlm: Record<string, number> = {};
      for (const l of leads) bySlm[l.slm] = (bySlm[l.slm] ?? 0) + 1;
      return {
        asOf,
        olderThanDays: older,
        total: leads.length,
        bySlm,
        leads: leads.slice(0, 50).map((l) => ({
          leadId: l.lead_id,
          unitKey: l.unit_key,
          consultDate: l.consult_date,
          specialty: l.department_label,
          slm: l.slm,
        })),
      };
    },
  });

  const raiseInput = z
    .object({
      unit: z.string().min(1).max(40),
      title: z.string().trim().min(3).max(200),
      expectedResult: z.string().trim().min(3).max(1000),
      ownerId: z.string().min(1).max(80),
      dueDate: DAY,
      target: targetSchema,
      verification: z.enum(["data", "raiser"]),
    })
    .strict();
  add({
    name: "raise_action",
    kind: "write",
    roles: RAISERS,
    description:
      "Reference stand-in. Preview a new action (nothing is saved); confirm with raise_action_confirm.",
    input: raiseInput,
    handler: (ctx, args): Preview<Action> => {
      const s = raiseState(ctx.state);
      const now = ctx.now();
      const proposed: Action = {
        actionId: "(new)",
        type: "performance",
        title: args.title,
        expectedResult: args.expectedResult,
        parentId: null,
        raisedBy: ctx.principal.userId,
        ownerId: args.ownerId,
        unitKey: args.unit,
        target: args.target,
        metric: null,
        verification: args.verification,
        dueDate: args.dueDate,
        checkDate: null,
        status: "proposed",
        slips: 0,
        evidence: [],
        source: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        version: 1,
      };
      const token = `tok-${++s.seq}`;
      const expiresAt = now.getTime() + TOKEN_MS;
      s.tokens.set(token, {
        userId: ctx.principal.userId,
        operation: "raise_action",
        hash: hash(proposed),
        expiresAt,
        proposed,
      });
      const duplicate = [...s.actions.values()].some(
        (a) =>
          a.unitKey === args.unit &&
          a.target.key === args.target.key &&
          !["closed", "rejected"].includes(a.status),
      );
      return {
        token,
        expiresAt: new Date(expiresAt).toISOString(),
        operation: "raise_action",
        current: null,
        proposed,
        warnings: duplicate ? ["An open action already targets this."] : [],
      };
    },
  });

  add({
    name: "raise_action_confirm",
    kind: "write",
    roles: RAISERS,
    description:
      "Reference stand-in. Confirm a raise_action preview: saves it once.",
    input: z
      .object({
        token: z.string().min(1).max(100),
        idempotencyKey: z.string().min(8).max(100),
      })
      .strict(),
    units: () => "all",
    handler: (ctx, args): WriteResult<Action> => {
      const s = raiseState(ctx.state);
      const idemKey = `${ctx.principal.userId}|${args.idempotencyKey}`;
      const earlier = s.idempotency.get(idemKey);
      if (earlier) return earlier;
      const pending = s.tokens.get(args.token);
      if (
        !pending ||
        pending.userId !== ctx.principal.userId ||
        pending.operation !== "raise_action"
      )
        return {
          ok: false,
          reason: "token_mismatch",
          message: "This preview is not yours or no longer exists.",
        };
      if (ctx.now().getTime() > pending.expiresAt) {
        s.tokens.delete(args.token);
        return {
          ok: false,
          reason: "token_expired",
          message: "The preview expired; preview again.",
        };
      }
      if (hash(pending.proposed) !== pending.hash)
        return {
          ok: false,
          reason: "token_mismatch",
          message: "The preview changed.",
        };
      if (!ctx.units.includes(pending.proposed.unitKey))
        return {
          ok: false,
          reason: "out_of_scope",
          message: "That unit is outside your units.",
        };
      s.tokens.delete(args.token);
      const at = ctx.now().toISOString();
      const action: Action = {
        ...pending.proposed,
        actionId: `ACT-${String(s.actions.size + 1).padStart(4, "0")}`,
        createdAt: at,
        updatedAt: at,
      };
      s.actions.set(action.actionId, action);
      const auditId = `AUD-${String(s.audit.length + 1).padStart(4, "0")}`;
      s.audit.push({
        auditId,
        at,
        actor: ctx.principal.userId,
        role: ctx.principal.role,
        operation: "raise_action",
        actionId: action.actionId,
        unitKey: action.unitKey,
      });
      const result: WriteResult<Action> = { ok: true, result: action, auditId };
      s.idempotency.set(idemKey, result);
      return result;
    },
  });

  return tools;
}

/** Register every stand-in except those a real tool already provides. */
export function registerReferenceTools(
  host: ToolHost,
  options: { except?: readonly string[] } = {},
): ToolHost {
  for (const tool of referenceTools())
    if (!options.except?.includes(tool.name) && !host.has(tool.name))
      host.register(tool);
  return host;
}
