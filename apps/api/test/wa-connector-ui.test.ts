// Lane wa-connector: the Connection tab (W1.1, W1.2, W1.5) in the app's script harness.
import { readFileSync } from "node:fs";
import { runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { bootApp } from "./octa-interactions-harness.js";

const read = (name: string) =>
  readFileSync(
    new URL(`../../web/public/octa/${name}`, import.meta.url),
    "utf8",
  );
const adminSource = read("wa-admin.js");
const connectionSource = read("wa-connection.js");

type Call = { path: string; options?: { method?: string; body?: string } };
function boot(answers: Record<string, unknown>) {
  const calls: Call[] = [];
  const ui = bootApp(undefined, {
    canAccessSettings: () => true,
    request: async (path: string, options?: Call["options"]) => {
      calls.push({ path, ...(options ? { options } : {}) });
      const key = `${options?.method ?? "GET"} ${path}`;
      if (!(key in answers))
        throw Object.assign(new Error("nope"), { status: 500 });
      return answers[key];
    },
  });
  runInContext(adminSource, ui.context);
  runInContext(connectionSource, ui.context);
  ui.run("renderSettings()");
  return { ...ui, calls };
}
const health = {
  day: "2026-11-30",
  connectionSaved: true,
  secrets: { accessToken: true, appSecret: true, verifyToken: false },
  lastTest: { okAt: "2026-11-30T05:30:00.000Z", failedAt: null, reason: null },
  phone: {
    displayName: "<img src=x onerror=alert(1)>",
    verifiedNameStatus: "APPROVED",
    quality: "GREEN",
    messagingLimit: "TIER_250",
    checkedAt: "2026-11-30T05:30:00.000Z",
  },
  deliveriesToday: { sent: 3, delivered: 2 },
  templatesByStatus: { approved: 2 },
  lastWebhookAt: null,
  inboundToday: {},
  unavailable: [],
};
const connection = {
  value: {
    wabaId: "102000000000001",
    phoneNumberId: "103000000000002",
    appId: "104000000000003",
    graphVersion: "v21.0",
  },
  version: 3,
  secrets: { accessToken: true, appSecret: true, verifyToken: false },
  lastTestOkAt: "2026-11-30T05:30:00.000Z",
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Connection tab", () => {
  it("shows the saved settings, secrets as present or missing, and the health panel, escaped", async () => {
    const { node, run } = boot({
      "GET /api/octa/whatsapp/connection": connection,
      "GET /api/octa/whatsapp/health": health,
    });
    run("OCTA_WA.show('connection')");
    await flush();
    await flush();
    const html = node("wa-panel").innerHTML as string;
    expect(html).toContain('value="102000000000001"');
    expect(html).toContain(
      'Access token: <strong class="wa-ok">present</strong>',
    );
    expect(html).toContain(
      'Webhook verify token: <strong class="wa-bad">missing</strong>',
    );
    expect(html).toContain("Test connection");
    expect(html).toContain("TIER_250");
    expect(html).toContain("<b>3</b> sent");
    expect(html).toContain("<b>0</b> read");
    expect(html).toContain("<b>2</b> Approved");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
    // The master switch stays wa-admin's, above the tabs.
    expect(html).not.toContain("wa-switch");
  });
  it("saves with the version it read, and tests the connection", async () => {
    const { run, calls, node } = boot({
      "GET /api/octa/whatsapp/connection": connection,
      "GET /api/octa/whatsapp/health": health,
      "PUT /api/octa/whatsapp/connection": {
        value: connection.value,
        version: 4,
      },
      "POST /api/octa/whatsapp/connection/test": {
        ok: false,
        reason: "token_rejected",
      },
    });
    run("OCTA_WA.show('connection')");
    await flush();
    await flush();
    node("wa-conn-wabaId").value = "102000000000009";
    await run("OCTA_WA_CONNECTION.save()");
    const put = calls.find((c) => c.options?.method === "PUT")!;
    expect(JSON.parse(put.options!.body!)).toMatchObject({
      value: { wabaId: "102000000000009" },
      expectedVersion: 3,
    });
    expect(node("wa-panel").innerHTML).toContain("Saved.");
    await run("OCTA_WA_CONNECTION.test()");
    expect(node("wa-panel").innerHTML).toContain(
      "Not connected. Meta rejected the access token.",
    );
  });
  it("says so plainly when nothing can be read, never 0", async () => {
    const { node, run } = boot({});
    run("OCTA_WA.show('connection')");
    await flush();
    await flush();
    expect(node("wa-panel").innerHTML).toContain(
      "Connection settings could not be loaded",
    );
  });
});
