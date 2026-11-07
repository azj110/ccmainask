import { beforeEach, expect, it } from "vitest";
import {
  reportRenderer,
  runScheduledWork,
  REPORTS_PK,
  FOLLOWUPS_PK,
  type Report,
} from "../src/octa/platform/scheduler.js";
import { seedTestUsers } from "../src/octa/platform/seed-test-users.js";
import { deps, type Item } from "../src/octa/platform/store.js";

const defaultRenderer = reportRenderer.render;
const now = new Date("2026-11-02T03:30:00Z");
const report: Report = {
  id: "report-1",
  ownerUserId: "owner",
  name: "Real report",
  unitKey: "hitech",
  shared: false,
  definition: {},
  schedule: { cadence: "daily", hour: 8, recipients: ["owner@care.test"] },
};
let rows: Map<string, Item>;
let sends: number;
const key = (pk: string, sk: string) => `${pk}/${sk}`;
const put = (item: Item) =>
  rows.set(key(item.pk, item.sk), structuredClone(item));
beforeEach(() => {
  rows = new Map();
  sends = 0;
  // The go-live switch is off by default (owner decision); these exercise the work behind it.
  put({
    pk: "OCTA#SETTING#automaticEmails",
    sk: "CURRENT",
    version: 1,
    value: { enabled: true },
  });
  reportRenderer.render = defaultRenderer;
  deps.now = () => now;
  deps.sendMail = async (m) => {
    // Failure notices carry no report data; these count report deliveries.
    if (m.subject.startsWith("Scheduled report")) return;
    sends++;
  };
  deps.db = {
    async get(_t, pk, sk) {
      const r = rows.get(key(pk, sk));
      return r && structuredClone(r);
    },
    async query(_t, pk, opts = {}) {
      const all = [...rows.values()]
        .filter(
          (r) =>
            r.pk === pk &&
            (!opts.prefix || r.sk.startsWith(opts.prefix)) &&
            (!opts.cursor || r.sk > opts.cursor),
        )
        .sort((a, b) => a.sk.localeCompare(b.sk));
      return {
        items: structuredClone(all.slice(0, 1)),
        ...(all.length > 1 ? { cursor: all[0]!.sk } : {}),
      };
    },
    async transact(puts) {
      for (const p of puts) {
        const prior = rows.get(key(p.item.pk, p.item.sk));
        if ((p.ifNew || p.ifVersion === 0) && prior) return false;
        if (p.ifVersion && prior?.version !== p.ifVersion) return false;
      }
      puts.forEach((p) => put(p.item));
      return true;
    },
    async delete(_t, pk, sk) {
      rows.delete(key(pk, sk));
    },
    async bump() {
      return true;
    },
  };
  put({
    pk: "OCTA#USERS",
    sk: "USER#owner",
    user: {
      role: "unit-head",
      displayName: "Owner",
      email: "owner@care.test",
      unitKeys: ["hitech"],
    },
    version: 1,
  });
  put({ pk: REPORTS_PK, sk: "REPORT#report-1", report, version: 1 });
});
it("default renderer fails closed rather than inventing a ready report", async () => {
  await expect(reportRenderer.render(report)).rejects.toThrow(/unavailable/i);
});

it("failed delivery preserves success markers, records uncertainty, and never retries that occurrence", async () => {
  reportRenderer.render = async () => ({ html: "approved" });
  deps.sendMail = async (m) => {
    // Failure notices carry no report data; these count report deliveries.
    if (m.subject.startsWith("Scheduled report")) return;
    sends++;
    throw new Error("transport may have accepted");
  };
  expect(await runScheduledWork(now)).toMatchObject({
    reports: 0,
    failures: 1,
  });
  expect(
    (rows.get(key(REPORTS_PK, "REPORT#report-1"))!.report as Report)
      .lastSentDate,
  ).toBeUndefined();
  expect([...rows.values()].some((r) => r.status === "uncertain")).toBe(true);
  expect(
    [...rows.values()]
      .filter((r) => String(r.pk).startsWith("OCTA#AUDIT#"))
      .map((r) => r.action),
  ).toEqual(expect.arrayContaining(["scheduler.attempt", "scheduler.outcome"]));
  await runScheduledWork(now);
  expect(sends).toBe(1);
});

