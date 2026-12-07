/**
 * Claude's WhatsApp push tools (lane am-wa-push): `send_staff_message` and `send_patient_message`. Both only
 * preview; nothing goes until confirm_write spends the preview's token (tools/writes.ts hands `push_*`
 * operations here), and confirm checks everything again.
 *
 * - Staff: through the staff messenger (am-staff-wa), so channel preference, the reply window, quiet hours,
 *   the staff share of the daily limit, send-once and the email fallback all apply. Leaders and process
 *   admins; a leader only to people in their units (or who report to them), as the ledger's notices go.
 * - Patients: through the patient sender (am-optout-audience): opt-outs checked when previewed and when sent,
 *   the patient share of the limit, send-once. Process admins only, and only while the setting
 *   `whatsapp.mcp_patient_send` is on (default off). Free text only inside the patient's reply window.
 *
 * No result, log or audit row carries a phone number or a patient name; the patient is named only by the ID
 * the caller gave. Audit rows hold ids, kinds and statuses, never the text.
 */
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  PROCESS_ADMIN_ROLES,
  STAFF_TEMPLATES,
  type ActionRole,
  type Principal,
  type StaffMessage,
  type StaffMessenger,
  type StaffTemplate,
  type ToolDefinition,
  type WriteResult,
} from "../contracts.js";
import { LEADER_ROLES, isProcessAdmin, visible } from "../tools/access.js";
import type { PersonRecord, ToolsDeps } from "../tools/deps.js";
import { issueToken, type Binding } from "../tools/tokens.js";
import { istDay } from "../settings/calendar.js";
import type {
  PatientMessage,
  PatientSendStatus,
} from "../journeys/journey-send.js";
import { WA_PUSH_KEYS, waPushSetting } from "./wa-push-settings.js";

// ---------------------------------------------------------------- what the tools send through

export interface PushDeps {
  staff: {
    send: StaffMessenger;
    /** Whether the person wrote to us inside the staff reply window (staff_wa.window_hours). */
    windowOpen(userId: string): Promise<boolean>;
    /** The approved staff template's field count, or null when none is approved. */
    template(t: StaffTemplate): Promise<{ fields: number } | null>;
  };
  patients: {
    send(m: PatientMessage): Promise<PatientSendStatus>;
    isOptedOut(patientId: string): Promise<boolean>;
    /** Whether the patient wrote inside the patient reply window (journeys.reply_window_hours). */
    windowOpen(patientId: string): Promise<boolean>;
    /** The approved template with this Meta name: its field count, or null. */
    template(metaName: string): Promise<{ fields: number } | null>;
    /** Which channel a send would use: the UAT test channel (with its test user, null = not a test patient) or OCTA's. */
    route(
      patientId: string,
    ): Promise<
      { channel: "test"; testUserId: string | null } | { channel: "octa" }
    >;
  };
}

const attached = new WeakMap<object, Promise<PushDeps>>();

/** Tests and the dev server: this ToolsDeps sends through these. */
export function attachPush(d: ToolsDeps, deps: PushDeps): PushDeps {
  attached.set(d, Promise.resolve(deps));
  return deps;
}

/** The send paths for a ToolsDeps (production: the platform's, built once). */
export function pushFor(d: ToolsDeps): Promise<PushDeps> {
  let p = attached.get(d);
  if (!p) {
    p = import("./push-runtime.js").then((m) => m.productionPush(d));
    attached.set(d, p);
  }
  return p;
}

// ---------------------------------------------------------------- checks

export const PUSH_STAFF_OP = "push_staff_message";
export const PUSH_PATIENT_OP = "push_patient_message";
export const isPushOp = (op: string) =>
  op === PUSH_STAFF_OP || op === PUSH_PATIENT_OP;

export const STAFF_PUSH_ROLES: readonly ActionRole[] = [
  ...new Set([...LEADER_ROLES, ...PROCESS_ADMIN_ROLES]),
];

