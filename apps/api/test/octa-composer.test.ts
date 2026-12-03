import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadExport } from "../src/octa/data/drill.js";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
import { mountOctaPlatform } from "../src/octa/platform-routes.js";
import { MailUnavailableError, type Mail } from "../src/octa/platform/smtp.js";
import { deps, type Db, type Item } from "../src/octa/platform/store.js";
import { leadRow, metricFixture } from "./fixtures/metric-sqlite.js";
import { readSheet } from "./xlsx-reader.js";

vi.mock("../src/octa/data/drill.js", () => ({
  loadExport: vi.fn(),
  EXPORT_MAX_ROWS: 10000,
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
            ],
          },
        },
      },
    ],
  })),
}));
const source = vi.mocked(loadExport);

const row = (
  uhid: string,
  slm: string | null,
  department = "Synthetic Dept",
) => ({
  date: "2026-01-02",
  unit: "hitech",
  department,
  doctor: "Synthetic Doctor",
  slm,
  casemix: "MM",
  name: "Synthetic Patient " + uhid,
  uhid,
  reason: null,
  bucket: null,
});
// Source SLM names are deliberately misleading: free text never routes. Only an SLM name an admin has
// set on a staff SLM's login (the same match that scopes what that SLM sees) addresses a lead.
const rows = [
  row("SYN-A1", "Synthetic SLM B"),
  row("SYN-A2", "Synthetic SLM B", "Other Dept"),
  row("SYN-B1", "Synthetic SLM A", "B Dept"),
];
const routing = {
  hitech: {
    "Synthetic Dept": "a@synthetic.test",
    "Other Dept": "a@synthetic.test",
    "B Dept": "b@synthetic.test",
    "Gone Dept": "gone@synthetic.test",
  },
};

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
          admin: false,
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
    .post(`/api/octa/actions/${path}`)
    .set("x-user", user)
    .send(body as object);
const compose = (body: Record<string, unknown>, user = "uh") =>
  post("compose", { unitKey: "hitech", page: "pipeline", ...body }, user);
const setSetting = (name: string, value: unknown) =>
  items.set(key(`OCTA#SETTING#${name}`, "CURRENT"), {
    pk: `OCTA#SETTING#${name}`,
    sk: "CURRENT",
    version: 1,
    value,
  });
const events = () => [...items.values()].filter((i) => i.action);
const window = { from: "2026-01-01", to: "2026-01-31" };
const stale = {
  kind: "pipeline",
  filters: { from: "2026-01-01", to: "2026-01-31", ageSubset: "stale" },
};

beforeEach(() => {
  items = new Map();
  sent = [];
  deps.db = db;
  deps.tables.config = "config";
  deps.now = () => new Date("2026-11-02T03:30:00Z");
  deps.appUrl = "https://synthetic.test/uat/";
  setSetting("slmRouting", routing);
  deps.sendMail = async (m) => void sent.push(m);
  seed("uh", staff("Synthetic Asha", "unit-head", "uh@synthetic.test"));
  seed("slma", staff("Synthetic SLM A", "slm", "a@synthetic.test"));
  seed("slmb", staff("synthetic slm b", "slm", "b@synthetic.test"));
  seed("slmc", staff("Synthetic SLM C", "slm"));
  seed("ops", staff("Synthetic Ops", "ops-head", "ops@synthetic.test"));
  seed("doc", {
    displayName: "Synthetic Doctor",
    role: "doctor",
    unitKeys: ["hitech"],
    doctorName: "Synthetic Doctor",
    email: "doc@synthetic.test",
  });
  seed("far", {
    displayName: "Synthetic Far",
    role: "unit-head",
    unitKeys: ["nampally"],
    email: "far@synthetic.test",
  });
  source
    .mockReset()
    .mockImplementation(async () => ({ rows, status: "available" }));
});

