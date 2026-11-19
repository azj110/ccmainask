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
});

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
  // Re-pinned 2026-11-19: KPI deltas read "▲ 22.00% vs last month" (owner: % at 2 dp, never pts; the
  // comparison in words) and the League BIC column follows Base. Nothing else rendered changed.
  expect(
    createHash("sha256").update(JSON.stringify(output)).digest("hex"),
  ).toBe("0db48994f7bd1b22423378cd0c702670b41e6e4e4bf4e17d88e7fe716cc9a040");
});
