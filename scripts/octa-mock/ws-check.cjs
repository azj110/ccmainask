/* global document, location, window */
// Lane am-workspace: drives every workspace page in a real browser over the ledger's real routes
// (lane am-ledger-tools: scripts/action-mcp/ws-dev-server.ts, memoryDb seeded with invented people), saves
// screenshots at 1440 px and 375 px, runs axe (WCAG 2.2 AA) on the workspace and its dialogs,
// and checks the main interactions (undo, bulk accept, preview warnings, poll, conflict).
// Usage: WS_SCREENS_DIR=<folder> node scripts/octa-mock/ws-check.cjs
const { chromium } = require("@playwright/test");
const { default: AxeBuilder } = require("@axe-core/playwright");
const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");
const { spawn } = require("child_process");

// The ledger's REST routes on a seeded in-memory store (dev only); one viewer per page via a header.
let dev = null;
function startDev() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        path.resolve(__dirname, "../../node_modules/tsx/dist/cli.mjs"),
        path.resolve(__dirname, "../action-mcp/ws-dev-server.ts"),
        "0",
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    child.stdout.on("data", (b) => {
      const m = String(b).match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m && !dev) {
        dev = { child, base: "http://127.0.0.1:" + m[1] };
        resolve(dev);
      }
    });
    child.once("exit", (c) => !dev && reject(Error("dev server exited " + c)));
  });
}
const devPost = (p, body) =>
  fetch(dev.base + p, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  }).then((r) => r.json());

const root = path.resolve(__dirname, "../../apps/web/public/octa");
const out = process.env.WS_SCREENS_DIR;
if (!out) throw Error("WS_SCREENS_DIR is required");
fs.mkdirSync(out, { recursive: true });
const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixture.json")),
);
// 10:30 IST on Monday 7 Dec 2026: after the 09:45 refresh, the day before a Tuesday review.
const NOW = new Date("2026-12-07T05:00:00.000Z");

const server = http.createServer((req, res) => {
  const name = req.url.split("?")[0].split("/").at(-1);
  const file =
    name === "v21.html" ? root + "/../assets/v21.html" : root + "/" + name;
  try {
    const body = fs.readFileSync(file);
    res.setHeader(
      "Content-Type",
      name.endsWith(".js")
        ? "application/javascript"
        : name.endsWith(".css")
          ? "text/css"
          : "text/html",
    );
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});

const PROFILE = {
  admin: { role: "admin", admin: true },
  "cluster-head": { role: "cluster-head", admin: false },
};

async function open(browser, { width, as, hash, profile = "admin" }) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 812 : 1000 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/uat/auth/**", (route) =>
    route.fulfill({
      json: { principal: { displayName: "Workspace check", roleId: "admin" } },
    }),
  );
  await page.route("**/fonts.googleapis.com/**", (route) => route.abort());
  await page.route("**/uat/api/octa/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/me"))
      return route.fulfill({
        json: {
          displayName: "Workspace check",
          profile: {
            ...PROFILE[profile],
            patientDetail: false,
            exportAndEmail: false,
          },
          pages: [
            "command-center",
            "compliance",
            "conversion",
            "advised",
            "pipeline",
            "slm",
            "reports",
            "settings",
          ],
          landing: "command-center",
          units: [{ key: "test-unit", label: "Contract test unit" }],
        },
      });
    if (url.pathname.endsWith("/payload"))
      return route.fulfill({ json: fixture });
    if (url.pathname.includes("/settings/"))
      return route.fulfill({
        json: { key: url.pathname.split("/").at(-1), version: 0, value: null },
      });
    // Command Center page tables: an empty answer, so the shell boots quietly around the workspace.
    if (url.pathname.includes("/section/"))
      return route.fulfill({
        json: {
          status: "available",
          available: [],
          unavailable: {},
          patch: {},
        },
      });
    return route.fulfill({ status: 204 });
  });
  // Registered last, so it wins: the workspace's own routes go to the dev server as this viewer.
  await page.route("**/uat/api/octa/ws/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const response = await route.fetch({
      url: dev.base + url.pathname + url.search,
      headers: { ...req.headers(), "x-ws-viewer": as || "u-uh-ban" },
    });
    return route.fulfill({ response });
  });
  await devPost("/__dev/reset");
  const port = server.address().port;
  await page.goto("http://127.0.0.1:" + port + "/uat/assets/v21.html" + hash);
  await ready(page);
  return { page, context, errors };
}
async function ready(page) {
  await waitReady(page).catch(async (e) => {
    const state = await page.evaluate(() => ({
      body: document.body.className,
      hash: location.hash,
      notice: document.querySelector(".octa-notice, [role=status]")
        ?.textContent,
      ws: !!window.OCTA_WS,
      on: !!document.querySelector("#view-ws.on"),
      loading: !!document.querySelector("#ws-host > .ws-loading"),
    }));
    throw new Error(e.message + " " + JSON.stringify(state));
  });
  await page.waitForTimeout(250);
}
async function waitReady(page) {
  await page.waitForFunction(
    () =>
      document.querySelector("#view-ws.on") &&
      !document.querySelector("#ws-host > .ws-loading") &&
      !document.body.classList.contains("octa-booting"),
    null,
    { timeout: 20000, polling: 200 },
  );
}
const axeResults = [];
async function axe(page, name) {
  const builder = new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .include("#view-ws");
  if (await page.locator("dialog[open]").count())
    builder.include("dialog[open]");
  const r = await builder.analyze();
  axeResults.push({
    name,
    violations: r.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
    })),
  });
}
async function shot(page, name, viewportOnly) {
  await page.screenshot({
    path: path.join(out, name + ".png"),
    fullPage: !viewportOnly,
  });
}

