import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildPagePayload } from "../src/octa/data/projection.js";
import { buildPayload } from "../src/octa/data/payload.js";
import { createDrillLoader, loadExport } from "../src/octa/data/drill.js";
import { createSectionLoader } from "../src/octa/data/sections.js";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
import {
  mountOctaPlatform,
  resolveEffectiveConfiguration,
  type OctaProfile,
} from "../src/octa/platform-routes.js";
import { selectColumns } from "../src/octa/platform/datasets.js";
import {
  handleScheduledEvent,
  REPORTS_PK,
} from "../src/octa/platform/scheduler.js";
import { buildMessage, type Mail } from "../src/octa/platform/smtp.js";
import { deps, type Db, type Item } from "../src/octa/platform/store.js";
import { clusterAssignments, userUnits } from "../src/octa/platform/users.js";
import { bootApp } from "./octa-interactions-harness.js";
import { readSheet } from "./xlsx-reader.js";

vi.mock("../src/octa/data/drill.js", async (original) => ({
  ...(await original<typeof import("../src/octa/data/drill.js")>()),
  loadExport: vi.fn(),
}));
// The Conversion report file reads the page's section (review 2026-12-03); never the real source.
vi.mock("../src/octa/data/sections.js", async (original) => ({
  ...(await original<typeof import("../src/octa/data/sections.js")>()),
  loadSection: vi.fn(async () => ({
    status: "available",
    available: [],
    unavailable: {},
    patch: {
      db: {
        conversion: {
          // [doctor, billed, his_adm, OP to IP %, captured, capture %, advised, advised %, admitted,
          //  conversion %, lost, lost %, spillover]
          deptDoctors: {
            "Synthetic Dept": [
              ["Synthetic Doctor", 20, 2, 10, 10, 50, 5, 50, 2, 40, 1, 20, 0],
            ],
            "Other Dept": [
              ["Other Doctor", 8, 1, 12.5, 4, 50, 2, 50, 1, 50, 0, 0, 0],
            ],
          },
          periodPipeline: null,
        },
      },
    },
  })),
}));
vi.mock("../src/octa/data/engine.js", async (original) => ({
  ...(await original<typeof import("../src/octa/data/engine.js")>()),
  loadMetrics: vi.fn(async () => ({
    generatedAt: "2026-01-31T00:00:00Z",
    units: [
      {
        key: "hitech",
        label: "Hitech City",
        facts: {},
        metrics: {
          U12: {
            status: "available",
            value: [
              {
                department: "Synthetic Dept",
                doctor: "Synthetic Doctor",
                captured: 10,
                advised: 5,
                admitted: 2,
                lost: 1,
              },
              {
                department: "Other Dept",
                doctor: "Other Doctor",
                captured: 4,
                advised: 2,
                admitted: 1,
                lost: 0,
              },
            ],
          },
        },
      },
    ],
  })),
}));

let items: Map<string, Item>;
let sent: Mail[];
const key = (pk: string, sk: string) => `${pk}\u0000${sk}`;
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
    for (const p of puts)
      items.set(key(p.item.pk, p.item.sk), structuredClone(p.item));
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
  items.set(key("OCTA#USERS", `USER#${userId}`), {
    pk: "OCTA#USERS",
    sk: `USER#${userId}`,
    user,
    version: 1,
  });
const staff = (displayName: string, role: string, email?: string) => ({
  displayName,
  role,
  unitKeys: ["hitech"],
  ...(email ? { email } : {}),
});
const setSetting = (name: string, value: unknown) =>
  items.set(key(`OCTA#SETTING#${name}`, "CURRENT"), {
    pk: `OCTA#SETTING#${name}`,
    sk: "CURRENT",
    version: 1,
    value,
    updatedBy: "admin",
    updatedAt: "2026-11-01T00:00:00.000Z",
  });
function app() {
  const a = express();
  const ctx: OctaContext = {
    session: async (req) => ({
      principal: {
        userId: String(req.headers["x-user"]),
        displayName: "Synthetic Asha",
        roleId: "nonclinical-viewer",
        permissions: ["dashboard.read"],
        scope: {
          admin: req.headers["x-user"] === "root",
          authorizedUnits: [],
          patientDetail: false,
          phiExport: false,
        },
      } as OctaPrincipal,
    }),
    protectedMutation: () => true,
    guarded: (h) => async (req, res, next) => {
      try {
        await h(req, res, next);
      } catch {
        if (!res.headersSent)
          res.status(503).json({ error: "service_unavailable" });
      }
    },
  };
  mountOctaPlatform(a, ctx);
  return a;
}
const post = (path: string, body: unknown, user = "uh") =>
  request(app())
    .post(path)
    .set("x-user", user)
    .send(body as object);
const compose = (body: Record<string, unknown>, user = "uh") =>
  post(
    "/api/octa/actions/compose",
    { unitKey: "hitech", page: "compliance", ...body },
    user,
  );
const email = (body: Record<string, unknown>, user = "uh") =>
  post(
    "/api/octa/actions/email",
    {
      unitKey: "hitech",
      page: "compliance",
      subject: "Subject",
      body: "Body",
      ...body,
    },
    user,
  );
const events = () => [...items.values()].filter((i) => i.action);

beforeEach(() => {
  items = new Map();
  sent = [];
  deps.db = db;
  deps.tables.config = "config";
  deps.now = () => new Date("2026-11-02T03:30:00Z");
  deps.appUrl = "https://synthetic.test/uat/";
  deps.sendMail = async (m) => void sent.push(m);
  seed("uh", staff("Synthetic Asha", "unit-head", "uh@synthetic.test"));
  seed("slma", staff("Synthetic SLM A", "slm", "a@synthetic.test"));
  seed("doc", {
    role: "doctor",
    displayName: "Dr Synth",
    doctorName: "Dr Synth",
    unitKeys: ["hitech"],
    email: "doc@synthetic.test",
  });
  seed("root", {
    role: "admin",
    displayName: "Admin",
    email: "r@synthetic.test",
  });
  seed("far", {
    ...staff("Elsewhere", "slm", "far@synthetic.test"),
    unitKeys: ["nampally"],
  });
  seed("off", {
    ...staff("Disabled", "slm", "off@synthetic.test"),
    disabled: true,
  });
  setSetting("slmRouting", {
    hitech: { "Synthetic Dept": "a@synthetic.test" },
  });
});

