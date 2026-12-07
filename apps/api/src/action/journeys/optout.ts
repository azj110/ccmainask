/**
 * The patient opt-out register (lane am-optout-audience, US-3.17, Flow 3.3).
 *
 * - One register across every journey, in the platform config table (DynamoDB), keyed by a hash of the
 *   patient ID. Append-only: every change is its own event row, written in one transaction with the
 *   patient's state row; nothing is ever deleted or overwritten in place.
 * - A patient opts out by replying an opt-out word (setting `journeys.opt_out_keywords`, the whole reply)
 *   or tapping an opt-out button (`journeys.opt_out_button_ids`). An SLM or Unit Head can record an
 *   opt-out given on a call. They are removed from every journey at once and sent one confirmation.
 * - Only the patient's own message opts them back in: a journey or a member of staff never can.
 * - `isOptedOut` fails closed: if the register cannot be read, the patient is treated as opted out.
 *
 * Logs carry event names, sources and counts only: never the patient ID, a name or a number.
 */
import { createHash } from "node:crypto";
import type { ActionRole, Principal } from "../contracts.js";
import type { Db, Item } from "../../octa/platform/store.js";
import type { SettingsReader } from "../review/settings-defs.js";
import { istDay } from "../settings/calendar.js";
import { JOURNEY_KEYS, journeyWords, normalise } from "./settings-defs.js";

export type OptOutSource =
  | "keyword"
  | "button"
  | "call"
  /** The patient's own message: the only way back in. */
  | "patient_message";

export type OptState = "opted_out" | "opted_in";

export interface OptOutEvent {
  action: "opt_out" | "opt_in";
  source: OptOutSource;
  /** "patient", or the userId of the person who recorded it from a call. */
  by: string;
  at: string;
}

/** Who may record an opt-out a patient gave on a call (PRD Phase 3 permissions). */
export const CALL_OPT_OUT_ROLES: readonly ActionRole[] = ["slm", "unit-head"];

export const OPT_OUT_KEYS = {
  state: "journeys#optout",
  events: (h: string) => `journeys#optout#${h}`,
} as const;

/** The register's handle for a patient: never the patient ID itself. */
export const patientHash = (patientId: string) =>
  createHash("sha256").update(`optout|${patientId}`).digest("hex").slice(0, 40);

export type RecordResult =
  | { ok: true; changed: boolean; state: OptState }
  | { ok: false; reason: "opt_in_patient_only" | "conflict" };

export class OptOutRegister {
  constructor(
    private readonly db: Db,
    private readonly table: string,
    private readonly now: () => Date,
  ) {}

  private async stateRow(h: string): Promise<Item | undefined> {
    return this.db.get(this.table, OPT_OUT_KEYS.state, h);
  }

  /** True when the patient's latest change is an opt-out. Unreadable = opted out (fail closed). */
  async isOptedOut(patientId: string): Promise<boolean> {
    try {
      const row = await this.stateRow(patientHash(patientId));
      return row?.state === "opted_out";
    } catch {
      console.log(JSON.stringify({ event: "journey_optout_unreadable" }));
      return true;
    }
  }

