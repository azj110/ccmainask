/**
 * Fakes for lane am-review: an in-memory table, a fake mailer (nothing leaves the process), the ledger and
 * settings on the same table, staff from am-factory's synthetic principals, the feed gate and Command
 * Center's Insights computed on the synthetic data with the dashboard's own functions. No real people,
 * addresses or patients.
 */
import type {
  IsActionable,
  Notify,
  Principal,
  ScopeCheck,
} from "../../src/action/contracts.js";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import { Ledger } from "../../src/action/ledger/service.js";
import type { Directory, RaiseInput } from "../../src/action/ledger/types.js";
import { SettingsService } from "../../src/action/settings/service.js";

/**
 * The review tests exercise delivery, so the master email switch (`notify.email_enabled`, off by default
 * in production) reads "on" here unless a test sets it. review-mail-master.test.ts covers the default.
 */
export class PilotOnSettings extends SettingsService {
  override async get(key: string, unitKey: string | null, day?: string) {
    const r = await super.get(key, unitKey, day);
    return key === "notify.email_enabled" && r?.source === "best_practice"
      ? { ...r, value: "on" }
      : r;
  }
}
import type { StaffPerson } from "../../src/action/review/digest.js";
import { createEmailNotify } from "../../src/action/notify/email.js";
import type { InsightsRead } from "../../src/action/review/pack.js";
import {
  MailUnavailableError,
  type Mail,
} from "../../src/octa/platform/smtp.js";
import {
  admissionInsight,
  adviceInsight,
  complianceInsight,
  type InsightCount,
} from "../../src/octa/data/insights.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import {
  feedRows,
  synthetic,
  type SyntheticData,
} from "../../../../scripts/action-mcp/synthetic.js";

export const TABLE = "review-test";
export const APP_URL = "https://cc.example.test";

export const scopeCheck: ScopeCheck = (p, requested) => {
  if (requested === "all") return { ok: true, unitKeys: p.unitKeys };
  return requested.every((u) => p.unitKeys.includes(u))
    ? { ok: true, unitKeys: requested }
    : { ok: false, reason: "out_of_scope", allowed: p.unitKeys };
};

const ALL: Principal[] = Object.values(PRINCIPALS);
export const principal = (userId: string) =>
  ALL.find((p) => p.userId === userId)!;

export const directory: Directory = {
  person: async (id) => ALL.find((p) => p.userId === id) ?? null,
  groupCeo: async () => "u-ceo",
};

/** Staff with invented addresses; one WhatsApp-only person and one disabled. */
export const people = (
  over: Partial<Record<string, Partial<StaffPerson>>> = {},
): StaffPerson[] =>
  ALL.filter((p) => p.unitKeys.length).map((p) => ({
    userId: p.userId,
    role: p.role,
    unitKeys: p.unitKeys,
    email: `${p.userId.toLowerCase()}@example.test`,
    channel: "email",
    ...over[p.userId],
  }));

export type MailMode = "ok" | "unavailable" | "uncertain";
export function fakeMailer() {
  const sent: Mail[] = [];
  const state = { mode: "ok" as MailMode, attempts: 0 };
  const sendMail = async (m: Mail) => {
    state.attempts += 1;
    if (state.mode === "unavailable") throw new MailUnavailableError();
    if (state.mode === "uncertain") throw new Error("socket closed after DATA");
    sent.push(m);
  };
  return { sent, state, sendMail };
}

export function setup(nowIso: string) {
  const db = memoryDb();
  const clock = { now: new Date(nowIso) };
  const now = () => clock.now;
  const mail = fakeMailer();
  let n = 0;
  /** The ledger's notify; a test swaps in the email Notify. */
  const hub: { notify: Notify } = {
    notify: async () => ({ delivered: [], failed: [] }),
  };
  const ledger = new Ledger({
    db,
    table: TABLE,
    scopeCheck,
    notify: (x) => hub.notify(x),
    directory,
    now,
    newId: () => `act-${String(++n).padStart(3, "0")}`,
  });
  const settings = new PilotOnSettings({
    db,
    table: TABLE,
    scopeCheck,
    notify: async () => ({ delivered: [], failed: [] }),
    processAdmins: async () => ["u-review", "u-admin"],
    now,
  });
  const staff = people();
  const emailNotify = (list: StaffPerson[] = staff) =>
    createEmailNotify({
      db,
      table: TABLE,
      sendMail: mail.sendMail,
      now,
      settings,
      appUrl: APP_URL,
      recipient: async (id) => {
        const p = list.find((x) => x.userId === id);
        return p
          ? {
              userId: p.userId,
              email: p.email,
              channel: p.channel,
              disabled: p.disabled === true,
            }
          : null;
      },
      action: (id) => ledger.store.get(id),
    });
  return { db, clock, now, mail, ledger, settings, hub, emailNotify };
}

/** Apply a group setting as the Prodigy admin, in force from `startsOn`. */
export async function setSetting(
  s: ReturnType<typeof setup>,
  key: string,
  value: number | string,
  startsOn: string,
) {
  const r = await s.settings.apply(principal("u-admin"), {
    key,
    unitKey: null,
    value,
    startsOn,
  });
  if (!r.ok) throw new Error(`setting ${key} refused: ${JSON.stringify(r)}`);
}

