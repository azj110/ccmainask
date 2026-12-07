/**
 * CARE rules through the Action MCP's front doors (lane am-audit-rules; US-4.20, US-4.21): the
 * `care_rules` tool and the workspace routes call these. Reads and the simulation answer at once; define,
 * apply and retire only preview and return a token, and confirm_write (tools/writes.ts, the
 * `am-audit-rules` block) runs them. Process admins only.
 */
import { z } from "zod";
import {
  PROCESS_ADMIN_ROLES,
  type Preview,
  type Principal,
  type ToolDefinition,
  type WriteResult,
} from "../contracts.js";
import type { ToolsDeps } from "../tools/deps.js";
import { issueToken, type Binding } from "../tools/tokens.js";
import { CareRules, type RuleView } from "./care-rules.js";

export const RULE_OPS = [
  "care_rule_define",
  "care_rule_apply",
  "care_rule_retire",
] as const;
export type RuleOp = (typeof RULE_OPS)[number];
export const isRuleOp = (op: string): op is RuleOp =>
  (RULE_OPS as readonly string[]).includes(op);

type Refusal = Extract<WriteResult<unknown>, { ok: false }>;
const refuse = (
  reason: Refusal["reason"],
  code: string,
  message: string,
): Refusal => ({ ok: false, reason, code, message });

/** The rule service on the request's dependencies; simulation covers the caller's units. */
export const careRulesFor = (d: ToolsDeps, p: Principal) =>
  new CareRules({
    db: d.db,
    table: d.table,
    settings: d.settings,
    now: d.now,
    unitKeys: p.unitKeys,
    source: d.ruleCounts ?? null,
    ...(d.lockedRecord ? { lockedRecord: d.lockedRecord } : {}),
  });

const asRefusal = (f: {
  reason: string;
  code: string;
  message: string;
}): Refusal =>
  refuse(
    f.reason === "unavailable" ? "refused" : (f.reason as Refusal["reason"]),
    f.code,
    f.message,
  );

/** One line per rule, for lists. */
export const ruleBrief = (r: RuleView) => ({
  id: r.ruleId,
  name: r.name,
  state: r.state,
  version: r.latestVersion,
  activeVersion: r.activeVersion,
  measure: (r.active ?? r.latest).measure,
  condition: `${(r.active ?? r.latest).comparator} ${(r.active ?? r.latest).threshold}%`,
});

export async function listRules(d: ToolsDeps, p: Principal) {
  const s = careRulesFor(d, p);
  const deny = s.permitted(p);
  if (deny) return asRefusal(deny);
  return { ok: true as const, rules: (await s.list()).map(ruleBrief) };
}

export async function ruleDetail(d: ToolsDeps, p: Principal, ruleId: string) {
  const s = careRulesFor(d, p);
  const deny = s.permitted(p);
  if (deny) return asRefusal(deny);
  const r = await s.get(ruleId);
  return r
    ? { ok: true as const, rule: r }
    : refuse("not_found", "not_found", `No rule ${ruleId}.`);
}

export async function simulateRule(
  d: ToolsDeps,
  p: Principal,
  definition: unknown,
) {
  const r = await careRulesFor(d, p).simulate(p, definition);
  return r.ok
    ? r
    : {
        ok: false as const,
        // "unavailable" stays visible: a simulation that cannot count is never 0.
        status: r.reason === "unavailable" ? "unavailable" : "refused",
        code: r.code,
        message: r.message,
      };
}

export type RulePreviewArgs =
  | { op: "define"; ruleId?: string; definition: unknown; note?: string }
  | { op: "apply"; ruleId: string; version?: number; note?: string }
  | { op: "retire"; ruleId: string; note?: string };

/** Checks the change as the confirm will, then issues a token bound to the rule's latest version. */
export async function previewRule(
  d: ToolsDeps,
  p: Principal,
  a: RulePreviewArgs,
): Promise<{ ok: true; preview: Preview<unknown> } | Refusal> {
  const s = careRulesFor(d, p);
  const deny = s.permitted(p);
  if (deny) return asRefusal(deny);
  const current = a.ruleId ? await s.get(a.ruleId) : null;
  if (a.ruleId && !current)
    return refuse("not_found", "not_found", `No rule ${a.ruleId}.`);
  if (current?.state === "retired")
    return refuse("refused", "retired", "A retired rule stays retired.");
  const warnings: string[] = [];
  let proposed: unknown;
  if (a.op === "define") {
    const v = await s.validate(a.definition);
    if (!v.ok) return asRefusal(v);
    proposed = v.definition;
    if (current?.state === "applied")
      warnings.push(
        `Version ${current.activeVersion} keeps running until this one is applied.`,
      );
  } else if (a.op === "apply") {
    const def = a.version
      ? current!.versions.find(
          (x) => x.version === a.version && x.op === "define",
        )?.definition
      : current!.latest;
    if (!def)
      return refuse("not_found", "not_found", "No such version of the rule.");
    const v = await s.validate(def);
    if (!v.ok) return asRefusal(v);
    proposed = { state: "applied", definition: def };
    warnings.push("It proposes from the next detection run.");
  } else {
    proposed = { state: "retired" };
    warnings.push(
      "It stops proposing from the next detection run; actions it raised stay open.",
    );
  }
  const operation: RuleOp = `care_rule_${a.op}`;
  const tok = await issueToken(d, {
    userId: p.userId,
    operation,
    args: JSON.parse(JSON.stringify(a)) as Record<string, unknown>,
    actionId: null,
    version: current?.latestVersion ?? 0,
  });
  return {
    ok: true,
    preview: {
      ...tok,
      operation,
      current: current ? ruleBrief(current) : null,
      proposed,
      warnings,
    },
  };
}

