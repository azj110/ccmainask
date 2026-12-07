import { randomBytes } from "node:crypto";
import { deps, type Put } from "../platform/store.js";
import {
  CATALOGUE,
  catalogueField,
  linkBase,
  opensCommandCenter,
  SUFFIX_FIELDS,
} from "./catalogue.js";
import { wa, WaError, type MetaComponent } from "./connector.js";
import { versionSk, WA_KEYS } from "./keys.js";
import type { WaTools } from "./tools.js";
import type {
  MetaQuality,
  MetaTemplateStatus,
  TemplateButton,
  TemplateCategory,
  TemplateHeader,
  TemplateOurStatus,
  TemplateVersion,
} from "./types.js";

/**
 * Templates (PRD W2.1–W2.7): drafts checked against Meta's limits, maker-checker approval between
 * two admins, submission to Meta through `wa.connector`, Meta's status and quality, versions and
 * retirement. Storage: the whole template in `WA_KEYS.template(id)` / CURRENT (optimistic
 * `version`, a `V#` snapshot per write), its trail as TRAIL# rows in the same partition, and an
 * index in `WA_KEYS.templates` (T#id, NAME#metaName, META#metaId). Every write carries an audit row.
 */

export const LIMITS = {
  body: 1024,
  headerText: 60,
  footer: 60,
  buttonText: 25,
  urlButtons: 2,
  phoneButtons: 1,
  /** Meta: at most ten buttons in all; quick replies grouped together. */
  buttons: 10,
  name: 500,
  comment: 500,
} as const;

export const NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANGUAGE_RE = /^[a-z]{2,3}(_[A-Z]{2})?$/;
const PHONE_RE = /^\+[1-9]\d{6,14}$/;
const ID_RE = /^t_[0-9a-f]{16}$/;
export const isTemplateId = (id: string) => ID_RE.test(id);

/** What the builder sends. Name only on create: it never changes. */
export type TemplateInput = {
  language: string;
  category: string;
  header: TemplateHeader;
  body: string;
  footer?: string;
  buttons: TemplateButton[];
};

/** A version as stored: the shared type plus why the last submission to Meta failed. */
export type StoredVersion = TemplateVersion & { submitError?: string };
export type TemplateDoc = {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  versions: StoredVersion[];
  retiredAt?: string;
  retiredBy?: string;
};
export type TrailEntry = {
  at: string;
  by: string;
  action:
    | "created"
    | "edited"
    | "new_version"
    | "submitted"
    | "approved"
    | "rejected"
    | "sent_to_meta"
    | "meta_submit_failed"
    | "meta_status"
    | "meta_quality"
    | "superseded"
    | "retired";
  version: number;
  comment?: string;
  status?: string;
  reason?: string;
};

export type Fail = {
  ok: false;
  status: number;
  error: string;
  message: string;
  fields?: Record<string, string>;
  reason?: string;
};
type Result<T> = ({ ok: true } & T) | Fail;
const fail = (
  status: number,
  error: string,
  message: string,
  extra: Partial<Fail> = {},
): Fail => ({ ok: false, status, error, message, ...extra });

/* ---------- placeholders and validation (W2.1, W2.2) ---------- */

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
const placeholders = (text: string) =>
  [...text.matchAll(PLACEHOLDER)].map((m) => m[1]!.trim());
const strayBraces = (text: string) =>
  /\{\{|\}\}/.test(text.replace(PLACEHOLDER, ""));

/** Catalogue keys in the order Meta numbers them: first appearance in the body. */
export const bodyFields = (body: string): string[] => [
  ...new Set(placeholders(body)),
];
/** The body as Meta sees it: `{{unit}}` → `{{1}}`. */
export const numberedBody = (body: string, fields: string[]) =>
  body.replace(PLACEHOLDER, (_m, key: string) => {
    const i = fields.indexOf(key.trim());
    return `{{${i + 1}}}`;
  });

function checkValues(text: string, field: string, errors: Errors) {
  if (strayBraces(text)) {
    errors[field] =
      "Braces {{ }} are only for values from the catalogue: use the insert buttons.";
    return;
  }
  for (const key of placeholders(text)) {
    if (/^\d+$/.test(key)) {
      errors[field] =
        "Don't type {{" + key + "}}: insert values with the buttons.";
      return;
    }
    if (!catalogueField(key)) {
      errors[field] =
        "{{" +
        key +
        "}} is not in the catalogue of values a message may carry.";
      return;
    }
  }
}
function noValues(text: string, field: string, what: string, errors: Errors) {
  if (/\{\{|\}\}/.test(text))
    errors[field] =
      what + " can't hold a value; put values in the message body.";
}

