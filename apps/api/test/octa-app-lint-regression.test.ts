import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { ESLint } from "eslint";
import { expect, it } from "vitest";

const app = readFileSync("apps/web/public/octa/octa-app.js", "utf8");
it("keeps owned classic scripts lint-clean under the unchanged policy", async () => {
  const results = await new ESLint().lintFiles([
    "apps/web/public/octa/octa-app.js",
    "apps/web/public/octa/runtime.js",
  ]);
  expect(results.flatMap((r) => r.messages)).toEqual([]);
  // Linting both scripts takes about 6 s while the full suite runs in parallel; 5 s timed out.
}, 30_000);

it("preserves rendered v21 cards, pipeline and inline handler entrypoints", () => {
  const payload = JSON.parse(
    readFileSync("scripts/octa-mock/fixture.json", "utf8"),
  );
  // Text-only DOM: render behavior, not browser layout or live source evidence.
  const node = () => ({
    innerHTML: "",
    textContent: "",
    value: "",
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    querySelectorAll: () => [],
    querySelector: () => null,
    appendChild() {},
    prepend() {},
    getContext: () => ({}),
  });
  const nodes = new Map<string, ReturnType<typeof node>>();
  const document = {
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: node,
    createElement: node,
    getElementById(id: string) {
      if (!nodes.has(id)) nodes.set(id, node());
      return nodes.get(id)!;
    },
  };
  const context = createContext({
    document,
    OCTA_PAYLOAD: payload,
    Chart: class {
      static defaults = { font: {} };
      destroy() {}
    },
  });
  context.window = context;
  runInContext("Math.random = () => 0.5", context);
  runInContext(
    readFileSync("apps/web/public/octa/octa-rules.js", "utf8"),
    context,
  );
  runInContext(app, context);
  const output = [];
  for (const basis of ["op", "adv"]) {
    runInContext(
      `BASIS='${basis}'; renderCommand(); renderGroup(); renderCluster(); renderPipeline();`,
      context,
    );
    output.push(
      ...["command", "group", "cluster", "pipeline"].map(
        (view) => document.getElementById("view-" + view).innerHTML,
      ),
    );
  }
  const html =
    output.join("\n") + readFileSync("apps/web/public/octa/body.html", "utf8");
  for (const match of html.matchAll(
    /on(?:click|change)="([A-Za-z_$][\w$]*)\(/g,
  )) {
    if (match[1] === "if") continue;
    if (match[1] === "openOlderOpen") {
      expect(readFileSync("apps/web/public/octa/runtime.js", "utf8")).toContain(
        'openOlderOpen: "olderOpen"',
      );
    } else expect(typeof context[match[1]], match[1]).toBe("function");
  }
  // Owner decision 2026-11-19: no separate 90+ day card on any page.
  for (const view of ["command", "group", "cluster", "pipeline"])
    expect(document.getElementById("view-" + view).innerHTML).not.toContain(
      "Open 90 days or more",
    );
  expect(output.join("\n")).not.toContain("openOlderOpen");
  // Re-pinned 2026-11-19: the removed 90+ day card, then the Pipeline Volume tooltip saying a lead
  // counts as Lost (Aged out) on day 91 (D-53). Re-pinned 2026-11-21: the five approved pipeline age
  // bands, Pipeline without Date/Period controls, one Payor control, the as-on note and SLM colspans.
  // Re-pinned 2026-11-21 (QA UI-05): an empty Stale & valuable table says so and its Work now waits.
  // Re-pinned 2026-12-01: compliance is billed visits captured ÷ billed (owner decision), on the
  // Overview's wording and its capture rate. Re-pinned 2026-12-02 (review): Conversion's funnel,
  // charts and grouped report, Advised's Phase 2 placeholder, the CONGO table's MTD heads; and the
  // Pipeline page's action funnel (owner-approved mockup) above its as-on-today tiles, the age chart,
  // challenge chart and SLM-wise table it replaces gone. Re-pinned 2026-12-02: the OP to IP note
  // states the new 45-day ER rule (same UHID and department, admission advised; owner decision).
  // Re-pinned 2026-12-04: pipeline reads period first and Overall pipeline (since go-live) below it.
  // Re-pinned 2026-12-05: services read "Available in the next release" (SERVICES_RELEASED).
  // Re-pinned 2026-12-07: Command Center's doctor drill-down, a ▸ before each Main KPIs hospital row and
  // each CONGO specialty row, and both tables' notes on it. Re-pinned 2026-12-07: the Payor filter on
  // Pipeline only, and the Payor Wise Conversion page with its button on Command Center and Conversion.
  // Re-pinned 2026-12-08: Pipeline's dates line under the filters gone (the header has it), the cards
  // hint at the right, and how Stale & valuable counts under its table. Re-pinned 2026-12-08: the Payor Wise
  // Conversion button full size, its page's All / CTI / Non-CTI picker and several departments and doctors.
  expect(
    createHash("sha256").update(JSON.stringify(output)).digest("hex"),
  ).toBe("c8e6a3598650a9055a69e582ed20cdd80eea2343832e6cf3f1cc39b6e8ae8cad");
});
