import { createServer, connect as tcpConnect, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadExport } from "../src/octa/data/drill.js";
import { mountOctaPlatform } from "../src/octa/platform-routes.js";
import {
  REPORTS_PK,
  runScheduledWork,
} from "../src/octa/platform/scheduler.js";
import {
  createSmtpTransport,
  MAIL_FROM_ADDRESS,
} from "../src/octa/platform/smtp.js";
import { deps, type Db, type Item } from "../src/octa/platform/store.js";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
import { readSheet } from "./xlsx-reader.js";

/**
 * The whole mail path over a real TCP socket on 127.0.0.1: route or scheduler, workbook,
 * MIME message, SMTP conversation. Only the TLS wrapper is left out, and no address here
 * can reach a real mailbox.
 */
vi.mock("../src/octa/data/drill.js", () => ({
  loadExport: vi.fn(),
  EXPORT_MAX_ROWS: 10000,
}));
const source = vi.mocked(loadExport);
const now = new Date("2026-11-02T03:30:00Z"); // 09:00 IST

type Received = { from: string; to: string[]; data: Buffer };
type Behaviour = {
  rejectRcpt?: string;
  afterData?: "ok" | "reject" | "drop";
};
let server: Server;
let connections: number;
let received: Received[];
let auth: string[];
let behaviour: Behaviour;

function startServer() {
  return new Promise<void>((resolve) => {
    server = createServer((socket) => {
      connections++;
      socket.on("error", () => undefined);
      let text = Buffer.alloc(0);
      let inData = false;
      let current: Received = { from: "", to: [], data: Buffer.alloc(0) };
      const say = (line: string) => socket.write(`${line}\r\n`);
      say("220-synthetic.invalid ready");
      say("220 still ready");
      socket.on("data", (chunk) => {
        text = Buffer.concat([text, chunk]);
        for (;;) {
          if (inData) {
            const end = text.indexOf("\r\n.\r\n");
            if (end < 0) return;
            current.data = text.subarray(0, end + 2);
            text = text.subarray(end + 5);
            inData = false;
            if (behaviour.afterData === "drop") return void socket.destroy();
            if (behaviour.afterData === "reject") {
              say("554 5.7.1 synthetic rejection");
              continue;
            }
            received.push(current);
            say("250 2.0.0 accepted");
            continue;
          }
          const at = text.indexOf("\r\n");
          if (at < 0) return;
          const line = text.subarray(0, at).toString("latin1");
          text = text.subarray(at + 2);
          if (line.startsWith("EHLO")) {
            say("250-synthetic.invalid");
            say("250 AUTH PLAIN");
          } else if (line.startsWith("AUTH")) {
            auth.push(line);
            say("235 2.7.0 ok");
          } else if (line.startsWith("MAIL FROM:")) {
            current = {
              from: line.slice(10),
              to: [],
              data: Buffer.alloc(0),
            };
            say("250 ok");
          } else if (line.startsWith("RCPT TO:")) {
            const address = line.slice(8).replace(/[<>]/g, "");
            if (address === behaviour.rejectRcpt)
              say("550 5.1.1 synthetic unknown user");
            else {
              current.to.push(address);
              say("250 ok");
            }
          } else if (line === "DATA") {
            inData = true;
            say("354 go");
          } else if (line === "QUIT") say("221 bye");
        }
      });
    });
    server.listen(0, "127.0.0.1", resolve);
  });
}

const transport = () => {
  const { port } = server.address() as AddressInfo;
  return createSmtpTransport({
    loadCredentials: async () => ({
      host: "127.0.0.1",
      port,
      user: "sender@synthetic.invalid",
      password: "synthetic-password",
    }),
    connect: (credentials) =>
      new Promise((resolve, reject) => {
        const socket = tcpConnect(credentials.port, credentials.host);
        socket.once("connect", () => resolve(socket));
        socket.once("error", reject);
      }),
    commandTimeoutMs: 2000,
  });
};

/** Splits a received message into its header block and decoded MIME parts. */
function parseMessage(data: Buffer) {
  const text = data.toString("latin1");
  // Nothing outside the seven-bit range, and no bare line ending, may reach the wire.
  // eslint-disable-next-line no-control-regex -- exact octet check
  expect(text).toMatch(/^[\x00-\x7f]*$/);
  expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  for (const line of text.split("\r\n")) {
    expect(line.length).toBeLessThanOrEqual(998);
    expect(line.startsWith(".")).toBe(false);
  }
  const split = text.indexOf("\r\n\r\n");
  const headers = text.slice(0, split).replace(/\r\n /g, " ");
  const boundary = /boundary="([^"]+)"/.exec(headers)?.[1];
  const parts = (
    boundary
      ? text.split(`--${boundary}`).slice(1, -1)
      : [text.slice(text.indexOf("Content-Type: text/html"))]
  ).map((part) => {
    const body = part.indexOf("\r\n\r\n");
    return {
      headers: part.slice(0, body),
      content: Buffer.from(part.slice(body + 4).replace(/\r\n/g, ""), "base64"),
    };
  });
  return { headers, parts };
}
const header = (headers: string, name: string) =>
  new RegExp(`^${name}: (.*)$`, "m").exec(headers)?.[1];