type Errors = Record<string, string>;
const tooLong = (what: string, n: number, max: number) =>
  `${what} is ${n} characters; WhatsApp allows ${max}.`;

/** Plain, per-field errors; empty when the input is fine. */
export function validateInput(
  input: TemplateInput,
  name: string | null,
): Errors {
  const errors: Errors = {};
  if (name !== null) {
    if (!NAME_RE.test(name))
      errors.name =
        "Use lowercase letters, digits and underscores only (for example unit_daily_alert).";
    else if (name.length > LIMITS.name)
      errors.name = `Keep the name to ${LIMITS.name} characters so later versions fit.`;
  }
  if (!LANGUAGE_RE.test(input.language))
    errors.language = "Pick a language code such as en, en_US or hi.";
  if (input.category !== "utility" && input.category !== "marketing")
    errors.category = "Pick utility or marketing.";

  if (input.header.type === "text") {
    const t = input.header.text.trim();
    if (!t) errors["header.text"] = "Write the header, or choose no header.";
    else if (t.length > LIMITS.headerText)
      errors["header.text"] = tooLong(
        "The header",
        t.length,
        LIMITS.headerText,
      );
    else noValues(t, "header.text", "The header", errors);
  }

  const body = input.body.trim();
  if (!body) errors.body = "Write the message.";
  else if (body.length > LIMITS.body)
    errors.body = tooLong("The message", body.length, LIMITS.body);
  else {
    checkValues(body, "body", errors);
    if (
      !errors.body &&
      (/^\{\{[^{}]*\}\}/.test(body) || /\{\{[^{}]*\}\}$/.test(body))
    )
      errors.body =
        "The message can't start or end with a value; add words around it.";
  }

  const footer = input.footer?.trim() ?? "";
  if (footer.length > LIMITS.footer)
    errors.footer = tooLong("The footer", footer.length, LIMITS.footer);
  else if (footer) noValues(footer, "footer", "The footer", errors);

  const urls = input.buttons.filter((b) => b.type === "url").length;
  const phones = input.buttons.filter((b) => b.type === "phone").length;
  const quick = input.buttons
    .map((b, i) => (b.type === "quick_reply" ? i : -1))
    .filter((i) => i >= 0);
  if (input.buttons.length > LIMITS.buttons)
    errors.buttons = `At most ${LIMITS.buttons} buttons.`;
  else if (urls > LIMITS.urlButtons)
    errors.buttons = `At most ${LIMITS.urlButtons} link buttons.`;
  else if (phones > LIMITS.phoneButtons)
    errors.buttons = "At most one phone button.";
  else if (quick.length && quick.at(-1)! - quick[0]! + 1 !== quick.length)
    errors.buttons =
      "Keep the reply buttons together: all before, or all after, the link and phone buttons.";
  else if (
    new Set(
      input.buttons
        .filter((b) => b.type === "quick_reply")
        .map((b) => b.text.trim().toLowerCase()),
    ).size !== quick.length
  )
    errors.buttons = "Give each reply button a different text.";
  input.buttons.forEach((b, i) => {
    const at = `buttons.${i}.`;
    const text = b.text.trim();
    if (!text) errors[at + "text"] = "Write the button's text.";
    else if (text.length > LIMITS.buttonText)
      errors[at + "text"] = tooLong(
        "The button text",
        text.length,
        LIMITS.buttonText,
      );
    else noValues(text, at + "text", "A button", errors);
    if (b.type === "url") {
      if (!linkBase())
        errors[at + "url"] =
          "The Command Center address is not configured, so link buttons can't be used yet.";
      else if (/\{\{|\}\}/.test(b.url))
        errors[at + "url"] =
          "Pick a page value from the list instead of typing braces.";
      else if (!opensCommandCenter(b.url.trim()))
        errors[at + "url"] =
          "A link must open the Command Center: start it with " +
          linkBase() +
          "/";
      if (b.suffixField !== undefined && !SUFFIX_FIELDS.includes(b.suffixField))
        errors[at + "suffixField"] =
          "Pick a page value from the list (" + SUFFIX_FIELDS.join(", ") + ").";
    } else if (b.type === "phone" && !PHONE_RE.test(b.phone.trim()))
      errors[at + "phone"] =
        "Write the number with its country code, for example +914012345678.";
  });
  return errors;
}