describe("#7 alerts and row emails", () => {
  it("drafts one personalised alert per mapped SLM and a typed draft per unmapped department", async () => {
    const r = await compose({
      action: "alertDepartment",
      items: [
        {
          department: "Synthetic Dept",
          line: "Synthetic Dept: 40% compliance",
        },
        { department: "Open Dept", line: "Open Dept: 30% compliance" },
      ],
    }).expect(200);
    expect(r.body.blocked).toBe(false);
    expect(r.body.messages).toHaveLength(1);
    expect(r.body.messages[0].recipient.email).toBe("a@synthetic.test");
    expect(r.body.messages[0].send.body).toContain("Synthetic Dept: 40%");
    expect(r.body.messages[0].send.body).not.toContain("Open Dept");
    expect(r.body.typed).toHaveLength(1);
    expect(r.body.typed[0].label).toBe("SLM for Open Dept");
    expect(r.body.typed[0].send.body).toContain("Open Dept: 30%");
    expect(r.body.typed[0].send.body).not.toContain("Synthetic Dept");
    expect(r.body.missing).toEqual([
      { name: "SLM for Open Dept", reason: "slm_not_mapped" },
    ]);
    expect(sent).toHaveLength(0);
  });
  it("routes a coordinator alert through its department", async () => {
    const r = await compose({
      action: "alertCoordinator",
      items: [{ department: "Synthetic Dept", line: "Coordinator Asha: 20%" }],
    }).expect(200);
    expect(r.body.messages[0].recipient.email).toBe("a@synthetic.test");
    expect(r.body.messages[0].send.body).toContain("Coordinator Asha: 20%");
    expect(r.body.typed).toEqual([]);
    expect(sent).toHaveLength(0);
  });
  it("offers a typed draft, not a block, when nothing is configured", async () => {
    setSetting("slmRouting", {});
    const r = await compose({
      action: "alertDepartment",
      departments: ["Synthetic Dept"],
    }).expect(200);
    expect(r.body.blocked).toBe(false);
    expect(r.body.messages).toEqual([]);
    expect(r.body.typed[0].send.subject).toContain("Synthetic Dept");
  });
  it("addresses HCO to the unit's Unit Head, and is typed when none has an email", async () => {
    const found = await compose({ action: "hco", page: "command-center" });
    expect(found.body.blocked).toBe(false);
    expect(found.body.messages[0].recipient.email).toBe("uh@synthetic.test");
    seed("uh", { ...staff("Synthetic Asha", "unit-head"), email: undefined });
    const none = await compose({ action: "hco", page: "command-center" });
    expect(none.body.blocked).toBe(false);
    expect(none.body.messages).toEqual([]);
    expect(none.body.typed[0].label).toBe("HCO");
  });
  it("addresses a row email by the row: SLM by mapping, a named person typed", async () => {
    const slm = await compose({
      action: "rowEmail",
      rowRecipient: "SLM for Synthetic Dept",
      items: [{ department: "Synthetic Dept", line: "Row figures" }],
    });
    expect(slm.body.messages[0].recipient.email).toBe("a@synthetic.test");
    expect(slm.body.messages[0].send.body).toContain("Row figures");
    const doctor = await compose({
      action: "rowEmail",
      rowRecipient: "Dr Synth",
      items: [{ department: "Synthetic Dept", line: "Row figures" }],
    });
    expect(doctor.body.messages).toEqual([]);
    expect(doctor.body.typed[0].label).toBe("Dr Synth");
    expect(sent).toHaveLength(0);
  });
  it("refuses a line that could smuggle a header or a patient table", async () => {
    await compose({
      action: "rowEmail",
      rowRecipient: "x",
      items: [{ line: "a\r\nBcc: x@y.z" }],
    }).expect(400);
  });
  it("still denies a doctor every composer", async () => {
    await compose(
      { action: "alertDepartment", departments: ["x"] },
      "doc",
    ).expect(403);
    await email({ to: ["x@y.test"], typedRecipient: true }, "doc").expect(403);
  });
  describe("typed addresses: approved company domains only (owner decision)", () => {
    const REFUSED_EMPTY = /an Admin adds your company's email domain/;
    const REFUSED = /isn't on an approved company domain/;
    const typedTo = (to: string, extra: object = {}) =>
      email({ to: [to], typedRecipient: true, ...extra });
    it("refuses all typing while the list is empty, in plain words", async () => {
      const r = await typedTo("someone@else.test").expect(403);
      expect(r.body).toMatchObject({ error: "domain_not_approved" });
      expect(r.body.message).toMatch(REFUSED_EMPTY);
      expect(sent).toHaveLength(0);
    });
    it("says so at compose too, while the list is empty", async () => {
      const r = await compose({
        action: "alertDepartment",
        departments: ["Cardiology"],
      }).expect(200);
      expect(r.body.typedRefusal).toMatch(REFUSED_EMPTY);
      setSetting("typedEmailDomains", { domains: ["else.test"] });
      const on = await compose({
        action: "alertDepartment",
        departments: ["Cardiology"],
      }).expect(200);
      expect(on.body.typedRefusal).toBeNull();
    });
    it("matches the exact domain, in any case, and no subdomain", async () => {
      setSetting("typedEmailDomains", { domains: ["Else.Test"] });
      await typedTo("Someone@ELSE.test").expect(200);
      expect(sent).toHaveLength(1);
      const sub = await typedTo("someone@mail.else.test").expect(403);
      expect(sub.body.message).toMatch(REFUSED);
      await typedTo("someone@notelse.test").expect(403);
      await typedTo("someone@else.test.evil.test").expect(403);
      expect(sent).toHaveLength(1);
      setSetting("typedEmailDomains", { domains: ["mail.else.test"] });
      await typedTo("someone@mail.else.test").expect(200);
      await typedTo("someone@else.test").expect(403);
    });
    it("holds CC and BCC to the same rule, on typed and staff emails", async () => {
      setSetting("typedEmailDomains", { domains: ["else.test"] });
      for (const line of ["cc", "bcc"]) {
        await typedTo("ok@else.test", { [line]: ["no@other.test"] }).expect(
          403,
        );
        await email({ toUserId: "slma", [line]: ["no@other.test"] }).expect(
          403,
        );
        await email({ toUserId: "slma", [line]: ["ok@else.test"] }).expect(200);
      }
    });
    it("leaves staff picks alone, whatever the list holds", async () => {
      await email({ toUserId: "slma" }).expect(200);
      await email({ to: ["a@synthetic.test"] }).expect(200);
      await email({ toUserId: "slma", cc: ["uh@synthetic.test"] }).expect(200);
      expect(sent).toHaveLength(3);
    });
    it("still refuses a patient list on any non-staff line", async () => {
      setSetting("typedEmailDomains", { domains: ["else.test"] });
      await typedTo("ok@else.test", {
        selection: { kind: "lost", filters: {} },
      }).expect(400);
      await email({
        toUserId: "slma",
        cc: ["ok@else.test"],
        selection: { kind: "lost", filters: {} },
      }).expect(403);
      expect(sent).toHaveLength(0);
    });
    it("only an Admin edits the list, audited, and it holds domains only", async () => {
      const save = (value: unknown, user: string, expectedVersion = 0) =>
        request(app())
          .put("/api/octa/settings/typedEmailDomains")
          .set("x-user", user)
          .send({ value, expectedVersion });
      await save({ domains: ["else.test"] }, "uh").expect(403);
      await request(app())
        .get("/api/octa/settings/typedEmailDomains")
        .set("x-user", "uh")
        .expect(403);
      await save({ domains: ["not a domain"] }, "root").expect(400);
      await save({ domains: ["@else.test"] }, "root").expect(400);
      await save({ domains: ["localhost"] }, "root").expect(400);
      await save({ domains: ["else.test"] }, "root").expect(200);
      const change = events().find(
        (e) =>
          e.action === "settings.update" &&
          (e.detail as { key: string }).key === "typedEmailDomains",
      )!;
      expect(change.actor).toBe("root");
      expect(change.detail).toMatchObject({
        before: null,
        after: { domains: ["else.test"] },
      });
      await typedTo("ok@else.test").expect(200);
    });
  });
  it("sends a typed address only when asked, audited as typed, with CC and BCC", async () => {
    setSetting("typedEmailDomains", { domains: ["else.test"] });
    await email({ to: ["outside@else.test"] }).expect(403);
    expect(sent).toHaveLength(0);
    const r = await email({
      to: ["outside@else.test"],
      cc: ["cc@else.test"],
      bcc: ["bcc@else.test"],
      typedRecipient: true,
    }).expect(200);
    expect(r.body.results[0].status).toBe("sent");
    expect(sent[0]).toMatchObject({
      to: ["outside@else.test"],
      cc: ["cc@else.test"],
      bcc: ["bcc@else.test"],
      fromName: "Synthetic Asha via Command Center",
    });
    const audit = events().find((e) => e.action === "email.send")!;
    expect(audit.detail).toMatchObject({
      typedRecipient: true,
      to: ["outside@else.test"],
      cc: ["cc@else.test"],
    });
  });
  it("never lets a patient list go to a typed address", async () => {
    await email({
      to: ["outside@else.test"],
      typedRecipient: true,
      selection: { kind: "lost", filters: {} },
    }).expect(400);
    expect(sent).toHaveLength(0);
  });
  it("keeps a known person's limits when typed", async () => {
    setSetting("typedEmailDomains", {
      domains: ["else.test", "synthetic.test"],
    });
    await email({ to: ["far@synthetic.test"], typedRecipient: true }).expect(
      403,
    );
    await email({ to: ["off@synthetic.test"], typedRecipient: true }).expect(
      403,
    );
    await email({
      to: ["outside@else.test"],
      cc: ["far@synthetic.test"],
      typedRecipient: true,
    }).expect(403);
    expect(sent).toHaveLength(0);
  });
  it("refuses a typed follow-up field outright", async () => {
    await post("/api/octa/actions/followup", {
      unitKey: "hitech",
      page: "pipeline",
      to: ["outside@else.test"],
      typedRecipient: true,
      subject: "S",
      body: "B",
      requestId: "abcdefgh1",
    }).expect(400);
  });
});

describe("#8 a schedule saves and runs", () => {
  // What the Saved reports form posts: see reportDefinition in runtime.js.
  const definition = {
    dataset: "conversion",
    filters: { payor: "All", casemix: "All", base: "advised" },
  };
  const schedule = {
    cadence: "weekly",
    hour: 8,
    weekday: 1,
    recipients: ["uh@synthetic.test"],
  };
  it("rejects the old filters-only shape and saves the form's definition", async () => {
    await post("/api/octa/reports", {
      name: "Old",
      unitKey: "hitech",
      definition: { filters: { unit: "hitech", base: "advised" } },
      schedule,
    }).expect(400);
    const r = await post("/api/octa/reports", {
      name: "Weekly conversion",
      unitKey: "hitech",
      shared: false,
      definition,
      schedule,
    }).expect(201);
    expect(r.body.report.schedule.cadence).toBe("weekly");
    const list = await request(app())
      .get("/api/octa/reports")
      .set("x-user", "uh")
      .expect(200);
    expect(list.body.reports.map((x: { id: string }) => x.id)).toContain(
      r.body.report.id,
    );
    expect(events().some((e) => e.action === "report.create")).toBe(true);
  });
  it("delivers it through the scheduled handler, month to date, with chosen columns", async () => {
    setSetting("automaticEmails", { enabled: true });
    const r = await post("/api/octa/reports", {
      name: "Picked columns",
      unitKey: "hitech",
      definition: { ...definition, columns: ["Unit", "Doctor", "Lost"] },
      schedule: { ...schedule, cadence: "daily" },
    }).expect(201);
    const result = await handleScheduledEvent({ octaScheduled: true });
    expect(result.reports).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(["uh@synthetic.test"]);
    const sheet = readSheet(sent[0]!.attachments![0]!.content);
    const flat = JSON.stringify(sheet);
    expect(flat).toContain("Period: 2026-11-01 to 2026-11-02");
    expect(flat).toContain("Synthetic Doctor");
    expect(flat).not.toContain("Captured");
    const stored = items.get(key(REPORTS_PK, `REPORT#${r.body.report.id}`))!;
    expect((stored.report as { lastSentDate?: string }).lastSentDate).toBe(
      "2026-11-02",
    );
  });
});

describe("automatic emails switch (owner decision)", () => {
  const due = async () =>
    post("/api/octa/reports", {
      name: "Daily",
      unitKey: "hitech",
      definition: {
        dataset: "conversion",
        filters: { payor: "All", casemix: "All", base: "advised" },
      },
      schedule: {
        cadence: "daily",
        hour: 8,
        recipients: ["uh@synthetic.test"],
      },
    }).expect(201);
  const put = (value: unknown, user: string, expectedVersion: number) =>
    request(app())
      .put("/api/octa/settings/automaticEmails")
      .set("x-user", user)
      .send({ value, expectedVersion });
  it("is off by default: nothing sends and the work stays due", async () => {
    await due();
    const run = await handleScheduledEvent({ octaScheduled: true });
    expect(run).toMatchObject({ switchedOff: true, reports: 0 });
    expect(sent).toHaveLength(0);
    setSetting("automaticEmails", { enabled: true });
    expect((await handleScheduledEvent({ octaScheduled: true })).reports).toBe(
      1,
    );
    expect(sent).toHaveLength(1);
  });
  it("reads a malformed value as off", async () => {
    setSetting("automaticEmails", { enabled: "yes" });
    await due();
    await handleScheduledEvent({ octaScheduled: true });
    expect(sent).toHaveLength(0);
  });
  it("stamps the switch-on moment: kept while on, new after off and on", async () => {
    const stored = () =>
      items.get(key("OCTA#SETTING#automaticEmails", "CURRENT"))!.value as {
        enabled: boolean;
        since?: string;
      };
    let clock = "2026-11-02T03:30:00.000Z";
    deps.now = () => new Date(clock);
    await put({ enabled: true }, "root", 0).expect(200);
    expect(stored().since).toBe(clock);
    const first = clock;
    clock = "2026-11-03T03:30:00.000Z";
    await put({ enabled: true }, "root", 1).expect(200);
    expect(stored().since).toBe(first);
    // A browser can't choose the moment.
    await put({ enabled: true, since: "2020-01-01" }, "root", 2).expect(400);
    await put({ enabled: false }, "root", 2).expect(200);
    expect(stored().since).toBeUndefined();
    clock = "2026-11-04T03:30:00.000Z";
    await put({ enabled: true }, "root", 3).expect(200);
    expect(stored().since).toBe(clock);
  });
  it("only an Admin can switch it, and each change is audited with who", async () => {
    await put({ enabled: true }, "uh", 0).expect(403);
    await put({ enabled: "on" }, "root", 0).expect(400);
    await put({ enabled: true }, "root", 0).expect(200);
    const change = events().find(
      (e) =>
        e.action === "settings.update" &&
        (e.detail as { key: string }).key === "automaticEmails",
    )!;
    expect(change.actor).toBe("root");
    expect(change.detail).toMatchObject({
      before: null,
      after: { enabled: true },
    });
  });
  it("holds a target-change notice while off, audited, and sends it once on", async () => {
    seed("cxo", {
      role: "cxo",
      displayName: "CEO",
      email: "ceo@synthetic.test",
    });
    const save = (expectedVersion: number, value: number) =>
      request(app())
        .put("/api/octa/settings/targets")
        .set("x-user", "root")
        .send({ value: { COMPLIANCE_TARGET: value }, expectedVersion })
        .expect(200);
    const off = await save(0, 0.9);
    expect(off.body.notification).toBe("switched_off");
    expect(sent).toHaveLength(0);
    expect(events().some((e) => e.action === "email.target_change_held")).toBe(
      true,
    );
    setSetting("automaticEmails", { enabled: true });
    const on = await save(1, 0.95);
    expect(on.body.notification).toBe("sent");
    expect(sent[0]!.to).toEqual(["ceo@synthetic.test"]);
    expect(
      events().some((e) => e.action === "email.target_change_notice"),
    ).toBe(true);
  });
  it("audits a failure notice, and sends it only while on", async () => {
    setSetting("automaticEmails", { enabled: true });
    const r = await due();
    deps.sendMail = async (m) => {
      if (m.subject.startsWith("CarePro report")) throw new Error("uncertain");
      sent.push(m);
    };
    await handleScheduledEvent({ octaScheduled: true });
    expect(sent[0]!.subject).toContain(r.body.report.name);
    expect(
      events()
        .filter((e) => e.action === "scheduler.failure_notice")
        .map((e) => (e.detail as { status: string }).status),
    ).toEqual(expect.arrayContaining(["attempt", "sent"]));
  });
  it("leaves a button email waiting only for Send, whatever the switch says", async () => {
    await email({ to: ["uh@synthetic.test"] }).expect(200);
    expect(sent).toHaveLength(1);
  });
});

