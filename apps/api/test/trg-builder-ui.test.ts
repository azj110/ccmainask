// Lane trg-builder-ui: Settings → WhatsApp → Triggers (docs/whatsapp/PRD-phase2.md T1–T7).
// The API lanes are built in parallel, so the screen is driven against a fake OCTA.request that
// answers in the shapes of docs/whatsapp/TRIGGERS-API.md and triggers/schema.ts.
import { readFileSync } from "node:fs";
import { runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  KPIS,
  LEVELS,
  TriggerBody,
} from "../src/octa/whatsapp/triggers/schema.js";
import { activeVersion, SAMPLES } from "./trg-fixtures.js";
import { bootApp } from "./octa-interactions-harness.js";

const read = (name: string) =>
  readFileSync(
    new URL("../../web/public/octa/" + name, import.meta.url),
    "utf8",
  );
const adminJs = read("wa-admin.js");
const triggersJs = read("wa-triggers.js");
const tick = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const API = "/api/octa/whatsapp";
const H = "OCTA_WA_TRIGGERS";

const RATE_ONLY_AT_UNIT = ["petct", "ct", "mri", "lab", "pharmacy", "linac"];
const OPTIONS = {
  kpis: KPIS.map((key) => ({
    key,
    label: key === "advip" ? "Advised → IP" : key.toUpperCase(),
    forms: [
      "opd_billed",
      "captured",
      "advised",
      "admitted",
      "pipeline",
      "stale",
      "lost",
    ].includes(key)
      ? ["count"]
      : ["pct", "count"],
    levels: RATE_ONLY_AT_UNIT.includes(key)
      ? ["group", "cluster", "unit", "doctor"]
      : [...LEVELS],
    ...(RATE_ONLY_AT_UNIT.includes(key)
      ? { reasons: { department: "to be confirmed <for departments>" } }
      : {}),
  })),
  levels: [...LEVELS],
  roles: [],
  fieldSources: [],
};
const UNITS = [
  { key: "hitech", label: "Hitech City" },
  { key: "banjara", label: "Banjara Hills" },
  { key: "nampally", label: "Nampally" },
];
const TEMPLATE_FIELDS: Record<string, string[]> = {
  t_0123456789abcdef: ["unit", "kpi_name", "kpi_value", "change", "period"],
  t_00000000000000bb: ["unit", "kpi_name", "change"],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- request bodies are free-form JSON
type Json = any;
type Call = { path: string; method: string; body?: Json };
type Answer = (path: string, method: string, body: Json) => unknown;

function boot(answers: Answer = () => undefined, admin = true) {
  const calls: Call[] = [];
  const ui = bootApp(undefined, {
    canAccessSettings: () => admin,
    request: async (
      path: string,
      options: { method?: string; body?: string } = {},
    ) => {
      const method = options.method ?? "GET";
      const body = options.body ? JSON.parse(options.body) : undefined;
      calls.push({ path, method, ...(body !== undefined ? { body } : {}) });
      const a = answers(path, method, body);
      if (a instanceof Error) throw a;
      if (a !== undefined) return a;
      if (path === API + "/switch")
        return { value: { enabled: false }, version: 0 };
      if (path.startsWith(API + "/triggers?") || path === API + "/triggers")
        return { triggers: [] };
      if (path === API + "/trigger-options") return OPTIONS;
      if (path.startsWith(API + "/trigger-scopes?level=unit"))
        return { scopes: UNITS };
      if (path.startsWith(API + "/trigger-scopes?level=department"))
        return {
          scopes: [
            { key: "cardiology", label: "Cardiology" },
            { key: "oncology", label: "Oncology" },
          ],
        };
      if (path.startsWith(API + "/trigger-scopes?level=doctor"))
        return {
          scopes: [
            { key: "dr <x>", label: "Dr <X>", unitKey: "hitech" },
            { key: "dr y", label: "Dr Y", unitKey: "hitech" },
          ],
        };
      if (path.startsWith(API + "/trigger-scopes")) return { scopes: [] };
      if (path === API + "/test-send/templates")
        return {
          templates: Object.keys(TEMPLATE_FIELDS).map((templateId) => ({
            templateId,
            version: 1,
            metaName: "alert_" + templateId.slice(-2),
            language: "en",
          })),
        };
      if (path.startsWith(API + "/test-send/template?templateId=")) {
        const id = decodeURIComponent(path.split("=")[1]!);
        return {
          templateId: id,
          version: 1,
          fields: TEMPLATE_FIELDS[id] ?? [],
          samples: { unit: "Hitech City" },
        };
      }
      if (path === API + "/recipients")
        return {
          recipients: [
            { userId: "ceo", displayName: "CEO <Office>", role: "cxo" },
            { userId: "uh", displayName: "Unit head", role: "unit-head" },
          ],
          me: "boss",
        };
      if (path === API + "/trigger-groups")
        return {
          value: { groups: [{ id: "g-heads", name: "Heads", users: ["uh"] }] },
          version: 4,
        };
      if (path === API + "/trigger-limits")
        return {
          value: {
            quietFrom: "21:00",
            quietTo: "08:00",
            dailyCap: 10,
            digestAt: "18:00",
          },
          version: 2,
        };
      if (path === "/api/octa/reports")
        return {
          reports: [
            {
              id: "r_cardiology",
              name: "Cardiology flash",
              definition: { dataset: "flash" },
            },
            {
              id: "r_pipeline",
              name: "Pipeline list",
              definition: { dataset: "pipeline" },
            },
          ],
        };
      if (path === API + "/triggers/validate")
        return {
          ok: true,
          fields: {},
          summary: ["Checks after each refresh."],
        };
      return {};
    },
  });
  runInContext(adminJs, ui.context);
  runInContext(triggersJs, ui.context);
  ui.run("renderSettings()");
  ui.run("OCTA_WA.show('triggers')");
  const panel = () => ui.node("wa-panel").innerHTML as string;
  const h = (code: string) => ui.run(H + "." + code);
  return { ...ui, calls, panel, h };
}

const view = (
  body: unknown,
  over: Record<string, unknown> = {},
  can: Record<string, boolean> = {},
  status = "draft",
) => ({
  id: "g_0123456789abcdef",
  current: activeVersion(body, { status: status as never, ...over }),
  live: null,
  versions: [{ version: 1, status, madeBy: "maker" }],
  trail: [
    {
      at: "2026-11-30T05:30:00.000Z",
      by: "maker",
      action: "created",
      version: 1,
    },
  ],
  can: {
    edit: false,
    submit: false,
    decide: false,
    activate: false,
    pause: false,
    resume: false,
    retire: false,
    newVersion: false,
    test: false,
    backtest: false,
    ...can,
  },
  version: 3,
});
const parsed = (b: unknown) =>
  JSON.parse(JSON.stringify(TriggerBody.parse(b))) as unknown;
const lastWrite = (calls: Call[], method = "POST") =>
  calls.filter((c) => c.method === method).at(-1)!;

describe("admin gate", () => {
  it("renders nothing for a user who cannot open Settings", async () => {
    const { calls, run, context } = boot(undefined, false);
    await tick();
    expect(run("typeof OCTA_WA_TRIGGERS")).toBe("object");
    // The shell itself renders nothing, and the tab never asks the API.
    expect(calls.filter((c) => c.path.includes("/trigger"))).toEqual([]);
    const fake = { innerHTML: "x" };
    (context as Json).fakePanel = fake;
    run("OCTA_WA_TRIGGERS._render(fakePanel)");
    expect(fake.innerHTML).toBe("");
  });
});

describe("T1.4 list", () => {
  it("shows every column with escaped values and filters by status", async () => {
    const { panel, h, calls } = boot((path) =>
      path.startsWith(API + "/triggers?") || path === API + "/triggers"
        ? {
            triggers: [
              {
                id: "g_0123456789abcdef",
                name: "Fall <b>alert",
                version: 2,
                status: "awaiting_admin",
                priority: "high",
                whenSummary: "After each <data> refresh",
                level: "doctor",
                lastFiredAt: "2026-11-30T05:30:00.000Z",
                fires7d: 4,
                messages7d: 12,
                updatedAt: "2026-11-30T06:30:00.000Z",
                updatedBy: "boss",
              },
            ],
          }
        : undefined,
    );
    await tick();
    const html = panel();
    expect(html).toContain("Fall &lt;b&gt;alert");
    expect(html).not.toContain("Fall <b>alert");
    expect(html).toContain("After each &lt;data&gt; refresh");
    expect(html).toContain("Waiting for approval");
    for (const head of [
      "Name",
      "Version",
      "Status",
      "Priority",
      "When",
      "Level",
      "Last fired",
      "Fires 7d",
      "Messages 7d",
      "Last change",
    ])
      expect(html).toContain("<th>" + head + "</th>");
    expect(html).toContain("2026-11-30 11:00 IST");
    expect(html).toContain("Doctor");
    h("filter('active')");
    await tick();
    expect(calls.at(-1)!.path).toBe(API + "/triggers?status=active");
    h("filter('<x>')");
    await tick();
    expect(calls.at(-1)!.path).toBe(API + "/triggers");
  });
});

describe("T2–T6 builder produces the three sample triggers", () => {
  it("quarterFall: preset, WhatsApp with mapped fields, email fallback, escalation", async () => {
    const { h, calls } = boot((path, method) =>
      method === "POST" && path === API + "/triggers"
        ? { trigger: view(SAMPLES.quarterFall), version: 1 }
        : undefined,
    );
    await tick();
    h("create()");
    await tick();
    h("set('name', 'Advised to IP fell this quarter')");
    h("set('priority', 'high')");
    h("cond('0', 'kpi', 'advip')");
    h("preset('0', 'quarter')");
    h("cond('0', 'op', 'fell_by')");
    h("cond('0', 'amount', '5')");
    h("cond('0', 'unit', 'points')");
    h("action('whatsapp', 'on', true)");
    await h("action('whatsapp', 'templateId', 't_0123456789abcdef')");
    h("action('email', 'mode', 'fallback')");
    h("addStep()");
    await h("save()");
    const sent = lastWrite(calls);
    expect(sent.path).toBe(API + "/triggers");
    expect(TriggerBody.strict().safeParse(sent.body).success).toBe(true);
    expect(parsed(sent.body)).toEqual(parsed(SAMPLES.quarterFall));
  });

  it("doctorMonth: OR of two conditions, doctors in chosen hospitals, one list", async () => {
    const { h, calls } = boot((path, method) =>
      method === "POST" && path === API + "/triggers"
        ? { trigger: view(SAMPLES.doctorMonth), version: 1 }
        : undefined,
    );
    await tick();
    h("create()");
    await tick();
    h("set('name', 'Doctor swing this month')");
    h("setWhen('daily')");
    h("whenField('time', '09:00')");
    h("setJoin('', 'or')");
    h("cond('0', 'kpi', 'advip')");
    h("preset('0', 'month')");
    h("cond('0', 'op', 'changed_by')");
    h("cond('0', 'amount', '10')");
    h("addCondition()");
    h("cond('1', 'kpi', 'advice')");
    h("preset('1', 'month')");
    h("cond('1', 'op', 'changed_by')");
    h("cond('1', 'amount', '10')");
    h("scope('level', 'doctor')");
    h("scope('unitsMode', 'chosen')");
    h("pick('units', 'hitech', true)");
    h("scope('message', 'one_list')");
    h("action('whatsapp', 'on', true)");
    await h("action('whatsapp', 'templateId', 't_0123456789abcdef')");
    h("mapField('kpi_name', 'match_list')");
    h("mapField('change', 'match_count')");
    // The sample leaves two of the template's values unmapped.
    h("mapField('kpi_value', '')");
    h("mapField('period', '')");
    await h("save()");
    const sent = lastWrite(calls);
    expect(parsed(sent.body)).toEqual(parsed(SAMPLES.doctorMonth));
  });

  it("specialtyCombined: a group, band and same-period-last-year, report, limits", async () => {
    const { h, calls } = boot((path, method) =>
      method === "POST" && path === API + "/triggers"
        ? { trigger: view(SAMPLES.specialtyCombined), version: 1 }
        : undefined,
    );
    await tick();
    h("create()");
    await tick();
    h("set('name', 'Cardiology Hitech + Banjara below target')");
    h("set('priority', 'low')");
    h("setWhen('monthly')");
    h("whenField('day', 'first_working_day')");
    h("whenField('time', '10:00')");
    h("cond('0', 'kpi', 'compliance')");
    h("cond('0', 'period', 'last_month')");
    h("cond('0', 'compare', 'target')");
    h("cond('0', 'op', 'below')");
    h("addGroup()");
    h("setJoin('1', 'or')");
    h("cond('1.0', 'kpi', 'advip')");
    h("cond('1.0', 'period', 'last_month')");
    h("cond('1.0', 'compare', 'band')");
    h("cond('1.0', 'op', 'entered_band')");
    h("cond('1.0', 'band', 'off')");
    h("addCondition('1')");
    h("cond('1.1', 'kpi', 'admitted')");
    h("cond('1.1', 'period', 'last_month')");
    h("preset('1.1', 'last_year')");
    h("cond('1.1', 'op', 'fell_by')");
    h("cond('1.1', 'amount', '10')");
    h("cond('1.1', 'unit', 'percent')");
    h("setPersistence('runs')");
    h("set('persistence.n', '2')");
    h("scope('level', 'department')");
    h("scope('unitsMode', 'chosen')");
    h("pick('units', 'hitech', true)");
    h("pick('units', 'banjara', true)");
    h("scope('idsMode', 'chosen')");
    h("pick('ids', 'cardiology', true)");
    h("scope('mode', 'combined')");
    h("action('report', 'on', true)");
    h("action('report', 'reportId', 'r_cardiology')");
    h("recip('recipients', 'roles', 'unit_head', false)");
    h("recip('recipients', 'roles', 'dept_slm', true)");
    h("recip('recipients', 'users', 'ceo', true)");
    h("set('limits.cooldownHours', '168')");
    h("setRearm('repeat_days')");
    h("set('limits.rearm.days', '30')");
    await h("save()");
    const sent = lastWrite(calls);
    expect(parsed(sent.body)).toEqual(parsed(SAMPLES.specialtyCombined));
  });
});

describe("re-open a saved trigger into the builder exactly", () => {
  for (const [name, sample] of Object.entries(SAMPLES))
    it(name + " round-trips through Edit → Save unchanged", async () => {
      const { h, calls, panel } = boot((path, method) => {
        if (path === API + "/triggers/g_0123456789abcdef")
          return method === "PUT"
            ? view(sample, {}, { edit: true })
            : view(sample, {}, { edit: true, submit: true });
        return undefined;
      });
      await tick();
      await h("open('g_0123456789abcdef')");
      expect(panel()).toContain("Edit");
      h("edit()");
      await tick();
      await h("save()");
      const sent = lastWrite(calls, "PUT");
      expect(sent.path).toBe(API + "/triggers/g_0123456789abcdef");
      expect(sent.body.expectedVersion).toBe(3);
      expect(sent.body.body).toEqual(parsed(sample));
      expect(TriggerBody.strict().safeParse(sent.body.body).success).toBe(true);
    });
});

describe("T4.6 only honest KPI × level pairs", () => {
  it("greys a KPI the engine cannot compute at the level, with the reason", async () => {
    const { h, panel } = boot();
    await tick();
    h("create()");
    await tick();
    h("scope('level', 'department')");
    const html = panel();
    expect(html).toMatch(
      /<option value="petct" disabled>[^<]*to be confirmed &lt;for departments&gt;/,
    );
    expect(html).toMatch(/<option value="advip"( selected)?>/);
    h("cond('0', 'kpi', 'petct')");
    expect(panel()).toContain("not available at the specialty level");
  });
});

describe("T3.1a owner's period-vs-period presets", () => {
  it("one click sets period and compare, like for like with a visible toggle", async () => {
    const { h, panel, calls } = boot();
    await tick();
    h("create()");
    await tick();
    const html = panel();
    for (const label of [
      "This quarter vs last quarter",
      "This month vs last month",
      "Last closed month vs the month before",
      "Same period last year",
    ])
      expect(html).toContain(label);
    h("preset('0', 'closed_month')");
    expect(panel()).toContain('id="wa-trg-c-0-lfl" aria-label="Like for like"');
    h("cond('0', 'likeForLike', false)");
    h("cond('0', 'kpi', 'opd_billed')");
    await h("validateNow()");
    const c = lastWrite(calls).body.conditions.items[0];
    expect(c.period).toEqual({ kind: "last_month" });
    expect(c.compare).toEqual({
      kind: "period",
      which: "previous",
      likeForLike: false,
    });
    // A count KPI never keeps a threshold in points.
    expect(c.form).toBe("count");
    expect(c.operator.unit).not.toBe("points");
    expect(panel()).toContain("Minimum base");
    expect(panel()).toContain("default 20");
    h("scope('level', 'doctor')");
    expect(panel()).toContain("default 10");
  });
});

describe("live summary and field errors", () => {
  it("shows the server's sentences and puts each error next to its input", async () => {
    const { h, node } = boot((path) =>
      path === API + "/triggers/validate"
        ? {
            ok: false,
            fields: {
              name: "Give the trigger a <name>.",
              "conditions.items.0.operator.amount": "Enter an amount.",
            },
            summary: ["When data refreshes, check <all> hospitals."],
          }
        : undefined,
    );
    await tick();
    h("create()");
    await h("validateNow()");
    const summary = node("wa-trg-summary").innerHTML as string;
    expect(summary).toContain("When data refreshes, check &lt;all&gt;");
    expect(summary).toContain("Give the trigger a &lt;name&gt;.");
    expect(node("wa-trg-err-name").textContent).toBe(
      "Give the trigger a <name>.",
    );
    expect(
      node("wa-trg-err-conditions-items-0-operator-amount").textContent,
    ).toBe("Enter an amount.");
  });
  it("puts a refused save's errors next to the inputs", async () => {
    const refused = Object.assign(new Error("bad"), {
      status: 400,
      body: {
        error: "invalid",
        message: "Some fields need fixing.",
        fields: { "scope.ids": "Choose at least one specialty." },
      },
    });
    const { h, panel } = boot((path, method) =>
      method === "POST" && path === API + "/triggers" ? refused : undefined,
    );
    await tick();
    h("create()");
    await h("save()");
    expect(panel()).toContain("Choose at least one specialty.");
    expect(panel()).toContain("Some fields need fixing.");
  });
});

describe("FOR pickers and THEN details", () => {
  it("searches scopes, escapes names and keeps keys safe in handlers", async () => {
    const { h, panel, node } = boot();
    await tick();
    h("create()");
    await tick();
    h("scope('level', 'doctor')");
    h("scope('idsMode', 'chosen')");
    await tick();
    expect(panel()).toContain("Dr &lt;X&gt;");
    expect(panel()).toContain('value="dr &lt;x&gt;"');
    expect(panel()).not.toContain("'dr <x>'");
    h("search('ids', 'y')");
    const list = node("wa-trg-pick-ids").innerHTML as string;
    expect(list).toContain("Dr Y");
    expect(list).not.toContain("Dr &lt;X&gt;");
  });
  it("offers a WhatsApp PDF only for a report without patient rows", async () => {
    const { h, panel } = boot();
    await tick();
    h("create()");
    h("action('report', 'on', true)");
    await tick();
    h("action('report', 'reportId', 'r_pipeline')");
    expect(panel()).toMatch(/<option value="whatsapp_pdf" disabled>/);
    expect(panel()).toContain("lists patients");
    h("action('report', 'reportId', 'r_cardiology')");
    expect(panel()).toMatch(/<option value="whatsapp_pdf">/);
  });
  it("caps escalation at three steps", async () => {
    const { h, panel } = boot();
    await tick();
    h("create()");
    h("addStep()");
    h("addStep()");
    h("addStep()");
    h("addStep()");
    const html = panel();
    expect(html.match(/wa-trg-step"/g)?.length).toBe(3);
    expect(html).not.toContain("+ Escalation step");
  });
});

describe("T1.2–T1.3 detail, approval and lifecycle", () => {
  it("hides approve and reject from the maker", async () => {
    const { h, panel } = boot((path) =>
      path === API + "/triggers/g_0123456789abcdef"
        ? view(SAMPLES.quarterFall, {}, {}, "awaiting_admin")
        : undefined,
    );
    await tick();
    await h("open('g_0123456789abcdef')");
    expect(panel()).not.toContain(">Approve<");
    expect(panel()).toContain("can't approve");
  });
  it("lets another admin reject with a comment and shows current vs live", async () => {
    const live = activeVersion(SAMPLES.quarterFall, { version: 1 });
    const { h, panel, node, calls } = boot((path, method) =>
      path.startsWith(API + "/triggers/g_0123456789abcdef")
        ? method === "POST"
          ? {
              ...view(
                SAMPLES.quarterFall,
                { version: 2, decisionComment: "Fix <it>" },
                {},
                "rejected_by_admin",
              ),
              live,
            }
          : {
              ...view(
                SAMPLES.quarterFall,
                { version: 2 },
                { decide: true },
                "awaiting_admin",
              ),
              live,
            }
        : undefined,
    );
    await tick();
    await h("open('g_0123456789abcdef')");
    expect(panel()).toContain("Live (v1)");
    expect(panel()).toContain("This version (v2)");
    expect(panel()).toContain(">Approve<");
    node("wa-trg-comment").value = "Fix <it>";
    await h("decide('reject')");
    expect(lastWrite(calls)).toEqual({
      path: API + "/triggers/g_0123456789abcdef/reject",
      method: "POST",
      body: { expectedVersion: 3, comment: "Fix <it>" },
    });
    expect(panel()).toContain("Rejected");
    expect(panel()).toContain("Fix &lt;it&gt;");
  });
  it("shows only the actions the server allows and sends expectedVersion", async () => {
    const { h, panel, calls } = boot((path) =>
      path.startsWith(API + "/triggers/g_0123456789abcdef")
        ? view(SAMPLES.quarterFall, {}, { pause: true, retire: true }, "active")
        : undefined,
    );
    await tick();
    await h("open('g_0123456789abcdef')");
    const html = panel();
    expect(html).toContain(">Pause<");
    expect(html).not.toContain(">Activate<");
    expect(html).not.toContain(">Test now<");
    await h("act('pause')");
    expect(lastWrite(calls)).toEqual({
      path: API + "/triggers/g_0123456789abcdef/pause",
      method: "POST",
      body: { expectedVersion: 3 },
    });
  });
});

describe("T7.1 test now and T7.2 backtest", () => {
  const run = {
    runId: "r1",
    triggerId: "g_0123456789abcdef",
    version: 1,
    at: "2026-11-30T05:30:00.000Z",
    cause: "test",
    periodLabel: "Q3 to date",
    verdicts: [
      {
        scope: { level: "unit", key: "unit:hitech", label: "Hitech <City>" },
        verdict: "fired",
        conditions: [
          {
            conditionId: "c1",
            kpi: "advip",
            value: 41.2,
            compared: 48,
            change: -6.8,
            passed: true,
          },
        ],
      },
      {
        scope: { level: "unit", key: "unit:nampally", label: "Nampally" },
        verdict: "not_checked",
        reason: "stale_data",
        conditions: [],
      },
    ],
  };
  it("runs the trigger and shows verdicts and what was sent to you", async () => {
    const { h, panel, calls } = boot((path) => {
      if (path === API + "/triggers/g_0123456789abcdef/test")
        return { run, sent: { messages: 1, alerts: 1, held: 0 } };
      if (path === API + "/triggers/g_0123456789abcdef")
        return view(SAMPLES.quarterFall, {}, { test: true }, "active");
      return undefined;
    });
    await tick();
    await h("open('g_0123456789abcdef')");
    await h("testNow()");
    expect(lastWrite(calls).body).toEqual({});
    const html = panel();
    expect(html).toContain("Hitech &lt;City&gt;");
    expect(html).toContain("Fired");
    expect(html).toContain("Not checked");
    expect(html).toContain("data not fresh");
    expect(html).toContain("41.2");
    expect(html).toContain("Sent to you: 1 message");
  });
  it("polls a backtest with a progress bar and shows the grid and messages per person", async () => {
    let polls = 0;
    const { h, panel, calls } = boot((path) => {
      if (path === API + "/triggers/g_0123456789abcdef/backtest")
        return { jobId: "job-1" };
      if (path === API + "/backtests/job-1")
        return ++polls === 1
          ? { status: "running", progress: 0.4 }
          : {
              status: "done",
              progress: 1,
              result: {
                from: "2026-11-01",
                to: "2026-11-30",
                firings: 1,
                messagesByUser: { ceo: 3 },
                points: [
                  { day: "2026-11-02", run },
                  {
                    day: "2026-11-03",
                    run: {
                      ...run,
                      verdicts: [{ ...run.verdicts[0], verdict: "clear" }],
                    },
                  },
                ],
              },
            };
      if (path === API + "/triggers/g_0123456789abcdef")
        return view(SAMPLES.quarterFall, {}, { backtest: true }, "active");
      return undefined;
    });
    await tick();
    await h("open('g_0123456789abcdef')");
    await h("backtest('200')");
    expect(lastWrite(calls).body).toEqual({ days: 90 });
    expect(panel()).toContain(
      '<progress id="wa-trg-bt-progress" max="100" value="40"',
    );
    await h("pollBacktest()");
    await tick();
    const html = panel();
    expect(html).toContain("2026-11-02");
    expect(html).toContain("Hitech &lt;City&gt;");
    expect(html).toContain("CEO &lt;Office&gt;");
    expect(html).toContain(">3<");
    expect(html).toContain("Nothing was sent");
  });
});

describe("T7.3 firing log", () => {
  it("filters runs and opens one with verdicts and messages", async () => {
    const { h, panel, calls } = boot((path) => {
      if (path.startsWith(API + "/trigger-runs?"))
        return {
          runs: [
            {
              runId: "run-1",
              at: "2026-11-30T05:30:00.000Z",
              triggerId: "g_0123456789abcdef",
              name: "Fall <alert>",
              version: 2,
              cause: "data_refreshed",
              fired: 2,
              notChecked: 1,
              messages: 3,
              held: 1,
            },
          ],
        };
      if (path === API + "/trigger-runs/run-1")
        return {
          run: {
            runId: "run-1",
            triggerId: "g_0123456789abcdef",
            version: 2,
            at: "2026-11-30T05:30:00.000Z",
            cause: "data_refreshed",
            periodLabel: "Nov",
            verdicts: [
              {
                scope: { level: "doctor", key: "d", label: "Dr Z" },
                verdict: "not_checked",
                reason: "unmapped_doctor",
                conditions: [],
              },
            ],
          },
          messages: [
            {
              userId: "uh",
              name: "Unit <head>",
              channel: "whatsapp",
              status: "held",
              heldReason: "quiet_hours",
            },
          ],
        };
      return undefined;
    });
    await tick();
    h("go('log')");
    await tick();
    h("logFilter('from', '2026-11-01')");
    h("logFilter('to', '2026-11-30')");
    h("logFilter('verdict', 'fired')");
    await h("loadLog()");
    expect(calls.at(-1)!.path).toBe(
      API + "/trigger-runs?from=2026-11-01&to=2026-11-30&verdict=fired",
    );
    expect(panel()).toContain("Fall &lt;alert&gt;");
    h("logFilter('from', '2026-09-01')");
    await h("loadLog()");
    expect(panel()).toContain("31 days");
    h("logFilter('from', '2026-11-01')");
    await h("openRun('run-1')");
    const html = panel();
    expect(html).toContain("Dr Z");
    expect(html).toContain("doctor not mapped");
    expect(html).toContain("Unit &lt;head&gt;");
    expect(html).toContain("quiet_hours");
  });
});

describe("settings: WhatsApp groups and limits", () => {
  it("edits groups with a user picker and saves with expectedVersion", async () => {
    const { h, panel, calls } = boot((path, method) =>
      method === "PUT" && path === API + "/trigger-groups"
        ? { value: { groups: [] }, version: 5 }
        : method === "PUT" && path === API + "/trigger-limits"
          ? { value: { quietFrom: "22:00" }, version: 3 }
          : undefined,
    );
    await tick();
    h("go('settings')");
    await tick();
    expect(panel()).toContain("Heads");
    expect(panel()).toContain("CEO &lt;Office&gt;");
    h("groupAdd('Cluster <heads>')");
    h("groupUser(1, 'ceo', true)");
    h("groupUser(0, 'uh', false)");
    await h("saveGroups()");
    expect(lastWrite(calls, "PUT")).toEqual({
      path: API + "/trigger-groups",
      method: "PUT",
      body: {
        value: {
          groups: [
            { id: "g-heads", name: "Heads", users: [] },
            { id: "g-cluster-heads", name: "Cluster <heads>", users: ["ceo"] },
          ],
        },
        expectedVersion: 4,
      },
    });
    h("limit('quietFrom', '22:00')");
    h("limit('dailyCap', '12')");
    await h("saveLimits()");
    expect(lastWrite(calls, "PUT").body).toEqual({
      value: {
        quietFrom: "22:00",
        quietTo: "08:00",
        dailyCap: 12,
        digestAt: "18:00",
      },
      expectedVersion: 2,
    });
  });
});

describe("accessibility and safety", () => {
  it("labels every control in the builder and uses real buttons", async () => {
    const { h, panel } = boot();
    await tick();
    h("create()");
    h("addGroup()");
    h("action('whatsapp', 'on', true)");
    h("action('report', 'on', true)");
    h("addStep()");
    h("setWhen('weekly')");
    await tick();
    const html = panel();
    const controls = html.match(/<(input|select|textarea)\b[^>]*>/g) ?? [];
    expect(controls.length).toBeGreaterThan(30);
    for (const c of controls) expect(c).toMatch(/aria-label="[^"]+"/);
    expect(html).not.toMatch(/<(div|span|a)\b[^>]*onclick=/);
  });
  it("never builds innerHTML from a template literal", () => {
    expect(triggersJs).not.toMatch(/innerHTML\s*[+]?=\s*`/);
    expect(triggersJs).not.toContain("`");
  });
});

describe("rules the lifecycle API enforces", () => {
  it("sends count KPIs as counts, ties band tests to the band, grows escalation hours", async () => {
    const { h, calls, panel } = boot();
    await tick();
    h("create()");
    await tick();
    h("cond('0', 'op', 'entered_band')");
    h("addStep()");
    h("addStep()");
    h("addCondition()");
    h("cond('1', 'kpi', 'stale')");
    expect(panel()).toMatch(
      /<option value="entered_band" disabled>entered the band \(rates only\)/,
    );
    await h("validateNow()");
    const b = lastWrite(calls).body;
    expect(b.conditions.items[0].compare).toEqual({ kind: "band" });
    expect(b.conditions.items[1].form).toBe("count");
    expect(b.escalation.steps.map((x: Json) => x.afterHours)).toEqual([4, 8]);
  });
  it("offers match list values only for one-list messages", async () => {
    const { h, panel } = boot();
    await tick();
    h("create()");
    await tick();
    h("action('whatsapp', 'on', true)");
    await h("action('whatsapp', 'templateId', 't_00000000000000bb')");
    expect(panel()).toMatch(/<option value="match_list" disabled>/);
    h("scope('message', 'one_list')");
    expect(panel()).toMatch(/<option value="match_list">/);
  });
  it("shows a pending version and the owner in the list, and explains not_approved", async () => {
    const refused = Object.assign(new Error("Conflict"), {
      status: 409,
      body: { error: "not_approved" },
    });
    const { h, panel } = boot((path) => {
      if (path.startsWith(API + "/triggers?") || path === API + "/triggers")
        return {
          triggers: [
            {
              id: "g_0123456789abcdef",
              name: "A",
              version: 1,
              status: "active",
              pending: { version: 2, status: "awaiting_admin" },
              owner: "maker <1>",
              updatedAt: "2026-11-30T05:30:00.000Z",
            },
          ],
        };
      if (path === API + "/triggers/g_0123456789abcdef/test") return refused;
      if (path === API + "/triggers/g_0123456789abcdef")
        return view(SAMPLES.quarterFall, {}, { test: true });
      return undefined;
    });
    await tick();
    expect(panel()).toContain("(v2 Waiting for approval)");
    expect(panel()).toContain("maker &lt;1&gt;");
    await h("open('g_0123456789abcdef')");
    await h("testNow()");
    expect(panel()).toContain("has none yet");
  });
});
