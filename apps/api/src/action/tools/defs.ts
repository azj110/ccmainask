/**
 * The Action MCP tools of the ledger (lane am-ledger-tools), as contract ToolDefinitions. Operations are
 * grouped into ten tools so each role's list stays inside ACTION_TOOL_BUDGET_BYTES; each tool calls the
 * same per-operation handlers as the REST routes. Every write tool only previews: nothing changes until
 * confirm_write spends the preview's token.
 */
import { z } from "zod";
import {
  ACTION_TYPES,
  PROCESS_ADMIN_ROLES,
  VERIFICATION_KINDS,
  type Action,
  type ActionRole,
  type ActionView,
  type ToolDefinition,
} from "../contracts.js";
import type { ToolsDeps } from "./deps.js";
import { LEADER_ROLES } from "./access.js";
import { getAction, listActions, myDay, reviewPack, tree } from "./reads.js";
import { payorArgsSchema, payorSplit } from "./payor.js";
import {
  compareSettings,
  settingHistory,
  settingsView,
  simulate,
} from "./settings-ops.js";
import {
  TRANSITION_OPS,
  confirm,
  previewEdit,
  previewRaise,
  previewRollback,
  previewSetting,
  previewTransition,
} from "./writes.js";
// --- am-optout-audience --- US-3.1, 3.2: patient audiences, counts only
import { buildAudienceTool } from "../journeys/audience-tool.js";
// --- end am-optout-audience ---
// --- am-audit-rules ---
import { careRulesTool } from "../audit/rules-ops.js";
// --- end am-audit-rules ---
// --- am-crm-adapter --- crm_change and crm_transfer (leaders; confirm_write makes the change)
import { CRM_TOOLS } from "../crm/tools.js";
// --- end am-crm-adapter ---
// --- am-journey-engine --- journey (op per operation; writes by confirm_write) and conversation_history
import { JOURNEY_TOOLS } from "../journeys/engine/tools.js";
// --- end am-journey-engine ---
// --- am-wa-push --- send_staff_message and send_patient_message (writes by confirm_write)
import { PUSH_TOOLS } from "../notify/push-tools.js";
// --- end am-wa-push ---
// --- am-worklist-ui --- worklist (op get, unit, send, log; send by confirm_write)
import { worklistTool } from "../worklist/ops.js";
// --- end am-worklist-ui ---

type Def = ToolDefinition<never, ToolsDeps>;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(80);
const unit = z.string().min(1).max(64);

const SETTING_ROLES: readonly ActionRole[] = [
  ...PROCESS_ADMIN_ROLES,
  "unit-head",
];
const READ_SETTING_ROLES: readonly ActionRole[] = [...LEADER_ROLES, "analyst"];

/** One line per action: what Claude needs to talk about it, without the whole record. */
const brief = (a: ActionView | Action) => ({
  id: a.actionId,
  title: a.title,
  status: a.status,
  type: a.type,
  unit: a.unitKey,
  owner: a.ownerId,
  raisedBy: a.raisedBy,
  due: a.dueDate,
  ...(a.parentId ? { parent: a.parentId } : {}),
  ...("allowed" in a ? { can: a.allowed } : {}),
});

function def<S extends z.ZodType>(
  d: Omit<ToolDefinition<z.infer<S>, ToolsDeps>, "input"> & { input: S },
): Def {
  return d as unknown as Def;
}

export const listActionsTool = def({
  name: "list_actions",
  description:
    // Descriptions tightened by am-worklist-ui (tool budget for the worklist tool).
    "Actions in your scope by view (day: your queues; tree: what you raised).",
  input: z
    .object({
      view: z
        .enum(["day", "mine", "unit", "proposals", "tree"])
        .default("mine"),
      unit: unit.optional(),
      status: z.string().max(20).optional(),
    })
    .strict(),
  units: (a) => (a.unit ? [a.unit] : "all"),
  kind: "read",
  async handler(d, { principal: p }, a) {
    if (a.view === "tree") return { tree: await tree(d, p) };
    if (a.view === "day") {
      const m = await myDay(d, p);
      return {
        today: m.today,
        proposals: m.sections.proposals.map(brief),
        due: m.sections.due.map(brief),
        claims: m.sections.claims.map(brief),
        escalations: m.sections.escalations.map(brief),
        other: m.sections.other.map(brief),
        incompleteData: m.dataDays
          .filter((x) => !x.complete)
          .map((x) => ({ unit: x.unitKey, day: x.day, reason: x.reason })),
      };
    }
    const r = await listActions(d, p, {
      ...(a.unit ? { unit: a.unit } : {}),
      ...(a.view === "mine" ? { mine: true } : {}),
      ...(a.view === "proposals" ? { status: "proposed" } : {}),
      ...(a.status ? { status: a.status } : {}),
    });
    return { today: r.today, actions: r.actions.map(brief) };
  },
});

