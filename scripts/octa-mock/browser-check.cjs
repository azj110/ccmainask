const { chromium } = require("@playwright/test");
const fs = require("fs"),
  assert = require("assert"),
  http = require("http");
(async () => {
  const path = require("path");
  const root = path.resolve(__dirname, "../../apps/web/public/octa");
  const out = process.env.OCTA_EVIDENCE_DIR;
  if (!out) throw Error("OCTA_EVIDENCE_DIR is required");
  fs.mkdirSync(out, { recursive: true });
  const fixture = JSON.parse(
    fs.readFileSync(require("path").join(__dirname, "fixture.json")),
  );
  const server = http
    .createServer((req, res) => {
      const name = req.url.split("/").at(-1);
      const path =
        name === "v21.html" ? root + "/../assets/v21.html" : root + "/" + name;
      try {
        res.setHeader(
          "Content-Type",
          name.endsWith(".js")
            ? "application/javascript"
            : name.endsWith(".css")
              ? "text/css"
              : "text/html",
        );
        res.end(fs.readFileSync(path));
      } catch {
        res.writeHead(404).end();
      }
    })
    .listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : { channel: "chrome" }),
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const errors = [],
    requests = [],
    writes = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let expired = false,
    version = 0,
    value = null;
  const reports = [];
  await page.route("**/uat/auth/**", (route) =>
    route.fulfill({
      status: expired ? 401 : 200,
      json: { principal: { displayName: "UI test", roleId: "admin" } },
    }),
  );
  await page.route("**/uat/api/octa/**", (route) => {
    const req = route.request(),
      url = new URL(req.url());
    requests.push(url.pathname + url.search);
    if (expired)
      return route.fulfill({ status: 401, json: { error: "unauthorized" } });
    if (req.method() !== "GET")
      writes.push({
        url: url.pathname,
        body: req.postDataJSON(),
        csrf: req.headers()["x-aster-csrf"],
      });
    if (url.pathname.endsWith("/me"))
      return route.fulfill({
        json: {
          displayName: "UI test",
          profile: {
            role: "admin",
            patientDetail: true,
            exportAndEmail: true,
            admin: true,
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
            "doctor",
          ],
          landing: "command-center",
          units: [{ key: "test-unit", label: "Contract test unit" }],
        },
      });
    if (url.pathname.endsWith("/payload"))
      return route.fulfill({ json: fixture });
    if (url.pathname.includes("/settings/")) {
      if (req.method() === "PUT") {
        version++;
        value = req.postDataJSON().value;
      }
      return route.fulfill({
        json: { key: url.pathname.split("/").at(-1), version, value },
      });
    }
    if (url.pathname.includes("/drill/"))
      return route.fulfill({
        json: {
          columns: ["ID", "Status"],
          rows: [[url.searchParams.get("page"), "Test"]],
          status: "partial",
          page: Number(url.searchParams.get("page")),
          pageSize: 100,
          hasMore: url.searchParams.get("page") === "1",
        },
      });
    if (url.pathname.endsWith("/reports")) {
      if (req.method() === "POST") {
        const report = { ...req.postDataJSON(), id: "test-report-001" };
        reports.push(report);
        return route.fulfill({ status: 201, json: { report } });
      }
      return route.fulfill({ json: { reports } });
    }
    if (url.pathname.endsWith("/doctor"))
      return route.fulfill({
        json: {
          name: "Own doctor",
          status: "partial",
          units: [
            {
              name: "Contract test unit",
              metrics: { D1: { value: 12, status: "partial" } },
            },
          ],
        },
      });
    return route.fulfill({ status: 204 });
  });
  try {
    await page.goto(
      "http://127.0.0.1:" + server.address().port + "/uat/assets/v21.html",
    );
    await page.waitForFunction(
      () =>
        window.OCTA_RENDER &&
        document.querySelector("#view-command")?.textContent.includes("56"),
      { timeout: 15000 },
    );
    console.log("BOOT", await page.locator("[role=status]").textContent());
    await page.screenshot({ path: out + "/command.png", fullPage: true });
    await page.evaluate(() => OCTA_RENDER.refetch());
    assert(requests.filter((x) => x.includes("/payload")).length === 2);
    await page.evaluate(() => OCTA.store.setItem("octaConvViews", "[]"));
    assert.equal(writes.at(-1).csrf, "governed-mutation");
    await page.evaluate(() => OCTA.drill("recon"));
    await page.getByRole("button", { name: "Load more" }).click();
    await page.waitForFunction(
      () => document.querySelectorAll("dialog tbody tr").length === 2,
    );
    assert(
      requests
        .filter((x) => x.includes("/drill/"))
        .every(
          (x) => x.includes("from=2026-11-01") && x.includes("to=2026-11-02"),
        ),
    );
    assert.equal(await page.locator("dialog tbody tr").count(), 2);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.evaluate(() => OCTA.compose());
    assert(
      await page.getByRole("button", { name: "Send", exact: true }).isVisible(),
    );
    await page.screenshot({ path: out + "/composer.png" });
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.evaluate(() => go("doctor", { name: "Own doctor" }));
    assert(await page.getByRole("heading", { name: "Own doctor" }).isVisible());
    await page.evaluate(() => OCTA.reports());
    await page.getByLabel("Report name").fill("UI contract report");
    await page
      .getByRole("button", { name: "Save current report configuration" })
      .click();
    await page.getByText("Saved and verified", { exact: true }).waitFor();
    assert.equal(reports.length, 1);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    expired = true;
    await page.evaluate(() => OCTA.request("/api/octa/me").catch(() => {}));
    assert(await page.locator("#octa-login").isVisible());
    assert.equal(
      await page
        .locator(".view")
        .innerText()
        .catch(() => ""),
      "",
    );
    console.log(
      JSON.stringify(
        {
          errors,
          requests,
          writes,
          screenshots: [out + "/command.png", out + "/composer.png"],
        },
        null,
        2,
      ),
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