export const raise = (over: Partial<RaiseInput> = {}): RaiseInput => ({
  type: "performance",
  title: "Lift orthopaedics advised to IP",
  expectedResult: "Ortho advised to IP back above 40% by month end",
  ownerId: "u-uh-north",
  unitKey: "syn-north",
  target: { kind: "specialty", key: "ORTHO", label: "Orthopaedics" },
  metric: {
    measure: "advice_conversion_pct",
    baseline: 15,
    target: 40,
    measured: null,
  },
  verification: "data",
  dueDate: "2026-12-31",
  checkDate: "2027-01-15",
  evidence: [],
  ...over,
});

/** The feed gate on the synthetic data: a unit-day with a feed of no rows is not actionable. */
export function syntheticGate(data: SyntheticData = synthetic()): IsActionable {
  return async (unitKey, day) => {
    if (!data.days.includes(day))
      return {
        actionable: false,
        reason: `${day} has not been checked`,
        kind: "unchecked",
      };
    const rows = feedRows(data, unitKey, day);
    const empty = Object.entries(rows).find(([, n]) => n === 0);
    return empty
      ? {
          actionable: false,
          reason: `${empty[0]} feed has no rows`,
          kind: "incomplete",
        }
      : { actionable: true };
  };
}

/**
 * Command Center's Insights on the synthetic data, with the dashboard's own functions (octa/data/insights.ts):
 * compliance = captured of OPD billed, advice = advised of captured against the organization's average,
 * admission = converted of advised (the synthetic data has no case mix, so all advice counts as surgical).
 */
export function syntheticInsights(
  data: SyntheticData = synthetic(),
): InsightsRead {
  return async (unitKey, from, to) => {
    const inWeek = (d: string) => d >= from && d <= to;
    const tally = new Map<string, InsightCount>();
    const add = (
      bucket: string,
      dept: string,
      doctor: string,
      base: number,
      out: number,
    ) => {
      const k = `${bucket}|${dept}|${doctor}`;
      const c = tally.get(k) ?? { dept, doctor, base: 0, out: 0 };
      c.base += base;
      c.out += out;
      tally.set(k, c);
    };
    const advisedBy = new Map<string, number>();
    for (const a of data.advice)
      if (a.unit_key === unitKey && inWeek(a.consult_date)) {
        add(
          "adm",
          a.department_label,
          a.doctor_label,
          1,
          a.lead_outcome === "Converted" ? 1 : 0,
        );
        const k = `${a.department_label}|${a.doctor_label}`;
        advisedBy.set(k, (advisedBy.get(k) ?? 0) + 1);
      }
    const capturedBy = new Map<string, number>();
    for (const v of data.opd_visit)
      if (v.unit_key === unitKey && inWeek(v.visit_date)) {
        add("cmp", v.department_label, v.doctor_label, 1, v.is_captured);
        const k = `${v.department_label}|${v.doctor_label}`;
        capturedBy.set(k, (capturedBy.get(k) ?? 0) + v.is_captured);
      }
    for (const [k, captured] of capturedBy) {
      const [dept, doctor] = k.split("|") as [string, string];
      add("adv", dept, doctor, captured, advisedBy.get(k) ?? 0);
    }
    const list = (bucket: string) =>
      [...tally.entries()]
        .filter(([k]) => k.startsWith(`${bucket}|`))
        .map(([, v]) => v);
    const rate = (l: InsightCount[]) => {
      const b = l.reduce((n, r) => n + r.base, 0);
      return b ? (100 * l.reduce((n, r) => n + r.out, 0)) / b : null;
    };
    const organization = data.units.flatMap((u) => {
      const byDept = new Map<string, { captured: number; advised: number }>();
      for (const v of data.opd_visit)
        if (v.unit_key === u.unitKey && inWeek(v.visit_date)) {
          const c = byDept.get(v.department_label) ?? {
            captured: 0,
            advised: 0,
          };
          c.captured += v.is_captured;
          byDept.set(v.department_label, c);
        }
      for (const a of data.advice)
        if (a.unit_key === u.unitKey && inWeek(a.consult_date)) {
          const c = byDept.get(a.department_label) ?? {
            captured: 0,
            advised: 0,
          };
          c.advised += 1;
          byDept.set(a.department_label, c);
        }
      return [...byDept].map(([dept, c]) => ({ unit: u.unitKey, dept, ...c }));
    });
    const cmp = list("cmp");
    const adv = list("adv");
    const adm = list("adm");
    return {
      ok: true,
      compliance: {
        now: rate(cmp),
        target: 95,
        approved: false,
        rows: complianceInsight(cmp, 0.95, {}),
      },
      advice: {
        now: rate(adv),
        rows: adviceInsight(adv, organization, [unitKey], {}),
      },
      admission: {
        now: rate(adm),
        target: 80,
        approved: false,
        rows: admissionInsight(adm, 0.8),
      },
      unavailable: {},
    };
  };
}