export const actionThreadTool = def({
  name: "action_thread",
  description:
    "One action: thread, children, what you may do, its unit's data day.",
  input: z.object({ actionId: id }).strict(),
  kind: "read",
  async handler(d, { principal: p }, a) {
    const r = await getAction(d, p, a.actionId);
    if (!r.ok) return r;
    return {
      action: r.action,
      parents: r.parents,
      children: r.children.map(brief),
      thread: r.thread,
      dataDay: r.dataDay,
    };
  },
});

export const raiseActionTool = def({
  name: "raise_action",
  description:
    "Preview a new action (a child with parentId). Token for confirm_write.",
  input: z
    .object({
      title: z.string().min(3).max(200),
      expectedResult: z.string().min(3).max(1000),
      type: z.enum(ACTION_TYPES),
      unitKey: unit,
      ownerId: id,
      target: z
        .object({
          kind: z.enum([
            "unit",
            "specialty",
            "doctor",
            "slm",
            "lead_list",
            "department",
          ]),
          key: z.string().min(1).max(200),
          label: z.string().min(1).max(200),
        })
        .strict(),
      verification: z.enum(VERIFICATION_KINDS),
      metric: z
        .object({
          measure: z.string().max(80),
          baseline: z.number().nullable().optional(),
          target: z.number().nullable().optional(),
        })
        .strict()
        .optional(),
      dueDate: day,
      checkDate: day.optional(),
      parentId: id.optional(),
    })
    .strict(),
  units: (a) => [a.unitKey],
  kind: "write",
  handler: (d, { principal: p }, a) =>
    previewRaise(d, p, a as Record<string, unknown>),
});

export const updateActionTool = def({
  name: "update_action",
  description:
    "Preview a step (op) on an action; cancel and delete need a reason. Token for confirm_write.",
  input: z
    .object({
      actionId: id,
      op: z.enum(TRANSITION_OPS),
      text: z.string().max(2000).optional(),
      reason: z.string().max(1000).optional(),
      dueDate: day.optional(),
      mentions: z.array(id).max(20).optional(),
    })
    .strict(),
  kind: "write",
  handler: (d, { principal: p }, { op, ...a }) =>
    previewTransition(d, p, op, a),
});

export const editActionTool = def({
  name: "edit_action",
  description:
    "Preview an edit; earlier values stay in history.",
  input: z
    .object({
      actionId: id,
      title: z.string().min(3).max(200).optional(),
      expectedResult: z.string().min(3).max(1000).optional(),
      ownerId: id.optional(),
      dueDate: day.optional(),
      checkDate: day.optional(),
      target: z.number().optional(),
    })
    .strict(),
  kind: "write",
  handler: (d, { principal: p }, { actionId, ...changes }) =>
    previewEdit(d, p, actionId, changes),
});

export const confirmWriteTool = def({
  name: "confirm_write",
  description:
    "Confirm a preview with its token, after the user says yes. Reuse the idempotencyKey on a retry.",
  input: z
    .object({
      token: z.string().min(1).max(200),
      idempotencyKey: z.string().min(1).max(100),
    })
    .strict(),
  kind: "write",
  handler: (d, { principal: p }, a) => confirm(d, p, a, "claude"),
});

export const reviewPackTool = def({
  name: "review_pack",
  description:
    "Tuesday review pack: last week's actions; each unit's bottleneck, cause, proposals.",
  input: z.object({}).strict(),
  roles: [...LEADER_ROLES, "analyst"],
  kind: "read",
  async handler(d, { principal: p }) {
    const r = await reviewPack(d, p);
    return {
      week: { from: r.weekFrom, to: r.weekTo },
      meetingOn: r.meetingOn,
      lastWeek: r.lastWeek.map(brief),
      units: r.units.map((u) => ({ ...u, proposals: u.proposals.map(brief) })),
    };
  },
});

export const payorSplitTool = def({
  name: "payor_split",
  description:
    "OP to IP by payor type and CTI group for dates (Command Center's payor rules).",
  input: payorArgsSchema,
  units: (a) => a.units ?? "all",
  kind: "read",
  handler: (d, { principal: p, units }, a) => payorSplit(d, p, units, a),
});