/** Trimmed copy of what is stored. */
function clean(input: TemplateInput) {
  const header: TemplateHeader =
    input.header.type === "text"
      ? { type: "text", text: input.header.text.trim() }
      : { type: input.header.type };
  const footer = input.footer?.trim();
  const body = input.body.trim();
  return {
    language: input.language,
    category: input.category as TemplateCategory,
    header,
    body,
    ...(footer ? { footer } : {}),
    buttons: input.buttons.map(
      (b): TemplateButton =>
        b.type === "url"
          ? {
              type: "url",
              text: b.text.trim(),
              url: b.url.trim(),
              ...(b.suffixField ? { suffixField: b.suffixField } : {}),
            }
          : b.type === "phone"
            ? { type: "phone", text: b.text.trim(), phone: b.phone.trim() }
            : { type: "quick_reply", text: b.text.trim() },
    ),
    fields: bodyFields(body),
  };
}
const contentOf = (v: StoredVersion): TemplateInput => ({
  language: v.language,
  category: v.category,
  header: v.header,
  body: v.body,
  ...(v.footer ? { footer: v.footer } : {}),
  buttons: v.buttons,
});

const sample = (key: string) => catalogueField(key)?.sample ?? "";

/** What Meta gets on submission, with the catalogue's samples as examples (W2.5). */
export function metaComponents(v: TemplateVersion): MetaComponent[] {
  const out: MetaComponent[] = [];
  if (v.header.type === "text")
    out.push({ type: "header", format: "text", text: v.header.text });
  else if (v.header.type !== "none")
    out.push({ type: "header", format: v.header.type });
  out.push({
    type: "body",
    text: numberedBody(v.body, v.fields),
    examples: v.fields.map(sample),
  });
  if (v.footer) out.push({ type: "footer", text: v.footer });
  if (v.buttons.length)
    out.push({
      type: "buttons",
      buttons: v.buttons.map((b) =>
        b.type === "phone"
          ? { type: "phone" as const, text: b.text, phone: b.phone }
          : b.type === "quick_reply"
            ? { type: "quick_reply" as const, text: b.text }
            : b.suffixField
              ? {
                  type: "url" as const,
                  text: b.text,
                  url: b.url + "{{1}}",
                  example: b.url + sample(b.suffixField),
                }
              : { type: "url" as const, text: b.text, url: b.url },
      ),
    });
  return out;
}

/* ---------- storage ---------- */

type Auditor = WaTools["auditWrite"];
let auditor: Auditor | null = null;
/** template-routes.ts hands over the platform's audit writer when it mounts. */
export const useAuditor = (a: Auditor) => void (auditor = a);

const table = () => deps.tables.config;
const nowIso = () => deps.now().toISOString();

export async function loadTemplate(
  id: string,
): Promise<{ doc: TemplateDoc; version: number } | null> {
  if (!isTemplateId(id)) return null;
  const item = await deps.db.get(table(), WA_KEYS.template(id), "CURRENT");
  if (!item) return null;
  return { doc: item.value as TemplateDoc, version: Number(item.version) };
}

export async function loadTrail(id: string): Promise<TrailEntry[]> {
  const out: TrailEntry[] = [];
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(table(), WA_KEYS.template(id), {
      prefix: "TRAIL#",
      ...(cursor ? { cursor } : {}),
    });
    for (const i of page.items) out.push(i.entry as TrailEntry);
    cursor = page.cursor;
  } while (cursor);
  return out;
}

async function templateIds(): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await deps.db.query(table(), WA_KEYS.templates, {
      prefix: "T#",
      ...(cursor ? { cursor } : {}),
    });
    for (const i of page.items) ids.push(i.sk.slice(2));
    cursor = page.cursor;
  } while (cursor);
  return ids;
}

