/**
 * Synthetic staff WhatsApp for lane am-staff-wa: the ledger fixture (real Ledger, memoryDb), the fake Meta
 * connector behind a send path that keeps sendWhatsApp's rules (switch, consent, one outcome per request
 * key), a recorded free-text sender, a recorded email channel and fakes for am-worklist's two deps.
 * Invented ids and synthetic staff numbers only; no patient data.
 */
import type {
  ChannelPreference,
  Notice,
  StaffTemplate,
  WorklistItem,
  WorklistReply,
} from "../../apps/api/src/action/contracts.js";
import {
  staffWhatsApp,
  type StaffWaDeps,
} from "../../apps/api/src/action/notify/whatsapp.js";
import {
  handleStaffInbound,
  type StaffInbound,
  type StaffReplyDeps,
} from "../../apps/api/src/action/notify/staff-replies.js";
import { fakeMeta } from "../../apps/api/src/octa/whatsapp/fake-meta.js";
import type {
  SendOutcome,
  TemplateButton,
  TemplateVersion,
} from "../../apps/api/src/octa/whatsapp/types.js";
import { ledgerFixture } from "./ledger-fixture.js";
import { PRINCIPALS } from "./principals.js";

export const STAFF_TEMPLATE_FIELDS: Record<StaffTemplate, string[]> = {
  new_action: ["action.summary", "action.unit", "action.due"],
  reminder: ["action.summary", "action.unit", "action.due"],
  verification_request: ["action.summary", "action.unit", "action.due"],
  daily_worklist: ["worklist.count", "worklist.day"],
};

const tpl = (t: StaffTemplate): TemplateVersion => ({
  templateId: `tpl-${t}`,
  version: 1,
  metaName: `staff_${t}`,
  language: "en",
  category: "utility",
  header: { type: "none" },
  body: "synthetic",
  buttons: [],
  fields: STAFF_TEMPLATE_FIELDS[t],
  status: "approved",
  metaStatus: "APPROVED",
  madeBy: "u-admin",
  madeAt: "2026-11-30T00:00:00Z",
});

