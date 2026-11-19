import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadExport } from "../src/octa/data/drill.js";
import {
  FOLLOWUPS_PK,
  REPORTS_PK,
  reportRenderer,
  runScheduledWork,
  type FollowUp,
  type Report,
} from "../src/octa/platform/scheduler.js";
import { createScheduledEntry } from "../src/octa/platform/scheduled-entry.js";
import { createHash } from "node:crypto";
// actions.ts leadKey: imported there it would pull drill.ts past this file's mock of it.
const leadKey = (unitKey: string, uhid: string) =>
  createHash("sha256").update(`${unitKey}|${uhid}`).digest("hex").slice(0, 32);
import { MailUnavailableError, type Mail } from "../src/octa/platform/smtp.js";
import { deps, type Db, type Item } from "../src/octa/platform/store.js";
import { readSheet } from "./xlsx-reader.js";

vi.mock("../src/octa/data/drill.js", () => ({
  loadExport: vi.fn(),
  EXPORT_MAX_ROWS: 10000,
}));
const source = vi.mocked(loadExport);

const now = new Date("2026-11-02T03:30:00Z"); // 09:00 IST, Monday
const row = {
  date: "2026-01-02",
  unit: "hitech",
  department: "Synthetic Dept",
  doctor: "Synthetic Doctor",
  slm: "Synthetic SLM",
  casemix: "MM",
  name: "Synthetic Patient",
  uhid: "SYN-0001",
  reason: null,
  bucket: null,
};
const report: Report = {
  id: "report-1",
  ownerUserId: "owner",
  name: "Synthetic report",
  unitKey: "hitech",
  shared: false,
  definition: { dataset: "pipeline", filters: { casemix: "Surgical" } },
  schedule: {
    cadence: "daily",
    hour: 8,
    recipients: ["owner@synthetic.test", "peer@synthetic.test"],
  },
};
const followup = (days: number, extra: Partial<FollowUp> = {}): FollowUp => ({
  id: "owner-request-1",
  requesterUserId: "owner",
  requesterEmail: "owner@synthetic.test",
  to: ["peer@synthetic.test"],
  slmHeadEmails: [],
  unitKey: "hitech",
  page: "pipeline",
  subject: "Call UHID SYN-0001",
  departments: ["Synthetic Dept"],
  count: 3,
  createdAt: new Date(now.getTime() - days * 86_400_000).toISOString(),
  deliveryStatus: "sent",
  ...extra,
});

let items: Map<string, Item>;
let sent: Mail[];
const key = (pk: string, sk: string) => `${pk}\u0000${sk}`;
const put = (item: Item) =>
  items.set(key(item.pk, item.sk), structuredClone(item));
const db: Db = {
  async get(_t, pk, sk) {
    return structuredClone(items.get(key(pk, sk)));
  },
  async query(_t, pk, o = {}) {
    return {
      items: structuredClone(
        [...items.values()]
          .filter(
            (i) => i.pk === pk && (!o.prefix || i.sk.startsWith(o.prefix)),
          )
          .sort((a, b) => (a.sk < b.sk ? -1 : 1)),
      ),
    };
  },
  async transact(puts) {
    for (const p of puts) {
      const current = items.get(key(p.item.pk, p.item.sk));
      if ((p.ifNew || p.ifVersion === 0) && current) return false;
      if (p.ifVersion && Number(current?.version) !== p.ifVersion) return false;
    }
    for (const p of puts) put(p.item);
    return true;
  },
  async delete(_t, pk, sk) {
    items.delete(key(pk, sk));
  },
  async bump() {
    return true;
  },
};
const seed = (userId: string, user: Record<string, unknown>) =>
  put({ pk: "OCTA#USERS", sk: `USER#${userId}`, user, version: 1 });
const putReport = (r: Report = report) =>
  put({ pk: REPORTS_PK, sk: `REPORT#${r.id}`, report: r, version: 1 });
const putFollowUp = (f: FollowUp) =>
  put({ pk: FOLLOWUPS_PK, sk: `FU#${f.id}`, followup: f, version: 2 });
const attempt = (r = report) =>
  items.get(
    key(`OCTA#SCHEDULE#${REPORTS_PK}#REPORT#${r.id}`, "report#2026-11-02"),
  );