/** One write: CURRENT (if version), its snapshot, the trail rows, the audit row, any index rows. */
async function save(input: {
  doc: TemplateDoc;
  from: number;
  actor: string;
  action: string;
  detail: Record<string, unknown>;
  trail: Omit<TrailEntry, "at" | "by">[];
  extra?: Put[];
}): Promise<boolean> {
  if (!auditor) throw new Error("audit unavailable");
  const at = nowIso();
  const version = input.from + 1;
  const record = {
    value: input.doc,
    version,
    updatedBy: input.actor,
    updatedAt: at,
  };
  const pk = WA_KEYS.template(input.doc.id);
  return deps.db.transact([
    auditor({
      actor: input.actor,
      action: "whatsapp.template." + input.action,
      detail: {
        templateId: input.doc.id,
        name: input.doc.name,
        ...input.detail,
      },
    }),
    {
      table: table(),
      item: { pk, sk: "CURRENT", ...record },
      ifVersion: input.from,
    },
    {
      table: table(),
      item: { pk, sk: versionSk(version), ...record },
      ifNew: true,
    },
    ...input.trail.map(
      (t, i): Put => ({
        table: table(),
        item: {
          pk,
          // Same instant: the record version, then the row, keep the order.
          sk: `TRAIL#${at}#${versionSk(version)}#${String(i).padStart(2, "0")}`,
          entry: { at, by: input.actor, ...t },
        },
        ifNew: true,
      }),
    ),
    ...(input.extra ?? []),
  ]);
}

const nameRow = (
  metaName: string,
  templateId: string,
  version: number,
): Put => ({
  table: table(),
  item: { pk: WA_KEYS.templates, sk: `NAME#${metaName}`, templateId, version },
  ifNew: true,
});

/** For system writes (Meta's answers): re-read and retry on a version conflict. */
async function mutate(
  id: string,
  change: (
    doc: TemplateDoc,
  ) => Omit<Parameters<typeof save>[0], "doc" | "from"> | null,
): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const cur = await loadTemplate(id);
    if (!cur) return false;
    const doc = structuredClone(cur.doc);
    const plan = change(doc);
    if (!plan) return true;
    if (await save({ ...plan, doc, from: cur.version })) return true;
  }
  return false;
}

const latest = (doc: TemplateDoc) => doc.versions[doc.versions.length - 1]!;
const EDITABLE: TemplateOurStatus[] = ["draft", "rejected_by_admin"];
const AFTER_META: TemplateOurStatus[] = [
  "approved",
  "rejected_by_meta",
  "paused",
  "disabled",
];
const conflict = (): Fail =>
  fail(409, "version_conflict", "Someone changed this template. Reload it.");
const notFound = (): Fail =>
  fail(404, "not_found", "There is no such template.");

/* ---------- admin actions ---------- */

export async function createTemplate(
  userId: string,
  name: string,
  input: TemplateInput,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  const errors = validateInput(input, name);
  if (Object.keys(errors).length)
    return fail(400, "invalid", "Some fields need fixing.", { fields: errors });
  const at = nowIso();
  const id = "t_" + randomBytes(8).toString("hex");
  const doc: TemplateDoc = {
    id,
    name,
    createdBy: userId,
    createdAt: at,
    versions: [
      {
        templateId: id,
        version: 1,
        metaName: name,
        ...clean(input),
        status: "draft",
        madeBy: userId,
        madeAt: at,
      },
    ],
  };
  const ok = await save({
    doc,
    from: 0,
    actor: userId,
    action: "create",
    detail: { version: 1 },
    trail: [{ action: "created", version: 1, status: "draft" }],
    extra: [
      {
        table: table(),
        item: { pk: WA_KEYS.templates, sk: `T#${id}`, name },
        ifNew: true,
      },
      nameRow(name, id, 1),
    ],
  });
  if (!ok)
    return fail(
      409,
      "name_taken",
      "A template with this name already exists.",
      {
        fields: { name: "A template with this name already exists." },
      },
    );
  return { ok: true, doc, version: 1 };
}

/**
 * Change a template's content. A draft (or one an admin rejected) is changed in place, by its
 * maker only. One that has been to Meta gets a new draft version (W2.6); the approved one stays
 * in use until the new one is approved.
 */
export async function updateTemplate(
  userId: string,
  id: string,
  input: TemplateInput,
  expectedVersion: number,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  const cur = await loadTemplate(id);
  if (!cur) return notFound();
  if (cur.version !== expectedVersion) return conflict();
  const doc = structuredClone(cur.doc);
  if (doc.retiredAt)
    return fail(409, "retired", "This template is retired; it can't change.");
  const last = latest(doc);
  if (!EDITABLE.includes(last.status) && !AFTER_META.includes(last.status))
    return fail(
      409,
      "locked",
      "It is waiting for approval, so it can't be changed now.",
    );
  if (EDITABLE.includes(last.status) && last.madeBy !== userId)
    return fail(
      403,
      "not_maker",
      "Only the admin who made this draft can change it.",
    );
  const errors = validateInput(input, null);
  if (Object.keys(errors).length)
    return fail(400, "invalid", "Some fields need fixing.", { fields: errors });
  return EDITABLE.includes(last.status)
    ? editInPlace(userId, doc, cur.version, input)
    : addVersion(userId, doc, cur.version, input);
}