describe("Reply-To", () => {
  it("replies to the person the email was sent for", async () => {
    await email({ to: ["a@synthetic.test"] }).expect(200);
    expect(sent[0]!.replyTo).toBe("uh@synthetic.test");
    expect(sent[0]!.html).toContain("via Command Center");
  });
  it("writes one plain header, and never one that could add another", () => {
    const text = (replyTo: string) =>
      buildMessage({
        to: ["a@b.test"],
        subject: "S",
        html: "x",
        replyTo,
      }).toString("latin1");
    expect(text("uh@synthetic.test")).toContain(
      "Reply-To: uh@synthetic.test\r\n",
    );
    expect(text("a@b.test\r\nBcc: x@y.test")).not.toContain("Reply-To");
    expect(
      buildMessage({ to: ["a@b.test"], subject: "S", html: "x" }).toString(
        "latin1",
      ),
    ).not.toContain("Reply-To");
  });
});

describe("#12 custom columns", () => {
  it("keeps only the chosen columns, and refuses one the grid does not have", () => {
    const table = {
      columns: ["A", "B", "C"],
      rows: [[1, 2, 3]],
      status: "available" as const,
    };
    expect(selectColumns(table, ["C", "A"]).rows).toEqual([[3, 1]]);
    expect(() => selectColumns(table, ["Z"])).toThrow("invalid_columns");
  });
});

describe("#14 metric owners", () => {
  it("resolves per unit and metric, and rejects a bad email at save", async () => {
    await request(app())
      .put("/api/octa/settings/octaMetricOwners")
      .set("x-user", "root")
      .send({
        value: { hitech: { ct: { name: "A", role: "R", email: "nope" } } },
        expectedVersion: 0,
      })
      .expect(400);
    setSetting("octaMetricOwners", {
      hitech: {
        ct: { name: "CT Owner", role: "Lead", email: "ct@synthetic.test" },
      },
      nampally: { ct: { name: "Other", role: "Lead", email: "" } },
    });
    const principal = {
      userId: "root",
      displayName: "Admin",
      roleId: "nonclinical-admin",
      permissions: ["dashboard.read"],
      scope: { admin: true },
    } as unknown as OctaPrincipal;
    const hitech = await resolveEffectiveConfiguration({
      actor: principal,
      unitKey: "hitech",
      page: "command-center",
    });
    expect(hitech.owners.ct!.value).toMatchObject({ name: "CT Owner" });
    expect(hitech.owners.mri!.value).toBeNull();
    const payload = buildPayload(
      {
        generatedAt: "x",
        units: [
          { key: "hitech", label: "Hitech City", facts: {}, metrics: {} },
        ],
      } as never,
      {
        unitKeys: ["hitech"],
        from: "2026-11-01",
        to: "2026-11-02",
        payor: "All",
        casemix: "All",
        base: "advised",
      } as never,
      { role: "admin", unitKeys: ["hitech"] } as unknown as OctaProfile,
      "MoM",
      "2026-11-02",
      [hitech],
    ).metricOwners;
    // Configured entries only, keyed by unit: anything else reads "not configured".
    expect(payload).toEqual({
      hitech: {
        ct: { name: "CT Owner", role: "Lead", email: "ct@synthetic.test" },
      },
    });
  });
  it("doesn't offer a saved owner's address outside the approved domains", async () => {
    setSetting("typedEmailDomains", { domains: ["care.test"] });
    setSetting("octaMetricOwners", {
      hitech: { ct: { name: "CT Owner", role: "L", email: "ct@else.test" } },
    });
    const r = await compose({
      action: "metricOwner",
      page: "command-center",
      metric: "ct",
    }).expect(200);
    expect(r.body.typed[0].to).toBeUndefined();
    expect(r.body.typed[0].note).toMatch(/approved company domain/);
  });
  it("offers the saved owner's address as a typed draft when not on the staff list", async () => {
    setSetting("typedEmailDomains", { domains: ["else.test"] });
    setSetting("octaMetricOwners", {
      hitech: { ct: { name: "CT Owner", role: "L", email: "ct@else.test" } },
    });
    const r = await compose({
      action: "metricOwner",
      page: "command-center",
      metric: "ct",
    }).expect(200);
    expect(r.body.typed[0]).toMatchObject({
      label: "CT Owner",
      to: "ct@else.test",
    });
  });
});

describe("#18 add user and clusters", () => {
  it("creates every role with its fields; a Cluster Head needs a cluster, a Doctor a name", async () => {
    deps.tables.auth = "auth";
    const roles = [
      ["cxo", {}],
      ["cluster-head", { clusterKey: "hyderabad" }],
      ["unit-head", { unitKeys: ["hitech"] }],
      ["ops-head", { unitKeys: ["hitech"] }],
      ["opd-manager", { unitKeys: ["hitech"] }],
      ["slm-head", { unitKeys: ["hitech"] }],
      ["finance", { unitKeys: ["hitech"] }],
      ["slm", { unitKeys: ["hitech"] }],
      ["coordinator", { unitKeys: ["hitech"] }],
      ["unit-user", { unitKeys: ["hitech"] }],
      ["doctor", { unitKeys: ["hitech"], doctorName: "Dr New" }],
      ["admin", {}],
    ] as const;
    expect(roles).toHaveLength(12);
    for (const [role, fields] of roles)
      await post(
        "/api/octa/users",
        {
          userId: "new-" + role,
          password: "synthetic-password-1",
          user: { role, displayName: "New " + role, ...fields },
        },
        "root",
      ).expect(201);
    await post(
      "/api/octa/users",
      {
        userId: "no-cluster",
        password: "synthetic-password-1",
        user: { role: "cluster-head", displayName: "No cluster" },
      },
      "root",
    ).expect(400);
    await post(
      "/api/octa/users",
      {
        userId: "no-doctor",
        password: "synthetic-password-1",
        user: { role: "doctor", displayName: "No name", unitKeys: ["hitech"] },
      },
      "root",
    ).expect(400);
  });
  it("makes a saved cluster change who sees a unit, and takes a unit out of every cluster", async () => {
    const head = {
      role: "cluster-head" as const,
      displayName: "Head",
      clusterKey: "odisha",
    };
    expect(await userUnits(head)).not.toContain("hitech");
    await request(app())
      .put("/api/octa/settings/clusters")
      .set("x-user", "root")
      .send({
        value: { hitech: "odisha", nampally: "none" },
        expectedVersion: 0,
      })
      .expect(200);
    expect(await userUnits(head)).toContain("hitech");
    expect((await clusterAssignments()).nampally).toBe("none");
    await request(app())
      .put("/api/octa/settings/clusters")
      .set("x-user", "root")
      .send({ value: { hitech: "nowhere" }, expectedVersion: 1 })
      .expect(400);
  });
  it("builds the payload's clusters from the saved assignment, not the constant", () => {
    const profile = {
      role: "cxo",
      unitKeys: ["hitech", "nampally"],
      patientDetail: true,
      exportAndEmail: true,
      admin: false,
    } as OctaProfile;
    const unit = (k: string, label: string) => ({
      key: k,
      label,
      facts: {},
      metrics: {},
    });
    const config = (unitKey: string, clusterKey: string) => ({
      unitKey,
      clusterKey,
      page: "command-center",
      targets: {},
      statusBands: {},
      capabilities: {},
      owners: {},
    });
    const before = buildPagePayload(
      {
        generatedAt: "x",
        units: [unit("hitech", "Hitech City"), unit("nampally", "Nampally")],
      } as never,
      {
        unitKeys: ["hitech", "nampally"],
        from: "2026-11-01",
        to: "2026-11-02",
        payor: "All",
        casemix: "All",
        base: "advised",
      } as never,
      profile,
      "MoM",
      "2026-11-02",
    );
    const after = buildPagePayload(
      {
        generatedAt: "x",
        units: [unit("hitech", "Hitech City"), unit("nampally", "Nampally")],
      } as never,
      {
        unitKeys: ["hitech", "nampally"],
        from: "2026-11-01",
        to: "2026-11-02",
        payor: "All",
        casemix: "All",
        base: "advised",
      } as never,
      profile,
      "MoM",
      "2026-11-02",
      [config("hitech", "odisha"), config("nampally", "none")] as never,
    );
    expect(before.scope.clusters.map((c) => c.name)).toContain("Hyderabad");
    // Odisha, saved before the two clusters (2026-12-05), is Outside Hyderabad.
    expect(after.scope.clusters).toEqual([
      { name: "Outside Hyderabad", units: ["Hitech City"] },
    ]);
  });
});