const defaultRender = reportRenderer.render;
const flat = (mail: Mail) =>
  readSheet(mail.attachments![0]!.content as Buffer).rows.flat();

beforeEach(() => {
  items = new Map();
  sent = [];
  deps.db = db;
  deps.tables.config = "config";
  deps.now = () => now;
  deps.appUrl = "https://synthetic.test/uat/";
  // The go-live switch is off by default (owner decision); these exercise the work behind it.
  put({
    pk: "OCTA#SETTING#automaticEmails",
    sk: "CURRENT",
    version: 1,
    value: { enabled: true },
  });
  put({
    pk: "OCTA#SETTING#slmRouting",
    sk: "CURRENT",
    version: 1,
    value: { hitech: { "Synthetic Dept": "peer@synthetic.test" } },
  });
  deps.sendMail = async (m) => void sent.push(m);
  reportRenderer.render = defaultRender;
  seed("owner", {
    role: "unit-head",
    displayName: "Synthetic Owner",
    unitKeys: ["hitech"],
    email: "owner@synthetic.test",
  });
  seed("peer", {
    role: "slm",
    displayName: "Synthetic Peer",
    unitKeys: ["hitech"],
    email: "peer@synthetic.test",
  });
  seed("head", {
    role: "slm-head",
    displayName: "Synthetic Head",
    unitKeys: ["hitech"],
    email: "head@synthetic.test",
  });
  source
    .mockReset()
    .mockImplementation(async () => ({ rows: [row], status: "available" }));
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("scheduled report renderer", () => {
  it("sends a re-queried workbook to the schedule's recipients, once a day", async () => {
    putReport();
    const result = await runScheduledWork(now);
    expect(result).toMatchObject({ reports: 1, failures: 0 });
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.to).toEqual(report.schedule!.recipients);
    expect(mail.fromName).toBe("Synthetic Owner via Command Center");
    expect(mail.attachments![0]!.filename).toBe(
      "octa-report-1-2026-11-02.xlsx",
    );
    expect(flat(mail)).toEqual(
      expect.arrayContaining(["SYN-0001", "Unit: Hitech City"]),
    );
    expect(flat(mail).join("|")).toContain("Case mix=Surgical");
    expect(mail.html).toContain("Synthetic report");
    expect(mail.html).toContain("1 record");
    expect(mail.html).not.toContain("SYN-0001");
    expect(source.mock.calls[0]![0]).toMatchObject({
      unitKeys: ["hitech"],
      casemix: "Surgical",
      from: "2026-11-01",
      to: "2026-11-02",
    });
    await runScheduledWork(now);
    expect(sent).toHaveLength(1);
    expect(source).toHaveBeenCalledTimes(1);
  });

  it("uses saved dates and columns when the definition has them", async () => {
    putReport({
      ...report,
      definition: {
        dataset: "pipeline",
        filters: { from: "2026-03-01", to: "2026-03-31" },
        columns: ["UHID", "SLM"],
      },
    });
    await runScheduledWork(now);
    expect(source.mock.calls[0]![0]).toMatchObject({
      from: "2026-03-01",
      to: "2026-03-31",
    });
    const rows = readSheet(sent[0]!.attachments![0]!.content as Buffer).rows;
    expect(rows.at(-2)).toEqual(["UHID", "SLM"]);
    expect(rows.at(-1)).toEqual(["SYN-0001", "Synthetic SLM"]);
  });

  it.each([
    ["no definition", {}],
    ["unknown dataset", { dataset: "nope", filters: {} }],
    ["client rows", { dataset: "pipeline", filters: {}, rows: [row] }],
    [
      "row narrowing",
      { dataset: "pipeline", filters: { uhids: ["SYN-0001"] } },
    ],
  ])("rejects %s rather than inventing a report", async (_, definition) => {
    await expect(defaultRender({ ...report, definition })).rejects.toThrow(
      /unavailable/i,
    );
    expect(source).not.toHaveBeenCalled();
  });

  it("will not mail a dataset a recipient cannot open", async () => {
    seed("peer", {
      role: "slm",
      displayName: "Synthetic Peer",
      unitKeys: ["hitech"],
      email: "peer@synthetic.test",
      pages: ["compliance"],
    });
    putReport();
    const result = await runScheduledWork(now);
    expect(result.failures).toBe(1);
    expect(source).not.toHaveBeenCalled();
    expect(sent.every((m) => !m.attachments)).toBe(true);
  });
});

describe("scheduled report failure", () => {
  it("notifies the owner without data when the source is unavailable, and never retries", async () => {
    source.mockResolvedValue({
      rows: [],
      status: "unavailable",
      reason: "Synthetic gap",
    } as never);
    putReport();
    const result = await runScheduledWork(now);
    expect(result).toMatchObject({ reports: 0, failures: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(["owner@synthetic.test"]);
    expect(sent[0]!.subject).toContain("could not be sent");
    expect(sent[0]!.attachments).toBeUndefined();
    expect(attempt()!.status).toBe("failed");
    await runScheduledWork(now);
    expect(sent).toHaveLength(1);
  });

  it("tells the owner an uncertain send was not confirmed, and does not resend", async () => {
    putReport();
    const calls: Mail[] = [];
    deps.sendMail = async (m) => {
      calls.push(m);
      if (m.attachments) throw new Error("lost verdict");
    };
    await runScheduledWork(now);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.subject).toContain("could not be confirmed");
    expect(attempt()!.status).toBe("uncertain");
    await runScheduledWork(now);
    expect(calls).toHaveLength(2);
  });

  it("survives the notice itself failing", async () => {
    putReport();
    deps.sendMail = async () => {
      throw new MailUnavailableError();
    };
    await expect(runScheduledWork(now)).resolves.toMatchObject({ failures: 1 });
    expect(attempt()!.status).toBe("failed");
  });

  it("does not notify a disabled owner", async () => {
    seed("owner", {
      role: "unit-head",
      displayName: "Synthetic Owner",
      unitKeys: ["hitech"],
      email: "owner@synthetic.test",
      disabled: true,
    });
    putReport();
    await runScheduledWork(now);
    expect(sent).toHaveLength(0);
  });
});

describe("Lambda entry", () => {
  const event = {
    source: "aws.events",
    "detail-type": "Scheduled Event",
    time: now.toISOString(),
  };
  const context = { getRemainingTimeInMillis: () => 280_000 };
  const entry = () =>
    createScheduledEntry({ ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "config" });

  it("runs nudges at 2 days, copies the SLM Head at 4, and reports only counts", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => {
      lines.push(line);
    });
    putFollowUp(followup(2));
    const first = await entry()(event, context);
    expect(first).toMatchObject({ nudges: 1, escalations: 0, failures: 0 });
    expect(sent[0]!.to).toEqual(["owner@synthetic.test"]);
    expect(sent[0]!.cc).toEqual([]);
    expect(sent[0]!.fromName).toBe("Synthetic Owner via Command Center");
    expect(sent[0]!.subject).toBe(
      "Reminder (2 days): follow-up pending for Hitech City Synthetic Dept",
    );
    expect(sent[0]!.html).toContain(
      "A follow-up requested on 2026-10-31 by Synthetic Owner is still open for 3 leads. Please review them in the Command Center: https://synthetic.test/uat/",
    );
    expect(JSON.stringify(sent[0])).not.toContain("SYN-0001");

    const later = new Date(now.getTime() + 2 * 86_400_000).toISOString();
    deps.now = () => new Date(later);
    const second = await entry()({ ...event, time: later }, context);
    expect(second).toMatchObject({ nudges: 0, escalations: 1 });
    expect(sent[1]!.to).toEqual(["owner@synthetic.test"]);
    expect(sent[1]!.cc).toEqual(["head@synthetic.test"]);
    expect(sent[1]!.subject).toBe(
      "Reminder (4 days): follow-up pending for Hitech City Synthetic Dept",
    );
    expect(JSON.stringify(sent[1])).not.toContain("SYN-0001");

    await entry()({ ...event, time: later }, context);
    expect(sent).toHaveLength(2);
    const logged = lines.join("\n");
    expect(logged).toContain("octa_scheduled_work");
    for (const secret of ["synthetic.test", "SYN-0001"])
      expect(logged).not.toContain(secret);
  });

  it("closes a follow-up whose leads have all converted or been lost, instead of nudging", async () => {
    const tracked = {
      selection: { kind: "pipeline", filters: {} },
      leadKeys: [leadKey("hitech", "SYN-0001")],
    };
    // Still open: nudged as usual.
    putFollowUp(followup(2, tracked));
    expect(await entry()(event, context)).toMatchObject({ nudges: 1 });
    // No longer in the open pipeline: closed, not nudged, and the record still holds no UHID.
    sent = [];
    putFollowUp(followup(2, { ...tracked, id: "owner-request-2" }));
    source.mockImplementation(async () => ({
      rows: [{ ...row, uhid: "SYN-0002" }],
      status: "available",
    }));
    expect(await entry()(event, context)).toMatchObject({ nudges: 0 });
    expect(sent).toHaveLength(0);
    const stored = [...items.values()].find(
      (i) => (i.followup as FollowUp | undefined)?.id === "owner-request-2",
    )!.followup as FollowUp;
    expect(stored.closedReason).toBe("leads_closed");
    expect(stored.closedAt).toBeDefined();
    // What this check stores is filters and one-way keys, never the UHID (the subject is the
    // sender's own free text, which the fixture puts a UHID in on purpose).
    expect(JSON.stringify([stored.selection, stored.leadKeys])).not.toContain(
      "SYN-0001",
    );
  });

  it("uses the nudge template from Settings", async () => {
    put({
      pk: "OCTA#SETTING#emailTemplates",
      sk: "CURRENT",
      version: 1,
      value: {
        nudge: { subject: "Chase {days} {department}", body: "By {sender}" },
      },
    });
    putFollowUp(followup(2));
    await entry()(event, context);
    expect(sent[0]!.subject).toBe("Chase 2 Synthetic Dept");
    expect(sent[0]!.html).toContain("By Synthetic Owner");
  });

  it("sends nothing and names the SLM when a department is no longer mapped", async () => {
    put({
      pk: "OCTA#SETTING#slmRouting",
      sk: "CURRENT",
      version: 2,
      value: { hitech: {} },
    });
    putFollowUp(followup(2));
    const result = await entry()(event, context);
    expect(result).toMatchObject({ nudges: 0, failures: 1 });
    expect(sent).toHaveLength(0);
    const outcome = [...items.values()].find(
      (i) =>
        i.action === "scheduler.outcome" &&
        (i.detail as { status: string }).status === "failed",
    )!;
    expect(outcome.detail).toMatchObject({
      missing: [{ name: "SLM for Synthetic Dept", reason: "slm_not_mapped" }],
    });
  });

  it("sends no nudge for closed, failed or uncertain follow-ups", async () => {
    putFollowUp(followup(5, { id: "a", closedAt: now.toISOString() }));
    putFollowUp(followup(5, { id: "b", deliveryStatus: "failed" }));
    putFollowUp(followup(5, { id: "c", deliveryStatus: "uncertain" }));
    const result = await entry()(event, context);
    expect(result).toMatchObject({ nudges: 0, escalations: 0, failures: 0 });
    expect(sent).toHaveLength(0);
  });

  it("refuses anything that is not a scheduled event", async () => {
    putFollowUp(followup(2));
    for (const bad of [
      null,
      {},
      { source: "aws.events" },
      { requestContext: { http: { method: "POST" } } },
      { source: "evil", "detail-type": "Scheduled Event" },
    ])
      await expect(entry()(bad, context)).rejects.toThrow(/not a scheduled/i);
    expect(sent).toHaveLength(0);
  });

  it("fails closed without its configuration table", async () => {
    putFollowUp(followup(2));
    await expect(createScheduledEntry({})(event, context)).rejects.toThrow(
      /configuration/i,
    );
    expect(sent).toHaveLength(0);
  });

  it("leaves remaining work for the next run when time is short", async () => {
    putFollowUp(followup(2));
    putReport();
    const result = await entry()(event, {
      getRemainingTimeInMillis: () => 1000,
    });
    expect(result).toMatchObject({ reports: 0, nudges: 0, deferred: 2 });
    expect(sent).toHaveLength(0);
  });
});