async function editInPlace(
  userId: string,
  doc: TemplateDoc,
  from: number,
  input: TemplateInput,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  const last = latest(doc);
  const next: StoredVersion = {
    templateId: doc.id,
    version: last.version,
    metaName: last.metaName,
    ...clean(input),
    status: "draft",
    madeBy: userId,
    madeAt: nowIso(),
  };
  doc.versions[doc.versions.length - 1] = next;
  const ok = await save({
    doc,
    from,
    actor: userId,
    action: "edit",
    detail: { version: last.version },
    trail: [{ action: "edited", version: last.version, status: "draft" }],
  });
  return ok ? { ok: true, doc, version: from + 1 } : conflict();
}

async function addVersion(
  userId: string,
  doc: TemplateDoc,
  from: number,
  input: TemplateInput,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  const n = latest(doc).version + 1;
  const metaName = `${doc.name}_v${n}`;
  doc.versions.push({
    templateId: doc.id,
    version: n,
    metaName,
    ...clean(input),
    status: "draft",
    madeBy: userId,
    madeAt: nowIso(),
  });
  const ok = await save({
    doc,
    from,
    actor: userId,
    action: "new_version",
    detail: { version: n, metaName },
    trail: [{ action: "new_version", version: n, status: "draft" }],
    extra: [nameRow(metaName, doc.id, n)],
  });
  if (ok) return { ok: true, doc, version: from + 1 };
  const taken = await deps.db.get(
    table(),
    WA_KEYS.templates,
    `NAME#${metaName}`,
  );
  return taken
    ? fail(
        409,
        "name_taken",
        `Another template already uses the name ${metaName}.`,
      )
    : conflict();
}

/** A new draft version copying the latest one, for an approved, rejected, paused or disabled template. */
export async function newVersion(
  userId: string,
  id: string,
  expectedVersion: number,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  const cur = await loadTemplate(id);
  if (!cur) return notFound();
  if (cur.version !== expectedVersion) return conflict();
  const doc = structuredClone(cur.doc);
  if (doc.retiredAt)
    return fail(409, "retired", "This template is retired; it can't change.");
  const last = latest(doc);
  if (!AFTER_META.includes(last.status))
    return fail(
      409,
      "not_after_meta",
      "A new version starts from one Meta has answered; edit the current draft instead.",
    );
  return addVersion(userId, doc, cur.version, contentOf(last));
}

export async function submitTemplate(
  userId: string,
  id: string,
  expectedVersion: number,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  const cur = await loadTemplate(id);
  if (!cur) return notFound();
  if (cur.version !== expectedVersion) return conflict();
  const doc = structuredClone(cur.doc);
  const last = latest(doc);
  if (doc.retiredAt || last.status !== "draft")
    return fail(409, "not_draft", "Only a draft can be sent for approval.");
  if (last.madeBy !== userId)
    return fail(
      403,
      "not_maker",
      "Only the admin who made this draft can send it for approval.",
    );
  const errors = validateInput(contentOf(last), null);
  if (Object.keys(errors).length)
    return fail(400, "invalid", "Some fields need fixing.", { fields: errors });
  last.status = "awaiting_admin";
  delete last.submitError;
  const ok = await save({
    doc,
    from: cur.version,
    actor: userId,
    action: "submit",
    detail: { version: last.version },
    trail: [
      { action: "submitted", version: last.version, status: "awaiting_admin" },
    ],
  });
  return ok ? { ok: true, doc, version: cur.version + 1 } : conflict();
}

/**
 * Approval (W2.4): any admin, the maker included (owner decision 7 Dec 2026), approves or rejects. Approval sends it to Meta (W2.5).
 * The claim (status with_meta) is written before Meta is called, so two approvers can't both
 * submit; if Meta refuses or can't be reached, the version goes back to awaiting_admin with the
 * reason code, and an admin who is not the maker can approve again to retry.
 */
