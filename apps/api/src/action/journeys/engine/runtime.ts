/**
 * Production wiring for the journey engine (lane am-journey-engine). Loaded only when a journey tool, route,
 * webhook reply or the scheduled job first needs it. Installing the channels reads nothing (the wiring test
 * loads it); deps load on first use.
 *
 * - The patient channel is OCTA's WhatsApp integration, which is not connected yet: until it is, and while
 *   `whatsappSendingOn()` is off (until DEPLOY.md), every patient send is refused, so nothing reaches a patient.
 *   For UAT (lane am-wa-push), while `whatsapp.test_patients` has entries, patient sends go through our own
 *   WhatsApp number to the mapped test users only; every other patient ID is refused (`not_a_test_patient`).
 * - Hand-offs: the lead from cc_ai, the SLM from Command Center's users, the worklist item, then
 *   am-audit-rules' automatic CRM call task through wiring.ts (route manual by default: a ticket, no OCTA change).
 * - Approved templates: the platform's sendable WhatsApp templates by Meta name.
 */
import { OptOutRegister } from "../optout.js";
import { patientSender, type PatientChannel } from "../journey-send.js";
import { JOURNEY_KEYS } from "../settings-defs.js";
import type { ToolsDeps } from "../../tools/deps.js";
import { StaffStore } from "../../notify/staff-store.js";
import { staffNumber } from "../../notify/staff-settings.js";
import { istDay } from "../../settings/calendar.js";
import { loadSlms } from "../../worklist/run.js";
import { ccAiConfig, redshiftData } from "../../../talk/cc-ai.js";
import { waHooks } from "../../../octa/whatsapp/hooks.js";
import { whatsappSendingOn } from "../../../octa/whatsapp/switch.js";
import { staffHooks } from "../../../octa/whatsapp/webhook.js";
import type { SendOutcome, SendRequest } from "../../../octa/whatsapp/types.js";
// --- am-wa-push --- the UAT test-patient channel
import {
  chooseChannel,
  testPatientChannel,
  type TestPatientMap,
} from "../uat-channel.js";
import {
  WA_PUSH_KEYS,
  parsePairs,
  waPushSetting,
} from "../../notify/wa-push-settings.js";
// --- end am-wa-push ---
import { journeyEngine, type JourneyEngine } from "./engine.js";
// --- am-journey-gaps ---
import type { JourneyTemplate } from "./library.js";
// --- end am-journey-gaps ---
import { chainPatientInbound } from "./inbound-hook.js";
import { sqlLeadLookup, worklistHandOff, type LeadLookup } from "./handoff.js";
import { audiencePort, conversionPort } from "./tools.js";

/** OCTA's patient integration is not connected: every send is refused (nothing reaches a patient). */
export const notConnectedPatientChannel: PatientChannel = async () => {
  if (!(await whatsappSendingOn()))
    return { status: "refused", reasonCode: "switched_off" };
  return { status: "refused", reasonCode: "patient_channel_not_connected" };
};

// --- am-wa-push ---
/** The test-patient map from settings; empty (the normal channel) when unset or unreadable. */
export function testPatientMap(
  d: Pick<ToolsDeps, "settings">,
): () => Promise<TestPatientMap> {
  return async () => {
    try {
      return (
        parsePairs(
          await waPushSetting(d.settings, WA_PUSH_KEYS.testPatients),
        ) ?? []
      );
    } catch {
      return [];
    }
  };
}

/** The sendable template with this Meta name (the latest version), or null. */
export async function sendableByName(metaName: string) {
  const hit = (await waHooks.templates.listSendable())
    .filter((t) => t.metaName === metaName)
    .sort((a, b) => b.version - a.version)[0];
  return hit ? waHooks.templates.sendable(hit.templateId) : null;
}

/**
 * Owner rule (7 Dec 2026): no message reaches any patient except the registered test patients. With no
 * test-patient map (empty, unset or unreadable) every patient send is refused here, in code: it never falls
 * back to another channel, so neither clearing the setting nor connecting OCTA's channel can reach a real
 * patient. Lifting this needs a deliberate code change and the owner's approval.
 */
export const testPatientsOnlyChannel: PatientChannel = async () => ({
  status: "refused",
  reasonCode: "test_patients_only",
});

/** Production's patient channel: test patients only (the map's users' own numbers); everyone else refused. */
export function productionPatientChannel(
  d: Pick<ToolsDeps, "settings">,
): PatientChannel {
  const mapping = testPatientMap(d);
  return chooseChannel(
    mapping,
    testPatientChannel({
      mapping,
      sendTemplate: (r) => waHooks.send(r),
      sendText: (r) => waHooks.sendText(r),
      templateByName: sendableByName,
    }),
    testPatientsOnlyChannel,
  );
}
// --- end am-wa-push ---

