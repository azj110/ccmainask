#!/usr/bin/env node
/* global window */
/* One command: node tests/e2e/honest/run.mjs --tree "<path to a built worktree>" [--out <dir>] [--only name]
   See README.md here. Exit code 1 when any check fails. */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "./server.mjs";
import { flows } from "./flows.mjs";
import { SPEC_NOT_REACHABLE, specRows } from "./rows.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf("--" + name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const TREE = path.resolve(
  arg("tree", fileURLToPath(new URL("../../..", import.meta.url))),
);
const OUT = path.resolve(
  arg("out", fs.mkdtempSync(path.join(os.tmpdir(), "octa-honest-"))),
);
const ONLY = arg("only");
const CHROME = arg(
  "chrome",
  process.env.CHROME_PATH ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
);
fs.mkdirSync(OUT, { recursive: true });

const require = createRequire(path.join(TREE, "package.json"));
const { chromium } = require("@playwright/test");
const s = await startServer(TREE);
// Playwright's launch gives a throwaway profile of its own; the owner's Chrome profile is never touched.
const browser = await chromium.launch({
  ...(fs.existsSync(CHROME)
    ? { executablePath: CHROME }
    : { channel: "chrome" }),
  headless: true,
});

const checks = [];
const covered = new Map();
const check = (rows, name, ok, detail = "", owner = "") => {
  const row = {
    rows: [].concat(rows),
    name,
    ok: !!ok,
    detail: String(detail).replace(/\s+/g, " ").slice(0, 300),
    owner,
  };
  checks.push(row);
  for (const r of row.rows) covered.set(r, (covered.get(r) ?? 0) + 1);
  console.log(
    (ok ? "PASS " : "FAIL ") +
      "[" +
      row.rows.join(",") +
      "] " +
      name +
      (ok || !detail ? "" : "  :: " + row.detail) +
      (ok || !owner ? "" : "  (owner: " + owner + ")"),
  );
};
const pageErrors = [];
async function open(user, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  await context.addCookies([
    { name: "harness_user", value: user, url: `http://127.0.0.1:${s.port}/` },
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) => pageErrors.push(user + ": " + e.message));
  await page.route("**/*", (r) =>
    new URL(r.request().url()).hostname === "127.0.0.1"
      ? r.continue()
      : r.abort(),
  );
  let inflight = 0;
  let last = Date.now();
  page.on("request", () => (inflight++, (last = Date.now())));
  const done = () => (inflight--, (last = Date.now()));
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  page.idle = async (quietMs = 200, limit = 12000) => {
    const start = Date.now();
    while (Date.now() - start < limit) {
      if (inflight <= 0 && Date.now() - last >= quietMs) return;
      await new Promise((r) => setTimeout(r, 30));
    }
  };
  await page.goto(`http://127.0.0.1:${s.port}/uat/assets/v21.html`);
  await page.waitForFunction(
    () => window.OCTA_RENDER && window.OCTA?.permitted,
  );
  await page.idle(350);
  // Figures arrive in late reads, each followed by a redraw. A press during one would be lost.
  await page
    .waitForFunction(
      () => window.OCTA_PAYLOAD?.meta?.lateSettled !== false,
      null,
      { timeout: 20000 },
    )
    .catch(() => {});
  await page.idle(250);
  page.done = () => context.close();
  return page;
}
const env = { ...s, check, open, out: OUT };
const started = Date.now();
for (const [name, flow] of Object.entries(flows)) {
  if (ONLY && !ONLY.split(",").includes(name)) continue;
  console.log("\n--- " + name);
  try {
    await flow(env);
  } catch (e) {
    check(
      "HARNESS",
      "flow '" + name + "' stopped",
      false,
      e.message.split("\n")[0],
      "harness",
    );
    console.error(e.stack);
  }
}
check(
  "G-errors",
  "No uncaught page errors in any flow",
  pageErrors.length === 0,
  [...new Set(pageErrors)].join(" | "),
  "pages",
);
const realErrors = s.statements.errors.filter((e) => !/pg_class/.test(e.error));
check(
  "HARNESS",
  "Every SQL statement the app emitted ran on the synthetic schema",
  realErrors.length === 0,
  realErrors.map((e) => e.error + " :: " + e.sql.slice(0, 100)).join(" | "),
  "harness",
);
await browser.close();
await s.close();

const all = specRows(TREE);
const notReachable = Object.keys(SPEC_NOT_REACHABLE);
const missing = all.filter((r) => !covered.has(r) && !notReachable.includes(r));
const failed = checks.filter((c) => !c.ok);
const lines = [
  `# Honest browser run`,
  `Tree: ${TREE}`,
  `Checks: ${checks.length}, passed ${checks.length - failed.length}, failed ${failed.length}. ${Math.round((Date.now() - started) / 1000)} s. SQL statements: ${s.statements.total}.`,
  ``,
  `## Failures`,
  ...failed.map(
    (c) =>
      `- [${c.rows.join(",")}] ${c.name} (owner: ${c.owner || "?"})${c.detail ? " :: " + c.detail : ""}`,
  ),
  ``,
  `## Interaction rows (${all.length})`,
  `Driven: ${all.filter((r) => covered.has(r)).join(" ")}`,
  ``,
  `Cannot be reached here:`,
  ...notReachable.map((r) => `- ${r}: ${SPEC_NOT_REACHABLE[r]}`),
  ``,
  `No check written: ${missing.join(" ") || "none"}`,
];
fs.writeFileSync(path.join(OUT, "report.md"), lines.join("\n") + "\n");
fs.writeFileSync(
  path.join(OUT, "result.json"),
  JSON.stringify(
    { tree: TREE, checks, missing, notReachable: SPEC_NOT_REACHABLE },
    null,
    1,
  ),
);
console.log("\n" + lines.slice(0, 3).join("\n"));
console.log(
  `Rows: ${all.filter((r) => covered.has(r)).length} driven, ${notReachable.length} not reachable, ${missing.length} without a check.`,
);
console.log("Report: " + path.join(OUT, "report.md"));
process.exit(failed.length ? 1 : 0);