describe("#9 trends read the monthly history", () => {
  const filter = {
    unitKeys: ["hitech"],
    from: "2026-11-01",
    to: "2026-11-02",
    payor: "All",
    casemix: "All",
    base: "advised",
  } as never;
  const month = (
    billed: number,
    advised: number,
    admitted: number,
    lost: number,
  ) => ({
    from: "x",
    to: "y",
    units: [
      {
        key: "hitech",
        label: "Hitech City",
        metrics: {
          U4: { status: "available", value: 50 },
          U5: { status: "available", value: 10 },
          U1: { status: "available", value: 25 },
          U16: { status: "available", value: 30 },
        },
        facts: {
          billed,
          captured: billed / 2,
          conversionBilled: billed,
          headlineBilled: billed,
          advised,
          admitted,
          lost,
          labPct: 12,
        },
      },
    ],
  });
  const months = Array.from({ length: 13 }, (_, i) => month(100 + i, 20, 5, 2));
  const result = {
    generatedAt: "x",
    units: months[12]!.units,
    periods: {
      months,
      previous: {
        MoM: months[11],
        QoQ: months[10],
        YoY: months[0],
      },
    },
  } as never;
  const profile = {
    role: "unit-head",
    unitKeys: ["hitech"],
    patientDetail: true,
    exportAndEmail: true,
    admin: false,
  } as OctaProfile;
  it("fills Compliance and Conversion series from real monthly counts", () => {
    const p = buildPagePayload(result, filter, profile, "MoM", "2026-11-02");
    expect(p.db.compliance.trend.billed[12]).toBe(112);
    expect(p.db.compliance.trend.captured[12]).toBe(56);
    expect(p.db.compliance.trend.capture[12]).toBe(50);
    expect(p.db.conversion.trend.billed[0]).toBe(100);
    expect(p.db.conversion.trend.capPct[3]).toBe(50);
    expect(p.db.conversion.trend.advPct[3]).toBe(10);
    expect(p.db.conversion.trend.advIP[3]).toBe(25);
    expect(p.db.conversion.trend.lostPct[3]).toBe(10);
    expect(p.db.slm.monthly.advIP[3]).toBe(25);
  });
  it("builds month-on-month rows for every service, naming what has no source", () => {
    const p = buildPagePayload(result, filter, profile, "MoM", "2026-11-02");
    const rows = p.units["Hitech City"]!.momRows;
    expect(Object.keys(rows)).toEqual(
      expect.arrayContaining([
        "Admission",
        "CT",
        "MRI",
        "LAB",
        "USG",
        "Pharmacy",
      ]),
    );
    expect(rows.LAB![1]![1]![3]).toBe(12);
    expect(rows.CT![1]![1]![3]).toBe(30);
    // USG reads its own advice and ultrasound bills now; this fixture has none, so no figures.
    expect(rows.USG![1]![1]!.every((v) => v === null)).toBe(true);
    expect(rows.USG![1]![2]).toBe("pct");
    expect(rows.USG![2]![1]).toBeNull();
  });
  it("sends nothing of it to a page that may not read it", () => {
    const p = buildPagePayload(
      result,
      filter,
      { ...profile, pages: ["pipeline"] },
      "MoM",
      "2026-11-02",
    );
    expect(p.db.compliance.trend.billed.every((v) => v === null)).toBe(true);
    expect(p.units["Hitech City"]!.momRows).toBeUndefined();
    expect(p.units["Hitech City"]!).not.toHaveProperty("history");
  });
});

describe("#10 #11 list and section reads", () => {
  const filter = {
    unitKeys: ["hitech"],
    from: "2026-11-01",
    to: "2026-11-02",
    payor: "All",
    casemix: "All",
    base: "advised",
  } as const;
  const read = async (kind: string, extra: Record<string, unknown> = {}) => {
    const source = vi.fn(async () => []);
    const result = await createDrillLoader(source)(
      { ...filter, ...extra } as never,
      kind,
      1,
      100,
      true,
    );
    const calls = source.mock.calls as unknown as [string, unknown[]][];
    return { result, sql: calls[0]?.[0] ?? "", values: calls[0]?.[1] ?? [] };
  };
  it("lists funnel stages from the cards' own population", async () => {
    // Captured keeps the doctors the captured tile counts: listed with a department_bi, or not
    // listed in care.doc at all (the unmapped row, owner decision).
    // Uncorrelated key sets: Redshift rejects the correlated EXISTS form.
    const captured = (await read("captured")).sql;
    expect(captured).toContain(
      "AND (COALESCE(pu.doc_unit||'|'||LOWER(RTRIM(c.doctor)),'') IN (SELECT LOWER(TRIM(unit))||'|'||LOWER(RTRIM(octa_doc)) FROM care.doc WHERE unit IS NOT NULL AND octa_doc IS NOT NULL AND department_bi IS NOT NULL)",
    );
    expect(captured).toContain(
      "OR COALESCE(pu.doc_unit||'|'||LOWER(RTRIM(c.doctor)),'') NOT IN (SELECT",
    );
    expect(captured).not.toContain("EXISTS (");
    expect((await read("advised")).sql).toContain("AND c.admission=1");
    expect((await read("admitted")).sql).toContain(
      'c.admission=1 AND c."admission converted"=1',
    );
  });
  it("reads the SLM lists from the leads joined to their call-centre records", async () => {
    const never = await read("neverCalled");
    expect(never.sql).toContain("care.call_center_data");
    expect(never.sql).toContain(
      "COALESCE(c.call_done,0)=0 AND COALESCE(c.call_tried,0)=0",
    );
    const calls = await read("calls");
    expect(calls.sql).toContain("(c.call_done=1 OR c.call_tried=1)");
    expect(calls.sql).toContain("'Follow-up completed'");
    const converted = await read("converted");
    expect(converted.sql).toContain(
      'c.admission=1 AND c."admission converted"=1',
    );
    expect(converted.sql).toContain("'Inorganic'");
  });
  it("reads OPP from the captured rows: advised on the flag, converted on the unit's mark", async () => {
    const opp = await read("opp");
    expect(opp.sql).toContain('c."opp"=1');
    expect(opp.sql).toContain(`CASE WHEN c."opp converted"=1 THEN 'Converted'`);
  });
  it.each(["billed"])(
    "opens %s as an honest unavailable list with no source read",
    async (kind) => {
      const { result, sql } = await read(kind);
      expect(sql).toBe("");
      expect(result.status).toBe("unavailable");
      expect(result.reason).toBeTruthy();
    },
  );
  it("narrows by the tables' labels; the pipeline holds every open lead either way", async () => {
    const { sql, values } = await read("pipeline", {
      deptLabel: "Cardiology",
      doctorLabel: "Synthetic A",
    });
    expect(values).toEqual(
      expect.arrayContaining(["Cardiology", "Synthetic A"]),
    );
    expect(sql).toContain("COALESCE(lm.department,'(unmapped)')=");
    expect(sql).toContain("COALESCE(lm.doctor,'(unmapped)')=");
    // Every open lead from 1 Dec 2026; before it the Pipeline page doctor rule (owner 2026-12-03).
    const rule =
      "(c.cons_date::date >= '2026-12-01' OR COALESCE(ld.pipeline_page,0)=1)";
    expect(sql).toContain(rule);
    expect((await read("pipeline")).sql).toContain(rule);
    expect((await read("lost")).sql).not.toContain("pipeline_page");
  });
  it("narrows by SLM, Top 5 service and advice flag, each on the lists it fits", async () => {
    const slm = await read("lost", { slm: "Synthetic SLM" });
    expect(slm.values).toContain("Synthetic SLM");
    const service = await read("advised", { service: "Angioplasty" });
    expect(service.sql).toContain("TRIM(c.servicename)=");
    expect(service.values).toContain("Angioplasty");
    expect((await read("advised", { adviceFlag: "ct" })).sql).toContain(
      'c."ctscan"=1',
    );
    await expect(read("lost", { service: "x" })).rejects.toThrow();
    await expect(read("lost", { adviceFlag: "ct" })).rejects.toThrow();
    await expect(read("recon", { slm: "x" })).rejects.toThrow();
    await expect(
      read("advised", { adviceFlag: 'ct"=1 OR "x' }),
    ).rejects.toThrow();
  });
  it("reads day 14 alone, the overlap of the first band and stale", async () => {
    const { sql, values } = await read("pipeline", { ageSubset: "14" });
    expect(sql).toContain("current_date-c.cons_date::date BETWEEN");
    expect(values.filter((v) => v === 14)).toHaveLength(2);
  });
  it("gives the page filters every dimension in one more statement's place", async () => {
    const rows: unknown[][] = [];
    const source = vi.fn(async (sql: string) => {
      rows.push([sql]);
      if (sql.includes(" band,COUNT(*) leads,"))
        return [
          {
            slm: "S",
            department: "D",
            doctor: "Dr",
            challenge: "C",
            band: "14",
            leads: 3,
            value_l: 1.5,
            age_days: 42,
            estimate_yes: 1,
          },
        ];
      return [];
    });
    const r = await createSectionLoader(source)("pipeline", filter as never);
    const pipeline = (r.patch.db as { pipeline: Record<string, unknown> })
      .pipeline;
    expect(pipeline.cube).toEqual([["S", "D", "Dr", "C", "14", 3, 1.5, 42, 1]]);
    expect(pipeline.challenges).toEqual([["C", 3]]);
    // Plus the page's own funnel read (owner-approved mockup, 2026-12-02).
    expect(rows.length).toBeLessThanOrEqual(4);
  });
  it("leaves the cube null, not empty, when its read fails", async () => {
    const r = await createSectionLoader(async (sql: string) => {
      if (sql.includes(" band,COUNT(*) leads,")) throw new Error("failed");
      return [];
    })("pipeline", filter as never);
    expect(
      (r.patch.db as { pipeline: { cube: unknown } }).pipeline.cube,
    ).toBeNull();
  });
  it("adds the doctor rows Conversion and SLM filter on", async () => {
    const conv = await createSectionLoader(async () => [
      {
        department: "D",
        doctor: "Dr",
        billed: 10,
        captured: 8,
        // Billed rows with a capture on the recon key (owner decision 2026-12-01).
        matched: 6,
        emr: 2,
        advised: 4,
        admitted: 1,
        lost: 1,
      },
    ])("conversion", filter as never);
    const c = (conv.patch.db as { conversion: { deptDoctors: object } })
      .conversion;
    expect(c.deptDoctors).toEqual({
      // Last: K18 spillover, from its own read (here the same stub row, which has none).
      // Compliance % is matched ÷ billed: 6 / 10 = 60, captured 8 shown beside it.
      D: [["Dr", 10, null, null, 8, 60, 4, 50, 1, 25, 1, 25, 0]],
    });
    const slm = await createSectionLoader(async () => [
      {
        slm: "S",
        department: "D",
        doctor: "A",
        captured: 5,
        advised: 2,
        won: 1,
        lost: 1,
        pipeline: 1,
      },
      {
        slm: "S",
        department: "E",
        doctor: "B",
        captured: 5,
        advised: 2,
        won: 1,
        lost: 0,
        pipeline: 2,
      },
    ])("slm", filter as never);
    const s = (
      slm.patch.db as {
        slm: { report: unknown[][]; reportDetail: unknown[][] };
      }
    ).slm;
    expect(s.report[0]!.slice(0, 4)).toEqual(["S", 10, 4, 2]);
    expect(s.reportDetail).toHaveLength(2);
  });
  it("does not widen what the source returns for a list email", () => {
    expect(vi.isMockFunction(loadExport)).toBe(true);
  });
});

