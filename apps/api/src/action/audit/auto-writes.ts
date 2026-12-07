/**
 * Automatic CRM writes (lane am-audit-rules; US-4.13, US-4.14, US-4.15).
 *
 * Only two writes are ever made without a person's preview and confirm:
 *  - a call task for the SLM an approved journey hands a patient to (US-4.13), linked to the worklist item;
 *  - the follow-up date from the lead's own SLM's "call back on <day>" reply (US-4.14), read back by the adapter.
 *
 * Every other automatic request is refused before it reaches the adapter (US-4.15): a person's request, any
 * other change type, a journey that is not approved, a reply that is not the lead's own SLM's, extra fields,
 * or a source switched off in settings. Each attempt, allowed or refused, leaves a locked-record entry.
 * Requests carry ids and days only: never a patient name, phone or UHID.
 */
import type {
  CrmAdapter,
  CrmChangeRequest,
  CrmChangeResult,
  CrmChangeType,
  LockedRecord,
  WorklistItem,
} from "../contracts.js";
import type { SettingsReader } from "../detection/settings-reader.js";
import { isDay } from "../settings/calendar.js";
import { recordSafely } from "./locked-record.js";
import { AUDIT_KEYS } from "./settings-defs.js";

type Source = "journey" | "slm_reply";

/** The one change type each automatic source may make, its switch and the fields it may carry. */
export const AUTOMATIC_WRITES: Record<
  Source,
  { type: CrmChangeType; setting: string; fields: readonly string[] }
> = {
  journey: {
    type: "create_call_task",
    setting: AUDIT_KEYS.journeyCallTask,
    fields: ["toSlm", "due", "worklistItemId"],
  },
  slm_reply: {
    type: "set_follow_up",
    setting: AUDIT_KEYS.slmFollowUp,
    fields: ["followUpOn"],
  },
};

/** Journeys as am-journey-engine knows them: only an approved one may hand off. */
export interface JourneyBook {
  isApproved(journeyId: string): Promise<boolean>;
}

export type AutoWriteDeps = {
  crm: CrmAdapter;
  settings: SettingsReader;
  journeys: JourneyBook;
  /** A worklist item by id (am-worklist's store). */
  worklistItem: (id: string) => Promise<WorklistItem | null>;
  lockedRecord?: LockedRecord;
  now: () => Date;
  log?: (e: Record<string, unknown>) => void;
};

/** A journey handing a patient's lead to an SLM (what am-journey-engine calls). */
export type JourneyHandOff = {
  journeyId: string;
  unitKey: string;
  crmLeadId: string;
  slmId: string;
  worklistItemId: string;
  /** The call task's due day (YYYY-MM-DD). */
  due: string;
};

const refused = (reason: string): CrmChangeResult => ({
  status: "refused",
  route: null,
  reason,
});

export function automaticWrites(d: AutoWriteDeps) {
  const log = d.log ?? ((e) => console.log(JSON.stringify(e)));
  const record = recordSafely(d.lockedRecord, log);

  /** null = allowed; otherwise the refusal code. */
  async function check(r: CrmChangeRequest): Promise<string | null> {
    if (r.requester.kind !== "automatic") return "not_automatic";
    const rule = AUTOMATIC_WRITES[r.requester.source];
    if (!rule) return "source_not_allowed";
    if (r.type !== rule.type) return "type_not_allowed_for_source";
    const sw = await d.settings.get(rule.setting, null);
    if (sw?.value !== "on") return "source_switched_off";
    if (!r.crmLeadId) return "lead_required";
    const keys = Object.keys(r.fields);
    if (
      keys.some((k) => !rule.fields.includes(k)) ||
      rule.fields.some((k) => !r.fields[k])
    )
      return "fields_not_allowed";
    const ref = r.requester.ref;
    if (r.requester.source === "journey") {
      if (!(await d.journeys.isApproved(ref))) return "journey_not_approved";
      if (!isDay(r.fields.due!)) return "fields_not_allowed";
      const it = await d.worklistItem(r.fields.worklistItemId!);
      if (
        !it ||
        it.slmId !== r.fields.toSlm ||
        it.crmLeadId !== r.crmLeadId ||
        it.unitKey !== r.unitKey
      )
        return "not_the_items_slm";
      return null;
    }
    // slm_reply: the reply sink only takes a reply from the item's own SLM; the stored reply proves it.
    const it = await d.worklistItem(ref);
    if (
      !it ||
      it.code !== "call_back" ||
      it.callbackOn !== r.fields.followUpOn ||
      it.crmLeadId !== r.crmLeadId ||
      it.unitKey !== r.unitKey
    )
      return "not_own_slm_reply";
    return null;
  }

  /** Every automatic request goes through here: checked, then the adapter, then the locked record. */
  async function apply(r: CrmChangeRequest): Promise<CrmChangeResult> {
    const why = await check(r);
    const result = why ? refused(why) : await d.crm.apply(r);
    await record({
      at: d.now().toISOString(),
      kind: "write",
      actor:
        r.requester.kind === "automatic"
          ? `system:${r.requester.source}`
          : r.requester.userId,
      ref: `crm:${r.type}:${r.crmLeadId ?? "-"}`,
      detail: {
        automatic: true,
        source: r.requester.kind === "automatic" ? r.requester.source : null,
        sourceRef: r.requester.kind === "automatic" ? r.requester.ref : null,
        unit: r.unitKey,
        status: result.status,
        route: result.route,
        reason: result.reason ?? null,
        retryKey: r.retryKey,
      },
    });
    log({
      event: "crm_automatic_write",
      type: r.type,
      unit: r.unitKey,
      status: result.status,
      ...(why ? { refused: why } : {}),
    });
    return result;
  }

  /** US-4.13: the hand-off creates the SLM's call task, linked to the worklist item. */
  function handOff(h: JourneyHandOff): Promise<CrmChangeResult> {
    return apply({
      type: "create_call_task",
      unitKey: h.unitKey,
      crmLeadId: h.crmLeadId,
      fields: {
        toSlm: h.slmId,
        due: h.due,
        worklistItemId: h.worklistItemId,
      },
      requester: { kind: "automatic", source: "journey", ref: h.journeyId },
      retryKey: `journey:${h.journeyId}:${h.worklistItemId}`,
    });
  }

  /** US-4.14: a saved call-back reply sets the follow-up date; the adapter reads it back. */
  function followUpFromReply(item: WorklistItem): Promise<CrmChangeResult> {
    return apply({
      type: "set_follow_up",
      unitKey: item.unitKey,
      crmLeadId: item.crmLeadId,
      fields: { followUpOn: item.callbackOn ?? "" },
      requester: { kind: "automatic", source: "slm_reply", ref: item.id },
      retryKey: `slm_reply:${item.id}:v${item.version}`,
    });
  }

  return { check, apply, handOff, followUpFromReply };
}
export type AutomaticWrites = ReturnType<typeof automaticWrites>;