export async function decideTemplate(
  userId: string,
  id: string,
  expectedVersion: number,
  decision: "approve" | "reject",
  comment: string | undefined,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  const cur = await loadTemplate(id);
  if (!cur) return notFound();
  if (cur.version !== expectedVersion) return conflict();
  const doc = structuredClone(cur.doc);
  const last = latest(doc);
  if (doc.retiredAt || last.status !== "awaiting_admin")
    return fail(
      409,
      "not_awaiting",
      "It is not waiting for an admin's approval.",
    );
  // Owner decision 7 Dec 2026: one admin is enough; the maker may approve their own template.
  const text = comment?.trim() ?? "";
  if (text.length > LIMITS.comment)
    return fail(400, "invalid", "Some fields need fixing.", {
      fields: { comment: tooLong("The comment", text.length, LIMITS.comment) },
    });
  if (decision === "reject" && !text)
    return fail(400, "invalid", "Some fields need fixing.", {
      fields: { comment: "Say why it is rejected, so its maker can fix it." },
    });
  last.decidedBy = userId;
  last.decidedAt = nowIso();
  if (text) last.decisionComment = text;
  else delete last.decisionComment;
  delete last.submitError;
  last.status = decision === "approve" ? "with_meta" : "rejected_by_admin";
  const claimed = await save({
    doc,
    from: cur.version,
    actor: userId,
    action: decision,
    detail: { version: last.version, comment: !!text },
    trail: [
      {
        action: decision === "approve" ? "approved" : "rejected",
        version: last.version,
        status: last.status,
        ...(text ? { comment: text } : {}),
      },
    ],
  });
  if (!claimed) return conflict();
  if (decision === "reject") return { ok: true, doc, version: cur.version + 1 };
  return sendToMeta(userId, doc.id, last);
}

async function sendToMeta(
  userId: string,
  id: string,
  v: StoredVersion,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  let created: { id: string; status: MetaTemplateStatus } | null = null;
  let reason = "meta_unreachable";
  try {
    created = await wa.connector.createTemplate({
      name: v.metaName,
      language: v.language,
      category: v.category,
      components: metaComponents(v),
    });
  } catch (e) {
    if (e instanceof WaError) reason = e.code;
  }
  if (!created) {
    await mutate(id, (doc) => {
      const x = doc.versions.find((y) => y.version === v.version);
      if (!x || x.status !== "with_meta" || x.metaId) return null;
      x.status = "awaiting_admin";
      x.submitError = reason;
      delete x.decidedBy;
      delete x.decidedAt;
      delete x.decisionComment;
      return {
        actor: userId,
        action: "meta_submit_failed",
        detail: { version: v.version, reason },
        trail: [
          {
            action: "meta_submit_failed",
            version: v.version,
            status: "awaiting_admin",
            reason,
          },
        ],
      };
    });
    return fail(
      502,
      "meta_submit_failed",
      "Meta did not take it (" +
        reason +
        "). It is still waiting for approval; approve again to retry.",
      { reason },
    );
  }
  const metaId = created.id;
  await mutate(id, (doc) => {
    const x = doc.versions.find((y) => y.version === v.version);
    if (!x) return null;
    x.metaId = metaId;
    // A webhook that arrived first (matched by name) already set Meta's word: keep it.
    const extra = x.metaStatus
      ? []
      : applyStatus(doc, x, created.status, undefined);
    return {
      actor: userId,
      action: "sent_to_meta",
      detail: { version: v.version, metaId },
      trail: [
        {
          action: "sent_to_meta",
          version: v.version,
          status: x.status,
        },
        ...extra,
      ],
      extra: [
        {
          table: table(),
          item: {
            pk: WA_KEYS.templates,
            sk: `META#${metaId}`,
            templateId: id,
            version: v.version,
          },
        },
      ],
    };
  });
  const after = await loadTemplate(id);
  return after
    ? { ok: true, doc: after.doc, version: after.version }
    : notFound();
}

/* ---------- Meta's answers (W2.5) ---------- */

const OUR_STATUS: Partial<Record<MetaTemplateStatus, TemplateOurStatus>> = {
  APPROVED: "approved",
  REINSTATED: "approved",
  REJECTED: "rejected_by_meta",
  PAUSED: "paused",
  DISABLED: "disabled",
  PENDING_DELETION: "disabled",
  DELETED: "disabled",
  PENDING: "with_meta",
  IN_APPEAL: "with_meta",
};
const plainReason = (reason: string | undefined) => {
  const r = (reason ?? "").replace(/[^A-Za-z0-9_ .,:()-]/g, "").slice(0, 120);
  return r && r !== "NONE" ? r : undefined;
};

/**
 * Applies Meta's status to a version in `doc` (mutating it). Returns extra trail rows (older
 * approved versions superseded when a newer one is approved). Retired versions keep their status.
 */