// --- am-journey-ui --- a patient's ref as the engine makes it (optout.ts patientHash), from a SYN id
function journeyRef(n) {
  return require("crypto")
    .createHash("sha256")
    .update("optout|SYN" + String(n).padStart(6, "0"))
    .digest("hex")
    .slice(0, 40);
}
// --- end am-journey-ui ---
const PAGES = [
  { name: "day-unit-head", as: "u-uh-ban", hash: "#ws/day" },
  { name: "day-cluster-head", as: "u-ch", hash: "#ws/day" },
  { name: "board-tree", as: "u-ch", hash: "#ws/board" },
  { name: "board-columns", as: "u-ch", hash: "#ws/board?view=columns" },
  { name: "action-parent", as: "u-uh-ban", hash: "#ws/action/A-1002" },
  { name: "action-claim", as: "u-uh-ban", hash: "#ws/action/A-1003" },
  { name: "action-proposal", as: "u-uh-ban", hash: "#ws/action/A-1010" },
  { name: "action-data-na", as: "u-uh-mal", hash: "#ws/action/A-1006" },
  { name: "action-slm-phone", as: "u-slm-ap", hash: "#ws/action/A-1005" },
  { name: "raise", as: "u-uh-ban", hash: "#ws/raise" },
  { name: "review", as: "u-ch", hash: "#ws/review" },
  { name: "settings-admin", as: "u-admin", hash: "#ws/settings" },
  { name: "settings-unit-head", as: "u-uh-ban", hash: "#ws/settings" },
  { name: "prefs", as: "u-slm-ap", hash: "#ws/prefs" },
  { name: "gallery", as: "u-admin", hash: "#ws/gallery" },
  { name: "not-found", as: "u-uh-hit", hash: "#ws/action/A-1002" },
  // --- am-journey-ui --- journey pages on the dev server's seeded journeys (refs only)
  { name: "journeys-unit-head", as: "u-uh-ban", hash: "#ws/journeys" },
  { name: "journeys-marketing", as: "u-mkt", hash: "#ws/journeys" },
  { name: "journeys-empty", as: "u-uh-nam", hash: "#ws/journeys" },
  { name: "journey-live", as: "u-uh-ban", hash: "#ws/journey/J-0001" },
  { name: "journey-invalid", as: "u-uh-ban", hash: "#ws/journey/J-0003" },
  { name: "journey-paused", as: "u-uh-ban", hash: "#ws/journey/J-0005" },
  { name: "journey-auto-paused", as: "u-uh-hit", hash: "#ws/journey/J-0004" },
  {
    name: "journey-approve",
    as: "u-mkt",
    hash: "#ws/journey/J-0002/approve",
  },
  {
    name: "journey-results",
    as: "u-uh-ban",
    hash: "#ws/journey/J-0001/results",
  },
  {
    name: "conversation",
    as: "u-uh-ban",
    hash: "#ws/conversation/" + journeyRef(1),
  },
  {
    name: "conversation-opt-out",
    as: "u-uh-ban",
    hash: "#ws/conversation/" + journeyRef(13),
  },
  // --- end am-journey-ui ---
  // --- am-journey-gaps --- the templates page and a clinical reviewer's view
  { name: "journey-templates", as: "u-admin", hash: "#ws/journey-templates" },
  { name: "journey-reviewer", as: "u-md-ban", hash: "#ws/journey/J-0001" },
  // --- end am-journey-gaps ---
  // --- am-worklist-ui --- worklist pages on the dev server's seeded worklists (CRM ids only)
  { name: "worklist-slm", as: "u-slm-dr", hash: "#ws/worklist" },
  { name: "worklist-slm-silent", as: "u-slm-ap", hash: "#ws/worklist" },
  { name: "worklist-slm-empty", as: "u-slm-is", hash: "#ws/worklist" },
  { name: "worklist-unit", as: "u-uh-ban", hash: "#ws/worklist-unit" },
  { name: "worklist-unit-unsent", as: "u-uh-mal", hash: "#ws/worklist-unit" },
  // --- end am-worklist-ui ---
];