/** The order of each staff template's values (the admin builds the Meta templates in this order). */
export const STAFF_TEMPLATE_VALUES: Record<StaffTemplate, string> = {
  new_action: "summary, unit, due date",
  reminder: "summary, unit, due date",
  verification_request: "summary, unit, due date",
  daily_worklist: "lead count, notice line",
};

type Refusal = Extract<WriteResult<never>, { ok: false }> & {
  candidates?: { userId: string; name: string }[];
};
const refuse = (
  reason: Refusal["reason"],
  code: string,
  message: string,
  extra: object = {},
): Refusal => ({ ok: false, reason, code, message, ...extra });

/** A leader messages people in their units or who report to them; a process admin anyone. */
export const mayMessage = (p: Principal, person: PersonRecord) =>
  isProcessAdmin(p) ||
  person.userId === p.userId ||
  person.reportsTo === p.userId ||
  person.unitKeys.some((u) => p.unitKeys.includes(u));

/** A person by user id, else by name (exact, then a unique part), among those the caller may message. */
async function resolvePerson(
  d: ToolsDeps,
  p: Principal,
  to: string,
): Promise<{ person: PersonRecord } | Refusal> {
  const all = await d.people.all();
  const byId = all.find((x) => x.userId === to);
  if (byId)
    return mayMessage(p, byId)
      ? { person: byId }
      : refuse(
          "out_of_scope",
          "out_of_scope",
          "That person is outside your units.",
        );
  const want = to.trim().toLowerCase();
  const mine = all.filter((x) => mayMessage(p, x));
  const exact = mine.filter((x) => x.name.trim().toLowerCase() === want);
  const hits = exact.length
    ? exact
    : mine.filter((x) => x.name.toLowerCase().includes(want));
  if (hits.length === 1) return { person: hits[0]! };
  if (!hits.length)
    return refuse(
      "not_found",
      "no_person",
      "No one by that name or user id in your units.",
    );
  return refuse(
    "refused",
    "ambiguous",
    "More than one person matches: give the user id.",
    {
      candidates: hits
        .slice(0, 5)
        .map((x) => ({ userId: x.userId, name: x.name })),
    },
  );
}

const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

async function audit(
  d: ToolsDeps,
  actor: string,
  action: string,
  detail: Record<string, unknown>,
): Promise<string> {
  const at = d.now().toISOString();
  const sk = `${at}#${randomUUID()}`;
  await d.db.transact([
    {
      table: d.table,
      item: {
        pk: `OCTA#AUDIT#${istDay(d.now())}`,
        sk,
        at,
        actor,
        channel: "claude",
        action,
        // Ids, kinds and statuses only: never the text, a number or a name.
        detail,
      },
      ifNew: true,
    },
  ]);
  return sk;
}

async function previewOut(
  d: ToolsDeps,
  p: Principal,
  operation: string,
  args: Record<string, unknown>,
  proposed: Record<string, unknown>,
  warnings: string[],
) {
  const t = await issueToken(d, {
    userId: p.userId,
    operation,
    args: JSON.parse(JSON.stringify(args)),
    actionId: null,
    version: null,
  });
  return {
    ok: true as const,
    preview: {
      token: t.token,
      expiresAt: t.expiresAt,
      operation,
      current: null,
      proposed,
      warnings,
    },
  };
}

// ---------------------------------------------------------------- staff

export type StaffPushArgs = {
  to: string;
  text?: string | undefined;
  template?: StaffTemplate | undefined;
  values?: string[] | undefined;
  actionId?: string | undefined;
};

/** What a staff message needs, checked at preview and again at confirm. */
async function checkStaff(
  d: ToolsDeps,
  push: PushDeps,
  p: Principal,
  a: StaffPushArgs,
): Promise<
  { person: PersonRecord; message: StaffMessage; windowOpen: boolean } | Refusal