function applyStatus(
  doc: TemplateDoc,
  v: StoredVersion,
  status: MetaTemplateStatus,
  reason: string | undefined,
): Omit<TrailEntry, "at" | "by">[] {
  v.metaStatus = status;
  const why = plainReason(reason);
  if (status === "REJECTED" && why) v.metaReason = why;
  else if (status !== "REJECTED") delete v.metaReason;
  if (v.status === "retired" || doc.retiredAt) return [];
  const ours = OUR_STATUS[status];
  if (!ours) return [];
  // Approved needs an admin's approval first (the maker's own counts, owner decision 7 Dec 2026).
  if (ours === "approved" && !v.decidedBy) return [];
  v.status = ours;
  if (ours !== "approved") return [];
  const extra: Omit<TrailEntry, "at" | "by">[] = [];
  for (const older of doc.versions)
    if (older.version < v.version && older.status === "approved") {
      older.status = "retired";
      extra.push({
        action: "superseded",
        version: older.version,
        status: "retired",
      });
    }
  return extra;
}

async function findVersion(event: {
  metaId?: string;
  metaName?: string;
}): Promise<{ templateId: string; version: number } | null> {
  const row =
    (event.metaId &&
      (await deps.db.get(
        table(),
        WA_KEYS.templates,
        `META#${event.metaId}`,
      ))) ||
    (event.metaName &&
      (await deps.db.get(
        table(),
        WA_KEYS.templates,
        `NAME#${event.metaName}`,
      )));
  if (!row) return null;
  return { templateId: String(row.templateId), version: Number(row.version) };
}

export async function onMetaStatus(
  event: {
    metaId?: string;
    metaName?: string;
    status: MetaTemplateStatus;
    reason?: string;
  },
  actor = "meta",
): Promise<void> {
  const at = await findVersion(event);
  if (!at) return;
  await mutate(at.templateId, (doc) => {
    const v = doc.versions.find((x) => x.version === at.version);
    // Only a version that has been sent to Meta takes Meta's word.
    if (!v || (!v.metaId && v.status !== "with_meta")) return null;
    if (event.metaId && v.metaId && v.metaId !== event.metaId) return null;
    const before = JSON.stringify([v.status, v.metaStatus, v.metaReason]);
    const extra = applyStatus(doc, v, event.status, event.reason);
    if (JSON.stringify([v.status, v.metaStatus, v.metaReason]) === before)
      return null;
    return {
      actor,
      action: "meta_status",
      detail: { version: v.version, metaStatus: event.status },
      trail: [
        {
          action: "meta_status",
          version: v.version,
          status: v.status,
          ...(v.metaReason && event.status === "REJECTED"
            ? { reason: v.metaReason }
            : {}),
        },
        ...extra,
      ],
    };
  });
}

export async function onMetaQuality(
  event: { metaId?: string; metaName?: string; quality: MetaQuality },
  actor = "meta",
): Promise<void> {
  const at = await findVersion(event);
  if (!at) return;
  await mutate(at.templateId, (doc) => {
    const v = doc.versions.find((x) => x.version === at.version);
    if (!v || !v.metaId || v.quality === event.quality) return null;
    v.quality = event.quality;
    return {
      actor,
      action: "meta_quality",
      detail: { version: v.version, quality: event.quality },
      trail: [
        { action: "meta_quality", version: v.version, reason: event.quality },
      ],
    };
  });
}

/** The manual backup to the webhook: asks Meta for every live version's status and quality. */
export async function refreshTemplate(
  userId: string,
  id: string,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  const cur = await loadTemplate(id);
  if (!cur) return notFound();
  const asked = cur.doc.versions.filter(
    (v) => v.metaId && v.status !== "retired",
  );
  if (!asked.length)
    return fail(
      409,
      "not_with_meta",
      "Meta has not been sent this template yet.",
    );
  for (const v of asked) {
    let answer: Awaited<ReturnType<typeof wa.connector.getTemplateStatus>>;
    try {
      answer = await wa.connector.getTemplateStatus(v.metaId!);
    } catch (e) {
      const reason = e instanceof WaError ? e.code : "meta_unreachable";
      return fail(
        502,
        "meta_unavailable",
        "Meta could not be asked (" + reason + ").",
        {
          reason,
        },
      );
    }
    await onMetaStatus(
      {
        metaId: v.metaId!,
        status: answer.status,
        ...(answer.reason ? { reason: answer.reason } : {}),
      },
      userId,
    );
    if (answer.quality)
      await onMetaQuality(
        { metaId: v.metaId!, quality: answer.quality },
        userId,
      );
  }
  const after = await loadTemplate(id);
  return after
    ? { ok: true, doc: after.doc, version: after.version }
    : notFound();
}

