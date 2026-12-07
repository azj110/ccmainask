// Lane am-workspace, swapped to the real routes by lane am-ledger-tools: apps/web/public/octa/ws-api.js
// keeps the contract's rules (transitions, scope, two-step writes, idempotency, conflicts, honest
// unknowns) against apps/api/src/action/routes.ts on the dev server's seeded memoryDb.
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createContext, runInContext } from "node:vm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACTION_TRANSITIONS } from "../src/action/contracts.js";
import { createWsDevApp } from "../../../scripts/action-mcp/ws-dev-server.js";

const dir = new URL("../../web/public/octa/", import.meta.url);
const source = readFileSync(new URL("ws-api.js", dir), "utf8");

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

const devPost = (path: string, body: unknown = {}) =>
  fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then((r) => r.json());

/** ws-api.js in a sandbox whose window.OCTA.request reaches the routes as `as`, like runtime.js. */
function load(as = "u-uh-ban"): Api {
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
  const context = createContext({
    window,
    globalThis: window,
    URLSearchParams,
    console,
  });
  runInContext(source, context);
  return window.OCTA_WS_API as Api;
}

describe("ws-api over the ledger routes", () => {
  let api: Api;
  beforeEach(async () => {
    await devPost("/__dev/reset");
    api = load();
  });

  it("mirrors the contract's transition table", () => {
    expect(api.constants.ACTION_TRANSITIONS).toEqual(ACTION_TRANSITIONS);
  });

  it("only lists actions in the viewer's units", async () => {
    const list = await api.listActions({});
    const units = new Set(list.actions.map((a: any) => a.unitKey));
    expect([...units]).toEqual(["banjara"]);
    const hitech = load("u-uh-hit");
    const other = await hitech.getAction("A-1002");
    expect(other.ok).toBe(false);
  });

  it("accepts a proposal once and refuses a stale version with who changed it", async () => {
    const before = await api.getAction("A-1010");
    expect(before.action.allowed).toContain("accept");
    const r = await api.transition("A-1010", "accept", {
      expectedVersion: before.action.version,
    });
    expect(r.ok).toBe(true);
    const stale = await api.transition("A-1010", "start", {
      expectedVersion: before.action.version,
    });
    expect(stale).toMatchObject({ ok: false, reason: "conflict" });
    expect(stale.message).toMatch(/^Changed by /);
  });

  it("needs a reason to reject", async () => {
    const r = await api.transition("A-1011", "reject", {});
    expect(r).toMatchObject({ ok: false });
    const ok = await api.transition("A-1011", "reject", {
      reason: "not_a_priority",
    });
    expect(ok.ok).toBe(true);
  });

  it("refuses a claim while child actions are open", async () => {
    const parent = await api.getAction("A-1002");
    expect(parent.action.blocked?.claim_done).toMatch(/child/);
    const r = await api.transition("A-1002", "claim_done", { text: "done" });
    expect(r.ok).toBe(false);
  });

  it("raises through preview then confirm, once per idempotency key", async () => {
    const p = await api.previewRaise({
      title: "Weekly pharmacy review",
      expectedResult: "Pharmacy reviews happen every week.",
      type: "review",
      unitKey: "banjara",
      ownerId: "u-uh-ban",
      target: { kind: "unit", key: "banjara", label: "Banjara Hills" },
      verification: "raiser",
      dueDate: api.addDays(api.today(), 7),
    });
    expect(p.ok).toBe(true);
    expect(p.preview.token).toBeTruthy();
    const first = await api.confirm({
      token: p.preview.token,
      idempotencyKey: "k1",
    });
    const again = await api.confirm({
      token: p.preview.token,
      idempotencyKey: "k1",
    });
    expect(first.ok).toBe(true);
    expect(again.result.actionId).toBe(first.result.actionId);
    const reused = await api.confirm({
      token: p.preview.token,
      idempotencyKey: "k2",
    });
    expect(reused).toMatchObject({ ok: false, reason: "token_mismatch" });
  });

  it("refuses a raise outside the viewer's units", async () => {
    const p = await api.previewRaise({
      title: "Hitech follow-up",
      expectedResult: "Done.",
      type: "review",
      unitKey: "hitech",
      ownerId: "u-uh-hit",
      target: { kind: "unit", key: "hitech", label: "Hitech City" },
      verification: "raiser",
      dueDate: api.addDays(api.today(), 7),
    });
    expect(p.ok).toBe(false);
  });

  it("warns about a near-duplicate open action", async () => {
    const p = await api.previewRaise({
      title: "Lift cardiology OP to IP at Banjara Hills",
      expectedResult: "Cardiology advised-to-admit reaches 20%.",
      type: "performance",
      unitKey: "banjara",
      ownerId: "u-slm-dr",
      target: { kind: "specialty", key: "CARDIO", label: "Cardiology" },
      verification: "data",
      metric: { measure: "op_to_ip_pct", baseline: 16, target: 20 },
      checkDate: api.addDays(api.today(), 30),
      dueDate: api.addDays(api.today(), 14),
    });
    if (!p.ok) throw new Error(p.message);
    expect(p.duplicates.map((d: any) => d.actionId)).toContain("A-1002");
    expect(p.preview.warnings.join(" ")).toMatch(/A-1002/);
  });

  it("never reports an unknown as 0", async () => {
    const mal = load("u-uh-mal");
    const a = await mal.getAction("A-1006");
    expect(a.dataDay.complete).toBe(false);
    const pack = await load("u-ch").reviewPack();
    const na = pack.units.find((u: any) => !u.available);
    expect(na).toBeTruthy();
    expect(na.reason).toBeTruthy();
    expect(na.bottleneck).toBeUndefined();
  });

  it("reports changes since a cursor", async () => {
    const start = await api.changes(0);
    await devPost("/__dev/comment", {
      actionId: "A-1002",
      by: "u-ch",
      text: "Moved the review to Friday.",
    });
    const next = await api.changes(start.cursor);
    expect(next.changed).toEqual([
      expect.objectContaining({ actionId: "A-1002", updatedBy: "u-ch" }),
    ]);
  });
});

describe("workspace scripts", () => {
  const files = readdirSync(dir).filter((f) => /^ws-.*\.js$/.test(f));

  it("never write HTML strings", () => {
    expect(files.length).toBeGreaterThanOrEqual(12);
    for (const f of files) {
      const text = readFileSync(new URL(f, dir), "utf8");
      expect(text, f).not.toMatch(
        /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write/,
      );
    }
  });

  it("carry no patient identifier fields", () => {
    for (const f of files) {
      const text = readFileSync(new URL(f, dir), "utf8");
      expect(text, f).not.toMatch(
        /\b(patient_?name|patientName|uhid|mobile_?no|phone_?number|aadhaar)\b/i,
      );
    }
  });
});
