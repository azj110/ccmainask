// Shared ground for the trg-actions tests: staff, settings, stubbed send path and alerts.
import { deps } from "../src/octa/platform/store.js";
import { USERS_PK, userSk, type OctaUser } from "../src/octa/platform/users.js";
import { waHooks } from "../src/octa/whatsapp/hooks.js";
import {
  trgHooks,
  type AlertRecord,
} from "../src/octa/whatsapp/triggers/hooks.js";
import { TRG_KEYS } from "../src/octa/whatsapp/triggers/keys.js";
import type {
  RunResult,
  ScopeRef,
  ScopeVerdict,
  TriggerVersion,
} from "../src/octa/whatsapp/triggers/schema.js";
import type {
  SendOutcome,
  SendRequest,
  TemplateVersion,
} from "../src/octa/whatsapp/types.js";

export const STAFF: Record<string, OctaUser> = {
  admin1: {
    role: "admin",
    displayName: "Asha Admin",
    email: "admin1@care.test",
  },
  uh_hitech: {
    role: "unit-head",
    displayName: "Ravi Kumar",
    email: "uh.hitech@care.test",
    unitKeys: ["hitech"],
  },
  uh_banjara: {
    role: "unit-head",
    displayName: "Sita Rao",
    email: "uh.banjara@care.test",
    unitKeys: ["banjara"],
  },
  ch_hyd: {
    role: "cluster-head",
    displayName: "Kiran Hyd",
    email: "ch.hyd@care.test",
    clusterKey: "hyderabad",
  },
  ceo: { role: "cxo", displayName: "Meera CEO", email: "ceo@care.test" },
  ops_hitech: {
    role: "ops-head",
    displayName: "Om Ops",
    unitKeys: ["hitech"],
  },
  slm_card: {
    role: "slm",
    displayName: "Lata SLM",
    email: "slm.card@care.test",
    unitKeys: ["hitech"],
  },
  dr_x: {
    role: "doctor",
    displayName: "Dr X",
    unitKeys: ["hitech"],
    doctorName: "Dr X",
  },
  gone: {
    role: "unit-head",
    displayName: "Gone Away",
    unitKeys: ["hitech"],
    disabled: true,
  },
};

export async function seedStaff() {
  const puts = Object.entries(STAFF).map(([id, user]) => ({
    table: deps.tables.config,
    item: { pk: USERS_PK, sk: userSk(id), user, version: 1 },
  }));
  await deps.db.transact(puts);
}

export async function setSetting(pk: string, value: unknown, version = 1) {
  await deps.db.transact([
    { table: deps.tables.config, item: { pk, sk: "CURRENT", value, version } },
  ]);
}
export const emailsOn = () =>
  setSetting("OCTA#SETTING#automaticEmails", { enabled: true });
export const slmRouting = () =>
  setSetting("OCTA#SETTING#slmRouting", {
    hitech: { Cardiology: "slm.card@care.test" },
  });
export const limitsSetting = (over: Record<string, unknown>) =>
  setSetting(TRG_KEYS.limits, {
    quietFrom: "21:00",
    quietTo: "08:00",
    dailyCap: 10,
    digestAt: "09:00",
    ...over,
  });

export const TEMPLATE: TemplateVersion = {
  templateId: "t_0123456789abcdef",
  version: 2,
  metaName: "unit_alert",
  language: "en",
  category: "utility",
  header: { type: "none" },
  body: "{{unit}} {{kpi_name}} {{kpi_value}} {{change}} {{period}}",
  buttons: [],
  fields: ["unit", "kpi_name", "kpi_value", "change", "period"],
  status: "approved",
  madeBy: "maker",
  madeAt: "2026-11-01T00:00:00.000Z",
};

/** Stubs the phase 1 send path and the alerts lane; returns what they saw. */
export function stubHooks(
  outcome: (r: SendRequest) => SendOutcome = () => ({
    status: "sent",
    messageId: "wamid.x",
    deliveryId: "d1",
  }),
) {
  const saved = {
    send: waHooks.send,
    sendable: waHooks.templates.sendable,
    alerts: { ...trgHooks.alerts },
    triggers: { ...trgHooks.triggers },
  };
  const sends: SendRequest[] = [];
  const seen = new Map<string, SendOutcome>();
  const alerts = new Map<string, AlertRecord>();
  const escalated: [string, number][] = [];
  const triggers = new Map<string, TriggerVersion>();
  waHooks.send = async (r) => {
    // Like the real path: one outcome per request key.
    const prior = seen.get(r.requestKey);
    if (prior) return prior;
    sends.push(r);
    const o = outcome(r);
    seen.set(r.requestKey, o);
    return o;
  };
  waHooks.templates.sendable = async (id) =>
    id === TEMPLATE.templateId || id === "t_digest"
      ? { ...TEMPLATE, templateId: id }
      : null;
  trgHooks.alerts.record = async (a) => void alerts.set(a.alertId, a);
  trgHooks.alerts.get = async (id) => alerts.get(id) ?? null;
  trgHooks.alerts.escalated = async (id, step) => {
    escalated.push([id, step]);
    const a = alerts.get(id);
    if (a) alerts.set(id, { ...a, step });
  };
  trgHooks.triggers.get = async (id, v) => triggers.get(`${id}#${v}`) ?? null;
  return {
    sends,
    alerts,
    escalated,
    triggers,
    restore() {
      waHooks.send = saved.send;
      waHooks.templates.sendable = saved.sendable;
      Object.assign(trgHooks.alerts, saved.alerts);
      Object.assign(trgHooks.triggers, saved.triggers);
    },
  };
}

export const unitScope = (unitKey: string, label: string): ScopeRef => ({
  level: "unit",
  key: `unit:${unitKey}`,
  label,
  unitKey,
  clusterKey: "hyderabad",
});

export function verdict(
  scope: ScopeRef,
  kind: ScopeVerdict["verdict"] = "fired",
  value = 41.2,
): ScopeVerdict {
  return {
    scope,
    verdict: kind,
    conditions: [
      {
        conditionId: "c1",
        kpi: "advip",
        value,
        compared: 48.2,
        change: value - 48.2,
        passed: kind === "fired",
      },
    ],
  };
}

export function runOf(
  trigger: TriggerVersion,
  runId: string,
  at: string,
  verdicts: ScopeVerdict[],
): RunResult {
  return {
    runId,
    triggerId: trigger.triggerId,
    version: trigger.version,
    at,
    cause: "data_refreshed",
    periodLabel: "Q3 FY27 to date",
    verdicts,
  };
}