(async () => {
  await startDev();
  server.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const browser = await chromium.launch({ headless: true });
  const allErrors = [];
  const shots = [];
  try {
    for (const width of [1440, 375]) {
      for (const p of PAGES) {
        const { page, context, errors } = await open(browser, { width, ...p });
        const name = p.name + "-" + width;
        await shot(page, name);
        shots.push(name);
        await axe(page, name);
        allErrors.push(...errors.map((e) => name + ": " + e));
        await context.close();
      }
      // Dialog states.
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-uh-ban",
          hash: "#ws/raise",
        });
        await page
          .getByLabel("Title", { exact: true })
          .fill("Lift cardiology OP to IP at Banjara Hills");
        await page
          .getByLabel("What done looks like")
          .fill("Cardiology advised-to-admit reaches 20%.");
        await page
          .getByLabel("Owner", { exact: true })
          .selectOption("u-slm-dr");
        await page
          .getByLabel("About", { exact: true })
          .selectOption("specialty:CARDIO");
        await page.getByLabel("Target value", { exact: true }).fill("20");
        await page.getByRole("button", { name: "Preview" }).click();
        await page.locator("dialog[open] .ws-warn").waitFor();
        const warn = await page.locator("dialog[open] .ws-warn").innerText();
        assert.match(warn, /A-1002/, "near-duplicate warning names A-1002");
        await shot(page, "raise-preview-" + width);
        shots.push("raise-preview-" + width);
        await axe(page, "raise-preview-" + width);
        await page
          .locator("dialog[open]")
          .getByRole("button", { name: "Raise action" })
          .click();
        await page.waitForFunction(
          () => /^#ws\/action\/A-2\d+/.test(location.hash),
          null,
          { polling: 200 },
        );
        await ready(page);
        await shot(page, "raise-done-" + width);
        shots.push("raise-done-" + width);
        allErrors.push(...errors.map((e) => "raise-preview: " + e));
        await context.close();
      }
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-uh-ban",
          hash: "#ws/day",
        });
        await page
          .locator('[data-ws-row="A-1011"] [data-ws-op="reject"]')
          .click();
        await page.locator("dialog[open]").waitFor();
        await shot(page, "reject-dialog-" + width);
        shots.push("reject-dialog-" + width);
        await axe(page, "reject-dialog-" + width);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Control+k");
        await page.locator("dialog[open] .ws-palette-input").fill("card");
        await page.waitForTimeout(400);
        await shot(page, "palette-" + width);
        shots.push("palette-" + width);
        await axe(page, "palette-" + width);
        allErrors.push(...errors.map((e) => "dialogs: " + e));
        await context.close();
      }
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-ch",
          hash: "#ws/review",
        });
        await page.getByRole("button", { name: "Presentation mode" }).click();
        await page.locator("dialog.ws-present[open]").waitFor();
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await shot(page, "review-present-" + width, true);
        shots.push("review-present-" + width);
        await axe(page, "review-present-" + width);
        allErrors.push(...errors.map((e) => "present: " + e));
        await context.close();
      }
      // --- am-journey-ui --- journey dialogs and the monitoring prompt panel
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-mkt",
          hash: "#ws/journey/J-0002/approve",
        });
        await page.getByLabel(/I confirm that consent/).check();
        await page.getByRole("button", { name: "Preview approval" }).click();
        await page.locator("dialog[open] .ws-facts").waitFor();
        await shot(page, "journey-approve-preview-" + width);
        shots.push("journey-approve-preview-" + width);
        await axe(page, "journey-approve-preview-" + width);
        allErrors.push(...errors.map((e) => "journey-approve: " + e));
        await context.close();
      }
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-uh-ban",
          hash: "#ws/journey/J-0001",
        });
        await page.locator('[data-ws-op="stop"]').click();
        await page.locator("dialog[open] .ws-jeffect").waitFor();
        assert.match(
          await page.locator("dialog[open] .ws-jeffect").innerText(),
          /^Stops \d+ patients?/,
        );
        await shot(page, "journey-stop-preview-" + width);
        shots.push("journey-stop-preview-" + width);
        await axe(page, "journey-stop-preview-" + width);
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Overdue hand-offs" }).click();
        await page
          .locator(".ws-jprompt .ws-jprops, .ws-jprompt .ws-hint")
          .first()
          .waitFor();
        await page.locator(".ws-jprompt").scrollIntoViewIfNeeded();
        await shot(page, "journey-prompt-" + width);
        shots.push("journey-prompt-" + width);
        await axe(page, "journey-prompt-" + width);
        allErrors.push(...errors.map((e) => "journey-controls: " + e));
        await context.close();
      }
      // --- end am-journey-ui ---
      // --- am-journey-gaps --- the diagram, the weekly review, the ready-made dialog, the call opt-out
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-uh-ban",
          hash: "#ws/journey/J-0001",
        });
        await page.locator('[data-ws-view="diagram"]').click();
        await page.locator("svg.ws-dia .ws-dia-node").first().waitFor();
        assert.equal(
          await page
            .locator('[data-ws-view="diagram"]')
            .getAttribute("aria-pressed"),
          "true",
        );
        await page.locator(".ws-dia-wrap").scrollIntoViewIfNeeded();
        await shot(page, "journey-diagram-" + width);
        shots.push("journey-diagram-" + width);
        await axe(page, "journey-diagram-" + width);
        await page.locator('[data-ws-view="list"]').click();
        await page.locator(".ws-flow").first().waitFor();
        await page.getByRole("button", { name: "Weekly review" }).click();
        await page.locator(".ws-jprompt table").first().waitFor();
        await page.locator(".ws-jprompt").scrollIntoViewIfNeeded();
        await shot(page, "journey-weekly-" + width);
        shots.push("journey-weekly-" + width);
        await page.getByRole("button", { name: "Non-responders" }).click();
        await page.locator(".ws-jprompt .ws-tiles").first().waitFor();
        await axe(page, "journey-silent-" + width);
        allErrors.push(...errors.map((e) => "journey-gaps: " + e));
        await context.close();
      }
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-uh-ban",
          hash: "#ws/journeys",
        });
        await page.locator('[data-ws-op="library"]').click();
        await page.locator("dialog[open] select").first().waitFor();
        await shot(page, "journey-library-" + width);
        shots.push("journey-library-" + width);
        await axe(page, "journey-library-" + width);
        await page.keyboard.press("Escape");
        allErrors.push(...errors.map((e) => "journey-library: " + e));
        await context.close();
      }
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-uh-ban",
          hash: "#ws/conversation/" + journeyRef(3),
        });
        const btn = page.locator('[data-ws-op="call-opt-out"]');
        await page.getByText("Not opted out").waitFor();
        await btn.click();
        await page.locator("dialog[open] .ws-jeffect").waitFor();
        await shot(page, "conversation-call-opt-out-" + width);
        shots.push("conversation-call-opt-out-" + width);
        await axe(page, "conversation-call-opt-out-" + width);
        await page.keyboard.press("Escape");
        allErrors.push(...errors.map((e) => "call-opt-out: " + e));
        await context.close();
      }
      // --- end am-journey-gaps ---
      // --- am-worklist-ui --- the send-again preview and the lost dialog
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-uh-ban",
          hash: "#ws/worklist-unit",
        });
        await page
          .getByRole("button", { name: "Send again to Arjun Pillai" })
          .click();
        await page.locator("dialog[open]").waitFor();
        await shot(page, "worklist-send-preview-" + width);
        shots.push("worklist-send-preview-" + width);
        await axe(page, "worklist-send-preview-" + width);
        allErrors.push(...errors.map((e) => "worklist-send: " + e));
        await context.close();
      }
      {
        const { page, context, errors } = await open(browser, {
          width,
          as: "u-slm-dr",
          hash: "#ws/worklist",
        });
        await page
          .getByRole("button", { name: /^Lost, CRM / })
          .first()
          .click();
        await page.locator("dialog[open]").waitFor();
        await shot(page, "worklist-lost-dialog-" + width);
        shots.push("worklist-lost-dialog-" + width);
        await axe(page, "worklist-lost-dialog-" + width);
        allErrors.push(...errors.map((e) => "worklist-lost: " + e));
        await context.close();
      }
      // --- end am-worklist-ui ---
    }

    // Interactions (desktop).
    const checks = [];
    {
      const { page, context, errors } = await open(browser, {
        width: 1440,
        as: "u-uh-ban",
        hash: "#ws/day",
      });
      const row = page.locator('[data-ws-row="A-1011"]');
      await row.locator('[data-ws-op="accept"]').click();
      await page.locator(".ws-toast-undo").waitFor();
      assert.equal(await row.locator(".ws-status").innerText(), "Accepted");
      await shot(page, "undo-toast-1440");
      shots.push("undo-toast-1440");
      await page.locator(".ws-toast-undo button").click();
      assert.equal(
        await row.locator(".ws-status").innerText(),
        "Waiting for answer",
      );
      checks.push("Undo puts a proposal back before anything is sent");
      // Keyboard: j moves to the first row, a accepts it, Ctrl+Z undoes.
      await page.locator("#page-title").focus();
      await page.keyboard.press("j");
      const focused = await page.evaluate(
        () => document.activeElement?.dataset?.wsRow,
      );
      assert.equal(focused, "A-1010");
      await page.keyboard.press("a");
      await page.locator(".ws-toast-undo").waitFor();
      await page.keyboard.press("Control+z");
      assert.equal(
        await page.locator('[data-ws-row="A-1010"] .ws-status').innerText(),
        "Waiting for answer",
      );
      checks.push("j / a / Ctrl+Z work on My day");
      // Bulk accept and let it commit after 10 s.
      await page.getByRole("button", { name: "Select all" }).click();
      await page.getByRole("button", { name: /Accept selected \(3\)/ }).click();
      await page.waitForTimeout(11500);
      await page.waitForFunction(
        () => !document.querySelector("#ws-day-proposals [data-ws-row]"),
        null,
        { polling: 200 },
      );
      const left = await page
        .locator("#ws-day-proposals [data-ws-row]")
        .count();
      assert.equal(left, 0, "bulk accept cleared the proposals");
      checks.push("Bulk accept commits after 10 s and empties the queue");
      allErrors.push(...errors.map((e) => "interactions: " + e));
      await context.close();
    }
    {
      // 30 s poll: a WhatsApp reply shows as "Changed by …, Reload".
      const { page, context, errors } = await open(browser, {
        width: 1440,
        as: "u-uh-ban",
        hash: "#ws/action/A-1005",
      });
      await devPost("/__dev/comment", {
        actionId: "A-1005",
        by: "u-slm-ap",
        text: "29 of 41 closed now. The rest are call-backs booked for Wednesday.",
        channel: "whatsapp",
      });
      await page.clock.setFixedTime(new Date(NOW.getTime() + 40_000));
      await page.evaluate(() => window.OCTA_WS.pollNow());
      await page.locator(".ws-save-changed").waitFor();
      assert.match(
        await page.locator(".ws-save-changed").innerText(),
        /Changed by Arjun Pillai/,
      );
      await shot(page, "poll-changed-1440");
      shots.push("poll-changed-1440");
      await page.locator(".ws-save-changed button").click();
      await page.getByText("29 of 41 closed now").waitFor();
      checks.push(
        "A WhatsApp reply arrives on the poll; Reload shows it in the thread",
      );
      // Conflict: someone else changes the action between drawing and saving.
      await page.evaluate(() => {
        location.hash = "#ws/action/A-1015";
      });
      await ready(page);
      await devPost("/__dev/comment", {
        actionId: "A-1015",
        by: "u-ch",
        text: "Moved the review to Friday.",
        channel: "whatsapp",
      });
      await page.locator('[data-ws-op="start"]').click();
      await page.locator(".ws-toast-undo button").waitFor();
      await page.waitForTimeout(10800);
      await page.locator(".ws-toast.ws-tone-red").waitFor();
      assert.match(
        await page.locator(".ws-toast.ws-tone-red").innerText(),
        /Changed by Sunita Varma/,
      );
      checks.push("A stale version is refused and says who changed it");
      allErrors.push(...errors.map((e) => "poll: " + e));
      await context.close();
    }
    {
      // Leaving through a Command Center tab hides the workspace and restores the filters.
      const { page, context, errors } = await open(browser, {
        width: 1440,
        as: "u-admin",
        hash: "#ws/day",
      });
      await page.locator(".nav-btn[data-view=compliance]").click();
      await page.waitForFunction(
        () =>
          !document.body.classList.contains("ws-on") &&
          document.querySelector("#view-compliance.on"),
        null,
        { polling: 200 },
      );
      assert(!(await page.locator("#view-ws").isVisible()));
      assert(await page.locator("#gfilters").isVisible());
      await page.locator(".ws-nav-btn").click();
      await ready(page);
      checks.push("The Actions tab and the Command Center tabs switch cleanly");
      allErrors.push(...errors.map((e) => "shell: " + e));
      await context.close();
    }

    // --- am-journey-ui --- approve then launch; pause; raise from a monitoring prompt
    {
      const { page, context, errors } = await open(browser, {
        width: 1440,
        as: "u-mkt",
        hash: "#ws/journey/J-0002/approve",
      });
      const preview = page.getByRole("button", { name: "Preview approval" });
      assert(await preview.isDisabled(), "approval needs the consent box");
      await page.getByLabel(/I confirm that consent/).check();
      await preview.click();
      await page
        .locator("dialog[open]")
        .getByRole("button", { name: "Approve" })
        .click();
      await page.locator(".ws-toast").filter({ hasText: "Approved" }).waitFor();
      await ready(page);
      await page
        .getByText(/Approved by Priya Nair/)
        .first()
        .waitFor();
      assert(
        !(await page.locator('#view-ws [data-ws-op="launch"]').isDisabled()),
        "launch is on once approved",
      );
      checks.push(
        "Approval: consent box, preview, confirm; Launch turns on with a current approval",
      );
      allErrors.push(...errors.map((e) => "journey-approve-flow: " + e));
      await context.close();
    }
    {
      const { page, context, errors } = await open(browser, {
        width: 1440,
        as: "u-uh-ban",
        hash: "#ws/journey/J-0002",
      });
      assert(
        await page.locator('#view-ws [data-ws-op="launch"]').isDisabled(),
        "no approval, no launch",
      );
      assert.match(
        await page.locator("#ws-j-launch-why").innerText(),
        /until marketing approves/,
      );
      await page.evaluate(() => {
        location.hash = "#ws/journey/J-0001";
      });
      await ready(page);
      await page.locator('[data-ws-op="pause"]').click();
      await page
        .locator("dialog[open]")
        .getByRole("button", { name: "Pause" })
        .click();
      await page.locator(".ws-toast").filter({ hasText: "Paused" }).waitFor();
      await ready(page);
      await page.locator('.ws-jhead [data-status="paused"]').waitFor();
      checks.push(
        "Launch is off without approval; Pause previews, confirms and shows Paused",
      );
      await page.getByRole("button", { name: "Non-responders" }).click();
      await page
        .locator(".ws-jprops")
        .getByRole("button", { name: "Raise as action" })
        .first()
        .click();
      await page
        .locator("dialog[open]")
        .getByRole("button", { name: "Preview" })
        .click();
      await page
        .locator("dialog[open]")
        .getByRole("button", { name: "Raise action" })
        .click();
      await page
        .locator(".ws-toast")
        .filter({ hasText: /Raised A-2\d+/ })
        .waitFor();
      checks.push(
        "A monitoring prompt's action is raised into the ledger by preview and confirm",
      );
      const text = await page.locator("#view-ws").innerText();
      assert(!/SYN\d{6}/.test(text), "no patient id on the journey page");
      allErrors.push(...errors.map((e) => "journey-flows: " + e));
      await context.close();
    }
    // --- end am-journey-ui ---
    const violations = axeResults.filter((r) => r.violations.length);
    const report = {
      screenshots: shots.map((s) => path.join(out, s + ".png")),
      axe: {
        pagesChecked: axeResults.length,
        withViolations: violations,
      },
      checks,
      errors: allErrors,
    };
    fs.writeFileSync(
      path.join(out, "ws-check.json"),
      JSON.stringify(report, null, 2),
    );
    console.log(
      JSON.stringify({ ...report, screenshots: shots.length }, null, 2),
    );
    assert.deepEqual(allErrors, []);
    assert.deepEqual(violations, []);
  } finally {
    await browser.close();
    server.close();
    dev?.child.kill();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
