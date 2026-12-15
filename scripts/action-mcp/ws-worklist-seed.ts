/**
 * Dev-only worklists for the Actions workspace (lane am-worklist-ui): records written through the real
 * WorklistStore on the dev server's memoryDb, a fake staff messenger that records what would be sent, and the
 * CRM adapter on a fake OCTA so "Reassign" previews and confirms. Invented CRM ids (CRM-5xxxx), departments
 * and doctor codes only: no patient name, phone or UHID anywhere. Never deployed.
 *
 *   u-slm-dr Deepa Raman  banjara   today's list sent and opened; answered, waiting for the CRM, not verified
 *   u-slm-ap Arjun Pillai banjara   today's list sent, not opened; silent for 2 days; one lead untouched 48 h
 *   u-slm-lr Lakshmi Rao  malakpet  today's list built, not sent yet
 */
import type {
  StaffMessage,
  WorklistItem,
} from "../../apps/api/src/action/contracts.js";
import { checkScope } from "../../apps/api/src/action/scope.js";
import {
  addDays,
  istDay,
} from "../../apps/api/src/action/settings/calendar.js";
import { FakeOcta } from "../../apps/api/src/action/crm/fake-octa.js";
import { CrmStore } from "../../apps/api/src/action/crm/store.js";
import { attachCrm } from "../../apps/api/src/action/crm/tools.js";
import { attachPush } from "../../apps/api/src/action/notify/push-tools.js";
import { itemId } from "../../apps/api/src/action/worklist/keys.js";
import { attachWorklistHooks } from "../../apps/api/src/action/worklist/ops.js";
import type { LeadRow } from "../../apps/api/src/action/worklist/source.js";
import {
  WorklistStore,
  type ItemRecord,
} from "../../apps/api/src/action/worklist/store.js";
import type { ToolsDeps } from "../../apps/api/src/action/tools/deps.js";

const SLMS = [
  { userId: "u-slm-dr", slmName: "Deepa Raman", unitKeys: ["banjara"] },
  { userId: "u-slm-ap", slmName: "Arjun Pillai", unitKeys: ["banjara"] },
  { userId: "u-slm-lr", slmName: "Lakshmi Rao", unitKeys: ["malakpet"] },
];
const DEPTS = [
  "Cardiology",
  "Orthopaedics",
  "Nephrology",
  "Urology",
  "General Surgery",
];
const SERVICES = ["Surgery", "MM", "Procedure", null];

type Part = Partial<WorklistItem> & {
  carried?: boolean;
  replyChannel?: "whatsapp" | "website";
};