  /**
   * Everyone opted out now, as a lookup by patient ID (one read of the register, for audiences).
   * Throws when the register cannot be read: an audience is then refused, never built without it.
   */
  async snapshot(): Promise<(patientId: string) => boolean> {
    const out = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.db.query(this.table, OPT_OUT_KEYS.state, {
        ...(cursor ? { cursor } : {}),
      });
      for (const i of page.items) if (i.state === "opted_out") out.add(i.sk);
      cursor = page.cursor;
    } while (cursor);
    return (patientId) => out.has(patientHash(patientId));
  }

  // --- am-journey-gaps --- reads by ref (the hashed handle pages and answers carry) and counts only
  /** Whether the patient with this ref is opted out now; null when the register has no row for them. */
  async stateByRef(
    ref: string,
  ): Promise<{
    optedOut: boolean;
    since: string | null;
    source: string | null;
  } | null> {
    const row = await this.stateRow(ref);
    if (!row) return null;
    return {
      optedOut: row.state === "opted_out",
      since: row.at ? String(row.at) : null,
      source: row.source ? String(row.source) : null,
    };
  }

  /** Everyone in the register now, as counts: opted out by source and opted back in. No ID of any kind. */
  async counts(): Promise<{
    optedOut: number;
    optedBackIn: number;
    bySource: Record<string, number>;
  }> {
    let optedOut = 0;
    let optedBackIn = 0;
    const bySource: Record<string, number> = {};
    let cursor: string | undefined;
    do {
      const page = await this.db.query(this.table, OPT_OUT_KEYS.state, {
        ...(cursor ? { cursor } : {}),
      });
      for (const i of page.items)
        if (i.state === "opted_out") {
          optedOut++;
          const s = String(i.source ?? "unknown");
          bySource[s] = (bySource[s] ?? 0) + 1;
        } else optedBackIn++;
      cursor = page.cursor;
    } while (cursor);
    return { optedOut, optedBackIn, bySource };
  }
  // --- end am-journey-gaps ---

  /** The patient's changes, oldest first (for the conversation log and audits). */
  async history(patientId: string): Promise<OptOutEvent[]> {
    const r = await this.db.query(
      this.table,
      OPT_OUT_KEYS.events(patientHash(patientId)),
    );
    return r.items.map((i) => ({
      action: i.action as OptOutEvent["action"],
      source: i.source as OptOutSource,
      by: String(i.by),
      at: String(i.at),
    }));
  }

  /**
   * Appends a change. A repeat of the current state writes nothing. An opt-in comes only from the patient's
   * own message and only undoes an opt-out. A message older than the last change is stale and ignored.
   */
  async record(
    patientId: string,
    e: Omit<OptOutEvent, "at"> & { at?: string },
  ): Promise<RecordResult> {
    if (e.action === "opt_in" && e.source !== "patient_message")
      return { ok: false, reason: "opt_in_patient_only" };
    const h = patientHash(patientId);
    const at = e.at ?? this.now().toISOString();
    const want: OptState = e.action === "opt_out" ? "opted_out" : "opted_in";
    for (let attempt = 0; attempt < 5; attempt++) {
      const cur = await this.stateRow(h);
      const curState = cur?.state as OptState | undefined;
      if (curState === want) return { ok: true, changed: false, state: want };
      if (e.action === "opt_in" && curState !== "opted_out")
        return { ok: true, changed: false, state: curState ?? "opted_in" };
      if (cur?.at && at < String(cur.at))
        return { ok: true, changed: false, state: curState ?? "opted_in" };
      const version = Number(cur?.version ?? 0);
      const written = await this.db.transact([
        {
          table: this.table,
          item: {
            pk: OPT_OUT_KEYS.state,
            sk: h,
            state: want,
            at,
            source: e.source,
            version: version + 1,
          },
          ...(version ? { ifVersion: version } : { ifNew: true }),
        },
        {
          table: this.table,
          item: {
            pk: OPT_OUT_KEYS.events(h),
            sk: `${at}#${String(version + 1).padStart(6, "0")}`,
            action: e.action,
            source: e.source,
            by: e.by,
            at,
          },
          ifNew: true,
        },
      ]);
      if (written) {
        console.log(
          JSON.stringify({
            event: "journey_optout_recorded",
            action: e.action,
            source: e.source,
          }),
        );
        return { ok: true, changed: true, state: want };
      }
    }
    return { ok: false, reason: "conflict" };
  }
}

/** What opting out does beyond the register: the engine removes the patient; the sender confirms once. */
export interface OptOutDeps {
  register: OptOutRegister;
  settings: SettingsReader;
  now: () => Date;
  /** Closes the patient in every journey (am-journey-engine); returns how many enrolments were closed. */
  removeFromJourneys: (patientId: string) => Promise<number>;
  /** Sends the one-line confirmation; `key` makes a retry a no-op. Returns the send status. */
  confirm: (
    patientId: string,
    text: string,
    key: string,
  ) => Promise<{ status: string }>;
}

/** An inbound patient message as the patient channel hands it over (no number: OCTA keeps it). */
export interface PatientInbound {
  patientId: string;
  text?: string;
  buttonId?: string;
  /** When the patient sent it (ISO); a message older than the last change is stale. */
  at?: string;
}

export type InboundOutcome =
  | { handled: false }
  | {
      handled: true;
      action: "opt_out" | "opt_in";
      changed: boolean;
      removedFrom: number;
      confirmation: string | null;
    };