describe("POST /actions/compose", () => {
  it("drafts Work now as one message per SLM, sends nothing, returns no patient rows", async () => {
    const r = await compose({ action: "workNow", selection: stale }).expect(
      200,
    );
    expect(sent).toHaveLength(0);
    expect(r.body.blocked).toBe(false);
    expect(r.body.from).toBe("Synthetic Asha via Command Center");
    expect(
      r.body.messages.map(
        (m: { recipient: { email: string } }) => m.recipient.email,
      ),
    ).toEqual(["a@synthetic.test", "b@synthetic.test"]);
    expect(
      r.body.messages.map((m: { rowCount: number }) => m.rowCount),
    ).toEqual([2, 1]);
    const first = r.body.messages[0];
    expect(first.endpoint).toBe("/api/octa/actions/followup");
    expect(first.send.requestId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(first.send.selection.filters.ownItems).toBe(true);
    expect(first.send.selection.filters.slm).toBeUndefined();
    expect(first.send.subject).toBe("Work now — stale pipeline (Hitech City)");
    expect(first.send.body).toContain("2 records");
    expect(JSON.stringify(r.body)).not.toContain("SYN-A1");
    expect(JSON.stringify(r.body)).not.toContain("Synthetic Patient");
    expect(events().map((e) => e.action)).toEqual(["email.compose"]);
    expect(JSON.stringify(events())).not.toContain("SYN-A1");
  });

  it("addresses a lead to the SLM on its record when that SLM is on staff, not by department", async () => {
    // SLM B's login carries the name on SYN-A1 and SYN-A2; the department map would send them to A.
    seed("slmb", {
      ...staff("synthetic slm b", "slm", "b@synthetic.test"),
      slmName: "Synthetic SLM B",
    });
    const r = await compose({ action: "workNow", selection: stale }).expect(
      200,
    );
    expect(
      r.body.messages.map(
        (m: { recipient: { email: string }; rowCount: number }) => [
          m.recipient.email,
          m.rowCount,
        ],
      ),
    ).toEqual([["b@synthetic.test", 3]]);
    // SYN-B1's SLM A has no slmName on staff: its department (B Dept) maps to B too.
    expect(r.body.messages[0].send.selection.filters.ownItems).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain("SYN-A1");
  });

  it("Work now drafts only the ticked SLMs' own leads", async () => {
    seed("slmb", {
      ...staff("synthetic slm b", "slm", "b@synthetic.test"),
      slmName: "Synthetic SLM B",
    });
    const r = await compose({
      action: "workNow",
      selection: stale,
      slms: ["Synthetic SLM A"],
    }).expect(200);
    // Only SYN-B1 is SLM A's; it routes by its department to B, with one record.
    expect(
      r.body.messages.map((m: { rowCount: number }) => m.rowCount),
    ).toEqual([1]);
  });

  it("names every unmapped department and blocks the whole draft", async () => {
    source.mockResolvedValueOnce({
      rows: [
        ...rows,
        row("SYN-U1", "Synthetic SLM A", "Unmapped Dept"),
        row("SYN-G1", "Synthetic SLM A", "Gone Dept"),
        { ...row("SYN-N1", "Synthetic SLM A"), department: null },
      ],
      status: "available",
    });
    const r = await compose({ action: "workNow", selection: stale }).expect(
      200,
    );
    expect(r.body.blocked).toBe(true);
    expect(r.body.missing).toEqual([
      { name: "SLM for Unmapped Dept", reason: "slm_not_mapped" },
      { name: "SLM for Gone Dept", reason: "slm_not_staff" },
      { name: "SLM for Unspecified", reason: "slm_not_mapped" },
    ]);
  });

  it("blocks when no mapping is configured, even if an SLM name matches staff", async () => {
    items.delete(key("OCTA#SETTING#slmRouting", "CURRENT"));
    const r = await compose({ action: "workNow", selection: stale }).expect(
      200,
    );
    expect(r.body.blocked).toBe(true);
    expect(r.body.messages).toEqual([]);
    expect(r.body.missing).toHaveLength(3);
  });

  it("fails closed on a corrupt mapping", async () => {
    setSetting("slmRouting", { hitech: { "Synthetic Dept": "not-an-email" } });
    expect(
      (await compose({ action: "workNow", selection: stale })).status,
    ).toBe(503);
    expect(sent).toHaveLength(0);
  });

  it("routes department alerts through the mapping", async () => {
    const r = await compose({
      action: "alertDepartment",
      page: "compliance",
      departments: ["Synthetic Dept", "Other Dept", "Unmapped Dept"],
    }).expect(200);
    expect(r.body.messages).toHaveLength(1);
    expect(r.body.messages[0].recipient.email).toBe("a@synthetic.test");
    expect(r.body.missing).toEqual([
      { name: "SLM for Unmapped Dept", reason: "slm_not_mapped" },
    ]);
    // No contact yet: named, and the sender types one. Nothing is sent by the draft.
    expect(r.body.blocked).toBe(false);
    expect(r.body.typed.map((t: { label: string }) => t.label)).toEqual([
      "SLM for Unmapped Dept",
    ]);
    expect(sent).toHaveLength(0);
  });

  it("pre-fills Send leads to the Operations Head with the prototype wording", async () => {
    const r = await compose({
      action: "sendLeads",
      page: "command-center",
      selection: {
        kind: "pipeline",
        filters: {
          from: "2026-01-01",
          to: "2026-01-31",
          casemix: "Surgical",
        },
      },
    }).expect(200);
    const [message] = r.body.messages;
    expect(message.recipient.email).toBe("ops@synthetic.test");
    expect(message.endpoint).toBe("/api/octa/actions/email");
    expect(message.send.subject).toBe("Pipeline leads — Surgical (3 open)");
    expect(message.send.body).toContain("Hi Ops Head");
    expect(r.body.template.source).toBe("default");
    expect(r.body.attachment).toEqual({ format: "xlsx", rowCount: 3 });
  });

  it("names a missing Operations Head", async () => {
    items.delete(key("OCTA#USERS", "USER#ops"));
    const r = await compose({
      action: "sendLeads",
      page: "command-center",
      selection: stale,
    }).expect(200);
    expect(r.body.blocked).toBe(true);
    expect(r.body.missing).toEqual([
      { name: "Operations Head", reason: "not_configured" },
    ]);
    expect(r.body.messages).toEqual([]);
  });

  it("uses an administered template and fills its tokens", async () => {
    items.set(key("OCTA#SETTING#emailTemplates", "CURRENT"), {
      pk: "OCTA#SETTING#emailTemplates",
      sk: "CURRENT",
      version: 1,
      value: {
        lostList: { subject: "Lost {count} at {unit}", body: "From {sender}" },
      },
    });
    const r = await compose({
      action: "lostList",
      page: "conversion",
      selection: { kind: "lost", filters: window },
    }).expect(200);
    expect(r.body.template.source).toBe("settings");
    expect(r.body.draft.subject).toBe("Lost 3 at Hitech City");
    expect(r.body.draft.body).toContain("From Synthetic Asha");
    expect(r.body.draft.body).toContain("3 records");
  });

  it("leaves To for the staff picker on a list action", async () => {
    const r = await compose({
      action: "lostList",
      page: "conversion",
      selection: { kind: "lost", filters: window },
    }).expect(200);
    expect(r.body.messages).toEqual([]);
    expect(r.body.missing).toEqual([]);
    expect(r.body.blocked).toBe(false);
    expect(r.body.draft.selection.kind).toBe("lost");
  });

  it("counts an aggregate dataset's rows in the draft", async () => {
    const r = await compose({
      action: "rowEmail",
      page: "conversion",
      recipientUserIds: ["slma"],
      selection: { kind: "conversion", filters: window },
    }).expect(200);
    expect(r.body.attachment).toEqual({ format: "xlsx", rowCount: 1 });
    expect(r.body.messages[0].rowCount).toBe(1);
    expect(r.body.messages[0].send.body).toContain("1 record.");
    expect(r.body.messages[0].send.body).not.toContain("0 records");
  });

  it("addresses Ask for follow-up through the mapping, with the draft template", async () => {
    const r = await compose({
      action: "followup",
      selection: {
        kind: "pipeline",
        filters: { ...stale.filters, uhids: ["SYN-B1"] },
      },
    }).expect(200);
    expect(r.body.messages).toHaveLength(1);
    expect(r.body.messages[0].recipient.email).toBe("b@synthetic.test");
    expect(r.body.messages[0].rowCount).toBe(1);
    expect(r.body.template.source).toBe("default");
    const { send } = r.body.messages[0];
    expect(send.requestId).toBeTruthy();
    expect(send.subject).toBe("Follow-up requested: Hitech City B Dept");
    expect(send.body).toBe(
      "Synthetic Asha has asked you to follow up on 1 leads in Hitech City B Dept. Please review them in the Command Center: https://synthetic.test/uat/",
    );
    expect(JSON.stringify(send.subject)).not.toContain("SYN-");
  });

  it("uses an administered follow-up template from Settings", async () => {
    setSetting("emailTemplates", {
      followup: { subject: "Chase {department}", body: "From {sender}" },
    });
    const r = await compose({ action: "followup", selection: stale }).expect(
      200,
    );
    expect(r.body.template.source).toBe("settings");
    expect(r.body.messages[1].send.subject).toBe("Chase B Dept");
    expect(r.body.messages[0].send.subject).toBe(
      "Chase Synthetic Dept, Other Dept",
    );
  });

  it("finds a chosen recipient by staff id, never by name", async () => {
    const r = await compose({
      action: "rowEmail",
      page: "compliance",
      recipientUserIds: ["slma", "doc", "slmc"],
    }).expect(200);
    expect(r.body.messages).toHaveLength(1);
    expect(r.body.missing).toEqual([
      { name: "doc", reason: "no_staff_record" },
      { name: "Synthetic SLM C", reason: "no_email" },
    ]);
    await compose({
      action: "rowEmail",
      page: "compliance",
      recipients: ["Synthetic SLM A"],
    }).expect(400);
  });

  it("says Owner not configured for a metric with no owner", async () => {
    const r = await compose({
      action: "metricOwner",
      page: "command-center",
      metric: "capture",
    }).expect(200);
    expect(r.body.blocked).toBe(true);
    expect(r.body.missing).toEqual([
      { name: "capture", reason: "owner_not_configured" },
    ]);
  });

  it("denies doctors, other units, unticked pages, and bad selections", async () => {
    await compose({ action: "workNow", selection: stale }, "doc").expect(403);
    await compose({ action: "workNow", selection: stale }, "far").expect(403);
    await compose({
      action: "workNow",
      selection: { kind: "nope", filters: {} },
    }).expect(400);
    await compose({
      action: "workNow",
      selection: { kind: "pipeline", filters: { sql: "x" } },
    }).expect(400);
    await compose({ action: "nope" }).expect(400);
    seed("tick", { ...staff("Tick", "unit-head"), pages: ["compliance"] });
    await compose({ action: "workNow", selection: stale }, "tick").expect(403);
    expect(source).not.toHaveBeenCalled();
  });

  it("explains an unavailable source and blocks the draft", async () => {
    source.mockResolvedValueOnce({
      rows: [],
      status: "unavailable",
      reason: "Synthetic gap",
    } as never);
    const r = await compose({ action: "workNow", selection: stale }).expect(
      503,
    );
    expect(r.body).toMatchObject({
      error: "source_unavailable",
      reason: "Synthetic gap",
    });
  });
});

describe("sending with server-built attachments", () => {
  const message = (to: string) => ({
    unitKey: "hitech",
    page: "pipeline",
    to: [to],
    subject: "Synthetic subject",
    body: "Synthetic body",
    filename: "stale-list",
    selection: {
      kind: "pipeline",
      filters: { ...stale.filters, ownItems: true },
    },
  });
  const sheet = (mail: Mail) =>
    readSheet(mail.attachments![0]!.content as Buffer).rows.flat();

  it("gives each SLM only their own rows in a native workbook, on one source read", async () => {
    const r = await post("email", {
      messages: [message("a@synthetic.test"), message("b@synthetic.test")],
    }).expect(200);
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual([
      "sent",
      "sent",
    ]);
    expect(sent).toHaveLength(2);
    expect(source).toHaveBeenCalledTimes(1);
    expect(sent[0]!.attachments![0]!.filename).toBe("stale-list.xlsx");
    expect(sheet(sent[0]!)).toEqual(
      expect.arrayContaining(["SYN-A1", "SYN-A2", "Unit: Hitech City"]),
    );
    expect(sheet(sent[0]!)).not.toContain("SYN-B1");
    expect(sheet(sent[1]!)).toContain("SYN-B1");
    expect(sheet(sent[1]!)).not.toContain("SYN-A1");
    expect(sent[0]!.fromName).toBe("Synthetic Asha via Command Center");
  });

  it("audits the attachment scope and counts, never patient values or bodies", async () => {
    await post("email", {
      messages: [message("a@synthetic.test")],
    }).expect(200);
    const attempt = events().find((e) => e.action === "email.attempt")!;
    expect(attempt.detail).toMatchObject({
      attachment: { kind: "pipeline", rowCount: 2, patientDetail: true },
    });
    const logged = JSON.stringify(events());
    for (const secret of ["SYN-A1", "Synthetic Patient", "Synthetic body"])
      expect(logged).not.toContain(secret);
  });

  it("narrows to ticked rows from the re-query, ignoring unknown identifiers", async () => {
    await post("email", {
      ...message("a@synthetic.test"),
      selection: {
        kind: "pipeline",
        filters: { ...stale.filters, uhids: ["SYN-A2", "SYN-B1", "SYN-GHOST"] },
      },
    }).expect(200);
    const flat = sheet(sent[0]!);
    expect(flat).toContain("SYN-A2");
    expect(flat).toContain("SYN-B1");
    expect(flat).not.toContain("SYN-A1");
    expect(flat).not.toContain("SYN-GHOST");
  });

  it("refuses SLM-name narrowing outright", async () => {
    const r = await post("email", {
      ...message("a@synthetic.test"),
      selection: {
        kind: "pipeline",
        filters: { ...stale.filters, slm: "Synthetic SLM A" },
      },
    });
    expect(r.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("names an unmapped department at send time and sends nothing", async () => {
    source.mockResolvedValueOnce({
      rows: [...rows, row("SYN-U1", "Synthetic SLM A", "Unmapped Dept")],
      status: "available",
    });
    const r = await post("email", {
      messages: [message("a@synthetic.test"), message("b@synthetic.test")],
    });
    expect(r.status).toBe(422);
    expect(r.body).toEqual({
      error: "recipient_missing",
      missing: [{ name: "SLM for Unmapped Dept", reason: "slm_not_mapped" }],
    });
    expect(sent).toHaveLength(0);
  });

  it("refuses rows for someone the mapping does not name, and sends nothing in that batch", async () => {
    const r = await post("email", {
      messages: [message("a@synthetic.test"), message("uh@synthetic.test")],
    });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("selection_recipient_mismatch");
    expect(sent).toHaveLength(0);
    expect(source).not.toHaveBeenCalled();
  });

  it("refuses when a recipient cannot see the dataset's page", async () => {
    seed("slma", {
      ...staff("Synthetic SLM A", "slm", "a@synthetic.test"),
      pages: ["compliance"],
    });
    const r = await post("email", {
      messages: [message("a@synthetic.test")],
    });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("recipient_scope_denied");
    expect(sent).toHaveLength(0);
  });

  it("refuses a selection for a page the sender cannot open", async () => {
    seed("uh", {
      ...staff("Synthetic Asha", "unit-head", "uh@synthetic.test"),
      pages: ["pipeline"],
    });
    const r = await post("email", {
      ...message("a@synthetic.test"),
      selection: { kind: "lost", filters: window },
    });
    expect(r.status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it("sends nothing at all when any attachment cannot be built", async () => {
    source.mockResolvedValueOnce({
      rows: [],
      status: "unavailable",
      reason: "Synthetic gap",
    } as never);
    const r = await post("email", {
      messages: [message("a@synthetic.test")],
    });
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({
      error: "attachment_unavailable",
      reason: "Synthetic gap",
    });
    expect(sent).toHaveLength(0);
  });

  it("refuses to send an empty narrowed list", async () => {
    const r = await post("email", {
      ...message("a@synthetic.test"),
      selection: {
        kind: "pipeline",
        filters: { ...stale.filters, ownItems: true, uhids: ["SYN-B1"] },
      },
    });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("selection_empty");
    expect(sent).toHaveLength(0);
  });

  it("names a recipient without email and sends nothing to anyone", async () => {
    const r = await post("email", {
      messages: [
        { unitKey: "hitech", toUserId: "slma", subject: "s", body: "b" },
        { unitKey: "hitech", toUserId: "slmc", subject: "s", body: "b" },
        { unitKey: "hitech", toUserId: "ghost", subject: "s", body: "b" },
      ],
    });
    expect(r.status).toBe(422);
    expect(r.body).toEqual({
      error: "recipient_missing",
      missing: [
        { userId: "slmc", name: "Synthetic SLM C", reason: "no_email" },
        { userId: "ghost", name: "ghost", reason: "no_staff_record" },
      ],
    });
    expect(sent).toHaveLength(0);
  });

  it("resolves toUserId to the staff address on file", async () => {
    await post("email", {
      unitKey: "hitech",
      toUserId: "slma",
      subject: "s",
      body: "b",
    }).expect(200);
    expect(sent[0]!.to).toEqual(["a@synthetic.test"]);
  });

  it("requires exactly one addressing form", async () => {
    await post("email", { unitKey: "hitech", subject: "s", body: "b" }).expect(
      400,
    );
    await post("email", {
      unitKey: "hitech",
      to: ["a@synthetic.test"],
      toUserId: "slma",
      subject: "s",
      body: "b",
    }).expect(400);
  });

  it("separates a definite failure from an uncertain one", async () => {
    deps.sendMail = async () => {
      throw new Error("lost verdict");
    };
    const uncertain = await post("email", {
      unitKey: "hitech",
      to: ["a@synthetic.test"],
      subject: "s",
      body: "b",
    });
    expect(uncertain.status).toBe(502);
    expect(uncertain.body.results[0].status).toBe("uncertain");
    deps.sendMail = async () => {
      throw new MailUnavailableError();
    };
    const definite = await post("email", {
      unitKey: "hitech",
      to: ["a@synthetic.test"],
      subject: "s",
      body: "b",
    });
    expect(definite.status).toBe(503);
    expect(definite.body.results[0].status).toBe("failed");
  });
});

describe("follow-up requestId", () => {
  const followup = {
    requestId: "stable-request-1",
    unitKey: "hitech",
    page: "pipeline",
    to: ["a@synthetic.test"],
    subject: "s",
    body: "b",
  };

  it("never sends twice on an uncertain send, and reports the recorded status", async () => {
    let calls = 0;
    deps.sendMail = async () => {
      calls++;
      throw new Error("lost verdict");
    };
    const first = await post("followup", followup);
    expect(first.status).toBe(502);
    expect(first.body.deliveryStatus).toBe("uncertain");
    const retry = await post("followup", followup);
    expect(retry.status).toBe(409);
    expect(retry.body).toMatchObject({
      error: "request_already_recorded",
      id: first.body.id,
      deliveryStatus: "uncertain",
    });
    expect(calls).toBe(1);
  });

  it("returns the recorded success on a replay without resending", async () => {
    const first = await post("followup", followup).expect(201);
    const retry = await post("followup", followup).expect(409);
    expect(retry.body.id).toBe(first.body.id);
    expect(retry.body.deliveryStatus).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("returns the existing 503 when the transport is definitely unavailable", async () => {
    deps.sendMail = async () => {
      throw new MailUnavailableError();
    };
    const r = await post("followup", followup);
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({
      error: "email_transport_unavailable",
      deliveryStatus: "failed",
    });
  });

  it("does not spend the requestId when an attachment cannot be built", async () => {
    source.mockResolvedValueOnce({
      rows: [],
      status: "unavailable",
      reason: "Synthetic gap",
    } as never);
    const withSelection = {
      ...followup,
      selection: {
        kind: "pipeline",
        filters: { ...stale.filters, ownItems: true },
      },
    };
    expect((await post("followup", withSelection)).status).toBe(503);
    await post("followup", withSelection).expect(201);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.attachments).toHaveLength(1);
  });

  it("will not attach rows to a follow-up outside the mapping", async () => {
    const r = await post("followup", {
      ...followup,
      selection: { kind: "pipeline", filters: stale.filters },
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("followup_requires_mapped_slm");
    expect(sent).toHaveLength(0);
  });

  it("records departments and count for the nudge, never rows", async () => {
    await post("followup", {
      ...followup,
      selection: {
        kind: "pipeline",
        filters: { ...stale.filters, ownItems: true },
      },
    }).expect(201);
    const record = [...items.values()].find((i) => i.followup)!;
    expect(record.followup).toMatchObject({
      departments: ["Synthetic Dept", "Other Dept"],
      count: 2,
    });
    expect(JSON.stringify(record)).not.toContain("SYN-");
  });

  it("accepts toUserId and names a missing address", async () => {
    const { to: _unused, ...rest } = followup;
    void _unused;
    const missing = await post("followup", { ...rest, toUserId: "slmc" });
    expect(missing.status).toBe(422);
    expect(missing.body.missing[0].name).toBe("Synthetic SLM C");
    await post("followup", {
      ...rest,
      requestId: "stable-request-2",
      toUserId: "slma",
    }).expect(201);
    expect(sent[0]!.to).toEqual(["a@synthetic.test"]);
  });
});

describe("staff picker", () => {
  it("searches scoped staff by name or role, keeping missing emails visible", async () => {
    const r = await request(app())
      .get("/api/octa/recipients?unitKey=hitech&q=slm%20c")
      .set("x-user", "uh")
      .expect(200);
    expect(r.body.recipients).toEqual([
      {
        userId: "slmc",
        displayName: "Synthetic SLM C",
        email: null,
        role: "slm",
      },
    ]);
    const ops = await request(app())
      .get("/api/octa/recipients?unitKey=hitech&q=ops")
      .set("x-user", "uh")
      .expect(200);
    expect(
      ops.body.recipients.map((x: { userId: string }) => x.userId),
    ).toEqual(["ops"]);
  });
});

describe("an email from a narrowed list", () => {
  let fixture: ReturnType<typeof metricFixture>;
  const lead = (
    uhid: string,
    over: Parameters<typeof leadRow>[3],
    challenge?: string,
  ) => {
    const row = leadRow("hitech", "A", uhid, { date: "2026-10-20", ...over });
    row.push(null, challenge ?? null);
    return row;
  };
  beforeEach(async () => {
    fixture = metricFixture("2026-11-02");
    fixture.insert("doc", [
      ["HITECH", "OP A", "A", "Cardiology", "Dr A", "R", "R"],
    ]);
    fixture.insert("opd_captured_ultimate", [
      lead("SYN-COST", {}, "Cost"),
      lead("SYN-FAMILY", {}, "Family"),
      lead("SYN-LAMA", { lost: 1, reason: "LAMA" }),
      lead("SYN-MOVED", { lost: 1, reason: "Chose another hospital - x" }),
      lead("SYN-BLANK", { lost: 1 }),
    ]);
    const actual = await vi.importActual<
      typeof import("../src/octa/data/drill.js")
    >("../src/octa/data/drill.js");
    source.mockReset();
    source.mockImplementation(actual.createExportLoader(fixture.source));
  });
  afterEach(() => {
    source.mockReset();
    fixture.close();
  });
  const dates = { from: "2026-10-01", to: "2026-10-31", base: "advised" };
  const sheet = (mail: Mail) =>
    readSheet(mail.attachments![0]!.content as Buffer)
      .rows.flat()
      .map(String);
  const ALL = ["SYN-COST", "SYN-FAMILY", "SYN-LAMA", "SYN-MOVED", "SYN-BLANK"];

  it.each([
    [
      "rowEmail",
      "pipeline",
      { challenge: "Cost" },
      "SYN-COST",
      "Challenge=Cost",
    ],
    [
      "lostList",
      "lost",
      { reasonGroup: "LAMA" },
      "SYN-LAMA",
      "Lost reason=LAMA",
    ],
    [
      "lostList",
      "lost",
      { reasonGroup: "Move to Another Hospital" },
      "SYN-MOVED",
      "Lost reason=Move to Another Hospital",
    ],
    [
      "lostList",
      "lost",
      { reasonGroup: "(blank)" },
      "SYN-BLANK",
      "Lost reason=(blank)",
    ],
  ])(
    "%s of %s %j attaches only the narrowed rows, named in the header",
    async (action, kind, narrowing, uhid, header) => {
      const r = await compose({
        action,
        selection: { kind, filters: { ...dates, ...narrowing } },
      }).expect(200);
      // Drafted for approval: nothing has gone anywhere yet.
      expect(sent).toHaveLength(0);
      expect(r.body.summary.rowCount).toBe(1);
      expect(r.body.attachment.rowCount).toBe(1);
      expect(JSON.stringify(r.body)).not.toContain("SYN-");
      await post("email", {
        ...r.body.draft,
        subject: "Synthetic subject",
        body: "Synthetic body",
        toUserId: "ops",
      }).expect(200);
      expect(sent).toHaveLength(1);
      const cells = sheet(sent[0]!);
      expect(ALL.filter((id) => cells.includes(id))).toEqual([uhid]);
      expect(cells.join("\n")).toContain(header);
      expect(JSON.stringify(events())).not.toContain("SYN-");
    },
  );

  it.each([
    ["lost", { challenge: "Cost" }],
    ["recon", { challenge: "Cost" }],
    ["conversion", { challenge: "Cost" }],
    ["pipeline", { reasonGroup: "LAMA" }],
    ["olderOpen", { reasonGroup: "LAMA" }],
    ["mom", { reasonGroup: "LAMA" }],
    ["pipeline", { procedure: "Synthetic" }],
    ["lost", { procedure: "Synthetic" }],
    ["opportunity", { procedure: "Synthetic" }],
    ["pipeline", { challenge: "" }],
    ["lost", { reasonGroup: "x\n" }],
  ])("refuses %s %j, as the export does, before any read", async (kind, f) => {
    const selection = { kind, filters: { ...dates, ...f } };
    const r = await compose({ action: "rowEmail", selection });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_selection");
    const mail = await post("email", {
      unitKey: "hitech",
      page: "pipeline",
      toUserId: "ops",
      subject: "s",
      body: "b",
      selection,
    });
    expect(mail.status).toBe(400);
    expect(sent).toHaveLength(0);
    expect(source).not.toHaveBeenCalled();
  });

  it("attaches the OPP patients behind a procedure, read from the source", async () => {
    const r = await compose({
      action: "rowEmail",
      selection: {
        kind: "opp",
        filters: { ...dates, procedure: "Synthetic" },
      },
    });
    expect(r.status).toBe(200);
    expect(
      fixture.statements.some(
        ({ sql, params }) =>
          sql.includes('c."opp"=1') && params.includes("Synthetic"),
      ),
    ).toBe(true);
  });

  it("still denies a doctor, narrowed or not", async () => {
    const r = await compose(
      {
        action: "lostList",
        selection: {
          kind: "lost",
          filters: { ...dates, reasonGroup: "LAMA" },
        },
      },
      "doc",
    );
    expect(r.status).toBe(403);
    expect(source).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });
});