export async function seedWorklists(
  d: ToolsDeps,
): Promise<{ sent: StaffMessage[] }> {
  const store = new WorklistStore(d.db, d.table);
  const now = d.now();
  const today = istDay(now);
  const at = (day: string, hhmm: string) =>
    new Date(`${day}T${hhmm}:00+05:30`).toISOString();
  let lead = 50100;
  const leads: LeadRow[] = [];

  async function list(
    slm: (typeof SLMS)[number],
    day: string,
    parts: Part[],
    o: { sent: boolean; opened?: "website" | "whatsapp"; carried?: boolean },
  ) {
    const unitKey = slm.unitKeys[0]!;
    const records: ItemRecord[] = parts.map((x, i) => {
      const crmLeadId = x.crmLeadId ?? `CRM-${++lead}`;
      const n = Number(crmLeadId.slice(4));
      if (!leads.some((l) => l.crmLeadId === crmLeadId))
        leads.push({
          unitKey,
          slm: slm.slmName,
          crmLeadId,
          consultDate: addDays(today, -(5 + (n % 9))),
          department: DEPTS[n % DEPTS.length]!,
          doctor: `Doctor ${String.fromCharCode(65 + (n % 6))}-${10 + (n % 17)}`,
          advisedService: SERVICES[n % SERVICES.length] ?? null,
          outcome: "Open",
          lastCallAt: null,
          lastNoteAt: null,
          followUpAt: null,
          estimateValue: 60_000 + (n % 5) * 20_000,
          probability: "medium",
        });
      const row = leads.find((l) => l.crmLeadId === crmLeadId)!;
      const { carried, replyChannel, ...rest } = x;
      return {
        slmName: slm.slmName,
        carried: carried ?? o.carried ?? false,
        ...(replyChannel ? { replyChannel, repliedAt: at(day, "11:40") } : {}),
        item: {
          id: itemId(slm.userId, day, i + 1),
          slmId: slm.userId,
          unitKey,
          day,
          crmLeadId,
          department: row.department,
          doctor: row.doctor,
          advisedService: row.advisedService,
          daysSinceContact: n % 4 === 0 ? null : n % 6,
          rank: i + 1,
          status: o.sent ? "sent" : "queued",
          firstListedOn: day,
          ...(o.sent ? { sentAt: at(day, "10:30") } : {}),
          version: 1,
          ...rest,
        } as WorklistItem,
      };
    });
    await store.putList(
      {
        unitKey,
        slmId: slm.userId,
        slmName: slm.slmName,
        day,
        count: records.length,
        qualifying: o.carried ? null : records.length + 7,
        carried: !!o.carried,
        notice: o.carried
          ? "Yesterday's data is not complete, so no new list was made: these are your unfinished leads from the last list."
          : null,
        sentAt: o.sent ? at(day, "10:30") : null,
        sendStatus: o.sent ? "sent" : null,
      },
      records,
    );
    if (o.opened)
      await store.markOpened({
        slmId: slm.userId,
        day,
        at: at(day, "11:05"),
        via: o.opened,
      });
    return records;
  }

  const [dr, ap, lr] = SLMS as [
    (typeof SLMS)[number],
    (typeof SLMS)[number],
    (typeof SLMS)[number],
  ];
  const d1 = addDays(today, -1);
  const d2 = addDays(today, -2);
  // Deepa: two earlier days, then today with every state the page draws.
  await list(
    dr,
    d2,
    [
      {
        status: "verified",
        code: "done",
        verifiedOn: d1,
        replyChannel: "whatsapp",
      },
      { status: "verified" },
      {
        status: "replied",
        code: "lost",
        reason: "Treated at another hospital",
        replyChannel: "whatsapp",
      },
    ],
    { sent: true, opened: "whatsapp" },
  );
  const y = await list(
    dr,
    d1,
    [
      { status: "not_verified", code: "done", replyChannel: "whatsapp" },
      {
        status: "verified",
        code: "done",
        verifiedOn: today,
        replyChannel: "website",
      },
      {
        status: "replied",
        code: "call_back",
        callbackOn: addDays(today, 2),
        replyChannel: "whatsapp",
      },
      { status: "expired" },
    ],
    { sent: true, opened: "website", carried: true },
  );
  await list(
    dr,
    today,
    [
      {
        crmLeadId: y[0]!.item.crmLeadId,
        status: "not_verified",
        code: "done",
        firstListedOn: d1,
        replyChannel: "whatsapp",
      },
      { status: "replied", code: "done", replyChannel: "website" },
      {
        status: "replied",
        code: "call_back",
        callbackOn: addDays(today, 3),
        replyChannel: "whatsapp",
      },
      {},
      {},
      {},
    ],
    { sent: true, opened: "website" },
  );
  // Arjun: two unopened, unanswered lists, then today's (sent, not opened): flagged silent today.
  await list(ap, d2, [{}, {}, {}], { sent: true });
  const a1 = await list(ap, d1, [{}, {}], { sent: true });
  await list(
    ap,
    today,
    [
      {
        crmLeadId: a1[0]!.item.crmLeadId,
        status: "escalated",
        firstListedOn: d2,
      },
      {},
      {},
      {},
    ],
    { sent: true },
  );
  await store.flagSilent({
    unitKey: "banjara",
    slmId: ap.userId,
    slmName: ap.slmName,
    day: today,
    listDays: [d1, d2],
  });
  await store.escalate({
    unitKey: "banjara",
    crmLeadId: a1[0]!.item.crmLeadId,
    slmId: ap.userId,
    slmName: ap.slmName,
    firstListedOn: d2,
    escalatedOn: today,
    hours: 48,
    department: a1[0]!.item.department,
    resolvedOn: null,
  });
  // Lakshmi: built, not sent yet.
  await list(lr, today, [{}, {}, {}], { sent: false });

  // Sends go nowhere: recorded for the dev endpoints and tests.
  const sent: StaffMessage[] = [];
  attachPush(d, {
    staff: {
      send: async (m) => {
        sent.push(m);
        return { status: "sent" };
      },
      windowOpen: async () => false,
      template: async () => null,
    },
    patients: {
      send: async () => "failed",
      isOptedOut: async () => true,
      windowOpen: async () => false,
      template: async () => null,
      route: async () => ({ channel: "octa" }),
    },
  });
  attachWorklistHooks(d, {});
  const octa = new FakeOcta("api");
  for (const l of leads) octa.lead(l.crmLeadId, l.slm);
  attachCrm(d, {
    store: new CrmStore(d.db, d.table),
    octa,
    robot: null,
    leads: {
      leads: async (q) => leads.filter((l) => q.unitKeys.includes(l.unitKey)),
    },
    slms: async () => SLMS,
    locked: async () => {},
    supportMail: async () => "held",
    scopeCheck: checkScope,
  });
  return { sent };
}