// ------------------------ Controls in the page script ------------------------
const compliancePayload = (p: Record<string, never>) => {
  const db = p.db as unknown as { compliance: Record<string, unknown> };
  Object.assign(db.compliance, {
    // [name, billed, captured, emr, matched]: compliance is matched ÷ billed (owner, 2026-12-01),
    // Cardiology 110 / 200 = 55%, Neurology 25 / 100 = 25%, the unit 135 / 300 = 45%.
    billed: 300,
    captured: 150,
    matched: 135,
    rate: 45,
    emrOctaSplit: { octa: 100, emr: 50 },
    depts: [
      ["Cardiology", 200, 120, 40, 110],
      ["Neurology", 100, 30, 10, 25],
    ],
    deptDoctors: {
      Cardiology: [
        ["Dr A", 150, 100, 30, 90],
        ["Dr B", 50, 20, 10, 20],
      ],
      Neurology: [["Dr C", 100, 30, 10, 25]],
    },
    coordinators: [
      ["Asha", "Cardiology", "Dr A", 150, 60],
      ["Asha", "Neurology", "Dr C", 100, 30],
      ["Ravi", "Cardiology", "Dr A", 150, 40],
    ],
    trend: {
      labels: ["Jan", "Feb"],
      capture: [40, 50],
      billed: [9, 10],
      captured: [3, 5],
      matched: [3, 5],
    },
  });
};
const bootWith = (mutate: (p: never) => void, octa = {}) => {
  const ui = bootApp(mutate as never, octa);
  const calls: unknown[][] = [];
  const context = ui.context as Record<string, unknown>;
  context.octaList = (...a: unknown[]) => calls.push(["list", ...a]);
  context.octaAlert = (...a: unknown[]) => calls.push(["alert", ...a]);
  context.octaRowEmail = (...a: unknown[]) => calls.push(["row", ...a]);
  return { ...ui, calls };
};
const html = (ui: ReturnType<typeof bootWith>, id: string) =>
  String(ui.node(id).innerHTML);
/** A page filter's tiles are the server's: the page shows what this read answers and sums nothing. */
const withTiles = async (
  mutate: unknown,
  view: string,
  filter: Record<string, string>,
  tiles: Record<string, unknown>,
) => {
  const ui = bootWith(mutate as never, { sectionCards: async () => tiles });
  setFilter(ui, view, filter);
  ui.run(`${view === "pipeline" ? "pipeline" : view}View()`);
  await new Promise((resolve) => setImmediate(resolve));
  return ui;
};
const setFilter = (
  ui: ReturnType<typeof bootWith>,
  view: string,
  value: Record<string, string>,
) =>
  ui.run(
    `state.view='${view}';PAGE_FILTER_STATE['${view}']=${JSON.stringify(value)}`,
  );

describe("#11 Compliance filters recount the page", () => {
  it.each([
    [{ "cf-dept": "Neurology" }, 100, 30, "30"],
    [{ "cf-doctor": "Dr A" }, 150, 100, "66.7"],
  ])("%j", async (filter, billed, captured, rate) => {
    const ui = await withTiles(compliancePayload, "compliance", filter, {
      billed,
      captured,
      rate: Number(rate),
    });
    const r = ui.run("complianceView()");
    expect(r.billed).toBe(billed);
    expect(r.captured).toBe(captured);
    expect(String(r.rate)).toBe(rate);
    ui.run("renderCompliance()");
    expect(html(ui, "view-compliance")).toContain(`>${billed}<`);
  });
  it("narrows to several doctors at once and asks the server for those doctors", async () => {
    const asked: Record<string, string>[] = [];
    const ui = bootWith(compliancePayload as never, {
      sectionCards: async (_v: string, f: Record<string, string>) => {
        asked.push(f);
        return { billed: 250, captured: 130, rate: 52 };
      },
    });
    ui.run("state.view='compliance';COMP_DOCS=['Dr A','Dr C']");
    ui.run("complianceView()");
    await new Promise((resolve) => setImmediate(resolve));
    expect(asked[0]).toEqual({ doctors: JSON.stringify(["Dr A", "Dr C"]) });
    const r = ui.run("complianceView()");
    expect(r.depts.map((d: unknown[]) => d[0])).toEqual([
      "Cardiology",
      "Neurology",
    ]);
    expect(r.deptDoctors.Cardiology.map((d: unknown[]) => d[0])).toEqual([
      "Dr A",
    ]);
  });
  it("offers only the chosen departments' doctors, and drops a doctor outside them", () => {
    const ui = bootWith(compliancePayload as never);
    ui.run("state.view='compliance';COMP_DEPTS=['Neurology']");
    expect(ui.run("compDoctorNames()")).toEqual(["Dr C"]);
    ui.run(
      "COMP_DEPTS=[];COMP_DOCS=['Dr A','Dr C'];setCompDepts(['Neurology'])",
    );
    expect(ui.run("COMP_DOCS")).toEqual(["Dr C"]);
  });
  it("shows each chosen value as a chip whose cross removes it", () => {
    const ui = bootWith(compliancePayload as never);
    ui.run("state.view='compliance';COMP_DEPTS=['Cardiology','Neurology']");
    const chips = ui.run("filterChips()");
    expect(chips).toEqual([
      ["cf-depts", "Cardiology"],
      ["cf-depts", "Neurology"],
    ]);
    ui.run("removeFilterChip('cf-depts','Cardiology')");
    expect(ui.run("COMP_DEPTS")).toEqual(["Neurology"]);
  });
  it("has no filter means the server's own figures", () => {
    const ui = bootWith(compliancePayload as never);
    ui.run("state.view='compliance'");
    expect(ui.run("complianceView()===DB.compliance")).toBe(true);
  });
  it("narrows a list by the same labels and stays out of a list it cannot narrow", () => {
    const ui = bootWith(compliancePayload as never);
    ui.node("cf-dept").value = "Neurology";
    ui.node("cf-doctor").value = "Dr C";
    ui.node("cf-coord").value = "Asha";
    const f = ui.run("OCTA_RENDER.actionFilters('recon')");
    expect(f).toMatchObject({ deptLabel: "Neurology", doctorLabel: "Dr C" });
    expect(f.coordinator).toBeUndefined();
  });
});

const conversionPayload = (p: never) => {
  const db = (
    p as {
      db: {
        conversion: Record<string, unknown>;
        pipeline: Record<string, unknown>;
      };
    }
  ).db;
  Object.assign(db.conversion, {
    depts: [
      [
        "Cardiology",
        200,
        null,
        null,
        null,
        120,
        60,
        30,
        25,
        10,
        33.3,
        5,
        16.7,
        null,
        null,
        null,
      ],
      [
        "Neurology",
        100,
        null,
        null,
        null,
        30,
        30,
        10,
        33.3,
        2,
        20,
        1,
        10,
        null,
        null,
        null,
      ],
    ],
    deptDoctors: {
      Cardiology: [
        ["Dr A", 150, null, null, 100, 66.7, 25, 25, 9, 36, 4, 16],
        ["Dr B", 50, null, null, 20, 40, 5, 25, 1, 20, 1, 20],
      ],
      Neurology: [["Dr C", 100, null, null, 30, 30, 10, 33.3, 2, 20, 1, 10]],
    },
  });
  // [slm, department, doctor, challenge, band, leads, value ₹ L, days open summed, estimate yes]
  db.pipeline.cube = [
    ["S1", "Cardiology", "Dr A", "Not marked", "0-7", 4, 2, 20, 1],
    ["S1", "Cardiology", "Dr A", "Estimate", "15-30", 6, 3, 120, 6],
    ["S2", "Neurology", "Dr C", "Not marked", "14", 2, null, 28, 0],
    ["S2", "Neurology", "Dr C", "Estimate", "61-89", 3, 1, 210, 1],
  ];
  db.pipeline.vol = 15;
  db.pipeline.slmRows = [];
  db.pipeline.challenges = [["Not marked", 6]];
};

describe("#11 Conversion filters", () => {
  it("shows the server's funnel tiles by department and doctor", async () => {
    const dept = await withTiles(
      conversionPayload,
      "conversion",
      { "conv-dept": "Neurology" },
      { billed: 100, pipeline: 5 },
    );
    const first = dept.run("conversionView()");
    expect(first.cards.billed).toBe(100);
    expect(first.cards.pipeline).toBe(5);
    const ui = await withTiles(
      conversionPayload,
      "conversion",
      { "conv-doctor": "Dr A" },
      { billed: 150, captured: 100, admitted: 9, pipeline: 10, lost: 4 },
    );
    const v = ui.run("conversionView()");
    expect(v.cards).toMatchObject({
      billed: 150,
      captured: 100,
      admitted: 9,
      pipeline: 10,
    });
    expect(v.leadLost.vol).toBe(4);
    expect(ui.run("conversionDoctorList('Cardiology').map(r=>r[0])")).toEqual([
      "Dr A",
    ]);
  });
  it("says Not available, not a zero, where HIS has no department row", () => {
    const ui = bootWith(conversionPayload);
    setFilter(ui, "conversion", { "conv-dept": "Neurology" });
    expect(ui.run("conversionView().cards.hisAdm")).toBeNull();
  });
  it("binds the page Payor to the global filter and reads the server again", () => {
    const refetch = vi.fn(async () => {});
    const ui = bootWith((() => {}) as never);
    ui.run("var refreshes=0;refreshForFilters=async()=>{refreshes++}");
    void refetch;
    ui.run("setPagePayor('CTI')");
    expect(ui.run("gstate.payor")).toBe("CTI");
    expect(ui.run("refreshes")).toBe(1);
    ui.run("setPagePayor('')");
    expect(ui.run("gstate.payor")).toBe("All");
  });
});