/** confirm_write's step for a rule token: the rule must not have changed since the preview. */
export async function confirmRuleOp(
  d: ToolsDeps,
  p: Principal,
  b: Pick<Binding, "operation" | "args" | "version">,
): Promise<WriteResult<unknown>> {
  const s = careRulesFor(d, p);
  const a = b.args as Record<string, unknown>;
  const ruleId = typeof a.ruleId === "string" ? a.ruleId : undefined;
  const now = ruleId ? await s.get(ruleId) : null;
  if ((now?.latestVersion ?? 0) !== b.version)
    return refuse(
      "conflict",
      "version_conflict",
      "The rule changed since you previewed it. Preview again.",
    );
  const note = typeof a.note === "string" ? a.note : undefined;
  const r =
    b.operation === "care_rule_define"
      ? await s.define(p, {
          ...(ruleId ? { ruleId } : {}),
          definition: a.definition,
          ...(note ? { note } : {}),
        })
      : b.operation === "care_rule_apply"
        ? await s.apply(p, {
            ruleId: ruleId ?? "",
            ...(typeof a.version === "number" ? { version: a.version } : {}),
            ...(note ? { note } : {}),
          })
        : await s.retire(p, {
            ruleId: ruleId ?? "",
            ...(note ? { note } : {}),
          });
  if (!r.ok) return asRefusal(r);
  return {
    ok: true,
    result: ruleBrief(r.rule),
    auditId: `care_rule#${r.rule.ruleId}#v${r.rule.latestVersion}`,
  };
}

// ---------------------------------------------------------------------------------------------
// The tool
// ---------------------------------------------------------------------------------------------

const ruleId = z.string().regex(/^[a-z0-9-]{3,40}$/);
const note = z.string().max(300).optional();

const careRulesInput = z
  .object({
    op: z.enum(["list", "get", "simulate", "define", "apply", "retire"]),
    ruleId: ruleId.optional(),
    version: z.number().int().min(1).optional(),
    rule: z.record(z.string(), z.unknown()).optional(),
    note,
  })
  .strict();

/**
 * Listed for the process admins only. define/apply/retire return a token for confirm_write. A rule:
 * {name, measure, comparator below|above, threshold %, minBase, units[], action{type,title,expectedResult},
 * owner{roles[]}, check{target %}}.
 */
export const careRulesTool: ToolDefinition<
  z.infer<typeof careRulesInput>,
  ToolsDeps
> = {
  name: "care_rules",
  description:
    // Tightened by am-worklist-ui (tool budget): the ops are in the schema's enum.
    "CARE's detection rules by op (simulate: last 30 days); writes give a token for confirm_write. rule: {name, measure (catalogue id), comparator below|above, threshold, minBase, units[], action{type,title,expectedResult}, owner{roles[]}, check{target}}.",
  input: careRulesInput,
  roles: PROCESS_ADMIN_ROLES,
  kind: "write",
  async handler(d, { principal: p }, a) {
    if (a.op === "list") return listRules(d, p);
    if (a.op === "simulate") return simulateRule(d, p, a.rule);
    if (!a.ruleId && a.op !== "define")
      return refuse("refused", "invalid_input", "Give the rule id.");
    if (a.op === "get") return ruleDetail(d, p, a.ruleId!);
    if (a.op === "define")
      return previewRule(d, p, {
        op: "define",
        ...(a.ruleId ? { ruleId: a.ruleId } : {}),
        definition: a.rule,
        ...(a.note ? { note: a.note } : {}),
      });
    if (a.op === "apply")
      return previewRule(d, p, {
        op: "apply",
        ruleId: a.ruleId!,
        ...(a.version ? { version: a.version } : {}),
        ...(a.note ? { note: a.note } : {}),
      });
    return previewRule(d, p, {
      op: "retire",
      ruleId: a.ruleId!,
      ...(a.note ? { note: a.note } : {}),
    });
  },
};
