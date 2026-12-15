// Lane am-actions-ux: the new routes and transitions through apps/web/public/octa/ws-api.js, on the dev
// server's seeded memoryDb (invented people and aggregates only): delete and restore, cancel with the
// branch below, edit with reassign and version conflict, evidence files, own channel, board filters and
// where My day says the digest goes.
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createContext, runInContext } from "node:vm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createWsDevApp,
  DEV_NOW,
} from "../../../scripts/action-mcp/ws-dev-server.js";

const source = readFileSync(
  new URL("../../web/public/octa/ws-api.js", import.meta.url),
  "utf8",
);
/* eslint-disable @typescript-eslint/no-explicit-any */
type Api = any;

/** The dev server runs on a fixed day; a setting dated by the real clock would not be in force yet. */
const DEV_TODAY = DEV_NOW.slice(0, 10);

let server: Server;
let base = "";
beforeAll(async () => {
  const app = await createWsDevApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

function load(as: string): Api {
  const window: Record<string, unknown> = {
    OCTA: {
      apiBase: "/uat",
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
const key = () => "k-" + Math.random().toString(36).slice(2);
const confirm = (api: Api, preview: any) =>
  api.confirm({ token: preview.token, idempotencyKey: key() });

async function raise(api: Api, over: Record<string, unknown> = {}) {
  const p = await api.previewRaise({
    title: "Weekly pharmacy review",
    expectedResult: "Pharmacy reviews happen every week.",
    type: "process",
    unitKey: "banjara",
    ownerId: "u-uh-ban",
    target: { kind: "unit", key: "banjara", label: "Banjara" },
    verification: "raiser",
    dueDate: api.addDays(api.today(), 10),
    ...over,
  });
  expect(p.ok).toBe(true);
  const r = await confirm(api, p.preview);
  expect(r.ok).toBe(true);
  return r.result;
}

beforeEach(async () => {
  await fetch(base + "/__dev/reset", { method: "POST" });
});

describe("delete a mistake, restore it", () => {
  it("the raiser deletes a proposal with a reason; it leaves the board; an admin finds it under Deleted and restores it", async () => {
    const ch = load("u-ch");
    const a = await raise(ch);
    expect(a.allowed).toContain("delete");
    expect(a.allowed).not.toContain("cancel");
    const p = await ch.previewTransition(a.actionId, "delete", {
      reason: "Raised for the wrong unit",
    });
    expect(p.ok).toBe(true);
    expect(p.preview.warnings.join(" ")).toMatch(/restore it within 30 days/);
    expect((await confirm(ch, p.preview)).result.status).toBe("deleted");
    const owner = load("u-uh-ban");
    expect((await owner.getAction(a.actionId)).ok).toBe(false);
    const ids = (await owner.listActions({})).actions.map(
      (x: any) => x.actionId,
    );
    expect(ids).not.toContain(a.actionId);
    const admin = load("u-admin");
    expect(
      (await admin.listActions({})).actions.map((x: any) => x.actionId),
    ).not.toContain(a.actionId);
    const deleted = await admin.listActions({ deleted: true });
    expect(deleted.actions.map((x: any) => x.actionId)).toEqual([a.actionId]);
    expect(deleted.actions[0].allowed).toContain("restore");
    // Only process admins get the Deleted list.
    expect(
      (await owner.listActions({ deleted: true })).actions.some(
        (x: any) => x.status === "deleted",
      ),
    ).toBe(false);
    const r = await admin.previewTransition(a.actionId, "restore");
    expect((await confirm(admin, r.preview)).result.status).toBe("proposed");
    expect((await owner.getAction(a.actionId)).ok).toBe(true);
  });

  it("needs a reason, and is not offered to the owner or on a proposal from the data", async () => {
    const ch = load("u-ch");
    const a = await raise(ch);
    expect(
      await ch.transition(a.actionId, "delete", { expectedVersion: 1 }),
    ).toMatchObject({
      ok: false,
      code: "reason_required",
    });
    const owner = load("u-uh-ban");
    expect((await owner.getAction(a.actionId)).action.allowed).not.toContain(
      "delete",
    );
    expect((await owner.getAction("A-1010")).action.allowed).not.toContain(
      "delete",
    );
  });
});

describe("cancel a live action", () => {
  it("previews the open branch below it, refuses without it, and cancels the whole branch with it", async () => {
    const ch = load("u-ch");
    const a = (await ch.getAction("A-1002")).action;
    expect(a.allowed).toContain("cancel");
    expect(
      await ch.transition("A-1002", "cancel", {
        reason: "no_longer_needed",
        cascade: false,
        expectedVersion: a.version,
      }),
    ).toMatchObject({ ok: false, code: "children_open" });
    const p = await ch.previewTransition("A-1002", "cancel", {
      reason: "Replaced by the group programme",
    });
    expect(p.preview.warnings[0]).toMatch(
      /A-1003.*A-1004.*A-1005.*A-1014|A-1014/,
    );
    const r = await confirm(ch, p.preview);
    expect(r.result.status).toBe("cancelled");
    for (const id of ["A-1003", "A-1004", "A-1005", "A-1014"])
      expect((await ch.getAction(id)).action.status).toBe("cancelled");
    const thread = (await ch.getAction("A-1002")).thread;
    expect(thread.at(-1)).toMatchObject({
      kind: "cancelled",
      reason: "Replaced by the group programme",
    });
  });

  it("the owner is not offered cancel on work given to them", async () => {
    const owner = load("u-uh-ban");
    const a = (await owner.getAction("A-1002")).action;
    expect(a.allowed).not.toContain("cancel");
    expect(a.allowed).toContain("escalate");
    expect(
      await owner.transition("A-1002", "cancel", {
        reason: "Not mine",
        expectedVersion: a.version,
      }),
    ).toMatchObject({ ok: false, code: "not_allowed" });
  });
});

describe("edit", () => {
  it("reassigns an action in progress with a warning, keeps the old values, and refuses a stale confirm", async () => {
    const ch = load("u-ch");
    const p = await ch.previewEdit("A-1017", {
      ownerId: "u-md-ban",
      title: "Huddle minutes shared daily",
    });
    expect(p.ok).toBe(true);
    expect(p.preview.warnings.join(" ")).toMatch(/is told it is theirs now/);
    const stale = await ch.previewEdit("A-1017", {
      dueDate: ch.addDays(ch.today(), 20),
    });
    expect((await confirm(ch, p.preview)).ok).toBe(true);
    const conflict = await confirm(ch, stale.preview);
    expect(conflict).toMatchObject({ ok: false, reason: "conflict" });
    expect(conflict.message).toMatch(/^Changed by /);
    const got = await ch.getAction("A-1017");
    expect(got.action.ownerId).toBe("u-md-ban");
    expect(got.thread.at(-1)).toMatchObject({
      kind: "edited",
      before: { ownerId: "u-uh-ban" },
      after: { ownerId: "u-md-ban", title: "Huddle minutes shared daily" },
    });
  });

  it("marks a check date before the due date, and a unit target outside the action's unit", async () => {
    const ch = load("u-ch");
    const r = await ch.previewEdit("A-1017", {
      dueDate: ch.addDays(ch.today(), 20),
      checkDate: ch.addDays(ch.today(), 5),
    });
    expect(r).toMatchObject({
      ok: false,
      errors: { checkDate: expect.any(String) },
    });
    const t = await ch.previewEdit("A-1017", {
      target: { kind: "unit", key: "hitech", label: "Hitech" },
    });
    expect(t).toMatchObject({
      ok: false,
      errors: { target: expect.any(String) },
    });
  });
});

describe("evidence files", () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 1),
  ]);
  it("the owner uploads a PNG, records it as evidence, and anyone who sees the action downloads it; others get 404", async () => {
    const owner = load("u-uh-ban");
    const up = await owner.uploadFile(
      "A-1017",
      "image/png",
      png.toString("base64"),
    );
    expect(up.ok).toBe(true);
    expect(up.attachmentKey).toMatch(/^actions\/A-1017\/[0-9a-f-]{36}\.png$/);
    const a = (await owner.getAction("A-1017")).action;
    // Not served until the thread names it.
    const before = await fetch(base + owner.fileUrl(up.attachmentKey), {
      headers: { "x-ws-viewer": "u-uh-ban" },
    });
    expect(before.status).toBe(404);
    const ev = await owner.transition("A-1017", "evidence", {
      attachmentKey: up.attachmentKey,
      text: "Huddle sheet, week 1",
      expectedVersion: a.version,
    });
    expect(ev.ok).toBe(true);
    const got = await fetch(base + owner.fileUrl(up.attachmentKey), {
      headers: { "x-ws-viewer": "u-ch" },
    });
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(got.headers.get("content-disposition")).toMatch(
      /attachment; filename="A-1017-evidence.png"/,
    );
    expect(Buffer.from(await got.arrayBuffer()).equals(png)).toBe(true);
    const outsider = await fetch(base + owner.fileUrl(up.attachmentKey), {
      headers: { "x-ws-viewer": "u-uh-hit" },
    });
    expect(outsider.status).toBe(404);
  });

  it("refuses a file that is not what it says, a type outside PDF/PNG/JPEG, and anyone but the owner", async () => {
    const owner = load("u-uh-ban");
    expect(
      await owner.uploadFile(
        "A-1017",
        "image/png",
        Buffer.from("not a png").toString("base64"),
      ),
    ).toMatchObject({ ok: false, code: "file_type" });
    expect(
      await owner.uploadFile(
        "A-1017",
        "text/html",
        Buffer.from("<b>x</b>").toString("base64"),
      ),
    ).toMatchObject({ ok: false, code: "file_type" });
    expect(
      await load("u-ch").uploadFile(
        "A-1017",
        "image/png",
        png.toString("base64"),
      ),
    ).toMatchObject({ ok: false, code: "not_allowed" });
    const big = Buffer.concat([png, Buffer.alloc(300 * 1024)]);
    expect(
      await owner.uploadFile("A-1017", "image/png", big.toString("base64")),
    ).toMatchObject({ ok: false, code: "file_too_large" });
  });
});

describe("own preferences (US-2.1)", () => {
  it("a person sets their own channel once per version; WhatsApp needs a mobile on record", async () => {
    const uh = load("u-uh-ban");
    const p = await uh.preferences();
    expect(p).toMatchObject({
      readOnly: false,
      channel: "email",
      version: 1,
      hasPhone: true,
    });
    expect(await uh.savePreferences("whatsapp", 1)).toMatchObject({ ok: true });
    expect((await uh.preferences()).channel).toBe("whatsapp");
    expect(await uh.savePreferences("both", 1)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
    expect(await load("u-slm-dr").savePreferences("whatsapp", 1)).toMatchObject(
      {
        ok: false,
        code: "no_phone",
      },
    );
  });
});

describe("My day says where the digest really goes", () => {
  it("WhatsApp while email is off (the default), and nothing once no channel is on", async () => {
    const uh = load("u-uh-ban");
    expect((await uh.myDay()).digest).toEqual(["whatsapp"]);
    const admin = load("u-admin");
    const p = await admin.previewSetting(
      "staff_wa.enabled",
      null,
      "off",
      DEV_TODAY,
    );
    expect((await confirm(admin, p.preview)).ok).toBe(true);
    expect((await uh.myDay()).digest).toEqual([]);
    const e = await admin.previewSetting(
      "notify.email_enabled",
      null,
      "on",
      DEV_TODAY,
    );
    expect((await confirm(admin, e.preview)).ok).toBe(true);
    expect((await uh.myDay()).digest).toEqual(["email"]);
  });
});

describe("board filters and sort", () => {
  it("to verify, raised by me, owned by me, and sort by latest change", async () => {
    const uh = load("u-uh-ban");
    const verify = await uh.listActions({ who: "verify" });
    expect(verify.actions.map((a: any) => a.actionId)).toEqual(["A-1003"]);
    const raised = await uh.listActions({ who: "raised" });
    expect(raised.actions.every((a: any) => a.raisedBy === "u-uh-ban")).toBe(
      true,
    );
    const owned = await uh.listActions({ who: "owned" });
    expect(owned.actions.every((a: any) => a.ownerId === "u-uh-ban")).toBe(
      true,
    );
    const sorted = await uh.listActions({ sort: "updated" });
    const at = sorted.actions.map((a: any) => a.updatedAt);
    expect([...at].sort().reverse()).toEqual(at);
  });
});