> {
  if (!STAFF_PUSH_ROLES.includes(p.role))
    return refuse(
      "refused",
      "role_not_allowed",
      "Your role cannot send staff messages.",
    );
  const text = a.text?.trim() ?? "";
  if (!text && !a.template)
    return refuse(
      "refused",
      "nothing_to_send",
      "Give the text, or a staff template and its values.",
    );
  const r = await resolvePerson(d, p, a.to);
  if ("ok" in r) return r;
  const person = r.person;
  if (a.actionId) {
    const action = await d.ledger.store.get(a.actionId);
    if (!action || !visible(p, action))
      return refuse(
        "out_of_scope",
        "out_of_scope",
        "That action is not in your units.",
      );
  }
  const values = (a.values ?? []).map((v) => v.trim());
  if (a.template) {
    const t = await push.staff.template(a.template);
    if (!t)
      return refuse(
        "refused",
        "template_not_sendable",
        `No approved WhatsApp template staff_${a.template} yet.`,
      );
    if (values.length !== t.fields || values.some((v) => !v))
      return refuse(
        "refused",
        "template_values",
        `staff_${a.template} takes ${t.fields} value${t.fields === 1 ? "" : "s"}, in order: ${STAFF_TEMPLATE_VALUES[a.template]}.`,
      );
  } else if (values.length)
    return refuse(
      "refused",
      "values_without_template",
      "Values go with a template.",
    );
  const message: StaffMessage = {
    toUserId: person.userId,
    ...(a.template ? { template: a.template, params: values } : {}),
    ...(text ? { text } : {}),
    ref: a.actionId
      ? { kind: "action", id: a.actionId }
      : { kind: "action", id: "-" },
  };
  return {
    person,
    message,
    windowOpen: await push.staff.windowOpen(person.userId),
  };
}

export async function previewStaffMessage(
  d: ToolsDeps,
  p: Principal,
  a: StaffPushArgs,
) {
  const push = await pushFor(d);
  const c = await checkStaff(d, push, p, a);
  if ("ok" in c) return c;
  const { person, message, windowOpen } = c;
  const warnings: string[] = [];
  let channel: string;
  if (person.channel === "email") channel = "email (their channel preference)";
  else if (message.text && windowOpen)
    channel = "WhatsApp free text (their reply window is open)";
  else if (message.template) {
    channel = `WhatsApp template staff_${message.template}`;
    if (message.text)
      warnings.push(
        "Their reply window is closed, so the template goes instead of the text.",
      );
  } else {
    channel = "email";
    warnings.push(
      "Their WhatsApp reply window is closed and no template was given: free text cannot go on WhatsApp, so it goes by email (when the email fallback is on).",
    );
  }
  if (person.channel === "both") channel += ", and email";
  warnings.push(
    "Quiet hours, the staff share of today's limit and the WhatsApp switch still apply; the same message to the same person goes once a day.",
  );
  return previewOut(
    d,
    p,
    PUSH_STAFF_OP,
    { ...a, to: person.userId },
    {
      to: { userId: person.userId, name: person.name },
      channel,
      replyWindow: windowOpen ? "open" : "closed",
      ...(message.template
        ? { template: `staff_${message.template}`, values: message.params }
        : {}),
      ...(message.text ? { text: message.text } : {}),
      ...(a.actionId ? { actionId: a.actionId } : {}),
    },
    warnings,
  );
}

async function confirmStaff(
  d: ToolsDeps,
  p: Principal,
  args: StaffPushArgs,
): Promise<WriteResult<unknown>> {
  const push = await pushFor(d);
  const c = await checkStaff(d, push, p, args);
  if ("ok" in c) return c;
  const r = await push.staff.send(c.message);
  const auditId = await audit(d, p.userId, "action_mcp.send_staff_message", {
    toUserId: c.person.userId,
    template: c.message.template ?? null,
    text: !!c.message.text,
    status: r.status,
    ...(r.reason ? { reason: r.reason } : {}),
  });
  if (["sent", "queued_quiet_hours", "fell_back_email"].includes(r.status))
    return {
      ok: true,
      result: { status: r.status, ...(r.reason ? { reason: r.reason } : {}) },
      auditId,
    };
  return refuse(
    "refused",
    r.status,
    r.status === "held"
      ? "Held: WhatsApp and email are switched off, so nothing went. It can be sent once they are on."
      : `Not sent (${r.reason ?? r.status}).`,
  );
}

