/**
 * Action MCP — shared contracts (Wave 0, owned by the integrator).
 *
 * Every Action MCP lane builds against these types so lanes can run in parallel.
 * A lane that needs a change here proposes it in `.factory/decisions.md`; the integrator
 * changes this file on `feature/ask-poc` and every lane rebases. Lanes never edit it directly.
 *
 * Specs: docs/action-mcp/02-prd-*.md. Story numbers (US-x.y) are cited where a shape comes from one.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------------------------
// People, roles and scope (Phase 0: US-0.1 – US-0.3, US-0.9)
// ---------------------------------------------------------------------------------------------

/**
 * Action MCP roles. Mapped onto the existing Command Center roles in `octa/platform/users.ts`
 * by the am-scope lane; the four marked NEW are added there.
 */
export const ACTION_ROLES = [
  "group-ceo", // cxo
  "cluster-head", // Regional CEO or Cluster Head
  "review-owner", // NEW: corporate review owner; also a process admin
  "unit-head",
  "marketing", // NEW: Marketing Head or Marketing Manager; approves patient journeys
  "medical-director", // NEW
  "clinical-lead", // NEW: reviews clinical template wording once per cohort
  "slm",
  "analyst",
  "prodigy-admin", // admin; also a process admin
  "unit-staff", // OPD manager, finance, coordinator, unit user, doctor: read their units, no process power (am-scope C3)
] as const;
export type ActionRole = (typeof ACTION_ROLES)[number];

export const PROCESS_ADMIN_ROLES: readonly ActionRole[] = [
  "review-owner",
  "prodigy-admin",
];

export type Channel = "whatsapp" | "email" | "website" | "claude";
export const channelPreferenceSchema = z.enum(["whatsapp", "email", "both"]);
export type ChannelPreference = z.infer<typeof channelPreferenceSchema>;

/** Who is calling. Resolved once per request by the server; tools never trust a unit from Claude. */
export interface Principal {
  userId: string;
  role: ActionRole;
  /** Units the caller may read and act in. Empty = sees nothing (fails closed). */
  unitKeys: readonly string[];
  /** userId of the person this user reports to; absent → escalations go to the Group CEO (US-0.9). */
  reportsTo?: string;
  /** Analysts and admins see real patient IDs; everyone else hashed IDs. */
  seesRealPatientIds: boolean;
  channel: ChannelPreference;
}

/** The one scope check every tool calls before it reads or writes (US-0.1, US-0.2). */
export type ScopeCheck = (
  principal: Principal,
  requestedUnits: readonly string[] | "all",
) =>
  | { ok: true; unitKeys: readonly string[] }
  | {
      ok: false;
      reason: "out_of_scope" | "no_units";
      allowed: readonly string[];
    };

// ---------------------------------------------------------------------------------------------
// Data completeness gate (Phase 0: US-0.4 – US-0.6)
// ---------------------------------------------------------------------------------------------

export const FEEDS = ["opd", "admission", "advice", "crm"] as const;
export type Feed = (typeof FEEDS)[number];

export interface UnitDayStatus {
  unitKey: string;
  /** IST calendar day, YYYY-MM-DD. */
  day: string;
  complete: boolean;
  /** Per feed: rows seen and the expected floor; null when the feed has no baseline yet. */
  feeds: Record<Feed, { rows: number; floor: number | null; ok: boolean }>;
  /** Plain-language reason when not complete, e.g. "admission feed has no rows". */
  reason?: string;
  checkedAt: string;
}

/** Jobs call this before acting on a unit and day (US-0.6). Never guesses: unknown → not actionable. */
export type IsActionable = (
  unitKey: string,
  day: string,
) => Promise<
  | { actionable: true }
  | {
      actionable: false;
      reason: string;
      /** incomplete = checked and short; unchecked = no check yet; unreadable = the check could not be read. */
      kind?: "incomplete" | "unchecked" | "unreadable";
    }
>;

// ---------------------------------------------------------------------------------------------
// Actions — the ledger (Phase 1)
// ---------------------------------------------------------------------------------------------