const decodeWords = (value: string) =>
  value
    .replace(/\?= =\?UTF-8\?B\?/g, "?==?UTF-8?B?")
    .replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, encoded: string) =>
      Buffer.from(encoded, "base64").toString("utf8"),
    );

let items: Map<string, Item>;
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
  put({
    pk: "OCTA#USERS",
    sk: `USER#${userId}`,
    user,
    version: 1,
  });
const principal: OctaPrincipal = {
  userId: "sender",
  displayName: "Synthetic Sénder",
  roleId: "nonclinical-viewer",
  permissions: ["dashboard.read"],
  scope: {
    admin: false,
    authorizedUnits: [],
    patientDetail: false,
    phiExport: false,
  },
};
function app() {
  const a = express();
  const ctx: OctaContext = {
    session: async () => ({ principal }),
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
const row = (overrides: Record<string, unknown> = {}) => ({
  date: "2026-10-02",
  unit: "hitech",
  department: "Synthetic Dept",
  doctor: "Synthetic Doctor",
  slm: "Synthetic SLM",
  casemix: "MM",
  name: "सिंथेटिक रोगी & <Co>",
  uhid: "SYN-0001",
  estimate: "125000.00",
  reason: null,
  bucket: null,
  ...overrides,
});
const email = {
  unitKey: "hitech",
  page: "conversion",
  toUserId: "peer",
  cc: ["head@synthetic.invalid"],
  bcc: ["hidden@synthetic.invalid"],
  subject: "Synthetic रिपोर्ट with a subject long enough to need folding here",
  body: "Synthetic body\nsecond line",
  filename: "octa-lost-hitech",
  selection: {
    kind: "lost",
    filters: { from: "2026-10-01", to: "2026-10-31" },
  },
};
const originalDb = deps.db;
const originalSendMail = deps.sendMail;
const originalNow = deps.now;

beforeEach(async () => {
  connections = 0;
  received = [];
  auth = [];
  behaviour = {};
  items = new Map();
  deps.db = db;
  deps.tables.config = "config";
  deps.now = () => now;
  deps.sendMail = transport_lazy;
  await startServer();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  seed("sender", {
    role: "unit-head",
    displayName: "Synthetic Sénder",
    unitKeys: ["hitech"],
    email: "sender@synthetic.invalid",
  });
  seed("peer", {
    role: "unit-head",
    displayName: "Synthetic Peer",
    unitKeys: ["hitech"],
    email: "peer@synthetic.invalid",
  });
  seed("head", {
    role: "unit-head",
    displayName: "Synthetic Head",
    unitKeys: ["hitech"],
    email: "head@synthetic.invalid",
  });
  seed("hidden", {
    role: "unit-head",
    displayName: "Synthetic Hidden",
    unitKeys: ["hitech"],
    email: "hidden@synthetic.invalid",
  });
  source
    .mockReset()
    .mockImplementation(async () => ({ rows: [row()], status: "available" }));
});
const transport_lazy: typeof deps.sendMail = (mail) => transport()(mail);
afterEach(async () => {
  deps.db = originalDb;
  deps.sendMail = originalSendMail;
  deps.now = originalNow;
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
});

const post = (path: string, body: unknown) =>
  request(app())
    .post(path)
    .send(body as object);

describe("mail path over a loopback socket", () => {
  it("drafting opens no connection; only the send does", async () => {
    const draft = await post("/api/octa/actions/compose", {
      action: "lostList",
      unitKey: "hitech",
      page: "conversion",
      selection: email.selection,
    });
    expect(draft.status).toBe(200);
    expect(draft.body.summary.rowCount).toBe(1);
    expect(JSON.stringify(draft.body)).not.toContain("SYN-0001");
    expect(connections).toBe(0);

    const sent = await post("/api/octa/actions/email", email);
    expect(sent.status).toBe(200);
    expect(connections).toBe(1);
    expect(received).toHaveLength(1);
  });

  it("delivers correct headers, envelope and an intact workbook", async () => {
    await post("/api/octa/actions/email", email).expect(200);
    const message = received[0]!;
    expect(message.from).toBe(`<${MAIL_FROM_ADDRESS}>`);
    expect(message.to.sort()).toEqual([
      "head@synthetic.invalid",
      "hidden@synthetic.invalid",
      "peer@synthetic.invalid",
    ]);
    expect(auth).toEqual([
      `AUTH PLAIN ${Buffer.from("\0sender@synthetic.invalid\0synthetic-password").toString("base64")}`,
    ]);

    const { headers, parts } = parseMessage(message.data);
    expect(header(headers, "To")).toBe("peer@synthetic.invalid");
    expect(header(headers, "Cc")).toBe("head@synthetic.invalid");
    expect(headers).not.toMatch(/^Bcc:/im);
    expect(message.data.toString("latin1")).not.toContain("hidden@");
    expect(decodeWords(header(headers, "Subject")!)).toBe(email.subject);
    expect(decodeWords(header(headers, "From")!)).toBe(
      `Synthetic Sénder via Command Center <${MAIL_FROM_ADDRESS}>`,
    );
    expect(header(headers, "Date")).toMatch(
      /^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
    );
    expect(header(headers, "Message-ID")).toMatch(
      /^<[^@]+@aretehealth\.tech>$/,
    );
    expect(header(headers, "MIME-Version")).toBe("1.0");

    expect(parts).toHaveLength(2);
    const [html, attachment] = parts;
    expect(html!.headers).toContain("text/html; charset=utf-8");
    expect(html!.content.toString("utf8")).toContain(
      "Synthetic body<br>second line",
    );
    expect(attachment!.headers).toContain(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(attachment!.headers).toContain(
      'Content-Disposition: attachment; filename="octa-lost-hitech.xlsx"',
    );
    const rows = readSheet(attachment!.content).rows;
    expect(rows.flat()).toEqual(
      expect.arrayContaining(["SYN-0001", "सिंथेटिक रोगी & <Co>", 125000]),
    );
    expect(rows.flat().join("|")).toContain("Period: 2026-10-01 to 2026-10-31");
  });

  it("carries a 10,000 row workbook through the socket unchanged", async () => {
    source.mockImplementation(async () => ({
      rows: Array.from({ length: 10000 }, (_, i) =>
        row({ uhid: `SYN-${i}`, department: "Synthetic Dept" }),
      ),
      status: "available",
    }));
    await post("/api/octa/actions/email", email).expect(200);
    const { parts } = parseMessage(received[0]!.data);
    const rows = readSheet(parts[1]!.content).rows;
    expect(rows.at(-1)![0]).toBe("SYN-9999");
    expect(rows.filter((r) => String(r[0]).startsWith("SYN-"))).toHaveLength(
      10000,
    );
  }, 60000);

  it("reports a refused recipient as definitely not sent, before any data", async () => {
    behaviour.rejectRcpt = "head@synthetic.invalid";
    const r = await post("/api/octa/actions/email", email);
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({
      error: "email_transport_unavailable",
      results: [{ status: "failed" }],
    });
    expect(received).toHaveLength(0);
  });

  it("reports a rejected message as not sent", async () => {
    behaviour.afterData = "reject";
    const r = await post("/api/octa/actions/email", email);
    expect(r.status).toBe(503);
    expect(r.body.results[0].status).toBe("failed");
  });

  it("reports a connection lost after the data as uncertain, and does not retry", async () => {
    behaviour.afterData = "drop";
    const r = await post("/api/octa/actions/email", email);
    expect(r.status).toBe(502);
    expect(r.body.results[0].status).toBe("uncertain");
    expect(connections).toBe(1);
  });

  it("reports an unreachable server as not sent", async () => {
    const send = transport();
    await new Promise((resolve) => server.close(resolve));
    deps.sendMail = send;
    const r = await post("/api/octa/actions/email", email);
    expect(r.status).toBe(503);
    expect(r.body.results[0].status).toBe("failed");
    await startServer();
  });

  it("names a recipient with no address on file and opens no connection", async () => {
    seed("peer", {
      role: "unit-head",
      displayName: "Synthetic Peer",
      unitKeys: ["hitech"],
    });
    const r = await post("/api/octa/actions/email", email);
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toContain("Synthetic Peer");
    expect(connections).toBe(0);
  });

  it("takes a scheduled report through to a readable attachment", async () => {
    // The go-live switch is off by default (owner decision); this exercises the work behind it.
    put({
      pk: "OCTA#SETTING#automaticEmails",
      sk: "CURRENT",
      version: 1,
      value: { enabled: true },
    });
    put({
      pk: REPORTS_PK,
      sk: "REPORT#report-1",
      version: 1,
      report: {
        id: "report-1",
        ownerUserId: "sender",
        // A saved name Excel would refuse as a sheet name, before the fix.
        name: "'Synthetic weekly'",
        unitKey: "hitech",
        shared: false,
        definition: { dataset: "lost" },
        schedule: {
          cadence: "daily",
          hour: 8,
          recipients: ["peer@synthetic.invalid"],
        },
      },
    });
    const result = await runScheduledWork(now);
    expect(result).toMatchObject({ reports: 1, failures: 0 });
    expect(received).toHaveLength(1);
    const { headers, parts } = parseMessage(received[0]!.data);
    expect(header(headers, "Subject")).toBe(
      "CarePro report: 'Synthetic weekly'",
    );
    expect(parts[1]!.headers).toContain("octa-report-1-2026-11-02.xlsx");
    expect(readSheet(parts[1]!.content).rows.flat()).toContain("SYN-0001");
  });
});