it.each(["disabled", "doctor", "unit", "recipient", "pages"])(
  "revalidates %s authorization before rendering",
  async (change) => {
    let renders = 0;
    reportRenderer.render = async () => {
      renders++;
      return { html: "approved" };
    };
    const owner = rows.get(key("OCTA#USERS", "USER#owner"))!;
    const u = owner.user as Record<string, unknown>;
    if (change === "pages") u.pages = ["pipeline"];
    if (change === "disabled") u.disabled = true;
    if (change === "doctor") {
      u.role = "doctor";
      u.doctorName = "Doctor";
    }
    if (change === "unit") u.unitKeys = ["indore"];
    if (change === "recipient")
      (
        rows.get(key(REPORTS_PK, "REPORT#report-1"))!.report as Report
      ).schedule!.recipients = ["outsider@care.test"];
    expect(await runScheduledWork(now)).toMatchObject({
      reports: 0,
      failures: 1,
    });
    expect(renders).toBe(0);
    expect(sends).toBe(0);
  },
);
it("walks every reports and followups page and resolves current requester and SLM head scope", async () => {
  reportRenderer.render = async () => ({ html: "approved" });
  put({
    pk: REPORTS_PK,
    sk: "REPORT#report-2",
    report: { ...report, id: "report-2" },
    version: 1,
  });
  put({
    pk: "OCTA#USERS",
    sk: "USER#slm",
    user: {
      role: "slm-head",
      displayName: "SLM",
      email: "slm@care.test",
      unitKeys: ["hitech"],
    },
    version: 1,
  });
  for (const id of ["a", "b"])
    put({
      pk: FOLLOWUPS_PK,
      sk: `FU#${id}`,
      version: 1,
      followup: {
        deliveryStatus: "sent",
        id,
        requesterUserId: "owner",
        requesterEmail: "stale@care.test",
        to: ["owner@care.test"],
        slmHeadEmails: [],
        unitKey: "hitech",
        subject: "Follow up",
        createdAt: "2026-10-28T00:00:00Z",
      },
    });
  const sent: Parameters<typeof deps.sendMail>[0][] = [];
  deps.sendMail = async (m) => {
    sent.push(m);
  };
  expect(await runScheduledWork(now)).toMatchObject({
    reports: 2,
    escalations: 2,
    failures: 0,
  });
  expect(
    sent
      .filter((m) => m.subject.startsWith("Escalation"))
      .every(
        (m) => m.to[0] === "owner@care.test" && m.cc?.[0] === "slm@care.test",
      ),
  ).toBe(true);
  expect(await runScheduledWork(now)).toMatchObject({
    reports: 0,
    escalations: 0,
    failures: 0,
  });
});

it("seed refuses to create accounts without secure credential delivery", async () => {
  rows.clear();
  await expect(seedTestUsers()).rejects.toThrow(/secure credential delivery/i);
  expect(rows.size).toBe(0);
});