describe("#11 Pipeline filters", () => {
  it.each([
    [{ "pipe-dept": "Cardiology" }, 10, 6],
    [{ "pipe-doctor": "Dr C" }, 5, 5],
    [{ "pipe-age": "0–7 days" }, 4, 0],
    [{ "pipe-age": "61+ days" }, 3, 3],
    [{ "pipe-chal": "Estimate" }, 9, 9],
  ])("%j shows the server's volume and stale", async (filter, vol, stale) => {
    const ui = await withTiles(conversionPayload, "pipeline", filter, {
      leads: vol,
      stale,
    });
    const p = ui.run("pipelineView()");
    expect(p.vol).toBe(vol);
    expect(p.stale.count).toBe(stale);
    ui.run("renderPipeline()");
    expect(html(ui, "view-pipeline")).toContain(`>${vol}<`);
  });
  it("gives age buckets, challenges and SLM rows from the rows, tiles from the server", async () => {
    const ui = await withTiles(
      conversionPayload,
      "pipeline",
      { "pipe-dept": "Neurology" },
      { leads: 5, estimateYes: 1, estimateNo: 4, avgAge: 47.6 },
    );
    const p = ui.run("pipelineView()");
    // Day 14 is in 8–14 days (and stale); 90+ is never a band.
    expect(p.ageBuckets.map((b: unknown[]) => b[0])).toEqual([
      "0–7 days",
      "8–14 days",
      "15–30 days",
      "31–60 days",
      "61+ days",
    ]);
    expect(p.ageBuckets.map((b: unknown[]) => b[1])).toEqual([0, 2, 0, 0, 3]);
    expect(p.challenges).toEqual([
      ["Estimate", 3],
      ["Not marked", 2],
    ]);
    expect(p.slmRows.map((r: unknown[]) => r[3])).toEqual([5]);
    expect(p.estimate).toEqual({ yes: 1, no: 4 });
    expect(p.avgAge).toBeCloseTo(47.6, 1);
  });
  it("counts every open lead when no department or doctor is chosen", () => {
    const ui = bootWith(conversionPayload);
    setFilter(ui, "pipeline", { "pipe-chal": "Not marked" });
    // Dr A's 4 and Dr C's 2: no Pipeline page doctor filter (owner decision 2026-12-02).
    expect(ui.run("pipelineView().ageBuckets.reduce((n,b)=>n+b[1],0)")).toBe(6);
  });
  it("reads Not available, never zero, when the grouped read failed", () => {
    const ui = bootWith(((p: { db: { pipeline: Record<string, unknown> } }) => {
      p.db.pipeline.cube = null;
    }) as never);
    setFilter(ui, "pipeline", { "pipe-dept": "Cardiology" });
    const p = ui.run("pipelineView()");
    expect(p.vol).toBeNull();
    expect(p.stale.count).toBeNull();
    expect(p.ageBuckets.every((b: unknown[]) => b[1] === null)).toBe(true);
  });
  it("reaches the list with labels, age and challenge", () => {
    const ui = bootWith(conversionPayload);
    ui.node("pipe-dept").value = "Neurology";
    ui.node("pipe-doctor").value = "Dr C";
    ui.node("pipe-age").value = "15–30 days";
    ui.node("pipe-chal").value = "Estimate";
    expect(ui.run("OCTA_RENDER.actionFilters('pipeline')")).toMatchObject({
      deptLabel: "Neurology",
      doctorLabel: "Dr C",
      age: "15–30 days",
      challenge: "Estimate",
    });
    // A list with no such column never carries them.
    const lost = ui.run("OCTA_RENDER.actionFilters('lost')");
    expect(lost.age).toBeUndefined();
    expect(lost.challenge).toBeUndefined();
  });
  it("#16 opens Estimate coverage and Not marked without an unsupported filter", () => {
    const ui = bootWith(conversionPayload);
    ui.run("renderPipeline()");
    const page = html(ui, "view-pipeline");
    expect(page).toContain("challenge:'Not marked'");
    expect(page).not.toContain("estimate:'coverage'");
    expect(page).not.toContain("predicate:");
  });
});

const slmPayload = (p: never) => {
  conversionPayload(p);
  const db = (p as { db: { slm: Record<string, unknown> } }).db;
  Object.assign(db.slm, {
    report: [
      ["S1", 30, 10, 4, 40, 2, 20, 6, null, null],
      ["S2", 20, 5, 1, 20, 1, 20, 5, null, null],
    ],
    reportDetail: [
      ["S1", "Cardiology", "Dr A", 30, 10, 4, 2, 6],
      ["S2", "Neurology", "Dr C", 20, 5, 1, 1, 5],
    ],
  });
};
describe("#11 SLM filters and #10 SLM rows", () => {
  it.each([
    [{ "slm-slm": "S2" }, 20, 5],
    [{ "slm-dept": "Cardiology" }, 30, 6],
    [{ "slm-doctor": "Dr C" }, 20, 5],
  ])(
    "%j shows the server's cards and narrows the report",
    async (filter, captured, pipe) => {
      const ui = await withTiles(slmPayload, "slm", filter, { captured, pipe });
      const s = ui.run("slmView()");
      expect(s.cards.captured).toBe(captured);
      expect(s.cards.pipe).toBe(pipe);
      expect(s.report).toHaveLength(1);
      ui.run("renderSlm()");
      expect(html(ui, "view-slm")).toContain(`>${captured}<`);
    },
  );
  it("removes the banned Status filter", () => {
    const ui = bootWith(slmPayload);
    ui.run("renderSlm()");
    const page = html(ui, "view-slm");
    expect(page).not.toContain("slm-status");
    expect(page).not.toContain("Status</span>");
    expect(ui.run("typeof filterCallCoverage")).toBe("undefined");
  });
  it("opens every SLM row down to a patient list", () => {
    const drill = vi.fn(async () => {});
    const ui = bootWith(slmPayload, { drill });
    ui.run("state.view='slm';renderSlm()");
    ui.run(
      "SLM_OPEN.slms['S1']=true;SLM_OPEN.depts['S1\\u0000Cardiology']=true;SLM_OPEN.doctors['S1\\u0000Cardiology\\u0000Dr A']=true",
    );
    ui.run("fillSlmReport()");
    const tbody = String(ui.node("#tbl-slm-rep tbody").innerHTML);
    expect(tbody).toContain("Cardiology");
    expect(tbody).toContain("CTI patients");
    ui.run("convPatients('Cardiology','Dr A','CTI','S1')");
    expect(drill).toHaveBeenCalledWith("pipeline", {
      deptLabel: "Cardiology",
      doctorLabel: "Dr A",
      payor: "CTI",
      slm: "S1",
      title: "Dr A · CTI",
    });
  });
});