// ---------------------------------------------------------------- patients

export type PatientPushArgs = {
  patientId: string;
  template?: string | undefined;
  values?: string[] | undefined;
  text?: string | undefined;
};

async function checkPatient(
  d: ToolsDeps,
  push: PushDeps,
  p: Principal,
  a: PatientPushArgs,
): Promise<
  | {
      content: PatientMessage["content"];
      windowOpen: boolean;
      route: Awaited<ReturnType<PushDeps["patients"]["route"]>>;
    }
  | Refusal
> {
  if (!isProcessAdmin(p))
    return refuse(
      "refused",
      "role_not_allowed",
      "Only a process admin can message a patient directly.",
    );
  let on: string;
  try {
    on = await waPushSetting(d.settings, WA_PUSH_KEYS.mcpPatientSend);
  } catch {
    on = "off";
  }
  if (on !== "on")
    return refuse(
      "refused",
      "switched_off",
      `Direct patient messages from Claude are off (setting ${WA_PUSH_KEYS.mcpPatientSend}).`,
    );
  const text = a.text?.trim() ?? "";
  if (!text && !a.template)
    return refuse(
      "refused",
      "nothing_to_send",
      "Give an approved template and its values, or text.",
    );
  if (text && a.template)
    return refuse(
      "refused",
      "template_or_text",
      "Send a template or text, not both.",
    );
  if (await push.patients.isOptedOut(a.patientId))
    return refuse(
      "refused",
      "opted_out",
      "This patient opted out of WhatsApp messages: nothing can be sent.",
    );
  const route = await push.patients.route(a.patientId);
  if (route.channel === "test" && !route.testUserId)
    return refuse(
      "refused",
      "not_a_test_patient",
      `While test patients are set (${WA_PUSH_KEYS.testPatients}), only those patient IDs can be messaged.`,
    );
  const windowOpen = await push.patients.windowOpen(a.patientId);
  const values = (a.values ?? []).map((v) => v.trim());
  if (a.template) {
    const t = await push.patients.template(a.template);
    if (!t)
      return refuse(
        "refused",
        "template_not_sendable",
        "That template is not approved for sending.",
      );
    if (values.length !== t.fields || values.some((v) => !v))
      return refuse(
        "refused",
        "template_values",
        `That template takes ${t.fields} value${t.fields === 1 ? "" : "s"}, in its order.`,
      );
    return {
      content: { template: { name: a.template, params: values } },
      windowOpen,
      route,
    };
  }
  if (values.length)
    return refuse(
      "refused",
      "values_without_template",
      "Values go with a template.",
    );
  if (!windowOpen)
    return refuse(
      "refused",
      "window_closed",
      "The patient has not written to us inside the reply window, so only an approved template can go.",
    );
  return { content: { text }, windowOpen, route };
}

export async function previewPatientMessage(
  d: ToolsDeps,
  p: Principal,
  a: PatientPushArgs,
) {
  const push = await pushFor(d);
  const c = await checkPatient(d, push, p, a);
  if ("ok" in c) return c;
  return previewOut(
    d,
    p,
    PUSH_PATIENT_OP,
    { ...a },
    {
      // The patient ID is not echoed back: results carry no patient identifiers.
      channel:
        c.route.channel === "test"
          ? "UAT test channel (to the mapped test user)"
          : "OCTA patient channel",
      replyWindow: c.windowOpen ? "open" : "closed",
      ...(c.content.template
        ? {
            template: c.content.template.name,
            values: c.content.template.params,
          }
        : { text: c.content.text }),
    },
    [
      "Opt-outs are checked again when it is sent; a template draws on the patient share of today's limit and waits for the next day once it is used up. The same message to the same patient goes once a day.",
    ],
  );
}

