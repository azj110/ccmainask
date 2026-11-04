/* Fixture-only regression; installed regular Google Chrome, never a live API. */
const { chromium } = require("@playwright/test");
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  assert = require("node:assert/strict");
(async () => {
  const root = path.resolve(__dirname, "../../apps/web/public");
  const name = `D'Souza "A&B" – 李`,
    attack = `x');globalThis.octaInjected=1;//" onmouseover="globalThis.octaInjected=2`;
  const original = JSON.parse(
    fs.readFileSync(path.join(__dirname, "fixture.json"), "utf8"),
  );
  const rename = (v) =>
    typeof v === "string"
      ? v
          .replaceAll("Contract test unit", name)
          .replaceAll("Contract cluster", name + " cluster")
      : Array.isArray(v)
        ? v.map(rename)
        : v && typeof v === "object"
          ? Object.fromEntries(
              Object.entries(v).map(([k, x]) => [rename(k), rename(x)]),
            )
          : v;
  const fixture = rename(original);
  fixture.db.compliance.depts = [
    [name, 100, 50],
    [attack, 100, 50],
  ];
  fixture.db.compliance.deptDoctors = {
    [name]: [[name, 100, 50]],
    [attack]: [[attack, 100, 50]],
  };
  fixture.db.compliance.coordinators = [[name, name, name, 100, 50]];
  fixture.metricOwners.capture = {
    name,
    role: name,
    title: name,
    email: "quoted@example.test",
    scope: name,
  };
  fixture.settings.users = [{ name, role: name, units: name, pages: name }];
  fixture.settings.octaConvViews = { [name]: [0, 1] };
  fixture.reports.momHeaders = [name, attack];
  fixture.reports.momData = [[name, attack]];
  let response = fixture;
  const server = http
    .createServer((req, res) => {
      const name = path.basename(req.url.split("?")[0]);
      try {
        res.setHeader(
          "Content-Type",
          name.endsWith(".js")
            ? "application/javascript"
            : name.endsWith(".css")
              ? "text/css"
              : "text/html",
        );
        res.end(
          fs.readFileSync(
            path.join(root, name === "v21.html" ? "assets" : "octa", name),
          ),
        );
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
    }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (r) =>
    new URL(r.request().url()).hostname === "127.0.0.1"
      ? r.continue()
      : r.abort(),
  );
  await page.route("**/uat/auth/**", (r) =>
    r.fulfill({ json: { principal: { displayName: name, roleId: "admin" } } }),
  );
  await page.route("**/uat/api/octa/**", (r) => {
    const p = new URL(r.request().url()).pathname;
    assert.equal(
      r.request().method(),
      "GET",
      "No mutation or real send permitted in this test",
    );
    if (p.endsWith("/me"))
      return r.fulfill({
        json: {
          displayName: name,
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
            "pipeline",
            "slm",
            "advised",
            "reports",
            "settings",
            "cluster",
            "group",
          ],
          landing: "command-center",
          units: [{ key: "test-unit", label: name }],
        },
      });
    if (p.endsWith("/payload")) return r.fulfill({ json: response });
    if (p.includes("/settings/"))
      return r.fulfill({ json: { version: 0, value: null } });
    return r.fulfill({ json: { rows: [] } });
  });
  try {
    await page.goto(
      `http://127.0.0.1:${server.address().port}/uat/assets/v21.html`,
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector("#view-command")
          ?.textContent.includes("unit vitals") ||
        document
          .querySelector("[role=status]")
          ?.textContent.includes("unavailable"),
    );
    assert.equal(
      await page.locator("[role=status]").textContent(),
      "",
      "Quoted names must boot, not fail the legacy payload gate",
    );
    assert.equal(await page.locator(".unit-scope-name").textContent(), name);
    for (const v of [
      "compliance",
      "conversion",
      "pipeline",
      "slm",
      "advised",
      "reports",
      "settings",
      "cluster",
      "group",
    ])
      await page.evaluate((v) => go(v), v);
    await page.evaluate(() => go("compliance"));
    // Locate by rendered text rather than a selector assembled from a name.
    const compRows = page.locator("#view-compliance tr.matrix-row");
    await compRows.filter({ hasText: name }).first().click();
    await compRows.filter({ hasText: attack }).first().click();
    await page.evaluate(() => openOwnerModal("capture"));
    assert.equal(await page.locator(".own-name").textContent(), name);
    await page.evaluate(() =>
      document.getElementById("modal-veil").classList.remove("on"),
    );
    await page.evaluate(() => go("settings"));
    assert.equal(await page.locator("#own-name-capture").inputValue(), name);
    await page.evaluate(() => go("conversion"));
    assert.equal(
      await page.locator("#conv-tpl-sel option").last().getAttribute("value"),
      name,
    );
    // Every repaired dynamic handler must receive the exact identity, never executable source.
    const actions = await page.evaluate(
      ({ name, attack }) => {
        const calls = [];
        const intercept = (key) => {
          const saved = window[key];
          window[key] = (...args) => calls.push([key, args[0]]);
          return () => (window[key] = saved);
        };
        const restore = [
          "drillUnit",
          "drillUnitMetric",
          "openStaleDrill",
          "emailAllHco",
          "setActiveCluster",
          "toggleAllDept",
          "toggleLostSel",
          "toggleOppDept",
          "toggleAdvDept",
          "selectAdvisedService",
        ].map(intercept);
        go("cluster");
        for (const selector of [
          ".cluster-picker button",
          ".mx-unit-row",
          "#league-body .unit-link",
          "#league-body .stale-link",
          ".league-actions button",
        ])
          document.querySelector("#view-cluster " + selector)?.click();
        const savedRows = allDeptsOpp,
          savedDocs = deptNonComplianceDoctors;
        allDeptsOpp = () => [
          { name: attack, pct: 50, gap: 45, rxPerDay: 1, oppCr: 1 },
        ];
        deptNonComplianceDoctors = () => [
          { name: attack, ratio: 50, missed: 1 },
        ];
        renderAllDeptsModal();
        document.querySelector("#m-body .ad-click").click();
        const extra = document.createElement("div");
        extra.innerHTML =
          '<div id="capgap-host"></div><table id="tbl-adv-dept"><tbody></tbody></table>';
        document.body.append(extra);
        const savedOpp = oppRows;
        oppRows = allDeptsOpp;
        renderCapGapBody();
        extra.querySelector(".oc-toggle").click();
        oppRows = savedOpp;
        ADVISED_DETAIL["quoted-test"] = {
          deptDoc: [[attack, name, 100, 50, 50, 50, 50]],
        };
        fillAdvDeptTable("quoted-test");
        extra.querySelector(".matrix-row").click();
        delete ADVISED_DETAIL["quoted-test"];
        extra.remove();
        LOSTLEAD_ROWS = [{ uhid: attack, age: 1, est: 1 }];
        renderLostModal();
        document.querySelector("#m-body tbody input").click();
        LOSTLEAD_ROWS = null;
        allDeptsOpp = savedRows;
        deptNonComplianceDoctors = savedDocs;
        const services = ADVISED_SERVICES;
        ADVISED_SERVICES = [
          { id: attack, label: name, series: [], unit: "%", target: null },
        ];
        renderAdvised();
        document.querySelector("#adv-service-cards .adv-svc").click();
        ADVISED_SERVICES = services;
        restore.forEach((fn) => fn());
        return calls;
      },
      { name, attack },
    );
    for (const key of [
      "drillUnit",
      "drillUnitMetric",
      "openStaleDrill",
      "emailAllHco",
    ])
      assert(
        actions.some(
          ([k, v]) =>
            k === key && v === name + (key === "emailAllHco" ? " cluster" : ""),
        ),
        key + " identity round trip",
      );
    assert(
      actions.some(
        ([k, v]) => k === "setActiveCluster" && v === name + " cluster",
      ),
    );
    for (const key of [
      "toggleAllDept",
      "toggleOppDept",
      "toggleAdvDept",
      "toggleLostSel",
    ])
      assert(
        actions.some(([k, v]) => k === key && v === attack),
        key + " hostile identity round trip",
      );
    assert(
      actions.some(([k, v]) => k === "selectAdvisedService" && v === attack),
    );
    // Account-store values bypass the payload gate: verify their attribute/text sinks independently.
    const stored = await page.evaluate((attack) => {
      go("conversion");
      octaStoreCache.set("octaConvViews", JSON.stringify({ [attack]: [1] }));
      refreshConvTemplateSel();
      const option = document.querySelector("#conv-tpl-sel").lastElementChild;
      const result = { value: option.value, text: option.textContent };
      DB.pipeline.vol = "(globalThis.octaInjected=4)";
      DB.pipeline.stale.count = "(globalThis.octaInjected=5)";
      DB.pipeline.valueLacs = attack;
      const save = openPipeDetail;
      openPipeDetail = () => {};
      renderPipeline();
      document
        .querySelectorAll("#view-pipeline .ucard.clickable")
        .forEach((e) => e.click());
      openPipeDetail = save;
      go("settings");
      STATUS_BANDS.on = attack;
      DIAG_CFG.share = attack;
      EXC_STATE.compliance.thr = attack;
      renderSettings();
      for (const id of ["sb-on", "dg-share", "exc-thr-compliance"]) {
        const el = document.getElementById(id);
        if (el.value !== attack || el.hasAttribute("onmouseover"))
          throw Error("Unsafe setting attribute " + id);
      }
      return result;
    }, attack);
    assert.deepEqual(stored, { value: attack, text: "View: " + attack });
    assert.equal(await page.evaluate(() => globalThis.octaInjected), undefined);
    // Exercise shared sinks directly with markup too; runtime still rejects markup in unaudited legacy paths.
    const hostile = `<img src=x onerror="globalThis.octaInjected=3"> & ' \\ \` 李`;
    const result = await page.evaluate(
      ({ hostile, name }) => {
        METRIC_OWNERS.capture = {
          name: hostile,
          role: hostile,
          title: hostile,
          email: hostile,
          scope: hostile,
        };
        openOwnerModal("capture");
        const ownerText = document.querySelector(".own-name").textContent;
        const ownerImages = document.querySelectorAll("#m-body img").length;
        const host = document.createElement("div");
        host.innerHTML = tableHTML(["Header"], [[hostile, mono(hostile)]]);
        const tableText = host.querySelector("td").textContent;
        METRIC_OWNERS.capture.name = name;
        return {
          ownerText,
          ownerImages,
          tableText,
          tableImages: host.querySelectorAll("img").length,
        };
      },
      { hostile, name },
    );
    assert.deepEqual(result, {
      ownerText: hostile,
      ownerImages: 0,
      tableText: hostile,
      tableImages: 0,
    });
    assert.equal(await page.evaluate(() => globalThis.octaInjected), undefined);
    // Markup-bearing legacy fields remain rejected, including on refetch; no silent identity rewriting.
    response = structuredClone(fixture);
    response.scope.homeUnit = "<img src=x onerror=alert(1)>";
    await page.evaluate(() => OCTA_RENDER.refetch().catch(() => {}));
    assert.match(
      await page.locator("[role=status]").textContent(),
      /Unsafe legacy template/,
    );
    assert.equal(await page.locator(".view img").count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      "PASS: quoted/ampersand/Unicode boot, all views, department handlers, owner/settings/template identity, hostile markup inert in repaired sinks, residual gate fail-closed",
    );
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