// --- am-journey-gaps --- the WhatsApp templates store as the journey pages see it (wording and status only)
/** Every template in the store: the version a send would use (else the latest), its status and quality. */
export async function storeTemplates(): Promise<JourneyTemplate[]> {
  const { listTemplates, loadTemplate } = await import(
    "../../../octa/whatsapp/templates.js"
  );
  const out: JourneyTemplate[] = [];
  for (const t of await listTemplates()) {
    const cur = await loadTemplate(t.id);
    if (!cur) continue;
    const live = cur.doc.retiredAt
      ? undefined
      : [...cur.doc.versions]
          .reverse()
          .find((v) => v.status === "approved" && !!v.metaId && !!v.decidedBy);
    const v = live ?? cur.doc.versions[cur.doc.versions.length - 1]!;
    out.push({
      metaName: v.metaName,
      language: v.language,
      category: v.category,
      status: t.status,
      metaStatus: t.metaStatus,
      quality: t.quality,
      sendable: !!live,
      body: v.body,
      fields: v.fields,
      buttons: v.buttons.map((b) => ({ type: b.type, text: b.text })),
    });
  }
  return out;
}
// --- end am-journey-gaps ---

function lookup(): LeadLookup {
  const c = ccAiConfig(process.env);
  return c
    ? sqlLeadLookup(redshiftData(c, undefined, 120_000).run)
    : async () => null;
}

export function senderFor(d: ToolsDeps, channel: PatientChannel) {
  const staff = new StaffStore(d.db, d.table, d.now);
  const register = new OptOutRegister(d.db, d.table, d.now);
  return {
    register,
    sender: patientSender({
      db: d.db,
      table: d.table,
      now: d.now,
      settings: d.settings,
      channel,
      isOptedOut: (id) => register.isOptedOut(id),
      takeShared: async () => {
        const day = istDay(d.now());
        const limit = await staffNumber(
          d.settings,
          JOURNEY_KEYS.dailyLimit,
          day,
        );
        const pct = await staffNumber(
          d.settings,
          JOURNEY_KEYS.staffSharePct,
          day,
        );
        return staff.takeBudget("other", limit, Math.ceil((limit * pct) / 100));
      },
    }),
  };
}

export async function productionEngine(d: ToolsDeps): Promise<JourneyEngine> {
  const wiring = await import("../../wiring.js");
  const { register, sender } = senderFor(d, productionPatientChannel(d));
  let engine: JourneyEngine | null = null;
  engine = journeyEngine({
    db: d.db,
    table: d.table,
    now: d.now,
    settings: d.settings,
    sender,
    register,
    templateApproved: async (name) =>
      (await waHooks.templates.listSendable()).some((t) => t.metaName === name),
    audience: audiencePort(d, (ids) => engine!.liveJourneys(ids)),
    conversions: conversionPort(d),
    handOff: worklistHandOff({
      db: d.db,
      table: d.table,
      now: d.now,
      lookup: lookup(),
      slms: loadSlms,
      automatic: () => wiring.journeyAutomatic(),
      notify: await wiring.productionNotify(),
    }),
    notify: await wiring.productionNotify(),
    ...(d.lockedRecord ? { lockedRecord: d.lockedRecord } : {}),
    // --- am-journey-gaps ---
    templates: storeTemplates,
    // --- end am-journey-gaps ---
  });
  return engine;
}

/** The scheduled job: due steps and the patient queue every run, the daily pass once a day. */
export async function runJourneyJob() {
  const { productionToolsDeps } = await import("../../tools/runtime.js");
  const { journeysFor } = await import("./tools.js");
  const e = await journeysFor(await productionToolsDeps());
  const run = await e.runDue();
  const daily = await e.runDaily();
  return {
    due: run.due,
    stepped: run.stepped,
    drained: run.drained,
    paused: run.paused.length,
    daily: daily.ran,
    converted: daily.converted,
    enrolled: daily.enrolled,
  };
}

/** OCTA's patient ID for a sending number: not connected yet, so no number is a known patient. */
export const patientIdForNumber = async (
  from: string,
): Promise<string | null> => {
  void from;
  return null;
};

let installed = false;

/**
 * Once per process, after the staff channel is installed: patient replies (after staff replies) reach the
 * journeys, and the platform's other WhatsApp sends stop where the unused patient share starts.
 */
export async function installJourneyChannels(): Promise<void> {
  if (installed) return;
  installed = true;
  // Nothing is read at install: the API's start (and the wiring test) must not touch the store. Deps load
  // on the first patient reply or the first guarded send.
  const deps = async () =>
    (await import("../../tools/runtime.js")).productionToolsDeps();
  const { journeysFor } = await import("./tools.js");
  staffHooks.inbound = chainPatientInbound(
    staffHooks.inbound,
    patientIdForNumber,
    async (m) => (await journeysFor(await deps())).onInbound(m),
  );
  const inner = waHooks.send;
  let guarded: ((r: SendRequest) => Promise<SendOutcome>) | null = null;
  const lazy = async (r: SendRequest): Promise<SendOutcome> => {
    if (!guarded) {
      const d = await deps();
      const staff = new StaffStore(d.db, d.table, d.now);
      const { sender } = senderFor(d, productionPatientChannel(d));
      guarded = sender.reservePatientShare(inner, () =>
        staff.budgetUsed(istDay(d.now())),
      );
    }
    return guarded(r);
  };
  // Names the send path it wraps, so checks can follow the chain to sendWhatsApp.
  waHooks.send = Object.assign(lazy, { wraps: inner });
}
