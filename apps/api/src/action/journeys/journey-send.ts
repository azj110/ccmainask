/**
 * Sending to patients (lane am-optout-audience, US-3.11, US-3.26).
 *
 * - The patient channel is OCTA's WhatsApp integration. It takes a patient ID and the content, never a
 *   number: OCTA holds the number. `PatientChannel` is that interface; `fakePatientChannel` stands in until
 *   OCTA's API details arrive (BUILD_PLAN, outside dependencies).
 * - A template starts a new conversation and draws on the patient share of the daily messaging limit
 *   (`journeys.patient_share_pct` of `staff_wa.daily_limit`), and on the shared part of the limit outside
 *   the staff share (am-staff-wa's `takeBudget("other")`), so staff messages keep their share. Free text
 *   inside the patient's reply window is not a new conversation and draws on neither.
 * - A template past the patient share waits for the next day in priority order (1 first, then oldest).
 *   It is dropped, and counted, once it has waited `journeys.queue_max_wait_days`.
 * - Nothing goes to an opted-out patient: checked when queued and again when sent.
 * - Every message has a key, claimed once, so a retry or two drains never send it twice; an uncertain send
 *   is never resent.
 * - `reservePatientShare` wraps the platform's other WhatsApp sends so they stop where the patient share
 *   starts: the sibling of am-staff-wa's `guardOtherSends`.
 *
 * Logs carry statuses, reasons and counts only: never the patient ID, the content or a number.
 */
import { createHash } from "node:crypto";
import type { Db } from "../../octa/platform/store.js";
import type { SendOutcome, SendRequest } from "../../octa/whatsapp/types.js";
import type { SettingsReader } from "../review/settings-defs.js";
import { addDays, istDay } from "../settings/calendar.js";
import { STAFF_KEY_PREFIX } from "../notify/whatsapp.js";
import { staffNumber } from "../notify/staff-settings.js";
import { JOURNEY_KEYS, journeyNumber } from "./settings-defs.js";

/** What a message says. A template opens a conversation; text goes only inside the reply window. */
export interface PatientContent {
  template?: { name: string; params: readonly string[] };
  text?: string;
  buttons?: readonly { id: string; label: string }[];
}

/** The one request OCTA's integration takes: patient ID and content. There is no field for a number. */
export interface PatientSendRequest {
  patientId: string;
  content: PatientContent;
  requestKey: string;
}

export type PatientSendOutcome =
  | { status: "sent"; messageId: string }
  | { status: "refused" | "failed"; reasonCode: string }
  | { status: "uncertain" };

export type PatientChannel = (
  r: PatientSendRequest,
) => Promise<PatientSendOutcome>;

/** The stand-in for OCTA's integration: records what it was asked to send. */
export function fakePatientChannel(
  answer: (r: PatientSendRequest) => PatientSendOutcome = (r) => ({
    status: "sent",
    messageId: `fake-${r.requestKey}`,
  }),
): PatientChannel & { sent: PatientSendRequest[] } {
  const sent: PatientSendRequest[] = [];
  const ch = async (r: PatientSendRequest) => {
    sent.push(structuredClone(r));
    return answer(r);
  };
  return Object.assign(ch, { sent });
}

/** A message a journey wants sent. `priority` 1 is first; 9 is last. */
export interface PatientMessage {
  patientId: string;
  content: PatientContent;
  priority: number;
  ref: { journeyId: string; stepId: string };
  /** The engine's own key for this message; otherwise one is made from patient, ref and content. */
  key?: string;
}

export type PatientSendStatus =
  | "sent"
  | "queued_limit"
  | "opted_out"
  | "duplicate"
  | "failed"
  | "expired";

export interface PatientSendDeps {
  db: Db;
  table: string;
  now: () => Date;
  settings: SettingsReader;
  channel: PatientChannel;
  isOptedOut: (patientId: string) => Promise<boolean>;
  /** One send from the part of the limit outside the staff share (StaffStore.takeBudget("other", ...)). */
  takeShared: () => Promise<boolean>;
}

export const PATIENT_KEY_PREFIX = "patient:";
export const PATIENT_SEND_KEYS = {
  budget: "journeys#pbudget",
  queue: "journeys#pqueue",
  claim: "journeys#psent",
} as const;

const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 40);

export const patientMessageKey = (m: PatientMessage) =>
  `${PATIENT_KEY_PREFIX}${m.key ? hash(["k", m.key]) : hash([m.patientId, m.ref, m.content])}`;

