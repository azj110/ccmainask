// Lane am-worklist-ui: the worklist pages' routes through ws-api.js (GET /worklist, /worklist/history,
// /worklist/unit; POST /worklist/reply, /worklist/send/preview, then /confirm) on the dev server's seeded
// worklists (scripts/action-mcp/ws-worklist-seed.ts: invented CRM ids, no patient detail), and the page
// file's static rules (registered pages, no innerHTML, in the loader and the nav).
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createContext, runInContext } from "node:vm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createWsDevApp } from "../../../scripts/action-mcp/ws-dev-server.js";
import { findPatientIdentifiers } from "../../../tests/action-mcp/pii.js";
import { itemId } from "../src/action/worklist/keys.js";

const dir = new URL("../../web/public/octa/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
const source = read("ws-api.js");
const TODAY = "2026-12-07";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Api = any;

let server: Server;
let base = "";
beforeAll(async () => {
  const app = await createWsDevApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const reset = () =>
  fetch(base + "/__dev/reset", { method: "POST" }).then((r) => r.json());
const raw = (path: string, as: string, body: unknown) =>
  fetch(base + "/uat/api/octa/ws" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ws-viewer": as },
    body: JSON.stringify(body),
  });

function load(as: string): Api {
  const window: Record<string, unknown> = {
    OCTA: {
      async request(path: string, options: RequestInit = {}) {
        const r = await fetch(base + "/uat" + path, {
          ...options,
          headers: { "Content-Type": "application/json", "x-ws-viewer": as },
        });
        if (!r.ok)
          throw Object.assign(new Error("HTTP " + r.status), {
            status: r.status,
          });
        return r.json();
      },
    },
  };
  window.window = window;
  runInContext(
    source,
    createContext({ window, globalThis: window, URLSearchParams, console }),
  );
  return window.OCTA_WS_API as Api;
}

describe("the my-worklist page's routes (SLM)", () => {
  let deepa: Api;
  beforeEach(async () => {
    await reset();
    deepa = load("u-slm-dr");
  });

  it("shows today's ranked leads with carried and verification states, and no patient detail", async () => {
    const r = await deepa.worklist();
    expect(r.ok).toBe(true);
    expect(r.items).toHaveLength(6);
    expect(r.items.map((i: any) => i.rank)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(r.items[0]).toMatchObject({
      status: "not_verified",
      proof: "not_verified",
    });
    expect(r.items.some((i: any) => i.proof === "awaiting_crm")).toBe(true);
    expect(r.opened).toBeTruthy();
    for (const i of r.items) {
      expect(i.crmLeadId).toMatch(/^CRM-5\d{4}$/);
      expect(i.department).toBeTruthy();
    }
    expect(findPatientIdentifiers(JSON.stringify(r))).toEqual([]);
  });

  it("lists past days with answered, verified and carried counts", async () => {
    const h = await deepa.worklistHistory(14);
    expect(h.ok).toBe(true);
    const days = h.days.map((x: any) => x.day);
    expect(days).toContain("2026-12-05");
    expect(days).toContain("2026-12-06");
    const y = h.days.find((x: any) => x.day === "2026-12-06");
    expect(y.carried).toBe(true);
  });

  it("answers a lead once; a stale version is a conflict; another SLM's lead is not found", async () => {
    const id = itemId("u-slm-dr", TODAY, 4);
    const ok = await deepa.worklistReply({
      itemId: id,
      code: "not_reachable",
      expectedVersion: 1,
    });
    expect(ok.ok).toBe(true);
    expect(ok.result).toMatchObject({
      code: "not_reachable",
      status: "replied",
    });
    const stale = await deepa.worklistReply({
      itemId: id,
      code: "done",
      expectedVersion: 1,
    });
    expect(stale).toMatchObject({ ok: false, reason: "conflict" });
    const arjun = await deepa.worklistReply({
      itemId: itemId("u-slm-ap", TODAY, 2),
      code: "done",
    });
    expect(arjun).toMatchObject({ ok: false, reason: "not_found" });
    const again = await deepa.worklist();
    expect(again.items[3]).toMatchObject({
      code: "not_reachable",
      replyChannel: "website",
    });
  });

  it("needs a reason for lost and a real date for call back", async () => {
    const lost = await deepa.worklistReply({
      itemId: itemId("u-slm-dr", TODAY, 5),
      code: "lost",
    });
    expect(lost.ok).toBe(false);
    const cb = await deepa.worklistReply({
      itemId: itemId("u-slm-dr", TODAY, 6),
      code: "call_back",
      callbackOn: "someday",
    });
    expect(cb.ok).toBe(false);
  });

  it("answers 400 to a body with extra fields", async () => {
    const r = await raw("/worklist/reply", "u-slm-dr", {
      itemId: itemId("u-slm-dr", TODAY, 4),
      code: "done",
      phone: "x",
    });
    expect(r.status).toBe(400);
  });

  it("refuses the unit view to an SLM", async () => {
    const r = await deepa.worklistUnit("banjara");
    expect(r.ok).toBe(false);
  });
});

describe("the unit-worklist page's routes (Unit Head and leaders)", () => {
  beforeEach(async () => {
    await reset();
  });

  it("shows every SLM's list with totals, the silent SLM and the untouched lead", async () => {
    const uh = load("u-uh-ban");
    const r = await uh.worklistUnit("banjara", TODAY);
    expect(r.ok).toBe(true);
    const ids = r.lists.map((l: any) => l.slmId).sort();
    expect(ids).toEqual(["u-slm-ap", "u-slm-dr"]);
    expect(r.totals).toMatchObject({ lists: 2, sent: 2, opened: 1, items: 10 });
    expect(r.silent.map((s: any) => s.slmId)).toEqual(["u-slm-ap"]);
    expect(r.lists.find((l: any) => l.slmId === "u-slm-ap")).toMatchObject({
      opened: null,
      silent: { listDays: ["2026-12-06", "2026-12-05"] },
    });
    expect(findPatientIdentifiers(JSON.stringify(r))).toEqual([]);
    const other = await uh.worklistUnit("malakpet", TODAY);
    expect(other.ok).toBe(false);
  });

  it("sends an unsent list now through preview and confirm, once", async () => {
    const uh = load("u-uh-mal");
    const p = await uh.previewWorklistSend("Lakshmi");
    expect(p.ok).toBe(true);
    expect(p.preview.proposed).toMatchObject({
      to: { userId: "u-slm-lr" },
      unit: "malakpet",
      leads: 3,
      mode: "send_now",
    });
    const c = await uh.confirm({
      token: p.preview.token,
      idempotencyKey: "wl-send-1",
    });
    expect(c).toMatchObject({
      ok: true,
      result: { mode: "send_now", leads: 3 },
    });
    const sent = await fetch(base + "/__dev/worklist/sent").then((r) =>
      r.json(),
    );
    expect(sent.map((m: any) => m.toUserId)).toEqual(["u-slm-lr"]);
    expect(findPatientIdentifiers(JSON.stringify(sent))).toEqual([]);
    const after = await uh.worklistUnit("malakpet", TODAY);
    expect(after.lists[0].sentAt).toBeTruthy();
  });

  it("sends a sent list again with its own reference", async () => {
    const uh = load("u-uh-ban");
    const p = await uh.previewWorklistSend("u-slm-ap");
    expect(p.preview.proposed.mode).toBe("send_again");
    const c = await uh.confirm({
      token: p.preview.token,
      idempotencyKey: "wl-send-2",
    });
    expect(c.ok).toBe(true);
    const sent = await fetch(base + "/__dev/worklist/sent").then((r) =>
      r.json(),
    );
    expect(sent.at(-1).ref.id).toMatch(/~resend1$/);
  });

  it("refuses a send to an SLM outside the unit, and by an analyst", async () => {
    const uh = load("u-uh-ban");
    const out = await uh.previewWorklistSend("u-slm-lr");
    expect(out).toMatchObject({ ok: false, reason: "out_of_scope" });
    const an = load("u-an");
    const r = await an.previewWorklistSend("u-slm-ap");
    expect(r.ok).toBe(false);
    const bad = await raw("/worklist/send/preview", "u-uh-ban", {
      slm: "u-slm-ap",
      extra: 1,
    });
    expect(bad.status).toBe(400);
  });
});

describe("ws-worklist.js, statically", () => {
  // The code without its comments (the header says "no innerHTML" and "patient name or phone").
  const page = read("ws-worklist.js")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  it("registers both pages and never writes innerHTML", () => {
    expect(page).toMatch(/register\(\s*"worklist"/);
    expect(page).toMatch(/register\(\s*"worklist-unit"/);
    expect(page).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
  });
  it("is in the loader and both pages are in the nav", () => {
    expect(read("runtime.js")).toContain('"ws-worklist.js"');
    const app = read("ws-app.js");
    expect(app).toContain('["worklist", "My worklist"]');
    expect(app).toContain('["worklist-unit", "Unit worklist"]');
  });
  it("never shows a patient name or phone field", () => {
    expect(page).not.toMatch(/patientName|phone|uhid/i);
  });
});
