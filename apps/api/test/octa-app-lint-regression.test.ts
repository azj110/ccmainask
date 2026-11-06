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
  expect(
    createHash("sha256").update(JSON.stringify(output)).digest("hex"),
  ).toBe("8167576373bb628118742b0b27c2cea09c7f6042c44ef7d0a32b5f93bffa18df");
});