export const ACTION_STATUSES = [
  "proposed",
  "accepted",
  "in_progress",
  "done_claimed",
  "awaiting_data", // US-1.13: check date reached but the 90-day window is not mature
  "landed",
  "slipped",
  "closed",
  "escalated",
  "rejected",
  // --- am-actions-ux --- owner ask 2026-12-07: cancel a live action, delete (soft) one raised by mistake
  "cancelled", // stopped with a reason by the raiser, a leader above or a process admin; history kept
  "deleted", // raised by mistake and withdrawn before any work; hidden, restorable by a process admin
  // --- end am-actions-ux ---
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

/** Allowed transitions. The ledger refuses anything not listed. */
export const ACTION_TRANSITIONS: Record<ActionStatus, readonly ActionStatus[]> =
  {
    // am-actions-ux: "cancelled" from every live status, "deleted" from proposed, and back (restore).
    proposed: ["accepted", "rejected", "cancelled", "deleted"],
    accepted: ["in_progress", "done_claimed", "escalated", "cancelled"],
    in_progress: ["done_claimed", "escalated", "cancelled"],
    done_claimed: [
      "landed",
      "slipped",
      "awaiting_data",
      "closed",
      "in_progress",
      "cancelled",
    ],
    awaiting_data: ["landed", "slipped", "cancelled"],
    landed: ["closed"],
    slipped: ["in_progress", "escalated", "cancelled"], // reopens once with a new date; second slip escalates (US-1.15)
    escalated: ["in_progress", "closed", "cancelled"],
    closed: [],
    rejected: [],
    cancelled: [],
    deleted: ["proposed"],
  };

export const ACTION_TYPES = [
  "performance", // counts against the unit cap (default 3 open)
  "process",
  "lead", // becomes worklist items in Phase 2
  "clinical",
  "marketing",
  "review", // e.g. SLM backlog review (US-2.12)
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/** How "done" is proven. "data" = server checks the metric; "raiser" = raiser confirms from evidence. */
export const VERIFICATION_KINDS = ["data", "raiser"] as const;
export type VerificationKind = (typeof VERIFICATION_KINDS)[number];

export const targetSchema = z.object({
  kind: z.enum([
    "unit",
    "specialty",
    "doctor",
    "slm",
    "lead_list",
    "department",
  ]),
  /** Stable key, e.g. a specialty code or SLM name as it appears in cc_ai. Never a patient identifier. */
  key: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
});
export type ActionTarget = z.infer<typeof targetSchema>;

export const metricRefSchema = z.object({
  /** A measure from the catalogue (am-detection owns the list), e.g. "op_to_ip_pct". */
  measure: z.string().min(1).max(80),
  baseline: z.number().nullable(),
  target: z.number().nullable(),
  /** Value measured at verification; null until then. */
  measured: z.number().nullable().default(null),
});
export type MetricRef = z.infer<typeof metricRefSchema>;

export const actionSchema = z.object({
  actionId: z.string().min(1),
  type: z.enum(ACTION_TYPES),
  title: z.string().trim().min(3).max(200),
  /** What "done" looks like, in the raiser's words. */
  expectedResult: z.string().trim().min(3).max(1000),
  parentId: z.string().nullable(),
  raisedBy: z.string(), // userId, or "system:detection"
  ownerId: z.string(),
  unitKey: z.string(),
  target: targetSchema,
  metric: metricRefSchema.nullable(), // required when verification = data
  verification: z.enum(VERIFICATION_KINDS),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  checkDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  status: z.enum(ACTION_STATUSES),
  /** Who an escalated action went to (US-1.15); absent or null when never escalated. */
  escalatedTo: z.string().nullable().optional(),
  /** Number of times this action has slipped; second slip escalates. */
  slips: z.number().int().min(0),
  /** For proposals: the numbers behind it (US-1.5). Aggregates only. */
  evidence: z.array(z.object({ label: z.string(), value: z.string() })).max(20),
  /** Detection rule and settings version that produced it, for proposals. */
  source: z
    .object({ rule: z.string(), settingsVersion: z.number().int() })
    .nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int().min(1), // optimistic concurrency, as store.ts
});
export type Action = z.infer<typeof actionSchema>;

export const ACTION_EVENT_KINDS = [
  "created",
  "accepted",
  "edited", // keeps previous values in `before` (US-1.8)
  "rejected", // requires reason
  "child_added",
  "comment",
  "evidence",
  "status",
  "done_claimed",
  "verified",
  "confirmed_by_raiser",
  "rejected_by_raiser",
  "reminder_sent",
  "escalated",
  "closed",
  // --- am-actions-ux ---
  "cancelled", // requires reason
  "deleted", // requires reason
  "restored",
  // --- end am-actions-ux ---
] as const;
export type ActionEventKind = (typeof ACTION_EVENT_KINDS)[number];

/** One entry in an action's thread. Append-only. Every channel writes here (one thread per action). */
export interface ActionEvent {
  actionId: string;
  seq: number;
  kind: ActionEventKind;
  actor: string; // userId or "system:<job>"
  channel: Channel | "system";
  at: string;
  text?: string;
  reason?: string;
  before?: Partial<Action>;
  after?: Partial<Action>;
  /** userIds mentioned; each is notified on their own channel. */
  mentions?: string[];
  /** Stored file evidence: object key only, never inline content. */
  attachmentKey?: string;
}

// ---------------------------------------------------------------------------------------------
// Two-step writes: preview → confirm (every write and send, every phase)
// ---------------------------------------------------------------------------------------------

export interface Preview<T> {
  /** Short-lived token (10 minutes) bound to the principal, the operation and a hash of `proposed`. */
  token: string;
  expiresAt: string;
  operation: string;
  current: T | null;
  proposed: T;
  /** Plain-language warnings, e.g. a near-duplicate open action (Flow 1.1). */
  warnings: string[];
}

export interface ConfirmRequest {
  token: string;
  /** Client-chosen key; a retry with the same key never repeats the write (US-4.4). */
  idempotencyKey: string;
}

export type WriteResult<T> =
  | { ok: true; result: T; auditId: string }
  | {
      ok: false;
      reason:
        | "token_expired"
        | "token_mismatch"
        | "out_of_scope"
        | "invalid_transition"
        | "not_actionable_day"
        | "conflict"
        | "not_found"
        | "refused";
      /** Finer machine code, e.g. evidence_required, children_open, due_in_past. Never free text with data. */
      code?: string;
      message: string;
    };

// ---------------------------------------------------------------------------------------------
// Versioned process settings (Phase 1: US-1.17 – US-1.19)
// ---------------------------------------------------------------------------------------------

export interface SettingDefinition {
  key: string; // e.g. "unit.open_performance_cap"
  level: "group" | "unit";
  description: string;
  /** Allowed range or set; values outside are refused (Flow 1.5). */
  allowed:
    | { kind: "int"; min: number; max: number }
    | { kind: "enum"; values: readonly string[] }
    | { kind: "hours"; min: number; max: number }
    /** A list of YYYY-MM-DD days, e.g. the holiday calendar (am-ledger). */
    | { kind: "days"; max: number }
    /** A list of e-mail addresses, e.g. alarm recipients (am-feedgate). */
    | { kind: "emails"; max: number }
    /** A list of words staff type, e.g. the reply words per worklist code (am-worklist C-W1). */
    | { kind: "words"; max: number };
  bestPractice: number | string;
}

export interface SettingVersion {
  key: string;
  unitKey: string | null; // null = group level
  value: number | string;
  version: number;
  changedBy: string;
  changedAt: string;
  startsOn: string; // YYYY-MM-DD
  note?: string;
}

export interface SimulationReport {
  key: string;
  days: 30;
  /** Differences the change would have made over the replay window. */
  deltas: { proposals: number; escalations: number; reminders: number };
}

// ---------------------------------------------------------------------------------------------
// Tool-call record (Phase 0: US-0.10). Phase 4 moves it to locked storage.
// ---------------------------------------------------------------------------------------------

/** Every refusal or failure code a tool call can end with (am-scope C2, am-factory R2). Codes only, never text. */
export const TOOL_OUTCOME_CODES = [
  "out_of_scope",
  "no_units",
  "sql_refused",
  "role_not_allowed",
  "invalid_input",
  "unknown_tool",
  "not_actionable_day",
  "session_expired",
  "error",
  // Integrator (am-eval-port R-4): a write the tool answers with ok:false is recorded as refused, by kind.
  "token_refused",
  "conflict",
  "not_found",
  "invalid_transition",
  "refused",
] as const;
export type ToolOutcomeCode = (typeof TOOL_OUTCOME_CODES)[number];

export interface ToolCallRecord {
  at: string;
  userId: string;
  /** "none" = a caller with no Command Center record (am-scope C1). */
  role: ActionRole | "none";
  tool: string;
  /** Units the call was limited to after the scope check. */
  scope: readonly string[];
  outcome: "ok" | "refused" | "error";
  reason?: ToolOutcomeCode;
  ms: number;
  // Never: arguments with patient content, results, names, phone numbers.
}

// ---------------------------------------------------------------------------------------------
// Notifications (every phase) — one interface, many channels
// ---------------------------------------------------------------------------------------------

export const NOTICE_KINDS = [
  "action_new",
  "action_reminder",
  "action_update", // accepted, edited, note, evidence, reopened, closed (am-ledger)
  "verify_request",
  "escalation",
  "digest",
  "worklist",
  "approval_waiting",
  "alarm",
  "setting_changed", // tell the other process admin (US-1.17, am-ledger)
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export interface Notice {
  kind: NoticeKind;
  toUserId: string;
  /** Deep link into the workspace website, e.g. /octa/actions/<id>. */
  link: string;
  /** Aggregates and action text only. Never patient name, phone or UHID (staff messages). */
  summary: string;
  actionId?: string;
}

/** The ledger emits notices through this; the messaging lanes implement email and WhatsApp. */
export type Notify = (notice: Notice) => Promise<{
  delivered: Channel[];
  failed: { channel: Channel; reason: string }[];
}>;

// ---------------------------------------------------------------------------------------------
// Action MCP tools (am-factory R1, R3). Real tools in apps/api/src/action/** are written to this shape;
// the test host binds their dependencies (tests/action-mcp/host.ts bindTool).
// ---------------------------------------------------------------------------------------------

export interface ToolDefinition<A, D> {
  name: string;
  description: string;
  input: z.ZodType<A>;
  /** Roles that see and may call this tool; absent = every role. The tool list is filtered by it. */
  roles?: readonly ActionRole[];
  /** Units the call asks for; the host runs ScopeCheck on them before the handler. */
  units?: (args: A) => readonly string[] | "all";
  kind: "read" | "write";
  handler: (
    deps: D,
    ctx: { principal: Principal; units: readonly string[]; now: () => Date },
    args: A,
  ) => unknown | Promise<unknown>;
}

/**
 * Tool-list budgets (integrator, 2026-12-07). The connector's existing list keeps its own 12,000-character
 * test. Action tools are listed per role: the Action tools one role sees stay within ACTION_TOOL_BUDGET_BYTES,
 * and no single definition exceeds PER_TOOL_BUDGET_BYTES.
 */
export const ACTION_TOOL_BUDGET_BYTES = 8000;
export const PER_TOOL_BUDGET_BYTES = 1500;

// --- am-ledger-tools --- contract additions asked for by am-workspace, am-detection and am-review (integrator reviews)

/** Operations a person can do on one action, as the workspace draws them. */
export const ACTION_OPS = [
  "accept",
  "reject",
  "edit",
  "start",
  "claim_done",
  "add_child",
  "confirm_done",
  "reject_done",
  "reopen",
  "extend",
  "close",
  "escalate",
  "comment",
  "evidence",
  // --- am-actions-ux ---
  "cancel",
  "delete",
  "restore",
  // --- end am-actions-ux ---
] as const;
export type ActionOp = (typeof ACTION_OPS)[number];

/** On every read: what this viewer may do now, and why an operation they would expect is blocked. */
export interface ActionPermissions {
  allowed: ActionOp[];
  /** op -> plain reason, or null when nothing blocks it (e.g. claim_done while children are open). */
  blocked: Partial<Record<ActionOp, string | null>>;
}

/** Who last changed an action: the actor of its latest thread event (derived; never stored apart). */
export type ActionView = Action &
  ActionPermissions & { updatedBy: string | null; childCount: number };

/** A people-directory entry: enough to pick an owner or mention someone. Never a phone or e-mail. */
export interface PersonEntry {
  userId: string;
  name: string;
  role: ActionRole;
  unitKeys: readonly string[];
  reportsTo: string | null;
}

/** Fixed reasons offered when rejecting a proposal or a claim; free text is always allowed too. */
export const REJECT_REASONS = [
  ["already_in_hand", "Already in hand under another action"],
  ["data_wrong", "The numbers behind it look wrong"],
  ["not_our_lever", "Not something this unit can change"],
  ["wrong_owner", "Wrong owner"],
  ["not_now", "Right idea, wrong time"],
  ["other", "Other"],
] as const;
export const CLAIM_REJECT_REASONS = [
  ["no_evidence", "The evidence does not show it"],
  ["partial", "Only part of it is done"],
  ["other", "Other"],
] as const;

/** Measure -> label, unit and the Command Center page its number links to (am-detection owns the measures). */
export interface MeasureEntry {
  label: string;
  unit: "%" | "";
  view: string;
}
export const MEASURE_CATALOGUE: Record<string, MeasureEntry> = {
  op_to_ip_pct: { label: "OP to IP conversion", unit: "%", view: "conversion" },
  advice_capture_pct: {
    label: "Advice capture",
    unit: "%",
    view: "compliance",
  },
  advised_to_ip_pct: { label: "Advised to IP", unit: "%", view: "conversion" },
  compliance_pct: { label: "Compliance", unit: "%", view: "compliance" },
  stale_leads: { label: "Leads open 14+ days", unit: "", view: "pipeline" },
  touched_48h_pct: {
    label: "Leads touched within 48 h",
    unit: "%",
    view: "slm",
  },
};

/** My day: the five queues a person works from, with the data days behind them. */
export interface MyDay {
  today: string;
  dataDays: UnitDayStatus[];
  lastDetection: string | null;
  nextRefresh: string | null;
  sections: {
    proposals: ActionView[];
    due: ActionView[];
    claims: ActionView[];
    escalations: ActionView[];
    other: ActionView[];
  };
  names: Record<string, string>;
}

/** The review pack as the workspace shows it; a unit with incomplete data is not available, never estimated. */
export interface ReviewPackUnitView {
  unitKey: string;
  label: string;
  available: boolean;
  day?: string;
  reason?: string;
  bottleneck?: {
    measure: string;
    label: string;
    value: number;
    target: number;
    previous: number | null;
  };
  causes?: { kind: ActionTarget["kind"]; label: string; text: string }[];
  proposals: ActionView[];
}
export interface ReviewPackView {
  weekFrom: string;
  weekTo: string;
  generatedAt: string | null;
  meetingOn: string;
  lastWeek: ActionView[];
  units: ReviewPackUnitView[];
  names: Record<string, string>;
  today: string;
}

/** Quiet hours in a person's preferences (IST, HH:MM); notices wait until the window ends. */
export interface QuietHours {
  from: string;
  to: string;
}

/** Changes since a cursor (epoch ms of the latest ledger event seen); 0 = the first poll. */
export interface ChangesSince {
  cursor: number;
  changed: { actionId: string; version: number; updatedBy: string | null }[];
}

/** A saved board filter, per user. */
export interface SavedView {
  id: string;
  name: string;
  filter: Record<string, string | boolean>;
  builtIn?: boolean;
}

/** Ledger.recordReminder(job, actionId, input): a reminder written to the thread (am-detection's escalation job). */
export interface ReminderInput {
  to: string;
  rung: string;
  text: string;
}
// --- end am-ledger-tools ---

// --- Wave 3 (integrator, 2026-12-07) --- shared by am-worklist and am-staff-wa, so neither imports the other.

/** What an SLM's reply means. The words staff type for each are settings (`worklist.reply_words.*`). */
export const WORKLIST_REPLY_CODES = [
  "done",
  "not_reachable",
  "lost",
  "call_back",
] as const;
export type WorklistReplyCode = (typeof WORKLIST_REPLY_CODES)[number];

export const WORKLIST_ITEM_STATUSES = [
  "queued",
  "sent",
  "replied",
  "verified",
  "not_verified",
  "escalated",
  "expired",
] as const;
export type WorklistItemStatus = (typeof WORKLIST_ITEM_STATUSES)[number];

/** One lead on one SLM's list for one day. No patient name or phone: the CRM lead id is the handle. */
export interface WorklistItem {
  id: string;
  slmId: string;
  unitKey: string;
  /** IST day the list was built for. */
  day: string;
  crmLeadId: string;
  department: string;
  doctor: string | null;
  advisedService: string | null;
  /** Null when the lead has never been contacted. */
  daysSinceContact: number | null;
  rank: number;
  status: WorklistItemStatus;
  code?: WorklistReplyCode;
  reason?: string;
  callbackOn?: string;
  firstListedOn: string;
  sentAt?: string;
  verifiedOn?: string;
  version: number;
}

/** The four approved staff templates (Meta). */
export const STAFF_TEMPLATES = [
  "new_action",
  "reminder",
  "verification_request",
  "daily_worklist",
] as const;
export type StaffTemplate = (typeof STAFF_TEMPLATES)[number];

/** A message to one staff member. A template opens the conversation; `text` is sent only inside the reply window. */
export interface StaffMessage {
  toUserId: string;
  template?: StaffTemplate;
  params?: readonly string[];
  text?: string;
  buttons?: readonly { id: string; label: string }[];
  ref: { kind: "action" | "worklist"; id: string };
}

export type StaffSendStatus =
  | "sent"
  | "queued_quiet_hours"
  | "fell_back_email"
  | "held"
  | "failed";

export interface StaffSendResult {
  status: StaffSendStatus;
  reason?: string;
}

/** Implemented by am-staff-wa; am-worklist sends through it and tests with a fake. */
export type StaffMessenger = (m: StaffMessage) => Promise<StaffSendResult>;

/** A parsed SLM reply. am-staff-wa parses; am-worklist applies it. `rawText` is stored in the thread either way. */
export interface WorklistReply {
  fromUserId: string;
  itemId: string;
  code: WorklistReplyCode;
  reason?: string;
  callbackOn?: string;
  rawText: string;
  at: string;
}

/** Implemented by am-worklist; am-staff-wa calls it from the webhook. */
export type WorklistReplySink = (
  r: WorklistReply,
) => Promise<WriteResult<WorklistItem>>;

/** Open items for a person, so am-staff-wa can match a reply to an item when the reply names no number. */
export type OpenWorklistItems = (slmId: string) => Promise<WorklistItem[]>;
// --- end Wave 3 ---

// --- Waves 4-5 (integrator, 2026-12-07) --- the CRM change interface, shared by am-crm-adapter (implements it),
// am-audit-rules (automatic writes) and am-journey-engine (hand-offs). No phone or name ever crosses it.

/** The five change types (PRD Phase 4). */
export const CRM_CHANGE_TYPES = [
  "reassign_lead",
  "set_follow_up",
  "add_note",
  "create_call_task",
  "transfer_pipeline",
] as const;
export type CrmChangeType = (typeof CRM_CHANGE_TYPES)[number];

/** How a change type is made; a versioned setting per type (`crm.route.<type>`). */
export type CrmRoute = "api" | "robot" | "manual" | "off";

/** Who asked: a person (preview → confirm) or an automatic source the rules allow (US-4.15). */
export type CrmRequester =
  | { kind: "person"; userId: string }
  | {
      kind: "automatic";
      source: "journey" | "slm_reply";
      /** The approved journey id, or the worklist item the SLM replied to. */
      ref: string;
    };

export interface CrmChangeRequest {
  type: CrmChangeType;
  unitKey: string;
  /** The CRM lead (ticket) id; for transfer_pipeline, null and the SLMs carry the scope. */
  crmLeadId: string | null;
  /** Fields by type: toSlm, followUpOn (YYYY-MM-DD), note, outcome, fromSlm, task due. Never free patient data. */
  fields: Record<string, string>;
  requester: CrmRequester;
  /** Same key, same change: a retry never repeats it (US-4.4). */
  retryKey: string;
}

export interface CrmChangePreview {
  current: Record<string, string | null>;
  proposed: Record<string, string>;
  route: CrmRoute;
  /** Present for person requests: confirm_write takes it. */
  token?: string;
  expiresAt?: string;
}

export type CrmChangeStatus =
  | "done"
  | "pending_read_back"
  | "mismatch"
  | "failed"
  | "refused";

export interface CrmChangeResult {
  status: CrmChangeStatus;
  route: CrmRoute | null;
  /** Set when a ticket went to Prodigy CRM support (US-4.5, 4.7). */
  ticketId?: string;
  reason?: string;
}

/** Implemented by am-crm-adapter. Automatic requests skip the token but pass the US-4.15 limits. */
export interface CrmAdapter {
  preview(r: CrmChangeRequest): Promise<CrmChangePreview | WriteResult<never>>;
  /** Person requests: by token. Automatic requests: the request itself. */
  apply(
    r: { token: string; userId: string } | CrmChangeRequest,
  ): Promise<CrmChangeResult>;
}

/** One entry of the locked, append-only record (US-4.19). Implemented by am-audit-rules. */
export interface LockedRecordEntry {
  at: string;
  kind: "write" | "send" | "approval";
  actor: string;
  /** What it was about: an action, a CRM change, a journey or a setting. Ids only. */
  ref: string;
  detail: Record<string, string | number | boolean | null>;
}
export type LockedRecord = (e: LockedRecordEntry) => Promise<void>;
// --- end Waves 4-5 ---