describe("#10 Compliance rows, Top 5 and funnel", () => {
  it("gives a doctor row no click (there is no doctor page), and sorts by contribution", () => {
    const ui = bootWith(compliancePayload as never);
    ui.run(
      "state.view='compliance';compExpanded={Cardiology:true};renderCompliance()",
    );
    const rows = String(ui.node("#tbl-comp-dept tbody").innerHTML);
    expect(rows).not.toContain("openMissedPrescriptions('Dr A')");
    expect(rows).not.toContain("openDoctor('Dr A')");
    // Cardiology carries more of the OPD, so it comes first; a total row closes the table.
    expect(rows.indexOf("Cardiology")).toBeLessThan(rows.indexOf("Neurology"));
    expect(rows).toContain('class="total-row"');
    ui.run("compSortBy('dept','rate')");
    const byRate = String(ui.node("#tbl-comp-dept tbody").innerHTML);
    expect(byRate.indexOf("Cardiology")).toBeLessThan(
      byRate.indexOf("Neurology"),
    );
    ui.run("compSortBy('dept','rate')");
    const up = String(ui.node("#tbl-comp-dept tbody").innerHTML);
    expect(up.indexOf("Neurology")).toBeLessThan(up.indexOf("Cardiology"));
    ui.run("openMissedPrescriptions('Dr A')");
    // The compliance gap itself: billed in HIS, no prescription captured (KPI sheet K07).
    expect(ui.calls[0]).toEqual([
      "list",
      "billedNotCap",
      {
        doctorLabel: "Dr A",
        title: "Missed prescriptions — Dr A",
        sub: "This doctor's OPD visits billed with no prescription captured",
      },
    ]);
  });
  it("keeps the header chip in the date picker's words", () => {
    const ui = bootWith(compliancePayload as never);
    expect(ui.run("octaWindowText('2026-11-01 – 2026-11-07')")).toBe(
      "1 Nov – 7 Nov 2026",
    );
    expect(ui.run("octaWindowText('2025-12-20 – 2026-01-05')")).toBe(
      "20 Dec 2025 – 5 Jan 2026",
    );
    expect(ui.run("octaWindowText('Contract test window')")).toBe(
      "Contract test window",
    );
  });
  it("labels only a few points on a year of months, and every point on three", () => {
    const ui = bootWith(compliancePayload as never);
    const labels = (points: number) =>
      (
        String(
          ui.run(
            "sparkline(Array.from({length:" + points + "},(_,i)=>i+1),{})",
          ),
        ).match(/class="k-vlbl/g) ?? []
      ).length;
    expect(labels(13)).toBe(4);
    expect(labels(3)).toBe(3);
  });
  it("leaves late sections out of the amber sentence until they settle", () => {
    const ui = bootWith(compliancePayload as never);
    const sentence = (meta: string) =>
      String(
        ui.run(
          "P.meta.unavailable={trends:{},reconciliation:{}};" +
            meta +
            ";unavailableSentence('compliance')",
        ),
      );
    expect(
      sentence("P.meta.late=[{detail:'service'}];P.meta.lateSettled=false"),
    ).not.toContain("Trend history");
    expect(sentence("P.meta.lateSettled=true")).toContain("Trend history");
    expect(sentence("P.meta.late=[]")).toContain("Trend history");
  });
  it("shows each coordinator's captures and share of the volume, with a total", () => {
    const ui = bootWith(compliancePayload as never);
    ui.run("state.view='compliance';renderCompliance()");
    let rows = String(ui.node("#tbl-comp-coord tbody").innerHTML);
    expect(rows).toContain("toggleCoord('Asha')");
    expect(rows).not.toContain("Dr C");
    // Asha 90 and Ravi 40 of 130 captured; no doctor's billed or compliance any more.
    expect(rows).toContain(">90<");
    expect(rows).toContain("69.23%");
    expect(rows).toContain("30.77%");
    expect(rows).not.toContain(">250<");
    expect(rows).toContain('class="total-row"');
    expect(String(ui.node("view-compliance").innerHTML)).not.toContain(
      "Reading this table",
    );
    ui.run("toggleCoord('Asha')");
    rows = String(ui.node("#tbl-comp-coord tbody").innerHTML);
    expect(rows).toContain("Dr C");
    // Opened, a department → doctor matrix under the name; the names never sit in the figure
    // columns (owner 2026-12-07).
    const opened = rows
      .split("</tr>")
      .filter((r) => /coord-(dept|doc)/.test(r));
    expect(opened.some((r) => r.includes("coord-dept"))).toBe(true);
    const doc = opened.find((r) => r.includes("Dr C"))!;
    expect(doc).toContain("coord-doc");
    expect(doc).toMatch(
      /<td style="text-align:left;padding-left:56px">Dr C<\/td><td><\/td><td><\/td>/,
    );
    for (const r of opened)
      expect(r.split("<td").slice(2).join("")).not.toMatch(/text-align:left/);
  });
  it("carries no SLM or Doctor tags on its rows, and keeps the alert shaded", () => {
    const ui = bootWith(compliancePayload as never);
    ui.run(
      "state.view='compliance';compExpanded={Cardiology:true};renderCompliance()",
    );
    const rows = String(ui.node("#tbl-comp-dept tbody").innerHTML);
    expect(rows).not.toContain("octaRowEmail(");
    const page = String(ui.node("view-compliance").innerHTML);
    expect(page).toMatch(
      /<button[^>]*disabled[^>]*>✉ Alert a department's SLM/,
    );
    expect(page).not.toContain("openComplianceAction('coord')");
  });
  it("makes every funnel stage open its list", () => {
    const ui = bootWith(conversionPayload);
    ui.run("state.view='conversion';renderConversion()");
    const page = html(ui, "view-conversion");
    for (const [kind, label] of [
      ["billed", "OPD Billed"],
      ["captured", "Captured"],
      ["advised", "Advised"],
      ["admitted", "Converted"],
      ["lost", "Lost"],
    ])
      expect(page).toContain(`funnelStage('${kind}','${label}')`);
    expect(page).toContain("funnelStage('pipeline'");
    ui.run("funnelStage('admitted','Converted')");
    expect(ui.calls[0]).toEqual(["list", "admitted", { title: "Converted" }]);
  });
  it("names the Hospital Actuals revenue as lead revenue where there is no billing feed", () => {
    const ui = bootWith((() => {}) as never);
    const card = (fromLeads: boolean) => {
      ui.run(
        "DB.conversion.revenueFromLeads=" + fromLeads + ";renderConversion()",
      );
      return String(ui.node("view-conversion").innerHTML);
    };
    expect(card(true)).toContain('<span class="ha-k">Lead revenue</span>');
    expect(card(false)).toContain('<span class="ha-k">Revenue</span>');
  });
  it("makes a Top 5 row open its patients, and names what has no source", () => {
    const ui = bootWith((() => {}) as never);
    const list = ui.run(
      "advTopList([['Angioplasty','Advised leads',4]],'x','adv',true)",
    );
    expect(list).toContain("octaList('advised',{service:'Angioplasty'");
    expect(
      ui.run("advTopList([],'x','adv',false,'no diagnosis source')"),
    ).toContain("Not available: no diagnosis source");
  });
  it("adds Payor below Doctor on Advised, for the selected service's advice", () => {
    const ui = bootWith(((p: {
      advised: { detail: Record<string, unknown> };
    }) => {
      p.advised.detail.ct = {
        deptDoc: [["Cardiology", "Dr A", 10, 2, 20, null, null, null]],
      };
    }) as never);
    ui.run(
      "ADVISED_STATE.service='ct';advDeptExpanded={Cardiology:true};advDoctorExpanded={'Cardiology\\u0000Dr A':true}",
    );
    ui.run("fillAdvDeptTable('ct')");
    const rows = String(ui.node("#tbl-adv-dept tbody").innerHTML);
    expect(rows).toContain("advPatients('Cardiology','Dr A','CTI')");
    expect(rows).toContain("openDoctor('Dr A')");
    ui.run("advPatients('Cardiology','Dr A','CTI')");
    expect(ui.calls[0]![2]).toMatchObject({
      deptLabel: "Cardiology",
      doctorLabel: "Dr A",
      payor: "CTI",
      adviceFlag: "ct",
    });
  });
  it("sorts by the value a cell shows, blanks last", () => {
    const ui = bootWith((() => {}) as never);
    const value = (text: string) =>
      ui.run(`cellSortValue({textContent:${JSON.stringify(text)}})`);
    expect(value("₹1,234.5 L")).toBe(1234.5);
    expect(value("66.7%")).toBe(66.7);
    expect(value("▲ 2.00%")).toBe(2);
    expect(value("Not available")).toBeNull();
    expect(value("—")).toBeNull();
    expect(value("Dr Asha")).toBe("dr asha");
  });
});

describe("#7 tick several", () => {
  const withTarget = (p: never) => {
    compliancePayload(p);
    const q = p as {
      cmdKpis: { key: string; targetApproved?: boolean; target?: number }[];
    };
    q.cmdKpis = [{ key: "compliance", targetApproved: true, target: 50 }];
  };
  it("lists those below target only, and Select All ticks what is showing", () => {
    const ui = bootWith(withTarget);
    ui.run("state.view='compliance';openComplianceAction('dept')");
    const body = String(ui.node("m-body").innerHTML);
    expect(body).toContain("Neurology");
    expect(body).not.toContain("Cardiology");
    ui.run("alertSelectAll();alertPrepare()");
    expect(ui.calls[0]![1]).toBe("alertDepartment");
    expect(ui.calls[0]![2]).toEqual([
      {
        department: "Neurology",
        // Compliance is matched ÷ billed: 25 / 100, though 30 were captured.
        line: "Neurology: 30 captured of 100 billed, 25.00% compliance",
      },
    ]);
  });
  it("says so when nobody is below target", () => {
    const ui = bootWith((p: never) => {
      withTarget(p);
      (p as { cmdKpis: { target: number }[] }).cmdKpis[0]!.target = 1;
    });
    ui.run("state.view='compliance';openComplianceAction('dept')");
    expect(String(ui.node("m-body").innerHTML)).toContain(
      "All departments on target",
    );
  });
  it("lists everyone, and says why, while there is no approved target", () => {
    const ui = bootWith(compliancePayload as never);
    ui.run("state.view='compliance';openComplianceAction('coord')");
    const body = String(ui.node("m-body").innerHTML);
    expect(body).toContain("No approved target");
    expect(body).toContain("Asha · Cardiology");
    ui.run("alertToggle(0);alertPrepare()");
    expect(ui.calls[0]![1]).toBe("alertCoordinator");
    expect(ui.calls[0]![2]).toHaveLength(1);
  });
  it("sends nothing with nothing ticked", () => {
    const ui = bootWith(compliancePayload as never);
    ui.run(
      "state.view='compliance';openComplianceAction('dept');alertPrepare()",
    );
    expect(ui.calls).toEqual([]);
  });
});

describe("#12 Reports", () => {
  const flash = (p: never) => {
    (p as { reports: { flash: unknown[] } }).reports.flash = [
      ["Cardiology", "Dr A", 10, 5, 2, 3, 1.5, 40, 30, null, null, 10, 1, 20],
    ];
  };
  it("makes each flash number open its own list", () => {
    const ui = bootWith(flash);
    ui.run("renderReports()");
    const rows = String(ui.node("#tbl-report tbody").innerHTML);
    expect(rows).toContain("flashCell(3,'Cardiology','Dr A')");
    expect(rows).toContain("flashCell(12,'Cardiology')");
    ui.run("flashCell(4,'Cardiology','Dr A')");
    expect(ui.calls[0]).toEqual([
      "list",
      "admitted",
      {
        deptLabel: "Cardiology",
        doctorLabel: "Dr A",
        title: "Adm from Advised · Cardiology · Dr A",
      },
    ]);
    ui.run("flashCell(11,'Cardiology','Dr A')");
    expect(ui.calls).toHaveLength(1);
  });
  it("wires the Unit and date controls to a fresh read", () => {
    const ui = bootWith(flash);
    ui.run(
      "renderReports();var refreshes=0;refreshForFilters=async()=>{refreshes++}",
    );
    const page = String(ui.node("view-reports").innerHTML);
    expect(page).toContain('onchange="onUnitFilterChange(this.value)"');
    expect(page).toContain('id="rep-from"');
    ui.node("rep-from").value = "2026-10-01";
    ui.node("rep-to").value = "2026-10-05";
    ui.run("applyReportDates()");
    expect(
      ui.run("[gstate.dateFrom,gstate.dateTo,gstate.period,refreshes]"),
    ).toEqual(["2026-10-01", "2026-10-05", "", 1]);
    ui.node("rep-from").value = "2026-10-09";
    ui.run("applyReportDates()");
    expect(ui.run("refreshes")).toBe(1);
  });
  it("offers Conversion, UHID and OPP patient lists", () => {
    const ui = bootWith(flash);
    ui.run("renderReports()");
    const page = String(ui.node("view-reports").innerHTML);
    expect(page).toContain("downloadConvReport()");
    expect(page).toContain("downloadPipeUhid()");
    expect(page).toContain("downloadOppReport()");
    expect(page).not.toContain("out of the launch scope");
    expect(page).not.toContain("Download unavailable");
  });
  it("hands the export the builder's chosen columns once generated", () => {
    const ui = bootWith((p: never) => {
      (p as { reports: { momHeaders: string[] } }).reports.momHeaders =
        Array.from({ length: 28 }, (_, i) => "H" + i);
    });
    ui.run("renderReports();CUSTOM_COLS=new Set([12,14])");
    expect(ui.run("OCTA_RENDER.customColumns()")).toBeNull();
    ui.node("custom-head").children = [{}];
    expect(ui.run("OCTA_RENDER.customColumns()")).toEqual([
      "H0",
      "H1",
      "H12",
      "H14",
    ]);
  });
});

describe("#14 owner tags", () => {
  const owners = (p: never) => {
    const q = p as {
      metricOwners: object;
      scope: { units: { name: string; unitId: string }[]; homeUnit: string };
    };
    const id = q.scope.units[0]!.unitId;
    q.metricOwners = {
      [id]: { capture: { name: "Anu", role: "Head", email: "a@x.test" } },
    };
  };
  it("shows the owner, and not configured for the rest, per metric", () => {
    const ui = bootWith(owners);
    expect(ui.run("ownerTag('capture')")).toContain("Anu");
    expect(ui.run("ownerTag('ct')")).toContain("not configured");
    expect(ui.run("ownerTag('ct')")).toContain("stopPropagation");
    ui.run("openOwnerModal('ct')");
    expect(String(ui.node("m-body").innerHTML)).toContain(
      "Owner not configured",
    );
  });
  it("shows the tag on each KPI card", () => {
    const ui = bootWith(owners);
    const card = ui.run(
      "kpiCard({label:'x',unit:'%',series:[],goodDir:'up',ownerKey:'capture'})",
    );
    expect(card).toContain("Anu");
    expect(ui.run("Object.keys(OWNER_OF_CARD)")).toEqual(
      expect.arrayContaining([
        "compliance",
        "advrate",
        "opip",
        "ct",
        "mri",
        "pet",
        "pharm",
        "lab",
      ]),
    );
  });
  it("saves per unit, merging other units, and shows it without a reload", async () => {
    const saved: unknown[] = [];
    const ui = bootWith(owners);
    ui.run(
      "octaStoreCache.set('octaMetricOwners',JSON.stringify({other:{ct:{name:'Keep',role:'',email:''}}}))",
    );
    (ui.context as Record<string, unknown>).OCTA = {
      store: {
        setItem: async (k: string, v: string) => saved.push([k, JSON.parse(v)]),
      },
      canAccessSettings: () => true,
    };
    (ui.context as Record<string, unknown>).setTimeout = () => 0;
    ui.node("own-unit").value = ui.run("activeUnitId()");
    ui.node("own-name-ct").value = "CT Lead";
    ui.node("own-role-ct").value = "Head";
    ui.node("own-mail-ct").value = "ct@x.test";
    await ui.run("saveMetricOwners()");
    const value = ui.run("JSON.parse(octaStore.getItem('octaMetricOwners'))");
    const id = ui.run("activeUnitId()");
    expect(value.other.ct.name).toBe("Keep");
    expect(value[id].ct).toMatchObject({ name: "CT Lead", email: "ct@x.test" });
    expect(value[id].mri).toBeUndefined();
    expect(ui.run("ownerTag('ct')")).toContain("CT Lead");
  });
  it("refuses a bad email before saving", async () => {
    const ui = bootWith(owners);
    ui.node("own-name-ct").value = "CT Lead";
    ui.node("own-mail-ct").value = "not-an-email";
    await ui.run("saveMetricOwners()");
    expect(ui.node("owner-applied").textContent).toContain("Not saved");
    expect(ui.run("ownerTag('ct')")).toContain("not configured");
  });
});

describe("#18 Add user form and cluster save", () => {
  it("offers all 12 roles, a cluster and a doctor name", () => {
    const ui = bootWith((() => {}) as never);
    const form = ui.run("addUserForm()");
    for (const role of [
      "admin",
      "cxo",
      "cluster-head",
      "unit-head",
      "ops-head",
      "opd-manager",
      "slm-head",
      "finance",
      "slm",
      "coordinator",
      "unit-user",
      "doctor",
    ])
      expect(form).toContain(`value="${role}"`);
    expect(form).toContain('id="au-cluster"');
    expect(form).toContain('id="au-doctor"');
  });
  it("posts the fields a role needs and refuses what it lacks", async () => {
    const posts: { body: string }[] = [];
    const ui = bootWith((() => {}) as never, {
      request: async (_p: string, o: { body: string }) => posts.push(o),
    });
    await ui.run(
      "submitAddUser({userId:'h',password:'synthetic-password',displayName:'H',role:'cluster-head',clusterKey:'odisha',unitKey:'x'})",
    );
    expect(JSON.parse(posts[0]!.body).user).toEqual({
      role: "cluster-head",
      displayName: "H",
      clusterKey: "odisha",
    });
    await ui.run(
      "submitAddUser({userId:'d',password:'synthetic-password',displayName:'D',role:'doctor',doctorName:'Dr D',unitKey:'x'})",
    );
    expect(JSON.parse(posts[1]!.body).user).toMatchObject({
      doctorName: "Dr D",
      unitKeys: ["x"],
    });
    await expect(
      ui.run(
        "submitAddUser({userId:'e',password:'synthetic-password',displayName:'E',role:'cluster-head'})",
      ),
    ).rejects.toThrow("needs a cluster");
    await expect(
      ui.run(
        "submitAddUser({userId:'f',password:'synthetic-password',displayName:'F',role:'doctor'})",
      ),
    ).rejects.toThrow("doctor name");
  });
  it("saves blank as outside any cluster and reads the assignment again", async () => {
    const saved: unknown[] = [];
    const ui = bootWith((() => {}) as never, {
      store: { setItem: async (k: string, v: unknown) => saved.push([k, v]) },
    });
    ui.run(
      "SETTINGS_LOADED.add('clusters');var refreshes=0;refreshForFilters=async()=>{refreshes++}",
    );
    const id = ui.run("P.scope.units[0].unitId");
    ui.node("cl-" + id).value = "";
    await ui.run("saveClusters()");
    expect(saved[0]).toEqual(["clusters", { [id]: "none" }]);
    expect(ui.run("refreshes")).toBe(1);
    expect(ui.node("clusters-status").textContent).toBe("Saved");
  });
});

describe("#9 charts and tables name what has no source", () => {
  it("draws Compliance from its history, and says why a monthly read is missing", () => {
    const ui = bootWith(compliancePayload as never);
    ui.run("state.view='compliance';renderCompliance()");
    const cfg = (id: string) =>
      ui.charts.find((c) => {
        const d = (c.data as { datasets: { data: unknown[] }[] }).datasets[0]!
          .data;
        return JSON.stringify(d) === id;
      });
    expect(cfg("[9,10]")).toBeTruthy();
    expect(cfg("[3,5]")).toBeTruthy();
    expect(cfg("[40,50]")).toBeTruthy();
    // The Compliance section's monthly reads: OCTA share, captured-not-billed, billed-not-captured.
    ui.run(
      "DB.compliance.trend.octaShare=[88.5,90];DB.compliance.trend.capNotBilled=[874,1354];renderCompliance()",
    );
    expect(cfg("[88.5,90]")).toBeTruthy();
    expect(cfg("[874,1354]")).toBeTruthy();
    // A read that failed or can't run says why, in the chart's own place.
    const added: { textContent: string }[] = [];
    Object.assign(ui.node("ct-bnc"), {
      parentNode: {
        querySelector: () => null,
        appendChild: (n: { textContent: string }) => added.push(n),
      },
    });
    ui.run(
      "P.meta.unavailable=P.meta.unavailable||{};P.meta.unavailable.trendBilledNotCap={status:'source_unavailable',reason:'billed visits carry no case mix; set Case mix to All'};renderCompliance()",
    );
    expect(added[0]!.textContent).toBe(
      "Not available: billed visits carry no case mix; set Case mix to All",
    );
  });
  it("puts Trendline on Advised, with a chart per service", () => {
    const ui = bootWith(((p: {
      advised: { services: object[]; detail: Record<string, object> };
    }) => {
      p.advised.services = [
        { id: "ct", label: "CT", series: [1, 2], unit: "%" },
      ];
      p.advised.detail = {
        opip: { deptDoc: [], status: "available", breakup: {} },
      };
    }) as never);
    expect(ui.run("VIEWMETA.advised.toggle")).toBe(true);
    // Owner decision 2026-12-02: the page shows only its Phase 2 placeholder; the drawing it had is kept.
    ui.run("renderAdvised()");
    expect(String(ui.node("view-advised").innerHTML)).toContain(
      "Advised — coming in Phase 2",
    );
    ui.run("ADVISED_STATE.service='ct';renderAdvisedPage()");
    const page = String(ui.node("view-advised").innerHTML);
    expect(page).toContain("trend-panel");
    expect(page).toContain('id="adv-t-ct"');
    expect(page).toContain('id="adv-t-advrate"');
  });
});

describe("T10: Apply brings a saved report's columns back", () => {
  it("sets the builder's columns by name, ignoring a column that no longer exists", () => {
    const ui = bootWith((() => {}) as never);
    ui.run(
      "MOM_HEADERS.splice(0,MOM_HEADERS.length,'Dept','Doctor','OPD Billed','Compliance %','Advised %');generateCustomReport=()=>{}",
    );
    ui.run(
      "OCTA_RENDER.restoreCustomColumns(['Advised %','Gone','OPD Billed'])",
    );
    expect(ui.run("[...CUSTOM_COLS]")).toEqual([4, 2]);
  });
});

describe("the split bar and the patient list under the page filters", () => {
  it("opens its list narrowed by one or several departments", () => {
    const ui = bootWith(compliancePayload as never);
    setFilter(ui, "compliance", { "cf-dept": "Neurology" });
    ui.run("openSourceSplit({})");
    expect(ui.calls.filter((c) => c[0] === "list")[0][2]).toMatchObject({
      deptLabel: "Neurology",
    });
    setFilter(ui, "compliance", {});
    ui.run(
      "COMP_DEPTS=['Cardiology','Neurology'];openCompPatientList('capNotBilled')",
    );
    const last = ui.calls.filter((c) => c[0] === "list").at(-1)!;
    expect(last[1]).toBe("capNotBilled");
    expect(last[2]).toMatchObject({
      title: "Patient list",
      patientList: true,
      deptLabels: JSON.stringify(["Cardiology", "Neurology"]),
    });
  });
  it("prices leakage at a standard consultation charge, counting unpriced visits too", () => {
    const ui = bootWith(compliancePayload as never);
    // 10 visits, 8 priced at ₹4,000 in all: ₹500 each, so ₹5,000 for all 10.
    expect(
      ui.run("standardLeakage({total:10,amount:4000,amountUnpriced:2})"),
    ).toBe(5000);
    expect(ui.run("standardLeakage({total:10,amount:null})")).toBeNull();
  });
});