export const listSettingsTool = def({
  name: "list_settings",
  description:
    "Process settings by view (compare: against best practice; history: one key).",
  input: z
    .object({
      view: z.enum(["list", "compare", "history"]).default("compare"),
      key: z.string().max(120).optional(),
      unit: unit.optional(),
    })
    .strict(),
  roles: READ_SETTING_ROLES,
  units: (a) => (a.unit ? [a.unit] : "all"),
  kind: "read",
  async handler(d, { principal: p }, a) {
    const u = a.unit ?? null;
    if (a.view === "history")
      return a.key
        ? settingHistory(d, p, a.key, u)
        : { ok: false, message: "Give the setting key." };
    if (a.view === "compare") return compareSettings(d, p, u);
    const v = await settingsView(d, p, u);
    return v.items.map((i) => ({
      key: i.definition.key,
      level: i.definition.level,
      value: i.current?.value ?? i.definition.bestPractice,
      bestPractice: i.definition.bestPractice,
      canChange: i.canChange.ok,
      ...(i.warning ? { warning: i.warning } : {}), // am-admin-gaps
    }));
  },
});

export const changeSettingTool = def({
  name: "change_setting",
  description:
    "op simulate (30-day replay), apply or rollback a setting; apply/rollback give a token for confirm_write.",
  input: z
    .object({
      op: z.enum(["simulate", "apply", "rollback"]),
      key: z.string().min(1).max(120),
      unit: unit.optional(),
      value: z.union([z.number(), z.string().max(2000)]).optional(),
      startsOn: day.optional(),
      note: z.string().max(300).optional(),
    })
    .strict(),
  roles: SETTING_ROLES,
  units: (a) => (a.unit ? [a.unit] : "all"),
  kind: "write",
  handler(d, { principal: p }, a) {
    const u = a.unit ?? null;
    if (a.op === "simulate") return simulate(d, p, a.key, u, a.value);
    if (a.op === "rollback")
      return previewRollback(d, p, {
        key: a.key,
        unitKey: u,
        ...(a.note ? { note: a.note } : {}),
      });
    return previewSetting(d, p, {
      key: a.key,
      unitKey: u,
      value: a.value,
      startsOn: a.startsOn ?? "",
      ...(a.note ? { note: a.note } : {}),
    });
  },
});

/** Every ledger tool, in listing order. */
export const LEDGER_TOOLS: readonly Def[] = [
  listActionsTool,
  actionThreadTool,
  raiseActionTool,
  updateActionTool,
  editActionTool,
  confirmWriteTool,
  reviewPackTool,
  payorSplitTool,
  listSettingsTool,
  changeSettingTool,
  // --- am-optout-audience ---
  buildAudienceTool,
  // --- end am-optout-audience ---
  // --- am-audit-rules --- CARE's rules, process admins only (US-4.20, 4.21)
  careRulesTool as unknown as Def,
  // --- end am-audit-rules ---
  // --- am-crm-adapter ---
  ...CRM_TOOLS,
  // --- end am-crm-adapter ---
  // --- am-journey-engine ---
  ...JOURNEY_TOOLS,
  // --- end am-journey-engine ---
  // --- am-wa-push ---
  ...PUSH_TOOLS,
  // --- end am-wa-push ---
  // --- am-worklist-ui ---
  worklistTool,
  // --- end am-worklist-ui ---
];
export const LEDGER_TOOL_NAMES = new Set(LEDGER_TOOLS.map((t) => t.name));

/** The tools a role sees (and may call). */
export const toolsFor = (role: ActionRole) =>
  LEDGER_TOOLS.filter((t) => !t.roles || t.roles.includes(role));

/** Validation-only JSON Schema keys: the server still checks them with zod, Claude does not need them. */
const VALIDATION_ONLY = new Set([
  "$schema",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "propertyNames",
  "additionalProperties",
]);
const DAY_PATTERN = String.raw`^\d{4}-\d{2}-\d{2}$`;

/**
 * The schema Claude sees (integrator 2026-12-07): types, enums, required, defaults and descriptions; the
 * length and count limits, safe-integer bounds and closed-object flags are left to the server's zod check,
 * so every role's list stays inside ACTION_TOOL_BUDGET_BYTES as tools are added. A YYYY-MM-DD pattern is
 * shown as format "date".
 */
function lean(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(lean);
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (VALIDATION_ONLY.has(k)) continue;
    if (
      (k === "maximum" || k === "minimum") &&
      Math.abs(Number(x)) >= 2 ** 53 - 1
    )
      continue;
    if (k === "pattern" && x === DAY_PATTERN) {
      out.format = "date";
      continue;
    }
    out[k] = lean(x);
  }
  return out;
}

/** What tools/list shows for one tool: name, description and JSON schema. */
export const listing = (t: Def) => {
  const schema = lean(
    z.toJSONSchema(t.input as z.ZodType, { io: "input" }),
  ) as Record<string, unknown>;
  return { name: t.name, description: t.description, inputSchema: schema };
};