const log = (o: Record<string, string | number>) =>
  console.log(JSON.stringify({ event: "journey_patient_send", ...o }));

/** The patient share today: a whole number of new conversations. */
export async function patientCap(
  settings: SettingsReader,
  day: string,
): Promise<number> {
  const limit = await staffNumber(settings, JOURNEY_KEYS.dailyLimit, day);
  const pct = await journeyNumber(settings, JOURNEY_KEYS.patientSharePct, day);
  return Math.floor((limit * pct) / 100);
}

export function patientSender(d: PatientSendDeps) {
  const day = () => istDay(d.now());

  async function used(
    on: string,
  ): Promise<{ patient: number; version: number }> {
    const cur = await d.db.get(d.table, PATIENT_SEND_KEYS.budget, on);
    return {
      patient: Number(cur?.patient ?? 0),
      version: Number(cur?.version ?? 0),
    };
  }

  async function bumpPatient(on: string, by: 1 | -1, cap: number) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const cur = await used(on);
      if (by === 1 && cur.patient + 1 > cap) return false;
      const ok = await d.db.transact([
        {
          table: d.table,
          item: {
            pk: PATIENT_SEND_KEYS.budget,
            sk: on,
            patient: Math.max(0, cur.patient + by),
            version: cur.version + 1,
          },
          ...(cur.version ? { ifVersion: cur.version } : { ifNew: true }),
        },
      ]);
      if (ok) return true;
    }
    return false;
  }

  /** One new conversation from the patient share and the shared limit, or false. */
  async function takeBudget(): Promise<boolean> {
    const on = day();
    if (!(await bumpPatient(on, 1, await patientCap(d.settings, on))))
      return false;
    if (await d.takeShared()) return true;
    await bumpPatient(on, -1, 0);
    return false;
  }

  async function claim(key: string): Promise<boolean> {
    return d.db.transact([
      {
        table: d.table,
        item: {
          pk: PATIENT_SEND_KEYS.claim,
          sk: key,
          at: d.now().toISOString(),
        },
        ifNew: true,
      },
    ]);
  }
  const unclaim = (key: string) =>
    d.db.delete(d.table, PATIENT_SEND_KEYS.claim, key);
  const settle = (key: string, status: string, reason?: string) =>
    d.db.transact([
      {
        table: d.table,
        item: {
          pk: PATIENT_SEND_KEYS.claim,
          sk: key,
          at: d.now().toISOString(),
          status,
          ...(reason ? { reason } : {}),
        },
      },
    ]);

  async function deliver(
    m: PatientMessage,
    key: string,
  ): Promise<PatientSendStatus> {
    const out = await d.channel({
      patientId: m.patientId,
      content: m.content,
      requestKey: key,
    });
    if (out.status === "sent") {
      await settle(key, "sent");
      return "sent";
    }
    // It may have gone: never resent.
    const reason = out.status === "uncertain" ? "uncertain" : out.reasonCode;
    await settle(key, "failed", reason);
    log({ status: "failed", reason });
    return "failed";
  }

  /**
   * Sends what waits, in priority order, while the patient share lasts. Returns each key's status this run;
   * a key with no entry is still waiting.
   */
  async function drain(): Promise<Map<string, PatientSendStatus>> {
    const results = new Map<string, PatientSendStatus>();
    const maxDays = await journeyNumber(
      d.settings,
      JOURNEY_KEYS.queueMaxDays,
      day(),
    );
    const oldest = addDays(day(), -maxDays);
    let cursor: string | undefined;
    let budgetLeft = true;
    do {
      const page = await d.db.query(d.table, PATIENT_SEND_KEYS.queue, {
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      cursor = page.cursor;
      for (const item of page.items) {
        const key = String(item.key);
        const m = item.message as PatientMessage;
        const drop = async (status: PatientSendStatus) => {
          await d.db.delete(d.table, PATIENT_SEND_KEYS.queue, item.sk);
          results.set(key, status);
        };
        if (String(item.queuedDay) < oldest) {
          await drop("expired");
          continue;
        }
        if (await d.isOptedOut(m.patientId)) {
          await drop("opted_out");
          continue;
        }
        if (!budgetLeft) continue;
        if (!(await claim(key))) {
          await drop("duplicate");
          continue;
        }
        if (!(await takeBudget())) {
          await unclaim(key);
          budgetLeft = false;
          continue;
        }
        const status = await deliver(m, key);
        await drop(status);
      }
    } while (cursor);
    const counts: Record<string, number> = {};
    for (const s of results.values()) counts[s] = (counts[s] ?? 0) + 1;
    if (results.size) log({ status: "drained", ...counts });
    return results;
  }

  /**
   * Sends one message. Text inside the reply window goes at once; a template joins the queue and the queue
   * drains, so a message past the patient share waits for the next day behind higher priorities.
   */
  async function send(m: PatientMessage): Promise<PatientSendStatus> {
    const key = patientMessageKey(m);
    if (await d.isOptedOut(m.patientId)) {
      log({ status: "opted_out" });
      return "opted_out";
    }
    if (!m.content.template) {
      if (!(await claim(key))) return "duplicate";
      return deliver(m, key);
    }
    const existing = await d.db.get(d.table, PATIENT_SEND_KEYS.claim, key);
    if (existing) return "duplicate";
    const priority = Math.min(9, Math.max(1, Math.round(m.priority)));
    const sk = `${priority}#${d.now().toISOString()}#${key}`;
    const queued = await d.db.transact([
      {
        table: d.table,
        item: {
          pk: PATIENT_SEND_KEYS.queue,
          sk,
          key,
          queuedDay: day(),
          message: m as unknown as Record<string, unknown>,
        },
        ifNew: true,
      },
    ]);
    if (!queued) return "duplicate";
    const r = await drain();
    const status = r.get(key) ?? "queued_limit";
    if (status === "queued_limit") log({ status, priority });
    return status;
  }

  /**
   * The confirmation a patient gets after their own opt-out or opt-in message: free text in the window they
   * just opened, sent once per key, whatever the register now says.
   */
  async function confirmation(
    patientId: string,
    text: string,
    key: string,
  ): Promise<{ status: PatientSendStatus }> {
    const k = `${PATIENT_KEY_PREFIX}${hash(["confirm", key])}`;
    if (!(await claim(k))) return { status: "duplicate" };
    return {
      status: await deliver(
        {
          patientId,
          content: { text },
          priority: 1,
          ref: { journeyId: "-", stepId: "opt" },
        },
        k,
      ),
    };
  }

  /** What waits and what was used today (counts only, for the journey pages). */
  async function today(): Promise<{
    used: number;
    cap: number;
    waiting: number;
  }> {
    const on = day();
    let waiting = 0;
    let cursor: string | undefined;
    do {
      const page = await d.db.query(d.table, PATIENT_SEND_KEYS.queue, {
        ...(cursor ? { cursor } : {}),
      });
      waiting += page.items.length;
      cursor = page.cursor;
    } while (cursor);
    return {
      used: (await used(on)).patient,
      cap: await patientCap(d.settings, on),
      waiting,
    };
  }

  /**
   * Wraps the platform's other WhatsApp sends (outside am-staff-wa's guard) so they stop where the unused
   * patient share starts. Staff and patient sends pass. `shared` reads am-staff-wa's counters for today.
   */
  function reservePatientShare(
    inner: (r: SendRequest) => Promise<SendOutcome>,
    shared: () => Promise<{ staff: number; other: number }>,
  ): (r: SendRequest) => Promise<SendOutcome> {
    const guarded = async (r: SendRequest): Promise<SendOutcome> => {
      const k = r?.requestKey ?? "";
      if (k.startsWith(STAFF_KEY_PREFIX) || k.startsWith(PATIENT_KEY_PREFIX))
        return inner(r);
      const on = day();
      const limit = await staffNumber(d.settings, JOURNEY_KEYS.dailyLimit, on);
      const staffPct = await staffNumber(
        d.settings,
        JOURNEY_KEYS.staffSharePct,
        on,
      );
      const cap = await patientCap(d.settings, on);
      const s = await shared();
      const patient = (await used(on)).patient;
      const staffKept = Math.max(Math.ceil((limit * staffPct) / 100), s.staff);
      const patientKept = Math.max(cap - patient, 0);
      if (s.other + 1 + patientKept + staffKept > limit)
        return { status: "refused", reasonCode: "patient_share_reserved" };
      return inner(r);
    };
    return Object.assign(guarded, { wraps: inner });
  }

  return { send, drain, confirmation, today, reservePatientShare };
}

export type PatientSender = ReturnType<typeof patientSender>;