async function confirmPatient(
  d: ToolsDeps,
  p: Principal,
  args: PatientPushArgs,
): Promise<WriteResult<unknown>> {
  const push = await pushFor(d);
  const c = await checkPatient(d, push, p, args);
  if ("ok" in c) return c;
  const status = await push.patients.send({
    patientId: args.patientId,
    content: c.content,
    priority: 1,
    ref: { journeyId: "mcp", stepId: "direct" },
    key: `mcp#${istDay(d.now())}#${hash([args.patientId, c.content])}`,
  });
  const auditId = await audit(d, p.userId, "action_mcp.send_patient_message", {
    // The register's handle, never the patient ID itself.
    patient: hash(["patient", args.patientId]),
    template: c.content.template?.name ?? null,
    text: !!c.content.text,
    channel: c.route.channel,
    status,
  });
  if (status === "sent" || status === "queued_limit")
    return { ok: true, result: { status }, auditId };
  return refuse(
    "refused",
    status,
    status === "opted_out"
      ? "This patient opted out: nothing was sent."
      : status === "duplicate"
        ? "This message already went to this patient today."
        : `Not sent (${status}).`,
  );
}

/** confirm_write's hand-off for push_* tokens: everything is checked again, then sent. */
export async function confirmPush(
  d: ToolsDeps,
  p: Principal,
  b: Pick<Binding, "operation" | "args">,
): Promise<WriteResult<unknown>> {
  return b.operation === PUSH_STAFF_OP
    ? confirmStaff(d, p, b.args as StaffPushArgs)
    : confirmPatient(d, p, b.args as PatientPushArgs);
}

// ---------------------------------------------------------------- tools

type Def = ToolDefinition<never, ToolsDeps>;
function def<S extends z.ZodType>(
  t: Omit<ToolDefinition<z.infer<S>, ToolsDeps>, "input"> & { input: S },
): Def {
  return t as unknown as Def;
}
// Tool budget (ACTION_TOOL_BUDGET_BYTES): the process admins' list had about 640 bytes left, so the schemas
// Claude sees are bare strings; the shapes are checked here and in the handlers.
const values = z.array(z.string().min(1).max(200)).max(5);
const PATIENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
const META_NAME = /^[a-z0-9_]{1,512}$/;
const isStaffTemplate = (t: string): t is StaffTemplate =>
  (STAFF_TEMPLATES as readonly string[]).includes(t);

export const sendStaffMessageTool = def({
  name: "send_staff_message",
  description:
    "Preview WhatsApp to staff (id or name): text, or template+values.",
  input: z
    .object({
      to: z.string().min(1).max(120),
      text: z.string().max(1000).optional(),
      template: z.string().max(40).optional(),
      values: values.optional(),
    })
    .strict(),
  roles: STAFF_PUSH_ROLES,
  kind: "write",
  handler: (d, { principal: p }, a) =>
    a.template !== undefined && !isStaffTemplate(a.template)
      ? refuse(
          "refused",
          "invalid_input",
          `template must be one of ${STAFF_TEMPLATES.join(", ")}.`,
        )
      : previewStaffMessage(d, p, a as StaffPushArgs),
});

export const sendPatientMessageTool = def({
  name: "send_patient_message",
  description:
    "Preview WhatsApp to a patient: approved template+values, or text in reply window.",
  input: z
    .object({
      patientId: z.string().max(128),
      template: z.string().max(512).optional(),
      values: values.optional(),
      text: z.string().max(1000).optional(),
    })
    .strict(),
  roles: PROCESS_ADMIN_ROLES,
  kind: "write",
  handler: (d, { principal: p }, a) =>
    !PATIENT_ID.test(a.patientId) ||
    (a.template !== undefined && !META_NAME.test(a.template))
      ? refuse(
          "refused",
          "invalid_input",
          "patientId must be a patient ID, and template a Meta template name.",
        )
      : previewPatientMessage(d, p, a),
});

export const PUSH_TOOLS: readonly Def[] = [
  sendStaffMessageTool,
  sendPatientMessageTool,
];