/** The confirmation wording (open item: final wording and languages with marketing). */
export const optOutConfirmation = (startWord: string) =>
  `You will not get any more messages from CARE Hospitals on this number. Reply ${startWord.toUpperCase()} to get them again.`;
export const optInConfirmation = (stopWord: string) =>
  `You will get messages from CARE Hospitals here again. Reply ${stopWord.toUpperCase()} at any time to stop.`;

/** Whether this inbound message is an opt-out or opt-in, by the settings in force today. */
export async function classifyInbound(
  settings: SettingsReader,
  m: PatientInbound,
  day: string,
): Promise<"opt_out" | "opt_in" | null> {
  if (m.buttonId !== undefined) {
    const buttons = await journeyWords(
      settings,
      JOURNEY_KEYS.optOutButtons,
      day,
    );
    if (buttons.includes(normalise(m.buttonId))) return "opt_out";
  }
  if (m.text === undefined) return null;
  const said = normalise(m.text);
  if (!said) return null;
  if (
    (await journeyWords(settings, JOURNEY_KEYS.optOutKeywords, day)).includes(
      said,
    )
  )
    return "opt_out";
  if (
    (await journeyWords(settings, JOURNEY_KEYS.optInKeywords, day)).includes(
      said,
    )
  )
    return "opt_in";
  return null;
}

/**
 * The patient channel's inbound hook for opt-outs (US-3.17). Anything that is not an opt-out or opt-in is
 * left for the journey engine (`handled: false`).
 */
export async function onPatientInbound(
  d: OptOutDeps,
  m: PatientInbound,
): Promise<InboundOutcome> {
  const day = istDay(d.now());
  const kind = await classifyInbound(d.settings, m, day);
  if (!kind) return { handled: false };
  const r = await d.register.record(m.patientId, {
    action: kind,
    source:
      kind === "opt_in"
        ? "patient_message"
        : m.buttonId !== undefined
          ? "button"
          : "keyword",
    by: "patient",
    ...(m.at ? { at: m.at } : {}),
  });
  if (!r.ok || !r.changed)
    return {
      handled: true,
      action: kind,
      changed: false,
      removedFrom: 0,
      confirmation: null,
    };
  const removedFrom =
    kind === "opt_out" ? await d.removeFromJourneys(m.patientId) : 0;
  const stop =
    (await journeyWords(d.settings, JOURNEY_KEYS.optOutKeywords, day))[0] ??
    "stop";
  const start =
    (await journeyWords(d.settings, JOURNEY_KEYS.optInKeywords, day))[0] ??
    "start";
  const text =
    kind === "opt_out" ? optOutConfirmation(start) : optInConfirmation(stop);
  const events = await d.register.history(m.patientId);
  const sent = await d.confirm(
    m.patientId,
    text,
    `optconfirm:${patientHash(m.patientId)}:${events.length}`,
  );
  return {
    handled: true,
    action: kind,
    changed: true,
    removedFrom,
    confirmation: sent.status,
  };
}

/**
 * An opt-out a patient gave on a call, recorded by their SLM or a Unit Head of their unit (Flow 3.3).
 * No WhatsApp confirmation: the patient heard it on the call, and a business-started message would need a
 * template and the messaging limit.
 */
export async function recordCallOptOut(
  d: Pick<OptOutDeps, "register" | "removeFromJourneys">,
  principal: Principal,
  patient: { patientId: string; unitKey: string },
): Promise<
  | { ok: true; changed: boolean; removedFrom: number }
  | { ok: false; reason: "role_not_allowed" | "out_of_scope" | "conflict" }
> {
  if (!CALL_OPT_OUT_ROLES.includes(principal.role))
    return { ok: false, reason: "role_not_allowed" };
  if (!principal.unitKeys.includes(patient.unitKey))
    return { ok: false, reason: "out_of_scope" };
  const r = await d.register.record(patient.patientId, {
    action: "opt_out",
    source: "call",
    by: principal.userId,
  });
  if (!r.ok) return { ok: false, reason: "conflict" };
  return {
    ok: true,
    changed: r.changed,
    removedFrom: r.changed ? await d.removeFromJourneys(patient.patientId) : 0,
  };
}
