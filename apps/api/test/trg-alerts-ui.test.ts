// Lane trg-alerts: the Alerts strip on the Command Center and Insights, and the "Show all" list.
import { readFileSync } from "node:fs";
import { runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { bootApp } from "./octa-interactions-harness.js";

const source = readFileSync(
  new URL("../../web/public/octa/wa-alerts.js", import.meta.url),
  "utf8",
);
const tick = () => new Promise((r) => setTimeout(r, 0));

const alert = (over: Record<string, unknown> = {}) => ({
  alertId: "a1",
  triggerId: "g_1",
  triggerVersion: 1,
  triggerName: "Advised to IP fell",
  priority: "high",
  runId: "r1",
  at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  scope: {
    level: "unit",
    key: "unit:test-unit",
    label: "Contract test unit",
    unitKey: "test-unit",
  },
  summary: ["Advised → IP 41% vs 48% last quarter (−7 pts)"],
  status: "open",
  step: 0,
  ...over,
});

type Call = { path: string; options?: { method?: string; body?: string } };
function boot(answer: (c: Call) => unknown) {
  const calls: Call[] = [];
  const ui = bootApp(undefined, {
    request: async (path: string, options?: Call["options"]) => {
      const c = { path, options };
      calls.push(c);
      return answer(c);
    },
  });
  runInContext(source, ui.context);
  return { ...ui, calls };
}

describe("Alerts strip", () => {
  it("puts a placeholder at the top of the Command Center and fills it with open alerts", async () => {
    const { run, node, calls } = boot(() => ({
      alerts: [
        alert(),
        alert({ alertId: "a2", priority: "low", triggerName: "Second" }),
        alert({
          alertId: "other",
          scope: {
            level: "unit",
            key: "unit:x",
            label: "X",
            unitKey: "elsewhere",
          },
        }),
      ],
    }));
    run("renderCommand()");
    expect(String(node("view-command").innerHTML)).toMatch(
      /^<div id="wa-alerts-command" class="wa-alerts" hidden><\/div>/,
    );
    await tick();
    expect(calls[0].path).toBe("/api/octa/whatsapp/me/alerts?status=open");
    const html = String(node("wa-alerts-command").innerHTML);
    expect(node("wa-alerts-command").hidden).toBe(false);
    expect(html).toContain("2 open");
    expect(html).toContain("Advised to IP fell");
    expect(html).toContain("Second");
    expect(html).not.toContain("unit:x");
    expect(html).toContain("3 h ago");
    expect(html).toContain("High");
    expect(html).toContain("Acknowledge");
    expect(html).toContain("Resolve");
    expect(html).toContain("Show all");
  });
  it("shows the newest three only", async () => {
    const { run, node } = boot(() => ({
      alerts: [1, 2, 3, 4, 5].map((i) =>
        alert({ alertId: "a" + i, triggerName: "T" + i }),
      ),
    }));
    run("renderCommand()");
    await tick();
    const html = String(node("wa-alerts-command").innerHTML);
    expect(html).toContain("5 open");
    expect(html).toContain("T3");
    expect(html).not.toContain("T4");
  });
  it("also appears on Insights, with group and cluster alerts there", async () => {
    const { run, node } = boot(() => ({
      alerts: [
        alert({
          alertId: "g",
          triggerName: "Group fell",
          scope: { level: "group", key: "group", label: "Group" },
        }),
      ],
    }));
    run("renderInsights()");
    expect(String(node("view-insights").innerHTML)).toContain(
      'id="wa-alerts-insights"',
    );
    await tick();
    expect(String(node("wa-alerts-insights").innerHTML)).toContain(
      "Group fell",
    );
    run("renderCommand()");
    await tick();
    expect(node("wa-alerts-command").innerHTML).toBe("");
  });
  it("shows nothing when there are no alerts", async () => {
    const { run, node } = boot(() => ({ alerts: [] }));
    run("renderCommand()");
    await tick();
    expect(node("wa-alerts-command").hidden).toBe(true);
    expect(node("wa-alerts-command").innerHTML).toBe("");
  });
  it("shows nothing and never throws when the server fails", async () => {
    const { run, node } = boot(() => {
      throw Object.assign(new Error("down"), { status: 503 });
    });
    expect(() => run("renderCommand()")).not.toThrow();
    await tick();
    expect(node("wa-alerts-command").hidden).toBe(true);
    expect(node("wa-alerts-command").innerHTML).toBe("");
  });
  it("renders the page unchanged when the file is missing", () => {
    const ui = bootApp(undefined, {});
    ui.run("renderCommand()");
    expect(String(ui.node("view-command").innerHTML)).not.toContain(
      "wa-alerts",
    );
  });
  it("escapes every value from the server", async () => {
    const bad = "<img src=x onerror=alert(1)>";
    const { run, node } = boot(() => ({
      alerts: [
        alert({
          alertId: "x'); alert(1); ('",
          triggerName: bad,
          priority: "<b>",
          summary: [bad],
          scope: {
            level: "doctor",
            key: "d",
            label: bad,
            unitKey: "test-unit",
            doctor: bad,
          },
        }),
      ],
    }));
    run("renderCommand()");
    await tick();
    const html = String(node("wa-alerts-command").innerHTML);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("alert(1); ('");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("Acknowledge and resolve", () => {
  const setup = async () => {
    const ui = boot((c) =>
      c.options?.method === "POST" ? { ok: true } : { alerts: [alert()] },
    );
    ui.run("renderCommand()");
    await tick();
    const html = String(ui.node("wa-alerts-command").innerHTML);
    const n = /OCTA_WA_ALERTS\.ackStart\((\d+)\)/.exec(html)![1];
    return { ...ui, n };
  };
  it("asks for a reason, refuses an empty one, then sends it", async () => {
    const { run, node, calls, n } = await setup();
    run(`OCTA_WA_ALERTS.ackStart(${n})`);
    expect(String(node("wa-al-ack-" + n).innerHTML)).toContain(
      'id="wa-al-reason-' + n + '"',
    );
    node("wa-al-reason-" + n).value = "   ";
    await run(`OCTA_WA_ALERTS.ackSend(${n})`);
    expect(node("wa-al-msg-" + n).textContent).toMatch(/reason/);
    expect(calls.filter((c) => c.options?.method === "POST")).toHaveLength(0);
    node("wa-al-reason-" + n).value = "Called the unit head";
    await run(`OCTA_WA_ALERTS.ackSend(${n})`);
    const post = calls.find((c) => c.options?.method === "POST")!;
    expect(post.path).toBe("/api/octa/whatsapp/me/alerts/a1/acknowledge");
    expect(JSON.parse(post.options!.body!)).toEqual({
      reason: "Called the unit head",
    });
    await tick();
    // The strip reloads after acting.
    expect(calls.filter((c) => !c.options).length).toBeGreaterThan(1);
  });
  it("resolves, and says so when someone else acted first", async () => {
    const ui = boot((c) => {
      if (c.options?.method === "POST")
        throw Object.assign(new Error("conflict"), { status: 409 });
      return { alerts: [alert()] };
    });
    ui.run("renderCommand()");
    await tick();
    const n = /OCTA_WA_ALERTS\.resolve\((\d+)\)/.exec(
      String(ui.node("wa-alerts-command").innerHTML),
    )![1];
    await ui.run(`OCTA_WA_ALERTS.resolve(${n})`);
    const post = ui.calls.find((c) => c.options?.method === "POST")!;
    expect(post.path).toBe("/api/octa/whatsapp/me/alerts/a1/resolve");
    expect(ui.node("wa-al-msg-" + n).textContent).toMatch(/already acted/);
  });
});

describe("Show all", () => {
  it("opens a list with status and unit filters", async () => {
    const { run, node, calls } = boot(() => ({
      alerts: [
        alert({
          status: "acknowledged",
          acknowledgedBy: "uh",
          reason: "<script>x</script>",
        }),
      ],
    }));
    run("renderCommand()");
    await tick();
    // A real <select> starts on its first option (Open); the test DOM does not.
    node("wa-al-status").value = "open";
    run("OCTA_WA_ALERTS.openAll('command')");
    await tick();
    const created = node("wa-al-dialog");
    expect(String(created.innerHTML)).toContain('id="wa-al-status"');
    expect(String(created.innerHTML)).toContain(
      '<option value="test-unit">Contract test unit</option>',
    );
    expect(calls.at(-1)!.path).toBe("/api/octa/whatsapp/me/alerts?status=open");
    node("wa-al-status").value = "acknowledged";
    node("wa-al-unit").value = "test-unit";
    await run("OCTA_WA_ALERTS.loadAll()");
    expect(calls.at(-1)!.path).toBe(
      "/api/octa/whatsapp/me/alerts?status=acknowledged&unit=test-unit",
    );
    const list = String(node("wa-al-list").innerHTML);
    expect(list).toContain("Acknowledged by uh");
    expect(list).toContain("&lt;script&gt;");
    expect(list).not.toContain("<script>");
    node("wa-al-status").value = "";
    node("wa-al-unit").value = "elsewhere";
    await run("OCTA_WA_ALERTS.loadAll()");
    expect(calls.at(-1)!.path).toBe("/api/octa/whatsapp/me/alerts");
  });
});