/** Retired: no version can be chosen for a send again (W2.6). */
export async function retireTemplate(
  userId: string,
  id: string,
  expectedVersion: number,
): Promise<Result<{ doc: TemplateDoc; version: number }>> {
  const cur = await loadTemplate(id);
  if (!cur) return notFound();
  if (cur.version !== expectedVersion) return conflict();
  const doc = structuredClone(cur.doc);
  if (doc.retiredAt)
    return fail(409, "retired", "This template is already retired.");
  doc.retiredAt = nowIso();
  doc.retiredBy = userId;
  for (const v of doc.versions)
    if (v.status !== "rejected_by_admin" && v.status !== "rejected_by_meta")
      v.status = "retired";
  const ok = await save({
    doc,
    from: cur.version,
    actor: userId,
    action: "retire",
    detail: { version: latest(doc).version },
    trail: [
      { action: "retired", version: latest(doc).version, status: "retired" },
    ],
  });
  return ok ? { ok: true, doc, version: cur.version + 1 } : conflict();
}

/* ---------- reads (W2.7) and the hooks other lanes use ---------- */

/** The template's status as one word: retired, else its latest version's. */
export const templateStatus = (doc: TemplateDoc): TemplateOurStatus =>
  doc.retiredAt ? "retired" : latest(doc).status;

const strip = (v: StoredVersion): TemplateVersion => {
  const { submitError: _drop, ...rest } = v;
  void _drop;
  return rest;
};

/** The version a send may use: admin- and Meta-approved, not retired; else null. */
export async function sendable(id: string): Promise<TemplateVersion | null> {
  const cur = await loadTemplate(id);
  if (!cur || cur.doc.retiredAt) return null;
  const live = [...cur.doc.versions]
    .reverse()
    .find((v) => v.status === "approved" && !!v.metaId && !!v.decidedBy);
  return live ? strip(live) : null;
}

export type TemplateSummary = {
  id: string;
  name: string;
  version: number;
  metaName: string;
  category: TemplateCategory;
  language: string;
  status: TemplateOurStatus;
  metaStatus: MetaTemplateStatus | null;
  metaReason: string | null;
  quality: MetaQuality | null;
  liveVersion: number | null;
  updatedAt: string;
  updatedBy: string;
};

export async function listTemplates(
  status?: TemplateOurStatus,
): Promise<TemplateSummary[]> {
  const out: TemplateSummary[] = [];
  for (const id of await templateIds()) {
    const item = await deps.db.get(table(), WA_KEYS.template(id), "CURRENT");
    if (!item) continue;
    const doc = item.value as TemplateDoc;
    const last = latest(doc);
    const s = templateStatus(doc);
    if (status && s !== status) continue;
    const live = doc.retiredAt
      ? undefined
      : [...doc.versions].reverse().find((v) => v.status === "approved");
    out.push({
      id,
      name: doc.name,
      version: last.version,
      metaName: last.metaName,
      category: last.category,
      language: last.language,
      status: s,
      metaStatus: last.metaStatus ?? null,
      metaReason: last.metaReason ?? null,
      quality: (live ?? last).quality ?? null,
      liveVersion: live?.version ?? null,
      updatedAt: String(item.updatedAt ?? ""),
      updatedBy: String(item.updatedBy ?? ""),
    });
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export async function countsByStatus(): Promise<
  Partial<Record<TemplateOurStatus, number>>
> {
  const counts: Partial<Record<TemplateOurStatus, number>> = {};
  for (const t of await listTemplates())
    counts[t.status] = (counts[t.status] ?? 0) + 1;
  return counts;
}

/** What this admin may do with the template now; the server checks again on every action. */
export function permissions(doc: TemplateDoc, userId: string) {
  const last = latest(doc);
  const live = !doc.retiredAt;
  return {
    canEdit:
      live &&
      ((EDITABLE.includes(last.status) && last.madeBy === userId) ||
        AFTER_META.includes(last.status)),
    canSubmit: live && last.status === "draft" && last.madeBy === userId,
    canDecide: live && last.status === "awaiting_admin",
    isMaker: last.madeBy === userId,
    canNewVersion: live && AFTER_META.includes(last.status),
    canRefresh: doc.versions.some((v) => v.metaId && v.status !== "retired"),
    canRetire: live,
  };
}

export { CATALOGUE, SUFFIX_FIELDS, linkBase };