export function staffFixture() {
  const f = ledgerFixture();
  const meta = fakeMeta();
  const ids = Object.values(PRINCIPALS).map((p) => p.userId);
  /** Synthetic staff numbers: +9198000000NN by position. */
  const phoneOf = (userId: string) =>
    `+9198000000${String(ids.indexOf(userId) + 10).padStart(2, "0")}`;
  const channel = new Map<string, ChannelPreference>();
  const consent = new Map<string, string>(); // userId → "ok" | refusal code
  const state = { switchOn: true, sendTextOk: true, emailOn: true };
  const overrides: Record<string, number | string> = {};
  const outcomes = new Map<string, SendOutcome>();
  const texts: { userId: string; body: string; buttons?: unknown }[] = [];
  // --- am-wa-push --- buttons per staff template (C3) and the payloads each template send carried
  const templateButtons = new Map<StaffTemplate, TemplateButton[]>();
  const payloads: { template: string; payloads: string[] | null }[] = [];
  // --- end am-wa-push ---
  const emails: Notice[] = [];
  const replies: WorklistReply[] = [];
  const items: WorklistItem[] = [];
  let n = 0;

  const deps: StaffWaDeps = {
    db: f.db,
    table: f.table,
    now: f.now,
    settings: {
      get: async (key, unitKey, day) =>
        overrides[key] !== undefined
          ? { value: overrides[key]!, version: 1 }
          : f.settings.get(key, unitKey, day),
    },
    person: async (userId) =>
      ids.includes(userId)
        ? { userId, channel: channel.get(userId) ?? "whatsapp" }
        : null,
    async sendTemplate(r) {
      if (!state.switchOn)
        return { status: "switched_off", reasonCode: "switched_off" };
      const prior = outcomes.get(r.requestKey);
      if (prior) return prior;
      const c = consent.get(r.userId) ?? "ok";
      let out: SendOutcome;
      if (c !== "ok") out = { status: "refused", reasonCode: c };
      else {
        const t = (Object.keys(STAFF_TEMPLATE_FIELDS) as StaffTemplate[])
          .map(tpl)
          .find((x) => x.templateId === r.templateId)!;
        const { messageId } = await meta.connector.sendTemplate({
          to: phoneOf(r.userId),
          template: { name: t.metaName, language: "en" },
          params: t.fields.map((k) => r.values[k]!),
          requestKey: r.requestKey,
        });
        out = { status: "sent", messageId, deliveryId: `d-${++n}` };
        payloads.push({
          template: t.metaName,
          payloads: r.quickReplyPayloads ?? null,
        });
      }
      outcomes.set(r.requestKey, out);
      return out;
    },
    templateFor: async (t) => ({
      ...tpl(t),
      buttons: templateButtons.get(t) ?? [],
    }),
    async sendText(r) {
      if (!state.sendTextOk)
        return { status: "refused", reasonCode: "session_text_not_built" };
      texts.push({
        userId: r.userId,
        body: r.body,
        ...(r.buttons ? { buttons: r.buttons } : {}),
      });
      return {
        status: "sent",
        messageId: `wamid.text.${++n}`,
        deliveryId: `d-${n}`,
      };
    },
    sendingOn: async () => state.switchOn,
    email: async (notice) => {
      if (!state.emailOn)
        return {
          delivered: [],
          failed: [{ channel: "email", reason: "email_switched_off" }],
        };
      emails.push(notice);
      return { delivered: ["email"], failed: [] };
    },
    actionFacts: async (id) => {
      const a = await f.ledger.store.get(id);
      return a ? { unit: a.unitKey, due: a.dueDate } : null;
    },
  };
  const wa = staffWhatsApp(deps);

  const replyDeps: StaffReplyDeps = {
    wa,
    settings: deps.settings,
    now: f.now,
    userByPhone: async (e164) => ids.find((id) => phoneOf(id) === e164) ?? null,
    principal: async (id) =>
      Object.values(PRINCIPALS).find((p) => p.userId === id) ?? null,
    tools: async () => f,
    openItems: async (slmId) =>
      items.filter(
        (i) => i.slmId === slmId && ["sent", "queued"].includes(i.status),
      ),
    worklistSink: async (r) => {
      replies.push(r);
      const item = items.find((i) => i.id === r.itemId);
      if (!item)
        return {
          ok: false,
          reason: "not_found",
          message: "Not on your list.",
        };
      item.status = "replied";
      item.code = r.code;
      return { ok: true, result: item, auditId: `w-${r.itemId}` };
    },
  };
  let inN = 0;
  const inbound = (
    userId: string,
    over: Partial<StaffInbound> & { text?: string },
  ) =>
    handleStaffInbound(replyDeps, {
      from: phoneOf(userId),
      messageId: over.messageId ?? `wamid.in.${++inN}`,
      at: f.now().toISOString(),
      type: over.button ? "button" : "text",
      ...over,
    });

  const item = (over: Partial<WorklistItem>): WorklistItem => {
    const i: WorklistItem = {
      id: `W-${items.length + 1}`,
      slmId: "SLM-B",
      unitKey: "syn-north",
      day: "2026-12-01",
      crmLeadId: `L-${1001 + items.length}`,
      department: "Cardiology",
      doctor: "Dr Synthetic",
      advisedService: "Angioplasty",
      daysSinceContact: 2,
      rank: items.length + 1,
      status: "sent",
      firstListedOn: "2026-12-01",
      version: 1,
      ...over,
    };
    items.push(i);
    return i;
  };

  return {
    f,
    meta,
    wa,
    deps,
    state,
    channel,
    consent,
    overrides,
    texts,
    templateButtons,
    payloads,
    emails,
    replies,
    items,
    item,
    inbound,
    replyDeps,
    phoneOf,
    advance: (ms: number) => {
      f.clock.ms += ms;
    },
  };
}
export type StaffFixture = ReturnType<typeof staffFixture>;