it("concurrent runs claim an occurrence only once", async () => {
  reportRenderer.render = async () => ({ html: "approved" });
  const result = await Promise.all([
    runScheduledWork(now),
    runScheduledWork(now),
  ]);
  expect(result.reduce((n, r) => n + r.reports, 0)).toBe(1);
  expect(sends).toBe(1);
});
it("unavailable renderer records failure without claiming report delivery", async () => {
  expect(await runScheduledWork(now)).toMatchObject({
    reports: 0,
    failures: 1,
  });
  expect(
    (rows.get(key(REPORTS_PK, "REPORT#report-1"))!.report as Report)
      .lastSentDate,
  ).toBeUndefined();
  expect([...rows.values()].some((r) => r.status === "failed")).toBe(true);
  expect(sends).toBe(0);
});
it.each([2, 4])(
  "failed followup delivery at day %s leaves no success markers",
  async (days) => {
    rows.delete(key(REPORTS_PK, "REPORT#report-1"));
    put({
      pk: "OCTA#USERS",
      sk: "USER#slm",
      user: {
        role: "slm-head",
        displayName: "SLM",
        email: "slm@care.test",
        unitKeys: ["hitech"],
      },
      version: 1,
    });
    put({
      pk: FOLLOWUPS_PK,
      sk: "FU#a",
      version: 1,
      followup: {
        deliveryStatus: "sent",
        id: "a",
        requesterUserId: "owner",
        requesterEmail: "owner@care.test",
        to: ["owner@care.test"],
        slmHeadEmails: [],
        unitKey: "hitech",
        subject: "Follow up",
        createdAt: new Date(now.getTime() - days * 86400000).toISOString(),
      },
    });
    deps.sendMail = async (m) => {
      // Failure notices carry no report data; these count report deliveries.
      if (m.subject.startsWith("Scheduled report")) return;
      sends++;
      throw new Error("uncertain");
    };
    expect(await runScheduledWork(now)).toMatchObject({
      nudges: 0,
      escalations: 0,
      failures: 1,
    });
    const f = rows.get(key(FOLLOWUPS_PK, "FU#a"))!.followup as Record<
      string,
      unknown
    >;
    expect(f.nudgedAt).toBeUndefined();
    expect(f.escalatedAt).toBeUndefined();
    await runScheduledWork(now);
    expect(sends).toBe(1);
  },
);
it("seed delivers credentials only through callback, never returns them, and skips existing accounts", async () => {
  rows.clear();
  const delivered: string[] = [];
  const deliver = async ({
    userId,
    password,
  }: {
    userId: string;
    password: string;
  }) => {
    expect(password.length).toBeGreaterThanOrEqual(24);
    delivered.push(userId);
  };
  const result = await seedTestUsers("care.test", deliver);
  expect(result).toHaveLength(5);
  expect(delivered).toHaveLength(5);
  expect(JSON.stringify(result)).not.toContain("password");
  expect(
    (await seedTestUsers("care.test", deliver)).every(
      (r) => r.status === "exists",
    ),
  ).toBe(true);
  expect(delivered).toHaveLength(5);
});
it("seed sanitizes secure-delivery errors and stops the batch", async () => {
  rows.clear();
  await expect(
    seedTestUsers(undefined, async () => {
      throw new Error("secret provider detail");
    }),
  ).rejects.toThrow(
    /^secure credential delivery failed for test-cxo; account recovery required$/,
  );
  expect([...rows.values()].filter((r) => r.pk === "OCTA#USERS")).toHaveLength(
    1,
  );
});

it("attempt audit failure prevents rendering and delivery", async () => {
  const transact = deps.db.transact;
  deps.db.transact = async (puts) => {
    if (puts.some((p) => p.item.action === "scheduler.attempt"))
      throw new Error("audit unavailable");
    return transact(puts);
  };
  reportRenderer.render = async () => {
    throw new Error("must not render");
  };
  await expect(runScheduledWork(now)).rejects.toThrow("audit unavailable");
  expect(sends).toBe(0);
});
it("delivery finalization conflict records uncertainty without retrying", async () => {
  reportRenderer.render = async () => ({ html: "approved" });
  deps.sendMail = async (m) => {
    // Failure notices carry no report data; these count report deliveries.
    if (m.subject.startsWith("Scheduled report")) return;
    sends++;
    const item = rows.get(key(REPORTS_PK, "REPORT#report-1"))!;
    item.version = Number(item.version) + 1;
  };
  expect(await runScheduledWork(now)).toMatchObject({
    reports: 0,
    failures: 1,
  });
  expect([...rows.values()].some((r) => r.status === "uncertain")).toBe(true);
  expect(
    (rows.get(key(REPORTS_PK, "REPORT#report-1"))!.report as Report)
      .lastSentDate,
  ).toBeUndefined();
  await runScheduledWork(now);
  expect(sends).toBe(1);
});
it("refuses stale report delivery when the report changes during rendering", async () => {
  reportRenderer.render = async () => {
    const item = rows.get(key(REPORTS_PK, "REPORT#report-1"))!;
    item.version = Number(item.version) + 1;
    return { html: "approved" };
  };
  expect(await runScheduledWork(now)).toMatchObject({
    reports: 0,
    failures: 1,
  });
  expect(sends).toBe(0);
});
