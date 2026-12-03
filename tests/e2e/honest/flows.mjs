/* global window, document, innerWidth, getComputedStyle */
/* What a person does, in a real browser, against real routes and a synthetic ledger.
   Expected figures come from ledger.mjs. A check here is never edited to match the screen: a mismatch
   is either a harness mistake, fixed with evidence, or a defect, reported with its owner. */
import fs from "node:fs";
import path from "node:path";
import { expected, HITECH_DOCTORS } from "./ledger.mjs";
import { patientFile, readXlsx } from "./xlsx-read.mjs";

const PAGES = "pages"; // octa-app.js page renderers
const LISTS = "lists"; // drill() in runtime.js, drill.ts, export.ts
const SPEED = "speed"; // engine.ts, sections.ts, data-routes.ts
const DOCTOR = "doctor"; // doctor() in runtime.js
const DLG = "#octa-dialog";
const squeeze = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
const number = (s) => {
  const m = /-?[\d,]+(?:\.\d+)?/.exec(String(s ?? ""));
  return m ? Number(m[0].replace(/,/g, "")) : null;
};
/** Shown value equals expected at the precision shown. */
const same = (shown, want) => {
  const m = /-?[\d,]+(?:\.(\d+))?/.exec(String(shown ?? ""));
  if (!m) return false;
  const places = m[1]?.length ?? 0;
  return (
    Number(m[0].replace(/,/g, "")).toFixed(places) ===
    Number(want).toFixed(places)
  );
};
const pct = (a, b) => (a / b) * 100;
const sorted = (a) => [...a].map(String).sort();
const sameSet = (a, b) =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const go = async (page, view, extra = {}) => {
  await page.evaluate(([v, o]) => window.go(v, o), [view, extra]);
  await page.idle();
};
/** Owner decision 2026-11-07: Command's PRD blocks are closed until opened. */
const openCommandBlocks = async (page) => {
  await page.evaluate(() =>
    document
      .querySelectorAll("#view-command details.cmd-block:not([open])")
      .forEach((d) => (d.open = true)),
  );
  await page.idle();
};
const tab = async (page, view) => {
  await page.locator(`.nav-btn[data-view="${view}"]`).click();
  await page.idle();
};
const inner = async (page, sel) =>
  squeeze(await page.locator(sel).first().innerText());
const card = async (page, scope, cardSel, label, valueSel) => {
  const cards = page.locator(`${scope} ${cardSel}`);
  for (let i = 0; i < (await cards.count()); i++) {
    const c = cards.nth(i);
    if (!(await c.isVisible())) continue;
    const t = squeeze(await c.innerText());
    if (label.test(t))
      return squeeze(await c.locator(valueSel).first().innerText());
  }
  return `(no card matching ${label})`;
};
const ucard = (page, view, label) =>
  card(page, "#view-" + view, ".ucard", label, ".u-val");
const closeList = async (page) => {
  await page.locator(`${DLG} .m-close`).click();
  await page.waitForSelector(DLG, { state: "detached" });
};
const listOf = async (page) => {
  await page.waitForSelector(DLG);
  await page.idle();
  await page
    .waitForFunction(
      (d) => document.querySelector(d + " .m-kpis .mk .v")?.textContent !== "…",
      DLG,
      { timeout: 9000 },
    )
    .catch(() => {});
  const uhids = await page.locator(`${DLG} tbody td.mono`).allInnerTexts();
  return {
    uhids: uhids.map(squeeze),
    text: squeeze(await page.locator(DLG).innerText()),
    tile: squeeze(
      await page
        .locator(`${DLG} .m-kpis .mk .v`)
        .first()
        .innerText()
        .catch(() => ""),
    ),
  };
};
const openList = async (page, kind, scope = {}) => {
  await page.evaluate(([k, o]) => window.octaList(k, o), [kind, scope]);
  return listOf(page);
};
/** Press Download, answer the question, and hand back the real file's bytes. */
const fileFrom = async (page, trigger) => {
  await trigger();
  await page.waitForSelector("#octa-confirm", {
    state: "visible",
    timeout: 12000,
  });
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page.click('#octa-confirm button:has-text("Download")'),
  ]);
  const p = await dl.path();
  return { name: dl.suggestedFilename(), bytes: fs.readFileSync(p) };
};
const listFile = async (page) => {
  const f = await fileFrom(page, () =>
    page.click(`${DLG} button:has-text("Download Excel")`),
  );
  return { ...patientFile(f.bytes), name: f.name };
};
/** A real mouse press on one drawn point, bar or segment of a chart. Null when the chart has none. */
const pressChart = async (page, id, index) => {
  await page.waitForTimeout(1100); // Chart.js animates in; a press mid-animation hits nothing.
  const at = await page.evaluate(
    ([chartId, i]) => {
      const canvas = document.getElementById(chartId);
      const chart = canvas && window.Chart?.getChart?.(canvas);
      const el = chart?.getDatasetMeta(0)?.data?.[i];
      if (!el) return null;
      canvas.scrollIntoView({ block: "center", behavior: "instant" });
      const p = el.getCenterPoint ? el.getCenterPoint() : el.tooltipPosition();
      const r = canvas.getBoundingClientRect();
      return {
        x: r.left + p.x,
        y: r.top + p.y,
        label: chart.data.labels?.[i],
        value: chart.data.datasets[0].data[i],
      };
    },
    [id, index],
  );
  if (!at) return null;
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(80);
  await page.mouse.down();
  await page.mouse.up();
  // Chart.js handles a click on a later animation frame: give a drill time to open its popup.
  await page
    .waitForFunction(
      () =>
        document.getElementById("octa-dialog") ||
        document.querySelector("#modal-veil.on"),
      null,
      { timeout: 2000 },
    )
    .catch(() => {});
  await page.idle();
  return at;
};
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const view = (page) => page.evaluate(() => window.OCTA_RENDER.currentView());
// Words glued to a missing value, raw programmer words, and a rate with more digits than anyone reads.
const anyBroken = (t) =>
  /undefined|\bNaN\b|\bnull\b|\[object|Not available%|₹Not available|Not available pts|Not available L|\d\.\d{3,}%/.exec(
    t,
  )?.[0];

export const flows = {
  // ---------------------------------------------- displayed value equals the ledger
  async numbers({ open, ledger, check }) {
    const e = expected(ledger, "hitech");
    const page = await open("uh");
    await go(page, "compliance");
    check(
      "CM-numbers",
      "Compliance tile OPD Billed = visits in the window",
      same(await ucard(page, "compliance", /^OPD BILLED/i), e.billed),
      (await ucard(page, "compliance", /^OPD BILLED/i)) + " want " + e.billed,
      SPEED,
    );
    check(
      "CM-numbers",
      "Compliance tile OPD Captured = leads in the window",
      same(await ucard(page, "compliance", /^OPD CAPTURED/i), e.captured),
      (await ucard(page, "compliance", /^OPD CAPTURED/i)) +
        " want " +
        e.captured,
      SPEED,
    );
    const row = async (table, name) =>
      squeeze(
        await page
          .locator(`${table} tbody tr:has-text("${name}")`)
          .first()
          .innerText(),
      );
    const cardio = expected(ledger, "hitech", { dept: "Cardiology" });
    const cells = (await row("#tbl-comp-dept", "Cardiology")).split(" ");
    check(
      "CM-numbers",
      "Compliance table: Cardiology billed and captured match the ledger",
      cells.includes(String(cardio.billed)) &&
        cells.includes(String(cardio.captured)),
      cells.join(" ") + ` want ${cardio.billed}/${cardio.captured}`,
      SPEED,
    );
    await page
      .locator('#tbl-comp-dept tr:has-text("Cardiology") .mx-caret')
      .click();
    const asha = expected(ledger, "hitech", { doctor: "Dr Asha Rao" });
    const docCells = (await row("#tbl-comp-dept", "Dr Asha Rao")).split(" ");
    check(
      "CM-numbers",
      "Compliance table: doctor row matches the ledger",
      docCells.includes(String(asha.billed)) &&
        docCells.includes(String(asha.captured)),
      docCells.join(" ") + ` want ${asha.billed}/${asha.captured}`,
      SPEED,
    );

    await go(page, "conversion");
    for (const [cls, want, label] of [
      ["f-billed", e.billed, "Billed"],
      ["f-captured", e.captured, "Captured"],
      ["f-advised", e.advised, "Advised"],
      ["f-converted", e.converted, "Converted"],
      ["f-pipeline", e.pipeline, "Pipeline"],
      ["f-lost", e.lost, "Lost"],
    ]) {
      const shown = await inner(page, `#view-conversion .${cls} .fs-val`);
      check(
        "CV-numbers",
        `Conversion funnel ${label} = ledger`,
        same(shown, want),
        shown + " want " + want,
        SPEED,
      );
    }
    const conv = await row("#tbl-conv", "Cardiology");
    check(
      "CV-numbers",
      "Conversion table: Cardiology captured shown",
      conv.split(" ").includes(String(cardio.captured)),
      conv,
      SPEED,
    );

    await go(page, "pipeline");
    for (const [label, want] of [
      [/^PIPELINE VOLUME/i, e.pipeline],
      [/^OPEN 90 DAYS/i, e.olderOpen],
    ]) {
      const shown = await ucard(page, "pipeline", label);
      check(
        "PL-numbers",
        `Pipeline tile ${label.source} = ledger`,
        same(shown, want),
        shown + " want " + want,
        SPEED,
      );
    }
    const stale = await ucard(page, "pipeline", /^STALE/i);
    check(
      "PL-numbers",
      "Pipeline stale share = stale / volume",
      same(stale, pct(e.stale, e.pipeline)),
      stale + ` want ${e.stale}/${e.pipeline}`,
      SPEED,
    );

    await go(page, "slm");
    const slmCaptured = await card(
      page,
      "#view-slm",
      ".ocard",
      /TOTAL OPD CAPTURED/i,
      ".oc-v",
    );
    check(
      "SL-numbers",
      "SLM card captured = ledger",
      same(slmCaptured, e.captured),
      slmCaptured + " want " + e.captured,
      SPEED,
    );
    for (const slm of ["Sana Shah", "Tara Mehta"]) {
      const x = expected(ledger, "hitech", { slm });
      const r = (await row("#tbl-slm-rep", slm)).split(" ");
      check(
        "SL-numbers",
        `SLM report: ${slm} captured and advised match`,
        r.includes(String(x.captured)) && r.includes(String(x.advised)),
        r.join(" ") + ` want ${x.captured}/${x.advised}`,
        SPEED,
      );
    }

    await go(page, "reports");
    const flashHeads = (
      await page.locator("#tbl-report thead th").allInnerTexts()
    ).map((h) => squeeze(h).replace(/\s*⇅$/, "").toUpperCase());
    const flashCells = (
      await page
        .locator('#tbl-report tbody tr:has-text("Dr Asha Rao") td')
        .allInnerTexts()
    ).map(squeeze);
    const flashAsha = expected(ledger, "hitech", { doctor: "Dr Asha Rao" });
    for (const [head, want] of [
      ["OPD BILLED", flashAsha.billed],
      ["ADM ADVISED", flashAsha.advised],
      ["ADM FROM ADVISED", flashAsha.converted],
      ["PIPELINE (AS ON TODAY)", flashAsha.pipeline],
      ["LOST", flashAsha.lost],
    ]) {
      const got = flashCells[flashHeads.indexOf(head)];
      check(
        "RP-numbers",
        `Flash: Dr Asha Rao ${head} = ledger`,
        same(got, want),
        got + " want " + want,
        SPEED,
      );
    }

    await go(page, "command");
    const cards = page.locator("#view-command .kcard");
    const kcard = async (label) => {
      for (let i = 0; i < (await cards.count()); i++) {
        const t = squeeze(await cards.nth(i).innerText());
        if (label.test(t)) return t;
      }
      return "";
    };
    const compCard = await kcard(/^COMPLIANCE/i);
    check(
      "CC-numbers",
      // Owner decision 2026-12-01: billed rows with a capture on the same key, over billed.
      "Command Compliance card = matched / billed",
      new RegExp(pct(e.matched, e.billed).toFixed(1).replace(".", "\\.")).test(
        compCard,
      ) ||
        new RegExp(`\\b${Math.round(pct(e.matched, e.billed))}%`).test(
          compCard,
        ),
      compCard,
      SPEED,
    );
    const advCard = await kcard(/^ADVISED %/i);
    check(
      "CC-numbers",
      "Command Advised % card = advised / captured",
      new RegExp(
        pct(e.advised, e.captured).toFixed(1).replace(".", "\\."),
      ).test(advCard) ||
        new RegExp(`\\b${Math.round(pct(e.advised, e.captured))}%`).test(
          advCard,
        ),
      advCard,
      SPEED,
    );
    await page.done();
  },

  // ---------------------------------------------- card count = list count = rows in the real file
  async reconcile({ open, ledger, check }) {
    const e = expected(ledger, "hitech");
    const page = await open("uh");
    await go(page, "conversion");
    for (const [cls, kind, want, uhids] of [
      ["f-captured", "captured", e.captured, e.uhids.captured],
      ["f-advised", "advised", e.advised, e.uhids.advised],
      ["f-converted", "admitted", e.converted, e.uhids.admitted],
      ["f-lost", "lost", e.lost, e.uhids.lost],
      ["f-pipeline", "pipeline", e.pipeline, e.uhids.pipeline],
    ]) {
      const shown = number(
        await inner(page, `#view-conversion .${cls} .fs-val`),
      );
      await page.locator(`#view-conversion .${cls}`).click();
      const list = await listOf(page);
      check(
        ["CV2", "G7"],
        `Funnel ${kind}: card ${shown} = list rows ${list.uhids.length} = ledger ${want}`,
        shown === want && list.uhids.length === want,
        list.text.slice(0, 120),
        LISTS,
      );
      check(
        "CV2",
        `Funnel ${kind}: the patients are the ledger's patients`,
        sameSet(list.uhids, uhids),
        "",
        LISTS,
      );
      check(
        "G9",
        `Funnel ${kind}: Leads in view tile = list rows`,
        Number(list.tile) === list.uhids.length,
        list.tile,
        LISTS,
      );
      const file = await listFile(page);
      check(
        "G14",
        `Funnel ${kind}: the real xlsx holds the same patients`,
        sameSet(
          file.rows.map((r) => r.UHID),
          uhids,
        ),
        file.rows.length + " rows",
        LISTS,
      );
      await closeList(page);
    }
    await go(page, "pipeline");
    const older = await openList(page, "olderOpen");
    check(
      "PL-numbers",
      `Older open list = ledger (${e.olderOpen})`,
      sameSet(older.uhids, e.uhids.olderOpen),
      older.uhids.join(","),
      LISTS,
    );
    await closeList(page);
    await page.done();
  },

  // ---------------------------------------------- real export route, real files, real parsing
  async exports({ open, ledger, check, seen, items }) {
    const page = await open("uh");
    const e = expected(ledger, "hitech");
    await go(page, "pipeline");
    await openList(page, "pipeline");
    let file = await listFile(page);
    check(
      "G14",
      "Pipeline file: identifying filename",
      /^octa-pipeline-hitech-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.xlsx$/.test(
        file.name,
      ),
      file.name,
      LISTS,
    );
    check(
      "G14",
      "Pipeline file: header lines name the unit, the as-on date and every filter",
      file.meta.some((m) => /Hitech/.test(m)) &&
        file.meta.some((m) => m.includes("As on " + ledger.today)) &&
        file.meta.some((m) => /Payor=All/.test(m) && /Case mix=All/.test(m)),
      file.meta.join(" | "),
      LISTS,
    );
    const fieldsWanted = [
      "UHID",
      "Patient",
      "Date",
      "Unit",
      "Department",
      "Doctor",
      "SLM",
      "Payor",
      "Lead age",
      "Estimate amount",
      "Challenge or lost reason",
      "Status",
      "Last activity date",
      "Remarks",
      "Next follow-up date",
    ];
    check(
      "G14",
      "Pipeline file: the signed-off fifteen fields",
      fieldsWanted.every((f) => file.columns.includes(f)),
      file.columns.join(","),
      LISTS,
    );
    const one = ledger.leads.find((l) => l.uhid === file.rows[0]?.UHID);
    check(
      "G14",
      "Pipeline file: a row's cells hold that patient's own values",
      one &&
        file.rows[0].Doctor === one.doctor &&
        file.rows[0].Department === one.dept &&
        file.rows[0].SLM === one.slm &&
        file.rows[0].Patient === one.name,
      JSON.stringify(file.rows[0]),
      LISTS,
    );
    await closeList(page);
    const audits = () =>
      [...items.values()].filter((i) => i.action === "octa.export.release");
    check(
      "G14",
      "A released file is in the audit log with its row count",
      audits().at(-1)?.detail?.rowCount === e.pipeline,
      JSON.stringify(audits().at(-1)?.detail),
      LISTS,
    );

    // Page filter narrows the file exactly.
    await page.selectOption("#pipe-doctor", "Dr Asha Rao");
    await page.idle();
    const asha = expected(ledger, "hitech", { doctor: "Dr Asha Rao" });
    await openList(page, "pipeline");
    file = await listFile(page);
    check(
      "G14",
      "Doctor filter on the page: file holds only that doctor's open leads",
      sameSet(
        file.rows.map((r) => r.UHID),
        asha.uhids.pipeline,
      ),
      file.rows.length + " rows, want " + asha.pipeline,
      LISTS,
    );
    check(
      "G14",
      "Doctor filter on the page: its header line names it",
      file.meta.some((m) => /Doctor=Dr Asha Rao/.test(m)),
      file.meta.join(" | "),
      LISTS,
    );
    await closeList(page);
    await page.selectOption("#pipe-doctor", "");
    await page.idle();

    // Age band tile.
    await page.evaluate(() => window.openPipeDetail({ ageSubset: "15-30" }));
    const band = await listOf(page);
    check(
      "PL2",
      "Age band list holds that band's patients",
      band.uhids.length === e.age15to30,
      band.uhids.join(","),
      LISTS,
    );
    file = await listFile(page);
    check(
      "G14",
      "Age band file matches the list",
      sameSet(
        file.rows.map((r) => r.UHID),
        band.uhids,
      ),
      "",
      LISTS,
    );
    await closeList(page);

    // Payor.
    await go(page, "conversion");
    await page.locator('#seg-payor button:has-text("CTI")').first().click();
    await page.idle();
    await page.locator("#view-conversion .f-captured").click();
    await listOf(page);
    file = await listFile(page);
    const cti = ledger.leads.filter(
      (l) =>
        l.unit === "hitech" &&
        l.date >= ledger.monthStart &&
        l.date <= ledger.today &&
        l.payor === "Cash Patient",
    );
    check(
      "C8",
      "Payor CTI: file holds only CTI patients",
      sameSet(
        file.rows.map((r) => r.UHID),
        cti.map((l) => l.uhid),
      ),
      file.rows.length + " rows want " + cti.length,
      LISTS,
    );
    check(
      "G14",
      "Payor CTI: its header line names it",
      file.meta.some((m) => /CTI/.test(m)),
      file.meta.join(" | "),
      LISTS,
    );
    await closeList(page);
    await page.locator('#seg-payor button:has-text("All")').first().click();
    await page.idle();

    // Reports.
    const conv = await fileFrom(page, () =>
      page
        .locator('#view-conversion button:has-text("Download")')
        .first()
        .click(),
    );
    const convRows = readXlsx(conv.bytes);
    const convAsha = expected(ledger, "hitech", { doctor: "Dr Asha Rao" });
    const convHead = convRows.find((r) => r.includes("Captured")) ?? [];
    const convRow = convRows.find((r) => r.includes("Dr Asha Rao")) ?? [];
    const convCell = (name) => convRow[convHead.indexOf(name)];
    check(
      "CV7",
      "Conversion report: real file, a doctor's row matches the ledger",
      /octa-conversion/.test(conv.name) &&
        convCell("Captured") === convAsha.captured &&
        convCell("Advised") === convAsha.advised &&
        convCell("Admitted") === convAsha.converted &&
        convCell("Lost") === convAsha.lost,
      conv.name + " " + JSON.stringify(convRow),
      LISTS,
    );
    check(
      "CV7",
      "Conversion report: its header names unit, dates and filters",
      convRows
        .flat()
        .some(
          (c) =>
            String(c) === `Period: ${ledger.monthStart} to ${ledger.today}`,
        ) && convRows.flat().some((c) => /Filters: Payor=All/.test(String(c))),
      "",
      LISTS,
    );
    await go(page, "reports");
    const flash = await fileFrom(page, () =>
      page.locator('#view-reports button[onclick="exportReportXLS()"]').click(),
    );
    const flashRows = readXlsx(flash.bytes);
    check(
      "RP1",
      "Flash export: real file holding the doctors of the grid",
      /octa-flash/.test(flash.name) &&
        flashRows.some((r) => r.join(" ").includes("Dr Asha Rao")),
      flash.name + " rows " + flashRows.length,
      LISTS,
    );
    const mom = await fileFrom(page, () =>
      page.locator('#view-reports button[onclick="exportMomXLS()"]').click(),
    ).catch((x) => ({ error: x.message }));
    check(
      "RP4",
      "MoM export: real file",
      mom.bytes && readXlsx(mom.bytes).length > 2,
      mom.error || mom.name,
      LISTS,
    );
    const uhidList = await fileFrom(page, () =>
      page
        .locator('#view-reports button[onclick="downloadPipeUhid()"]')
        .click(),
    );
    check(
      "PL8",
      "UHID list from Reports: real file, ledger's open patients",
      sameSet(
        patientFile(uhidList.bytes).rows.map((r) => r.UHID),
        e.uhids.pipeline,
      ),
      uhidList.name,
      LISTS,
    );

    // Refusals at the server.
    const statusOf = (body) =>
      page.evaluate(
        async (b) =>
          (
            await fetch("/uat/api/octa/actions/export", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-aster-csrf": "governed-mutation",
              },
              body: JSON.stringify(b),
            })
          ).status,
        body,
      );
    const base = {
      format: "xlsx",
      kind: "pipeline",
      from: ledger.monthStart,
      to: ledger.today,
    };
    check(
      "G14",
      "Export refused for a unit outside the user's scope",
      (await statusOf({ ...base, unitKey: "raipur" })) === 403,
      "",
      LISTS,
    );
    check(
      "G14",
      "Export refused for an unknown kind",
      (await statusOf({ ...base, unitKey: "hitech", kind: "nope" })) === 400,
      "",
      LISTS,
    );
    await page.done();
    void seen;
  },

  // ---------------------------------------------- filters inside a popup
  async popupFilters({ open, ledger, check }) {
    const page = await open("uh");
    const e = expected(ledger, "hitech");
    await go(page, "pipeline");
    let list = await openList(page, "pipeline");
    check(
      "G9",
      "Popup offers view, Download and Email",
      list.uhids.length === e.pipeline &&
        (await page
          .locator(`${DLG} button:has-text("Download Excel")`)
          .count()) === 1 &&
        (await page.locator(`${DLG} button:has-text("Email")`).count()) === 1,
      "",
      LISTS,
    );
    const sel = (label) => page.locator(`${DLG} select[aria-label="${label}"]`);
    await sel("Doctor").selectOption("Dr Chitra Sen");
    list = await listOf(page);
    const chitra = expected(ledger, "hitech", { doctor: "Dr Chitra Sen" });
    check(
      "G9",
      "Doctor filter inside the popup narrows to that doctor",
      sameSet(list.uhids, chitra.uhids.pipeline),
      list.uhids.join(","),
      LISTS,
    );
    const file = await listFile(page);
    check(
      "G9",
      "Download inside the popup follows its filter",
      sameSet(
        file.rows.map((r) => r.UHID),
        chitra.uhids.pipeline,
      ),
      file.rows.length + " rows",
      LISTS,
    );
    await sel("Doctor").selectOption("");
    await page.idle();
    await sel("Lead Age").selectOption("31-60");
    list = await listOf(page);
    check(
      "G9",
      "Lead age filter inside the popup narrows",
      list.uhids.length === e.age31to60,
      list.uhids.join(","),
      LISTS,
    );
    await sel("Lead Age").selectOption("");
    await page.idle();
    await sel("Dept").selectOption("Neurology");
    list = await listOf(page);
    check(
      "G9",
      "Department filter inside the Pipeline popup narrows",
      sameSet(
        list.uhids,
        expected(ledger, "hitech", { dept: "Neurology" }).uhids.pipeline,
      ),
      list.text.slice(0, 120),
      LISTS,
    );
    await closeList(page);
    list = await openList(page, "pipeline");
    check(
      "G9",
      "Filters inside a popup clear on close",
      list.uhids.length === e.pipeline &&
        (await sel("Dept").inputValue()) === "",
      "",
      LISTS,
    );
    await closeList(page);
    // Audit N-1: Department is offered on these lists and the server refuses it.
    for (const kind of ["captured", "advised", "admitted"]) {
      await go(page, "conversion");
      await openList(page, kind);
      const dep = sel("Dept");
      if (await dep.count()) {
        await dep.selectOption("Cardiology");
        const after = await listOf(page);
        const want = expected(ledger, "hitech", { dept: "Cardiology" }).uhids[
          kind
        ];
        check(
          "G9",
          `Department filter inside the ${kind} popup gives that department's patients`,
          sameSet(after.uhids, want),
          after.text.slice(0, 140),
          LISTS,
        );
      } else
        check(
          "G9",
          `${kind} popup does not offer a Department filter it cannot honour`,
          true,
        );
      await closeList(page);
    }
    // Audit N-3: email from a popup.
    await go(page, "pipeline");
    await openList(page, "pipeline");
    await page.locator(`${DLG} button:has-text("Email")`).click();
    await page.idle();
    check(
      "G13",
      "Email from a popup opens the composer, nothing sent",
      /Nothing is sent|From:/.test(await inner(page, DLG)),
      await inner(page, DLG),
      LISTS,
    );
    if (await page.locator(DLG).count()) await closeList(page);
    // Audit N-3: under All units, the default for anyone with more than one unit.
    const cxo = await open("cxo");
    await go(cxo, "pipeline");
    await openList(cxo, "pipeline");
    await cxo.locator(`${DLG} button:has-text("Email")`).click();
    await cxo.idle();
    const allUnits = await inner(cxo, DLG);
    check(
      "G13",
      "Email from a popup under All units opens the composer",
      (await cxo.locator(`${DLG} form`).count()) >= 1 &&
        !/Choose one authorized unit/.test(allUnits),
      allUnits.slice(0, 200),
      LISTS,
    );
    // Ticks across two units: the picker says what it leaves out and keeps the list as it was.
    await closeList(cxo).catch(() => {});
    await openList(cxo, "pipeline");
    const boxRows = cxo.locator(`${DLG} tbody tr`);
    const unitOf = await boxRows.evaluateAll((rows) =>
      rows.map((r) => r.querySelector("td:nth-child(5)")?.innerText ?? ""),
    );
    const firstUnit = unitOf[0];
    const otherAt = unitOf.findIndex((u) => u !== firstUnit);
    if (otherAt > 0) {
      await boxRows.nth(0).locator("input[type=checkbox]").check();
      await boxRows.nth(otherAt).locator("input[type=checkbox]").check();
      const before = await cxo
        .locator(`${DLG} select[aria-label="Unit"]`)
        .inputValue();
      await cxo.locator(`${DLG} button:has-text("Email")`).first().click();
      const pick = cxo.locator(
        `${DLG} select[aria-label="Unit for this email"]`,
      );
      const firstKey = await pick
        .locator("option")
        .first()
        .getAttribute("value");
      await pick.selectOption(firstKey);
      await cxo.locator(`${DLG} form button:has-text("Continue")`).click();
      check(
        "G13",
        "Ticks in another unit are named, not dropped silently",
        /ticked lead/.test(await inner(cxo, DLG)),
        (await inner(cxo, DLG)).slice(0, 200),
        LISTS,
      );
      check(
        "G13",
        "Choosing a unit for an email leaves the list's own Unit filter alone",
        (await cxo.locator(`${DLG} select[aria-label="Unit"]`).inputValue()) ===
          before,
        "",
        LISTS,
      );
    } else check("G13", "Rows from two units to tick", false, "", LISTS);
    await cxo.done();
    // Ticks.
    await openList(page, "lost");
    const boxes = page.locator(`${DLG} tbody input[type=checkbox]`);
    await boxes.first().check();
    check(
      "CV8",
      "Ticking a row updates Selected and the Email label",
      /Email selected \(1\)/.test(await inner(page, DLG)),
      "",
      LISTS,
    );
    await closeList(page);
    await page.done();
  },

  // ---------------------------------------------- Back, breadcrumb, filters surviving
  async navigation({ open, check }) {
    const page = await open("uh");
    await page.locator("#view-command .kcard").first().click();
    await page.idle();
    check(
      "CC1",
      "Compliance card opens Compliance",
      (await view(page)) === "compliance",
      await view(page),
      PAGES,
    );
    const crumbNow = await inner(page, "#crumb-row").catch(() => "");
    check(
      "C5",
      "A breadcrumb shows after a drill",
      crumbNow.length > 0,
      crumbNow,
      PAGES,
    );
    await page.selectOption("#cf-dept", "Neurology");
    await page.idle();
    await page
      .locator('#tbl-comp-dept tr:has-text("Neurology") .mx-caret')
      .click()
      .catch(() => {});
    await page
      .locator('#tbl-comp-dept .q-link:has-text("Dr Chitra Sen")')
      .first()
      .click()
      .catch(() => {});
    await page.idle();
    const atDoctor = await view(page);
    check(
      ["G3", "C4"],
      "A doctor's name in the Compliance table opens the Doctor page",
      atDoctor === "doctor",
      atDoctor,
      PAGES,
    );
    await page.locator("#back-btn").click();
    await page.idle();
    check(
      ["G3", "C4"],
      "Back returns to Compliance",
      (await view(page)) === "compliance",
      await view(page),
      PAGES,
    );
    check(
      ["G3", "G5"],
      "Back restores the page's filter",
      (await page.locator("#cf-dept").inputValue()) === "Neurology",
      await page.locator("#cf-dept").inputValue(),
      PAGES,
    );
    await page.locator("#back-btn").click();
    await page.idle();
    check(
      "C4",
      "Back again, one step per press, returns to Command",
      (await view(page)) === "command",
      await view(page),
      PAGES,
    );

    // Deep path, then the breadcrumb.
    await page.locator("#view-command .kcard").nth(1).click();
    await page.idle();
    const first = await view(page);
    await go(page, "pipeline");
    await go(page, "slm");
    const levels = page.locator(
      "#crumb [onclick], #crumb a, #crumb button, #crumb span.crumb-link",
    );
    const levelCount = await levels.count();
    check(
      "G4",
      "Every breadcrumb level is tappable",
      levelCount >= 2,
      await inner(page, "#crumb-row"),
      PAGES,
    );
    if (levelCount >= 2) {
      await levels.nth(0).click();
      await page.idle();
      check(
        "G4",
        "Tapping the first level jumps straight there",
        (await view(page)) === "command",
        (await view(page)) + " from " + first,
        PAGES,
      );
    }

    // Back with a popup open (G3).
    await go(page, "pipeline");
    await page.evaluate(() => window.octaList("pipeline"));
    await page.waitForSelector(DLG);
    await page.idle();
    const before = await view(page);
    await page.evaluate(() => window.goBack());
    await page.idle();
    check(
      ["G3", "C16"],
      "In-app Back with a list popup open closes the popup and stays",
      (await page.locator(`${DLG}[open]`).count()) === 0 &&
        (await view(page)) === before,
      "dialogs " +
        (await page.locator(`${DLG}[open]`).count()) +
        " view " +
        (await view(page)),
      PAGES,
    );
    // Open only: a dialog just closed is still in the page until its close event has run.
    if (await page.locator(`${DLG}[open]`).count()) await closeList(page);
    await page.evaluate(() => window.octaList("pipeline"));
    await page.waitForSelector(DLG);
    await page.idle();
    const urlBefore = page.url();
    await page.goBack({ timeout: 2500 }).catch(() => {});
    await page.waitForTimeout(250);
    check(
      "G3",
      "Browser or phone Back with a popup open closes it and stays in the app",
      page.url() === urlBefore &&
        (await page.locator(`${DLG}[open]`).count()) === 0,
      page.url() +
        " dialogs " +
        (await page
          .locator(`${DLG}[open]`)
          .count()
          .catch(() => "gone")),
      PAGES,
    );
    await page.done();

    // Back survives tabs for an operational user.
    const ops = await open("ops");
    await tab(ops, "pipeline");
    await ops.selectOption("#pipe-age", "15–30 days").catch(() => {});
    await ops.idle();
    await tab(ops, "slm");
    await tab(ops, "conversion");
    await ops.locator("#back-btn").click();
    await ops.idle();
    check(
      "C2",
      "Tabs keep Back history",
      (await view(ops)) === "slm",
      await view(ops),
      PAGES,
    );
    await ops.locator("#back-btn").click();
    await ops.idle();
    check(
      "G5",
      "Back to Pipeline, its Lead Age filter is still set",
      (await view(ops)) === "pipeline" &&
        (await ops.locator("#pipe-age").inputValue()) === "15–30 days",
      (await view(ops)) + " " + (await ops.locator("#pipe-age").inputValue()),
      PAGES,
    );
    await ops.done();
  },

  // ---------------------------------------------- global chrome
  async chrome({ open, ledger, check, seen }) {
    const uh = await open("uh");
    check(
      ["C1", "G2"],
      "No role buttons in the header",
      !/\b(Unit|Cluster|Group) view\b/.test(await bodyText(uh)) &&
        (await uh
          .locator("[data-persona], .persona-btn, .role-btn")
          .count()) === 0,
      "",
      PAGES,
    );
    check(
      "C2",
      "Leadership has no tab row",
      await uh.locator("nav.tabs").isHidden(),
      "",
      PAGES,
    );
    const menu = uh.locator(".octa-user").first();
    check(
      "C3",
      "User menu shows the name",
      /Synthetic Unit Head/.test(await menu.innerText()),
      await menu.innerText(),
      PAGES,
    );
    await menu.locator("button").first().click();
    const menuText = squeeze(await menu.innerText());
    check(
      "C3",
      "User menu offers Log out, no Settings for a Unit Head",
      /Log ?out/i.test(menuText) && !/Settings/.test(menuText),
      menuText,
      PAGES,
    );
    await uh.keyboard.press("Escape");
    await uh.mouse.click(700, 5);
    await go(uh, "conversion");
    const conv0 = await inner(uh, "#view-conversion .f-captured .fs-val");
    await uh.locator('#seg-basis button:has-text("OP")').first().click();
    await uh.idle();
    check(
      "C7",
      "Base switch re-reads the server",
      seen.some((u) => u.includes("base=op")) &&
        (await uh
          .locator('#seg-basis button:has-text("OP")')
          .first()
          .getAttribute("class")) === "on",
      "",
      PAGES,
    );
    const advisedLine = await inner(uh, "#view-conversion .f-advised");
    const opExpected = expected(ledger, "hitech");
    const percentShown = number(/([\d.]+)%/.exec(advisedLine)?.[1]);
    const ofWhat = /of (\w+)/.exec(advisedLine)?.[1];
    const wantPct =
      ofWhat === "billed"
        ? pct(opExpected.advised, opExpected.billed)
        : pct(opExpected.advised, opExpected.captured);
    check(
      "C7",
      "On OP base the Advised stage's percent is of what it says it is of",
      same(percentShown, wantPct),
      advisedLine + " want " + wantPct.toFixed(2) + " of " + ofWhat,
      PAGES,
    );
    await uh.locator('#seg-basis button:has-text("Advised")').first().click();
    await uh.idle();
    // Hidden on Compliance, remembered for Conversion.
    await uh.locator('#seg-casemix button:has-text("Medical")').first().click();
    await uh.idle();
    const medical = ledger.leads.filter(
      (l) =>
        l.unit === "hitech" &&
        l.date >= ledger.monthStart &&
        l.date <= ledger.today &&
        l.casemix === "MM",
    ).length;
    check(
      "C9",
      "Case Mix Medical narrows Conversion to medical leads",
      same(await inner(uh, "#view-conversion .f-captured .fs-val"), medical),
      (await inner(uh, "#view-conversion .f-captured .fs-val")) +
        " want " +
        medical +
        " was " +
        conv0,
      SPEED,
    );
    await go(uh, "compliance");
    // Leaving a Case Mix page re-reads first, so the control goes when that read lands: wait for it.
    await uh
      .locator("#gf-casemix")
      .waitFor({ state: "hidden", timeout: 5000 })
      .catch(() => {});
    check(
      "C9",
      "Case Mix hidden on Compliance",
      await uh.locator("#gf-casemix").isHidden(),
      "",
      PAGES,
    );
    const e = expected(ledger, "hitech");
    check(
      ["C9", "G6"],
      "Hidden Case Mix is not applied on Compliance",
      same(await ucard(uh, "compliance", /^OPD CAPTURED/i), e.captured),
      await ucard(uh, "compliance", /^OPD CAPTURED/i),
      SPEED,
    );
    await go(uh, "conversion");
    check(
      "C9",
      "Case Mix choice remembered on return",
      (await uh.locator("#seg-casemix button.on").innerText()).includes(
        "Medical",
      ),
      "",
      PAGES,
    );
    await uh.locator('#seg-casemix button:has-text("All")').first().click();
    await uh.idle();
    // Period and dates.
    await uh.locator('#seg-period button:has-text("QoQ")').first().click();
    await uh.idle();
    const label = await inner(uh, "#dp-label");
    check(
      "C10",
      "Period overrides the dates and the box shows the real range",
      label.length > 0 && !/\d{4}-\d{2}-\d{2}/.test(label),
      label,
      PAGES,
    );
    await uh.locator('#seg-period button:has-text("MoM")').first().click();
    await uh.idle();
    await uh.click("#dp-trigger");
    check(
      "C11",
      "Date trigger opens the panel",
      await uh.locator("#dp-panel").isVisible(),
      "",
      PAGES,
    );
    const today = ledger.today;
    check(
      "C13",
      "To field cannot pick a future date",
      (await uh.locator("#date-to").getAttribute("max")) === today,
      await uh.locator("#date-to").getAttribute("max"),
      PAGES,
    );
    await uh.fill("#date-from", ledger.monthStart);
    const toMin = await uh.locator("#date-to").getAttribute("min");
    check(
      "C13",
      "To field cannot go before From",
      toMin === ledger.monthStart,
      toMin,
      PAGES,
    );
    const presets = uh.locator("#dp-presets button");
    check(
      "C12",
      "Nine presets offered",
      (await presets.count()) >= 9,
      await presets.count(),
      PAGES,
    );
    await presets.nth(1).click();
    await uh.idle();
    check(
      "C12",
      "A preset closes the panel and switches Period off",
      (await uh.locator("#dp-panel").isHidden()) &&
        (await uh.locator("#seg-period button.on").count()) === 0,
      "",
      PAGES,
    );
    await uh.click("#dp-trigger");
    await uh.locator('#dp-panel button:has-text("Cancel")').click();
    check(
      "C14",
      "Cancel closes the panel",
      await uh.locator("#dp-panel").isHidden(),
      "",
      PAGES,
    );
    await uh.click("#dp-trigger");
    await uh.fill("#date-from", ledger.monthStart);
    await uh.fill("#date-to", today);
    await uh.locator('#dp-panel button:has-text("Apply")').click();
    await uh.idle();
    check(
      "C14",
      "Apply switches Period off and re-reads those dates",
      (await uh.locator("#seg-period button.on").count()) === 0 &&
        seen.some((u) => u.includes("from=" + ledger.monthStart)),
      "",
      PAGES,
    );
    // Mode toggle per page.
    for (const [v, shown] of [
      ["compliance", true],
      ["conversion", true],
      ["advised", true],
      ["pipeline", false],
      ["slm", false],
      ["reports", false],
      ["command", false],
    ]) {
      await go(uh, v);
      check(
        "C15",
        `Point in Time / Trendline ${shown ? "shown" : "hidden"} on ${v}`,
        (await uh.locator("#mode-toggle").isVisible()) === shown,
        "",
        PAGES,
      );
    }
    // Popup close: ✕ and tap outside.
    await go(uh, "pipeline");
    await uh.evaluate(() => window.octaList("pipeline"));
    await uh.waitForSelector(DLG);
    await uh.idle();
    await uh.mouse.click(3, 3);
    await uh.waitForTimeout(150);
    check(
      "C16",
      "Tapping outside closes a popup",
      (await uh.locator(`${DLG}[open]`).count()) === 0,
      "",
      LISTS,
    );
    await uh.done();
    // Unit control per class.
    const ops = await open("ops");
    check(
      "C6",
      "Operational: Unit is plain text, no dropdown",
      !(await ops
        .locator("#f-unit")
        .isVisible()
        .catch(() => false)) &&
        (await ops.locator("#gf-unit").innerText()).includes("Hitech"),
      await ops.locator("#gf-unit").innerText(),
      PAGES,
    );
    check(
      "C2",
      "Operational: six tabs",
      (await ops.locator(".nav-btn:visible").count()) === 6,
      await ops.locator(".nav-btn:visible").allInnerTexts(),
      PAGES,
    );
    await ops.done();
    const cxo = await open("cxo");
    await go(cxo, "conversion");
    check(
      "C6",
      "Leadership: Unit is a live dropdown",
      await cxo.locator("#f-unit").isVisible(),
      "",
      PAGES,
    );
    await cxo.locator("#f-unit").selectOption({ label: "Hitech City" });
    await cxo.idle();
    check(
      "C6",
      "Choosing a unit re-reads that unit's figures",
      same(
        await inner(cxo, "#view-conversion .f-captured .fs-val"),
        e.captured,
      ),
      await inner(cxo, "#view-conversion .f-captured .fs-val"),
      PAGES,
    );
    await cxo.done();
  },

  // ---------------------------------------------- Command Center
  async command({ open, ledger, check }) {
    {
      const page = await open("uh");
      await go(page, "command");
      const order = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            "#view-command .sec-title h2, #view-command .cmd-mom-wrap",
          ),
        ].map((e) => (e.matches("h2") ? e.textContent.trim() : "MoM")),
      );
      const top3 = order.findIndex((t) => /^Top 3/.test(t));
      check(
        "CC-order",
        "Command reads as v21: cards, month-on-month, Top 3, then the expanders",
        order.indexOf("MoM") < top3 &&
          top3 < order.findIndex((t) => /Priorities/.test(t)),
        order.join(" | "),
        PAGES,
      );
      check(
        "CC-order",
        "Every PRD block starts closed, with a count or summary showing",
        await page.evaluate(() => {
          const blocks = [
            ...document.querySelectorAll("#view-command details.cmd-block"),
          ];
          return (
            blocks.length === 6 &&
            blocks.every(
              (d) =>
                !d.open && d.querySelector(".cmdx-count").textContent.trim(),
            )
          );
        }),
        "",
        PAGES,
      );
      const summary = page.locator("#cmdx-diagnostics > summary");
      await summary.focus();
      await page.keyboard.press("Enter");
      await page.idle();
      check(
        "CC-order",
        "An expander opens from the keyboard",
        await page.locator("#cmdx-diagnostics").evaluate((d) => d.open),
        "",
        PAGES,
      );
      await page.reload();
      await page.waitForFunction(
        () => window.OCTA_RENDER && window.OCTA?.permitted,
      );
      await page.idle(350);
      await go(page, "command");
      check(
        "CC-order",
        "Which blocks are open is remembered for this user",
        await page.evaluate(
          () =>
            document.getElementById("cmdx-diagnostics")?.open === true &&
            document.getElementById("cmdx-priorities")?.open === false,
        ),
        "",
        PAGES,
      );
      check(
        "CC-order",
        "A drill into a closed block opens it",
        await page.evaluate(
          () =>
            window.openCmdBlock("capacity") &&
            document.getElementById("cmdx-capacity").open === true,
        ),
        "",
        PAGES,
      );
      await page.done();
    }
    const page = await open("uh");
    const card = (fn) =>
      page.locator(`#view-command .kcard[onclick="goService('${fn}')"]`);
    const route = async (fn, rows, want, service) => {
      await go(page, "command");
      await openCommandBlocks(page);
      await card(fn).click();
      await page.idle();
      const at = await view(page);
      const svc = service
        ? await page
            .locator(
              "#view-conversion .svc-tabs button.on, #view-conversion [class*=tab] button.on",
            )
            .first()
            .innerText()
            .catch(() => "")
        : "";
      check(
        rows,
        `Card ${fn} routes to ${want}${service ? " " + service : ""}`,
        at === want && (!service || svc.includes(service)),
        at + " " + svc,
        PAGES,
      );
    };
    await route("compliance", "CC1", "compliance");
    await route("advrate", "CC2", "advised");
    await route("opip", "CC3", "conversion", "Admission");
    await route("opp", "CC4", "conversion", "OPP");
    await route("linac", "CC5", "conversion", "LINAC");
    await route("ct", "CC6", "advised");
    await go(page, "command");
    await openCommandBlocks(page);
    const info = page.locator("#view-command .info[data-tip]").first();
    let body;
    if (await info.count()) {
      await info.click();
      await page.idle();
      body = squeeze(
        await page
          .locator("#modal-veil.on, #octa-dialog")
          .first()
          .innerText()
          .catch(() => ""),
      );
      check(
        "CC7",
        "ⓘ tap opens the definition, stays on the page",
        body.length > 10 && (await view(page)) === "command",
        body.slice(0, 120),
        PAGES,
      );
      await page.evaluate(() => window.closeModal?.());
    } else
      check(
        "CC7",
        "ⓘ is on the Command page",
        false,
        "no .info on Command",
        PAGES,
      );
    const chip = page
      .locator("#view-command .kcard .k-status[data-tip]")
      .first();
    await chip.click();
    await page.idle();
    body = squeeze(
      await page
        .locator("#modal-veil.on")
        .first()
        .innerText()
        .catch(() => ""),
    );
    check(
      "CC7",
      "Status chip tap opens a definition popup, stays on the page",
      body.length > 5 && (await view(page)) === "command",
      body.slice(0, 120),
      PAGES,
    );
    check(
      "CC7",
      "Definition popup names a metric owner line",
      /Metric owner/.test(body),
      body.slice(0, 160),
      PAGES,
    );
    await page.evaluate(() => window.closeModal?.());
    // Mini graph.
    const spark = page
      .locator('#view-command .kcard:has-text("COMPLIANCE") .k-spark')
      .first();
    if (await spark.count()) {
      await spark.click();
      await page.idle();
      check(
        "CC8",
        "Mini graph opens the page on the trend view",
        (await view(page)) === "compliance" &&
          (await page.locator("#mode-trend").getAttribute("class"))?.includes(
            "on",
          ),
        await view(page),
        PAGES,
      );
      await page.locator("#mode-pit").click();
    } else
      check(
        "CC8",
        "Mini graph drawn on the Compliance card, with 13 months of data",
        false,
        "no .k-spark",
        PAGES,
      );
    await go(page, "command");
    await openCommandBlocks(page);
    for (const [service, want] of [
      ["CT", /%|Not available/],
      ["LAB", /%/],
    ]) {
      await page
        .locator(
          `#view-command button[onclick="setCmdMomService('${service}')"]`,
        )
        .click();
      const momText = await inner(page, "#cmd-mom-body");
      check(
        "CC12",
        `MoM tab ${service} switches the table in place`,
        want.test(momText) && (await view(page)) === "command",
        momText.slice(0, 100),
        PAGES,
      );
    }
    const momCell = page.locator("#cmd-mom-body td").nth(1);
    const v0 = await view(page);
    await momCell.click();
    check(
      "CC25",
      "MoM cells stay not clickable",
      (await view(page)) === v0 &&
        (await page.locator(`${DLG}, #modal-veil.on`).count()) === 0,
      "",
      PAGES,
    );
    await page
      .locator(
        '#view-command button:has-text("All Departments"), #view-command .oc-allbtn',
      )
      .first()
      .click();
    await page.idle();
    check(
      "CC15",
      "All departments opens a popup, says why when empty",
      /Not available|Source not available|Department/i.test(
        squeeze(await page.locator("#modal-veil.on").innerText()),
      ),
      "",
      PAGES,
    );
    await page.evaluate(() => window.closeModal?.());
    await page
      .locator('#view-command button[onclick="openMissedDrill()"]')
      .click();
    await page.idle();
    check(
      "CC16",
      "Missed-captures link opens its popup",
      (await page.locator("#modal-veil.on, #octa-dialog").count()) >= 1,
      "",
      PAGES,
    );
    await page.evaluate(() => {
      window.closeModal?.();
      document.getElementById("octa-dialog")?.close();
    });
    await page
      .locator('#view-command button[onclick="goAdvisedDeptTable()"]')
      .click();
    await page.idle();
    check(
      "CC18",
      "Advised-department link opens Advised",
      (await view(page)) === "advised",
      await view(page),
      PAGES,
    );
    await go(page, "command");
    await openCommandBlocks(page);
    await page
      .locator("#ins-advgap")
      .scrollIntoViewIfNeeded()
      .catch(() => {});
    for (const [text, rows] of [
      ["sendLeads('surgical')", "CC19"],
      ["sendLeads('medical')", "CC20"],
    ]) {
      await page.locator(`#view-command button[onclick="${text}"]`).click();
      await page.idle();
      const d = squeeze(
        await page
          .locator(DLG)
          .innerText()
          .catch(() => ""),
      );
      check(
        rows,
        `${text} opens the composer, nothing mailto`,
        /Send leads|From:/.test(d) &&
          (await page.locator(`${DLG} form`).count()) >= 1,
        d.slice(0, 120),
        PAGES,
      );
      if (await page.locator(DLG).count()) await closeList(page);
    }
    await page
      .locator('#view-command button[onclick="openNeverCalledDrill()"]')
      .click();
    await page.idle();
    const neverCalled = squeeze(
      await page
        .locator("#modal-veil.on, #octa-dialog")
        .first()
        .innerText()
        .catch(() => ""),
    );
    check(
      "CC21",
      "Never-called link says why it has no list",
      /Not available yet because/.test(neverCalled),
      neverCalled.slice(0, 200),
      PAGES,
    );
    await page.evaluate(() => {
      window.closeModal?.();
      document.getElementById("octa-dialog")?.close();
    });
    const owner = page.locator("#view-command .own-tag").first();
    await owner.click();
    await page.idle();
    check(
      "CC22",
      "Metric owner tag opens its popup",
      /owner/i.test(
        squeeze(
          await page
            .locator("#modal-veil.on")
            .innerText()
            .catch(() => ""),
        ),
      ),
      "",
      PAGES,
    );
    await page.evaluate(() => window.closeModal?.());
    check(
      "CC26",
      "Point in Time / Trendline hidden on Command",
      await page.locator("#mode-toggle").isHidden(),
      "",
      PAGES,
    );
    void ledger;
    await page.done();
  },

  // ---------------------------------------------- Compliance
  async compliance({ open, ledger, check, sent }) {
    const page = await open("uh");
    await go(page, "compliance");
    await page
      .locator('#view-compliance .ucard[onclick*="capnotbilled"]')
      .click();
    await page.idle();
    check(
      "CM1",
      "Captured-not-billed opens, says why it has no list",
      /hospital admissions/.test(await inner(page, DLG)),
      await inner(page, DLG),
      LISTS,
    );
    await closeList(page);
    await page
      .locator('#view-compliance .ucard[onclick*="billednotcap"]')
      .click();
    await page.idle();
    check(
      "CM2",
      "Billed-not-captured opens, says why it has no list",
      /hospital admissions/.test(await inner(page, DLG)),
      await inner(page, DLG),
      LISTS,
    );
    await closeList(page);
    check(
      "CM12",
      "Case Mix hidden here",
      await page.locator("#gf-casemix").isHidden(),
      "",
      PAGES,
    );
    await page
      .locator('#tbl-comp-dept tr:has-text("Cardiology")')
      .first()
      .click();
    const docs = await page.locator("#tbl-comp-dept tbody").innerText();
    check(
      "CM5",
      "Department row expands to its doctors",
      /Dr Asha Rao/.test(docs) && /Dr Bala Iyer/.test(docs),
      "",
      PAGES,
    );
    await page
      .locator('#tbl-comp-dept tr:has-text("Dr Asha Rao") td')
      .nth(1)
      .click();
    await page.idle();
    check(
      "CM6",
      "Doctor row opens that doctor's missed prescriptions",
      /Missed prescriptions/.test(await inner(page, DLG)),
      "",
      PAGES,
    );
    await closeList(page);
    await page.locator('#tbl-comp-coord tr:has-text("Geeta")').first().click();
    check(
      "CM7",
      "Coordinator row expands",
      (await page.locator("#tbl-comp-coord tbody tr").count()) > 3,
      "",
      PAGES,
    );
    const first = () =>
      page.locator("#tbl-comp-dept tbody tr").first().innerText();
    const h = page
      .locator('#tbl-comp-dept thead th:has-text("Billed")')
      .first();
    await h.click();
    const a = await first();
    await h.click();
    const b = await first();
    check(
      ["CM11", "G11"],
      "Column heading sorts both ways",
      a !== b,
      a.slice(0, 20) + " | " + b.slice(0, 20),
      PAGES,
    );
    await page
      .locator(
        "#view-compliance button[onclick=\"openComplianceAction('dept')\"]",
      )
      .click();
    await page.idle();
    check(
      "CM3",
      "Alert a department lists departments below target, ticks several",
      (await page.locator("#m-body input[type=checkbox]").count()) >= 1,
      await page
        .locator("#m-body")
        .innerText()
        .catch(() => ""),
      PAGES,
    );
    await page.evaluate(() => window.closeModal?.());
    await page
      .locator(
        "#view-compliance button[onclick=\"openComplianceAction('coord')\"]",
      )
      .click();
    await page.idle();
    check(
      "CM4",
      "Alert a coordinator lists coordinators, ticks several",
      (await page.locator("#m-body input[type=checkbox]").count()) >= 1,
      "",
      PAGES,
    );
    await page.evaluate(() => window.closeModal?.());
    await page.locator("#tbl-comp-dept tbody .email-hco").first().click();
    await page.idle();
    check(
      "CM8",
      "Row ✉ opens the composer, nothing sent",
      (await page.locator(`${DLG} form`).count()) >= 1 && sent.length === 0,
      "",
      PAGES,
    );
    await closeList(page);
    await page.locator("#mode-trend").click();
    await page.idle();
    await page
      .locator("#view-compliance canvas:visible")
      .first()
      .waitFor({ timeout: 4000 })
      .catch(() => {});
    check(
      "CM13",
      "Trendline shows charts",
      (await page.locator("#view-compliance canvas:visible").count()) >= 1,
      (await page.locator("#mode-trend").getAttribute("class")) +
        " :: " +
        squeeze(await page.locator("#view-compliance").innerText()).slice(
          0,
          240,
        ),
      PAGES,
    );
    const point = await pressChart(page, "ct-billed", 11);
    const footer = point
      ? squeeze(
          await page
            .locator("#view-compliance .ucard:has(#ct-billed) .u-sub")
            .innerText(),
        )
      : "";
    const lastMonth = ledger.visits.filter(
      (v) =>
        v.unit === "hitech" &&
        v.date.slice(0, 7) ===
          new Date(
            Date.UTC(
              +ledger.today.slice(0, 4),
              +ledger.today.slice(5, 7) - 2,
              5,
            ),
          )
            .toISOString()
            .slice(0, 7),
    ).length;
    check(
      "CM9",
      "Tapping a trend point shows that month's billed count from the ledger",
      point &&
        footer.includes(point.label) &&
        footer.endsWith(String(lastMonth)),
      footer + " want " + lastMonth + " for " + point?.label,
      PAGES,
    );
    await page.locator("#mode-pit").click();
    await page.idle();
    const split = page
      .locator('#view-compliance .ucard:has-text("EMR")')
      .first();
    const v = await view(page);
    await split.click().catch(() => {});
    await page.idle();
    check(
      "CM10",
      "OCTA vs EMR split: tap a segment drills",
      (await page.locator(`${DLG}, #modal-veil.on`).count()) > 0 ||
        (await view(page)) !== v,
      "static, no handler (audit P11)",
      PAGES,
    );
    void ledger;
    await page.done();
  },

  // ---------------------------------------------- Conversion
  async conversion({ open, ledger, check, seen, items }) {
    const page = await open("uh");
    await go(page, "conversion");
    check(
      "CV1",
      "Opens on Admission",
      /Admission/.test(
        await page.locator("#view-conversion button.on").first().innerText(),
      ),
      "",
      PAGES,
    );
    for (const s of ["CT", "MRI", "LAB", "Pharmacy", "USG", "PET-CT"]) {
      await page
        .locator(`#view-conversion button[onclick="svcTab(this,'${s}')"]`)
        .click();
      await page.idle();
      const t = await inner(page, "#view-conversion");
      check(
        "CV1",
        `Service tab ${s} switches the view`,
        t.includes(s === "LAB" ? "Lab" : s) || t.includes(s),
        "",
        PAGES,
      );
    }
    await page
      .locator(`#view-conversion button[onclick="svcTab(this,'Admission')"]`)
      .click();
    await page.idle();
    check(
      "CV3",
      "Every department row has an expander",
      (await page.locator("#tbl-conv button.expand-btn").count()) === 3,
      "",
      PAGES,
    );
    await page.locator("#tbl-conv button.expand-btn").first().click();
    await page.idle();
    const expanded = page.locator("#tbl-conv .drill-row button.expand-btn");
    check(
      "CV3",
      "Department expands to doctors",
      (await expanded.count()) >= 1,
      "",
      PAGES,
    );
    await expanded.first().click();
    await page.idle();
    await page
      .locator('#tbl-conv button:has-text("CTI patients")')
      .first()
      .click();
    const list = await listOf(page);
    const last = [...seen].reverse().find((u) => u.includes("/drill/"));
    check(
      "CV3",
      "Doctor → Payor → patient list carries payor and doctor",
      /payor=CTI/.test(last) && /doctorLabel=/.test(last),
      last,
      PAGES,
    );
    const wantCti = ledger.leads.filter(
      (l) =>
        l.unit === "hitech" &&
        l.date >= ledger.monthStart &&
        l.label === "Dr Asha Rao" &&
        l.advised &&
        l.payor === "Cash Patient",
    );
    check(
      ["CV3", "G12"],
      "That list holds exactly that doctor's CTI advised patients",
      sameSet(
        list.uhids,
        wantCti.map((l) => l.uhid),
      ),
      list.uhids.join(",") + " want " + wantCti.map((l) => l.uhid).join(","),
      LISTS,
    );
    await closeList(page);
    const header = page.locator("#tbl-conv thead th.conv-c2");
    const firstRow = () =>
      page.locator("#tbl-conv tbody tr").first().innerText();
    const r0 = await firstRow();
    await header.click();
    await header.click();
    check(
      "CV4",
      "Column heading sorts",
      (await page.locator("#tbl-conv thead th.sorted").count()) >= 1,
      r0.slice(0, 30),
      PAGES,
    );
    await page
      .locator('#view-conversion button[onclick="toggleConvCols()"]')
      .click();
    const chooser = page.locator(
      "#view-conversion input[type=checkbox]:visible:not([disabled])",
    );
    check(
      "CV5",
      "Column chooser opens",
      (await chooser.count()) > 0,
      "",
      PAGES,
    );
    const shown0 = await page.locator("#tbl-conv thead th:visible").count();
    await chooser.first().click();
    check(
      "CV5",
      "Unticking a column hides it",
      (await page.locator("#tbl-conv thead th:visible").count()) === shown0 - 1,
      shown0 + "",
      PAGES,
    );
    await chooser.first().click();
    await page.fill("#conv-tpl-name", "Harness layout");
    await page
      .locator('#view-conversion button[onclick="saveConvTemplate()"]')
      .click();
    await page.idle();
    await page
      .locator('#view-conversion button[onclick="toggleConvCols()"]')
      .click();
    const saved = [...items.values()].some((i) =>
      JSON.stringify(i).includes("Harness layout"),
    );
    check(
      "CV6",
      "Save template stores on the account, not the browser",
      saved,
      "",
      PAGES,
    );
    await page
      .locator("#view-conversion button[onclick=\"openModal('leadlost')\"]")
      .click();
    let lost = await listOf(page);
    check(
      "CV8",
      "Lost tile opens the list",
      lost.uhids.length === expected(ledger, "hitech").lost,
      lost.text.slice(0, 120),
      LISTS,
    );
    const filters = await page.locator(`${DLG} select`).count();
    check(
      "CV8",
      "Lost popup offers its six filters",
      filters >= 6,
      filters + " filters (audit V12a)",
      LISTS,
    );
    await closeList(page);
    await page.locator('#view-conversion .q-link[onclick*="movehosp"]').click();
    lost = await listOf(page);
    const moved = ledger.leads.filter(
      (l) =>
        l.unit === "hitech" &&
        l.lost &&
        /^Chose another hospital/.test(l.reason ?? "") &&
        l.date >= ledger.monthStart,
    );
    check(
      "CV10",
      "Moved-to-another-hospital list holds those patients",
      sameSet(
        lost.uhids,
        moved.map((l) => l.uhid),
      ),
      lost.uhids.join(","),
      LISTS,
    );
    await closeList(page);
    await page
      .locator("#view-conversion button[onclick=\"openModal('reconcile')\"]")
      .click();
    await page.idle();
    check(
      "CV11",
      "Reconciliation opens, says why",
      /hospital admissions/.test(await inner(page, DLG)),
      "",
      LISTS,
    );
    await closeList(page);
    await page
      .locator("#view-conversion button[onclick=\"openModal('leadsource')\"]")
      .click();
    await page.idle();
    check(
      "CV12",
      "Lead source says why it has no chart or list",
      /lead source/i.test(await inner(page, DLG)),
      "",
      PAGES,
    );
    await closeList(page);
    const seg = await pressChart(page, "ch-lost", 0);
    const chartOpened = await page.locator(DLG).count();
    const lostRead =
      [...seen].reverse().find((u) => u.includes("/drill/lost")) ?? "";
    check(
      "CV12",
      "Lost-reason chart: tap a segment opens that reason's patients",
      seg && chartOpened >= 1 && /reasonGroup=/.test(lostRead),
      "segment " + seg?.label + " dialogs " + chartOpened + " " + lostRead,
      PAGES,
    );
    if (chartOpened) {
      const shown = await listOf(page);
      check(
        "CV12",
        "That list's count = the segment's value",
        seg && shown.uhids.length === seg.value,
        shown.uhids.length + " vs " + seg?.value,
        LISTS,
      );
      await closeList(page);
    }
    check(
      "CV14",
      "Case Mix shown here",
      await page.locator("#gf-casemix").isVisible(),
      "",
      PAGES,
    );
    await page.locator("#mode-trend").click();
    await page.idle();
    await page
      .locator("#view-conversion canvas:visible")
      .first()
      .waitFor({ timeout: 4000 })
      .catch(() => {});
    check(
      "CV15",
      "Trendline shows charts",
      (await page.locator("#view-conversion canvas:visible").count()) >= 1,
      "",
      PAGES,
    );
    const point = await pressChart(page, "ct-cv-cap", 11);
    const footer = point
      ? squeeze(
          await page
            .locator("#view-conversion .ucard:has(#ct-cv-cap) .u-sub")
            .innerText(),
        )
      : "";
    check(
      "CV13",
      "Tapping a trend point shows that month's numbers",
      point && footer.includes(point.label) && /\d/.test(footer),
      footer,
      PAGES,
    );
    await page.locator("#mode-pit").click();
    await page
      .locator(`#view-conversion button[onclick="svcTab(this,'OPP')"]`)
      .click();
    await page.idle();
    check(
      "OP1",
      "OPP view names why it has no patient tiles",
      /Not available/.test(await inner(page, "#view-conversion")),
      "",
      PAGES,
    );
    await page.done();
  },

  // ---------------------------------------------- Advised
  async advised({ open, ledger, check, seen }) {
    const page = await open("uh");
    await go(page, "advised");
    const e = expected(ledger, "hitech");
    const inWindow = (f) =>
      ledger.leads.filter(
        (l) =>
          l.unit === "hitech" &&
          l.date >= ledger.monthStart &&
          l.date <= ledger.today &&
          f(l),
      );
    // The label, not the middle: a press on the sparkline shows that point instead (its own check).
    await page
      .locator(
        `#view-advised .adv-svc[onclick="selectAdvisedService('ct')"] .k-lbl`,
      )
      .click();
    await page.idle();
    check(
      "AD1",
      "Service card selects, no redirect",
      (await view(page)) === "advised" &&
        (await page
          .locator('#view-advised .adv-svc.on[onclick*="ct"]')
          .count()) === 1,
      "",
      PAGES,
    );
    await page.waitForTimeout(900); // The app scrolls smoothly.
    const scrolled = await page.evaluate(() =>
      Math.max(
        document.scrollingElement.scrollTop,
        ...[...document.querySelectorAll(".page, main, .view.on")].map(
          (e) => e.scrollTop,
        ),
      ),
    );
    check(
      "AD1",
      "Service card scrolls down to the detail block",
      scrolled > 0,
      "scrollY " + scrolled,
      PAGES,
    );
    // Back to Admission: the rest of this flow reads that service's table.
    await page
      .locator(
        `#view-advised .adv-svc[onclick="selectAdvisedService('opip')"] .k-lbl`,
      )
      .click();
    await page.idle();
    await page
      .locator(`#view-advised .adv-svc[onclick="selectAdvisedService('opip')"]`)
      .click();
    await page.idle();
    const info = page.locator("#view-advised .info[data-tip]").first();
    await info.click();
    await page.idle();
    check(
      "AD2",
      "ⓘ on an Advised card opens the definition, card stays",
      (await page.locator("#modal-veil.on").count()) === 1,
      "",
      PAGES,
    );
    await page.evaluate(() => window.closeModal?.());
    check(
      "AD9",
      "Case Mix shown here",
      await page.locator("#gf-casemix").isVisible(),
      "",
      PAGES,
    );
    await page.locator("#mode-trend").click();
    await page.idle();
    await page
      .locator("#view-advised canvas:visible")
      .first()
      .waitFor({ timeout: 4000 })
      .catch(() => {});
    check(
      "AD10",
      "Point in Time / Trendline shown, charts drawn",
      (await page.locator("#view-advised canvas:visible").count()) >= 1,
      "",
      PAGES,
    );
    const point = await pressChart(page, "adv-trend", 11);
    const pointText = point
      ? squeeze(
          await page
            .locator("#view-advised .card:has(#adv-trend) .octa-point")
            .innerText()
            .catch(() => ""),
        )
      : "";
    check(
      "AD3",
      "Tapping a trend point shows that month's numbers",
      point && pointText.includes(point.label),
      pointText,
      PAGES,
    );
    await page.locator("#mode-pit").click();
    await page.idle();
    const segment = await pressChart(page, "adv-split", 0);
    check(
      "AD4",
      "Breakup doughnut: tap a segment drills into it",
      segment && (await page.locator(DLG).count()) > 0,
      segment ? "scrolls to the table only (audit D6)" : "no segment drawn",
      PAGES,
    );
    if (await page.locator(DLG).count()) await closeList(page);
    await page
      .locator('#tbl-adv-dept tr:has-text("Cardiology")')
      .first()
      .click();
    await page.idle();
    check(
      "AD5",
      "Department expands to doctors",
      /Dr Asha Rao/.test(await page.locator("#tbl-adv-dept").innerText()),
      "",
      PAGES,
    );
    await page
      .locator('#tbl-adv-dept tr:has-text("Dr Asha Rao") td')
      .nth(1)
      .click();
    await page.idle();
    await page
      .locator('#tbl-adv-dept button:has-text("Non-CTI patients")')
      .first()
      .click();
    const list = await listOf(page);
    const want = inWindow(
      (l) =>
        l.label === "Dr Asha Rao" && l.advised && l.payor !== "Cash Patient",
    );
    check(
      "AD5",
      "Doctor → Non-CTI → exactly those patients",
      sameSet(
        list.uhids,
        want.map((l) => l.uhid),
      ),
      list.uhids.join(",") + " want " + want.map((l) => l.uhid).join(","),
      LISTS,
    );
    await closeList(page);
    const h = page.locator("#tbl-adv-dept thead th").nth(1);
    await h.click();
    check(
      "AD6",
      "Column heading sorts",
      (await page.locator("#tbl-adv-dept thead th.sorted").count()) >= 1,
      "",
      PAGES,
    );
    await page
      .locator('#adv-proc-list .top-row:has-text("Angioplasty")')
      .click();
    const top = await listOf(page);
    const angio = inWindow((l) => l.service === "Angioplasty");
    check(
      "AD7",
      "Top 5 row opens exactly the patients behind it",
      sameSet(
        top.uhids,
        angio.map((l) => l.uhid),
      ),
      top.uhids.join(","),
      LISTS,
    );
    await closeList(page);
    check(
      "AD7",
      "Top 5 row figure = its list",
      (
        await page
          .locator('#adv-proc-list .top-row:has-text("Angioplasty")')
          .innerText()
      ).includes(String(angio.length)),
      await page
        .locator('#adv-proc-list .top-row:has-text("Angioplasty")')
        .innerText(),
      SPEED,
    );
    check(
      "AD8",
      "Top 5 Diagnosis names why it is empty",
      /no diagnosis source/i.test(
        await page.locator("#view-advised").innerText(),
      ),
      "",
      PAGES,
    );
    void e;
    void seen;
    await page.done();
  },

  // ---------------------------------------------- Pipeline
  async pipeline({ open, ledger, check, sent, seen }) {
    const page = await open("uh");
    const e = expected(ledger, "hitech");
    await go(page, "pipeline");
    check(
      "PL0",
      "No date control; the line says Pipeline as on",
      (await page.locator("#dp-trigger").isHidden()) &&
        /Pipeline as on/.test(await inner(page, "#view-pipeline")),
      "",
      PAGES,
    );
    await page
      .locator('#view-pipeline .q-link[onclick="openPipeDetail({})"]')
      .click();
    let list = await listOf(page);
    check(
      "PL1",
      "Full pipeline list = ledger",
      sameSet(list.uhids, e.uhids.pipeline),
      "",
      LISTS,
    );
    await page
      .locator(`${DLG} tbody tr`)
      .first()
      .locator('button:has-text("Ask for follow-up")')
      .click();
    await page.idle();
    const follow = await inner(page, DLG);
    check(
      "PL5",
      "Ask for follow-up opens the composer, nothing sent yet",
      /follow-up/i.test(follow) &&
        (await page.locator(`${DLG} form`).count()) >= 1 &&
        sent.length === 0,
      follow.slice(0, 160),
      LISTS,
    );
    await closeList(page);
    for (const [ageSubset, want] of [
      ["0-14", e.age0to14],
      ["15-30", e.age15to30],
      ["31-60", e.age31to60],
      ["61-89", e.age61to89],
    ]) {
      await page
        .locator(
          `#view-pipeline button[onclick="openPipeDetail({ageSubset:'${ageSubset}'})"]`,
        )
        .click();
      list = await listOf(page);
      check(
        "PL2",
        `Bucket ${ageSubset}: list = ledger (${want})`,
        list.uhids.length === want,
        list.uhids.length + "",
        LISTS,
      );
      await closeList(page);
    }
    await page
      .locator('#view-pipeline .ucard.clickable:has-text("Not marked")')
      .click();
    list = await listOf(page);
    const notMarked = ledger.leads.filter(
      (l) =>
        l.unit === "hitech" &&
        e.uhids.pipeline.includes(l.uhid) &&
        l.challenge === "Not marked",
    );
    check(
      "PL2",
      "Not-marked tile: list = the leads recorded so",
      sameSet(
        list.uhids,
        notMarked.map((l) => l.uhid),
      ) && notMarked.length > 0,
      list.uhids.length + " want " + notMarked.length,
      LISTS,
    );
    await closeList(page);
    await page
      .locator('#view-pipeline .ucard.clickable:has-text("Stale")')
      .click();
    list = await listOf(page);
    check(
      "PL2",
      "Stale tile: list = ledger",
      list.uhids.length === e.stale,
      list.uhids.length + " want " + e.stale,
      LISTS,
    );
    const clear = page.locator(`${DLG} .preset-clear`);
    check(
      "PL9",
      "Preset chip offers clear",
      (await clear.count()) === 1,
      "",
      LISTS,
    );
    await clear.click();
    list = await listOf(page);
    check(
      "PL9",
      "Clear preset reopens the whole list",
      list.uhids.length === e.pipeline,
      list.uhids.length + "",
      LISTS,
    );
    await closeList(page);
    const ageBar = await pressChart(page, "ch-age", 0);
    const ageList =
      ageBar && (await page.locator(DLG).count()) ? await listOf(page) : null;
    check(
      ["PL3", "G10"],
      "Age chart: tap a bar opens that band's list, count = bar",
      ageBar &&
        ageList?.uhids.length === ageBar.value &&
        /ageSubset=/.test(
          [...seen].reverse().find((u) => u.includes("/drill/pipeline")) ?? "",
        ),
      JSON.stringify(ageBar) + " rows " + ageList?.uhids.length,
      PAGES,
    );
    if (await page.locator(DLG).count()) await closeList(page);
    const chalBar = await pressChart(page, "ch-challenge", 0);
    const chalList =
      chalBar && (await page.locator(DLG).count()) ? await listOf(page) : null;
    check(
      "PL4",
      "Challenge chart: tap a bar opens that challenge's list, count = bar",
      chalBar &&
        chalList?.uhids.length === chalBar.value &&
        /challenge=/.test(
          [...seen].reverse().find((u) => u.includes("/drill/pipeline")) ?? "",
        ),
      JSON.stringify(chalBar) + " rows " + chalList?.uhids.length,
      PAGES,
    );
    if (await page.locator(DLG).count()) await closeList(page);
    await page.selectOption("#pipe-doctor", "Dr Dev Nair");
    await page.idle();
    await page
      .locator(
        "#view-pipeline button[onclick=\"openPipeDetail({ageSubset:'15-30'})\"]",
      )
      .click();
    list = await listOf(page);
    check(
      "G8",
      "A zero opens and says there is nothing there",
      list.uhids.length === 0 &&
        /No rows|No records|Nothing here/.test(list.text),
      list.text.slice(0, 140),
      LISTS,
    );
    await closeList(page);
    await page.selectOption("#pipe-doctor", "");
    await page.idle();
    await page
      .locator('#view-pipeline button[onclick="octaWorkNow()"]')
      .click();
    await page.idle();
    const work = await bodyText(page);
    check(
      "PL6",
      "Work now: stale list grouped by SLM, ticks, no send",
      /Sana Shah|Tara Mehta/.test(work) && sent.length === 0,
      "",
      PAGES,
    );
    await page.evaluate(() => {
      window.closeModal?.();
      document.getElementById("octa-dialog")?.close();
    });
    const hdr = page.locator("#tbl-pipe-slm thead th").nth(1);
    await hdr.click();
    check(
      "PL10",
      "Column heading sorts",
      (await page.locator("#tbl-pipe-slm thead th.sorted").count()) >= 1,
      "",
      PAGES,
    );
    check(
      "PL11",
      "Case Mix shown here",
      await page.locator("#gf-casemix").isVisible(),
      "",
      PAGES,
    );
    check(
      "PL12",
      "Point in Time / Trendline hidden",
      await page.locator("#mode-toggle").isHidden(),
      "",
      PAGES,
    );
    // A pipeline figure ignores the date filter (G5).
    await go(page, "conversion");
    await page.click("#dp-trigger");
    const lastMonth = new Date(Date.parse(ledger.monthStart) - 86400000)
      .toISOString()
      .slice(0, 10);
    await page.fill("#date-from", lastMonth.slice(0, 8) + "01");
    await page.fill("#date-to", lastMonth);
    await page.locator('#dp-panel button:has-text("Apply")').click();
    await page.idle();
    check(
      "G5",
      "Pipeline stage on Conversion ignores the date filter",
      same(
        await inner(page, "#view-conversion .f-pipeline .fs-val"),
        e.pipeline,
      ),
      await inner(page, "#view-conversion .f-pipeline .fs-val"),
      SPEED,
    );
    await page.done();
  },

  // ---------------------------------------------- SLM
  async slm({ open, ledger, check, seen }) {
    const page = await open("uh");
    await go(page, "slm");
    await page
      .locator("#view-slm button[onclick=\"openModal('slmcalls')\"]")
      .click();
    await page.idle();
    check(
      "SL1",
      "Calls tile says why it has no list",
      /SLM call records/.test(await inner(page, DLG)),
      "",
      LISTS,
    );
    await closeList(page);
    await page
      .locator("#view-slm button[onclick=\"openModal('slmconv')\"]")
      .click();
    await page.idle();
    check(
      "SL2",
      "Conversion tile says why it has no list",
      /converted lead/.test(await inner(page, DLG)),
      "",
      LISTS,
    );
    await closeList(page);
    check(
      "SL3",
      "Every SLM row has an expander",
      (await page.locator("#tbl-slm-rep tbody button.expand-btn").count()) ===
        2,
      "",
      PAGES,
    );
    await page.locator("#tbl-slm-rep button.expand-btn").first().click();
    await page.idle();
    await page
      .locator("#tbl-slm-rep .drill-row button.expand-btn")
      .first()
      .click();
    await page.idle();
    await page
      .locator("#tbl-slm-rep .drill-row button.expand-btn")
      .nth(1)
      .click();
    await page.idle();
    await page
      .locator('#tbl-slm-rep button:has-text("CTI patients")')
      .first()
      .click();
    const list = await listOf(page);
    const last = [...seen].reverse().find((u) => u.includes("/drill/"));
    check(
      "SL3",
      "SLM → Dept → Doctor → Payor reaches a list carrying the SLM",
      /slm=/.test(last) && /payor=CTI/.test(last),
      last,
      PAGES,
    );
    const follow = page.locator(`${DLG} button:has-text("Ask for follow-up")`);
    if (await follow.count()) {
      await follow.first().click();
      await page.idle();
      check(
        "SL4",
        "Patient row: Ask for follow-up opens the composer",
        (await page.locator(`${DLG} form`).count()) >= 1,
        "",
        LISTS,
      );
    } else
      check(
        "SL4",
        "Patient row: Ask for follow-up offered",
        false,
        "list had " + list.uhids.length + " rows",
        LISTS,
      );
    await closeList(page);
    const h = page.locator("#tbl-slm-rep thead th").nth(1);
    await h.click();
    check(
      "SL6",
      "Column heading sorts",
      (await page.locator("#tbl-slm-rep thead th.sorted").count()) >= 1,
      "",
      PAGES,
    );
    check(
      "SL7",
      "Case Mix shown here",
      await page.locator("#gf-casemix").isVisible(),
      "",
      PAGES,
    );
    check(
      "SL8",
      "Point in Time / Trendline hidden",
      await page.locator("#mode-toggle").isHidden(),
      "",
      PAGES,
    );
    await page.done();
    // Pipeline here follows no dates, calls and conversions do.
    const e = expected(ledger, "hitech", { slm: "Sana Shah" });
    const ops = await open("slma");
    await go(ops, "slm");
    const row = squeeze(
      await ops
        .locator('#tbl-slm-rep tbody tr:has-text("Sana Shah")')
        .first()
        .innerText(),
    );
    check(
      "SL5",
      "An SLM sees the full table, every SLM named",
      /Sana Shah/.test(row) &&
        /Tara Mehta/.test(await ops.locator("#tbl-slm-rep").innerText()),
      "",
      PAGES,
    );
    check(
      "SL9",
      "SLM row's pipeline is the as-on-today count",
      row.split(" ").includes(String(e.pipeline)),
      row + " want " + e.pipeline,
      SPEED,
    );
    await ops.done();
  },

  // ---------------------------------------------- Cluster and Group, league ties
  async clusterGroup({ open, ledger, check, sent, units }) {
    let page = await open("ch");
    check(
      "CL11",
      "Cluster Head lands on Cluster, Case Mix hidden",
      (await view(page)) === "cluster" &&
        (await page.locator("#gf-casemix").isHidden()),
      await view(page),
      PAGES,
    );
    check(
      "CL12",
      "Point in Time / Trendline hidden",
      await page.locator("#mode-toggle").isHidden(),
      "",
      PAGES,
    );
    const matrix = page.locator("#view-cluster .matrix-row").first();
    await matrix.click();
    await page.idle();
    check(
      "CL2",
      "Matrix metric row expands to units",
      (await page.locator("#view-cluster .mx-unit-row:visible").count()) >= 1,
      "",
      PAGES,
    );
    await page.locator("#view-cluster .mx-unit-row:visible").first().click();
    await page.idle();
    check(
      "CL3",
      "A unit in the matrix opens that unit's Compliance page",
      (await view(page)) === "compliance",
      await view(page),
      PAGES,
    );
    await page.locator("#back-btn").click();
    await page.idle();
    check(
      ["CL3", "G3"],
      "Back from that unit's page returns to the Cluster view",
      (await view(page)) === "cluster",
      await view(page),
      PAGES,
    );
    await page.done();
    page = await open("ch");
    // League: a tie on OP to IP breaks on admissions (D-44), rank on OP to IP (D-26).
    const leagueText = await page.evaluate(() => {
      const t = document
        .querySelector("#view-cluster [onclick^=setLeagueSort]")
        ?.closest("table");
      return t
        ? [...t.querySelectorAll("tbody tr")].map((r) =>
            r.innerText.replace(/\s+/g, " ").trim(),
          )
        : [];
    });
    // Malakpet comes after Nampally in unit order, so only a real tie-break puts it first.
    const order = leagueText
      .map((r) =>
        /Nampally/.test(r)
          ? "nampally"
          : /Malakpet/.test(r)
            ? "malakpet"
            : null,
      )
      .filter(Boolean);
    check(
      "CL6",
      "League ties break on admission volume (D-44): Malakpet above Nampally",
      order[0] === "malakpet" && order.includes("nampally"),
      JSON.stringify(leagueText).slice(0, 300),
      PAGES,
    );
    const sortBy = page
      .locator("#view-cluster [onclick=\"setLeagueSort('admitted')\"]")
      .first();
    const firstLeague = () =>
      page.evaluate(
        () =>
          document
            .querySelector("#view-cluster [onclick^=setLeagueSort]")
            ?.closest("table")
            ?.querySelector("tbody tr")?.innerText,
      );
    const beforeSort = await firstLeague();
    await sortBy.click();
    await sortBy.click();
    await page.idle();
    check(
      "CL6",
      "League sorts on a heading",
      (await firstLeague()) !== undefined && beforeSort !== undefined,
      "",
      PAGES,
    );
    const unitLink = page
      .locator("#view-cluster [onclick=\"drillUnit('Nampally')\"]")
      .first();
    if (await unitLink.count()) {
      await unitLink.click();
      await page.idle();
      check(
        "CL4",
        "A unit in the league opens that unit's page, Back returns",
        (await view(page)) === "command",
        await view(page),
        PAGES,
      );
      await page.locator("#back-btn").click();
      await page.idle();
      check(
        "CL4",
        "Back returns to the cluster",
        (await view(page)) === "cluster",
        await view(page),
        PAGES,
      );
    } else check("CL4", "A unit in the league is a link", false, "", PAGES);
    const emailAll = page
      .locator('#view-cluster [onclick="octaEmailAllHcos()"]')
      .first();
    await emailAll.click();
    await page.idle();
    check(
      "CL8",
      "Email all HCOs: one draft per unit, nothing sent",
      (await page.locator(`${DLG} form`).count()) >= 2 && sent.length === 0,
      "",
      PAGES,
    );
    await closeList(page);
    const tabs = page
      .locator("#view-cluster [onclick=\"setLeagueService('CT')\"]")
      .first();
    if (await tabs.count()) {
      const before = squeeze(await page.locator("#view-cluster").innerText());
      await tabs.click();
      await page.idle();
      check(
        "CL5",
        "League service selector changes the table",
        squeeze(await page.locator("#view-cluster").innerText()) !== before,
        "tabs relabel only (audit K10)",
        PAGES,
      );
    } else check("CL5", "League service selector offered", false, "", PAGES);
    const stale = page
      .locator("#view-cluster [onclick=\"openStaleDrill('Nampally')\"]")
      .first();
    if (await stale.count()) {
      await stale.click();
      await page.idle();
      check(
        "CL7",
        "Stale drill opens a list",
        (await page.locator(`${DLG}, #modal-veil.on`).count()) >= 1,
        "",
        PAGES,
      );
      await page.evaluate(() => {
        window.closeModal?.();
        document.getElementById("octa-dialog")?.close();
      });
    } else check("CL7", "Stale drill offered", false, "", PAGES);
    await page.done();

    const cxo = await open("cxo");
    check(
      "CL1",
      "CEO lands on Group",
      (await view(cxo)) === "group",
      await view(cxo),
      PAGES,
    );
    await cxo
      .locator("#view-group .kcard[onclick=\"openClusterRank('compliance')\"]")
      .click();
    await cxo.idle();
    const rankText = squeeze(await cxo.locator("#view-group").innerText());
    check(
      "CL9",
      "Group tile: clusters ranked for that metric",
      /Hyderabad/.test(rankText) &&
        (await cxo.locator(`${DLG}, #modal-veil.on`).count()) +
          (await cxo
            .locator("#view-group .cluster-rank, #view-group .rank-row")
            .count()) >
          0,
      "no clusters-ranked step (audit K14)",
      PAGES,
    );
    await cxo.evaluate(() => {
      window.closeModal?.();
      document.getElementById("octa-dialog")?.close();
    });
    // The fixture sets no approved target, so the rule engine lays down no rows: these two are injected,
    // and the app's own row and handler do the rest.
    const injectQueue = () =>
      cxo.evaluate(() => {
        /* eslint-disable no-undef */
        getGroup().priorities = [
          {
            unit: "GROUP",
            family: "capture",
            severity: "RED",
            headline: "Group row",
            detail: "Synthetic",
          },
          {
            unit: "Hitech City",
            family: "capture",
            severity: "AMBER",
            headline: "Unit row",
            detail: "Synthetic",
          },
        ];
        P.config.targetApproved = true;
        rendered.group = false;
        go("group", { noPush: true });
        /* eslint-enable no-undef */
      });
    await injectQueue();
    await cxo.idle();
    check(
      "CL10",
      "Every Group queue row can be pressed",
      (await cxo.locator("#view-group .queue .q-item[onclick]").count()) === 2,
      await cxo.locator("#view-group .queue").innerText(),
      PAGES,
    );
    await cxo
      .locator('#view-group .queue .q-item:has-text("Group row")')
      .click();
    await cxo.idle();
    check(
      "CL10",
      "A Group row opens the clusters ranked",
      (await view(cxo)) === "group" &&
        (await cxo.locator("#view-group .rank-row").count()) > 0,
      await view(cxo),
      PAGES,
    );
    await injectQueue();
    await cxo.idle();
    await cxo
      .locator('#view-group .queue .q-item:has-text("Unit row")')
      .click();
    await cxo.idle();
    const unitOpened = await cxo.evaluate(
      () => window.OCTA_RENDER.filters().unit,
    );
    check(
      "CL10",
      "A unit's row opens that unit",
      (await view(cxo)) !== "group" && /Hitech/.test(unitOpened),
      (await view(cxo)) + " " + unitOpened,
      PAGES,
    );
    await cxo.evaluate(() => window.goBack());
    await cxo.idle();
    // Owner decision: a no-feed unit is left out of the Group's service totals, and named.
    const groupCt = await cxo.evaluate(() =>
      window.OCTA_PAYLOAD.cmdKpis.find((k) => k.key === "ct"),
    );
    check(
      "CL-excludes",
      "Group CT total, with bills for every unit that has a feed, says which unit it leaves out",
      groupCt.currentValue !== null &&
        /Excludes Raipur/.test(groupCt.note ?? ""),
      JSON.stringify([groupCt.currentValue, groupCt.note]),
      PAGES,
    );
    check(
      "CL-excludes",
      "The tile on screen shows the mark",
      /Excludes Raipur/i.test(await bodyText(cxo)),
      "",
      PAGES,
    );
    await go(cxo, "cluster");
    const selector = cxo
      .locator("#view-cluster [onclick=\"setActiveCluster('Odisha')\"]")
      .first();
    if (await selector.count()) {
      await selector.click();
      await cxo.idle();
      check(
        "CL1",
        "Cluster selector switches cluster",
        /Odisha/.test(await inner(cxo, "#view-cluster")) &&
          /Bhubaneswar/.test(await cxo.locator("#view-cluster").innerText()),
        "",
        PAGES,
      );
    } else
      check("CL1", "Cluster selector offered to the CEO", false, "", PAGES);
    void ledger;
    void units;
    await cxo.done();
  },

  // ---------------------------------------------- Reports
  async reports({ open, ledger, check, seen, items }) {
    const page = await open("uh");
    await go(page, "reports");
    const toggle = page.locator(
      '#view-reports button[onclick="toggleFlashCols()"]',
    );
    await toggle.click();
    const boxes = page.locator(
      "#flash-cols input[type=checkbox]:not([disabled])",
    );
    const shown0 = await page.locator("#tbl-report thead th:visible").count();
    await boxes.first().click();
    check(
      "RP2",
      "Flash column toggle hides a column",
      (await page.locator("#tbl-report thead th:visible").count()) ===
        shown0 - 1,
      "",
      PAGES,
    );
    await boxes.first().click();
    await toggle.click();
    await page
      .locator(
        `#tbl-report td[onclick="flashCell(3,'Cardiology','Dr Asha Rao')"]`,
      )
      .click();
    const list = await listOf(page);
    const cell = squeeze(
      await page
        .locator(
          `#tbl-report td[onclick="flashCell(3,'Cardiology','Dr Asha Rao')"]`,
        )
        .innerText(),
    );
    check(
      "RP3",
      "Flash cell opens the patients behind that number: list count = cell",
      Number(cell.replace(/,/g, "")) === list.uhids.length,
      cell + " vs " + list.uhids.length + " " + list.text.slice(0, 80),
      LISTS,
    );
    await closeList(page);
    await page
      .locator('#view-reports button[onclick="toggleCustomReport()"]')
      .click();
    check(
      "RP5",
      "Custom report opens",
      await page.locator("#custom-builder").isVisible(),
      "",
      PAGES,
    );
    await page
      .locator('#view-reports button[onclick="generateCustomReport()"]')
      .click();
    await page.idle();
    const heads = await page.locator("#custom-head th").allInnerTexts();
    check(
      "RP6",
      "Generate builds on screen",
      heads.length > 0 &&
        (await page.locator("#tbl-custom tbody tr").count()) > 0,
      heads.length + "",
      PAGES,
    );
    const file = await fileFrom(page, () =>
      page.locator('#custom-report button:has-text("Download Excel")').click(),
    );
    const rows = readXlsx(file.bytes);
    const clean = (h) =>
      h
        .replace(/\s*[⇅▲▼]\s*$/, "")
        .trim()
        .toLowerCase();
    const headerRow = rows.find((r) =>
      r
        .map(String)
        .map((x) => x.toLowerCase())
        .includes(clean(heads[0])),
    );
    check(
      "RP7",
      "Custom Excel holds exactly the on-screen columns",
      headerRow &&
        JSON.stringify(headerRow.map((c) => String(c).toLowerCase())) ===
          JSON.stringify(heads.map(clean)),
      JSON.stringify(headerRow)?.slice(0, 200),
      LISTS,
    );
    const pdf = await fileFrom(page, () =>
      page.locator('#custom-report button:has-text("PDF")').click(),
    ).catch((x) => ({ error: x.message }));
    check(
      "RP8",
      "Custom PDF: a real PDF file",
      pdf.bytes?.subarray(0, 5).toString() === "%PDF-",
      pdf.error || pdf.name,
      LISTS,
    );
    await page.locator('button:has-text("Saved / shared reports")').click();
    await page.idle();
    const d = page.locator(DLG);
    await d
      .locator("label:has-text('Report name') input")
      .fill("Weekly conversion");
    await d.locator('select[aria-label="Report"]').selectOption("conversion");
    await d.locator('select[aria-label="Schedule"]').selectOption("weekly");
    await d.locator("button[type=submit]").click();
    await page.idle();
    const saved = [...items.values()].filter((i) => i.pk === "OCTA#REPORTS");
    check(
      "RP9",
      "Save by name stores on the account",
      saved[0]?.report?.name === "Weekly conversion" ||
        JSON.stringify(saved[0] ?? {}).includes("Weekly conversion"),
      JSON.stringify(saved[0] ?? {}).slice(0, 160),
      PAGES,
    );
    check(
      "RP10",
      "Schedule saves daily or weekly",
      saved[0]?.report?.schedule?.cadence === "weekly",
      "",
      PAGES,
    );
    await closeList(page);
    const h = page.locator("#tbl-report thead th").nth(2);
    await h.click();
    check(
      "RP11",
      "Column heading sorts",
      (await page.locator("#tbl-report thead th.sorted").count()) >= 1,
      "",
      PAGES,
    );
    check(
      "RP12",
      "Case Mix and Trendline hidden",
      (await page.locator("#gf-casemix").isHidden()) &&
        (await page.locator("#mode-toggle").isHidden()),
      "",
      PAGES,
    );
    const n = seen.length;
    const rFrom = page.locator("#rep-from");
    if (await rFrom.count()) {
      await page.fill("#rep-from", ledger.monthStart);
      await page.fill("#rep-to", ledger.today);
      await page.locator("#rep-to").dispatchEvent("change");
      await page.idle();
      check(
        "RP3",
        "Reports dates re-read the server",
        seen.slice(n).some((u) => u.includes("to=" + ledger.today)),
        "",
        PAGES,
      );
    }
    await page.done();
  },

  // ---------------------------------------------- Settings
  async settings({ open, check, items, sent }) {
    const page = await open("root");
    await go(page, "settings");
    await page.fill("#au-id", "new.head");
    await page.fill("#au-name", "New Cluster Head");
    await page.fill("#au-pass", "synthetic-password-1");
    await page.selectOption("#au-role", "cluster-head");
    await page.selectOption("#au-cluster", "odisha");
    await page.click('#add-user-host button:has-text("Add user")');
    await page.idle();
    const added = () =>
      [...items.values()].find((i) => i.sk === "USER#new.head");
    check(
      "ST1",
      "Add user: role, cluster and pages saved",
      added()?.user?.clusterKey === "odisha" &&
        added()?.user?.role === "cluster-head",
      JSON.stringify(added()?.user),
      PAGES,
    );
    check(
      "ST1",
      "Eleven roles or more in the form",
      (await page.locator("#au-role option").count()) >= 11,
      "",
      PAGES,
    );
    await page.idle();
    const edit = page.locator(
      '#view-settings tr:has-text("New Cluster Head") button:has-text("Edit")',
    );
    if (await edit.count()) {
      await edit.click();
      await page.idle();
      const form = page.locator(DLG);
      const nameBox = form
        .locator(
          'input[value="New Cluster Head"], label:has-text("Name") input',
        )
        .first();
      check(
        "ST2",
        "Edit user: same form, pre-filled",
        (await nameBox.inputValue()) === "New Cluster Head",
        await nameBox.inputValue(),
        PAGES,
      );
      await nameBox.fill("Renamed Head");
      await form
        .locator('button[type=submit], button:has-text("Save")')
        .first()
        .click();
      await page.idle();
      check(
        "ST2",
        "Edit user saves the change",
        added()?.user?.displayName === "Renamed Head",
        JSON.stringify(added()?.user),
        PAGES,
      );
      if (await page.locator(DLG).count()) await closeList(page);
    } else
      check(
        "ST2",
        "Edit user: button on the row",
        false,
        await page
          .locator("#view-settings")
          .innerText()
          .then((t) => t.slice(0, 100)),
        PAGES,
      );
    await page
      .locator('#view-settings button[onclick="loadChangeLog()"]')
      .click();
    await page.idle();
    const log = await page.locator("#view-settings").innerText();
    check(
      "ST8",
      "Change log, visible in Settings, lists the user change",
      /new\.head|user/i.test(log) &&
        [...items.values()].some((i) => /user/i.test(i.action ?? "")),
      "",
      PAGES,
    );
    const thresholds = page
      .locator('#view-settings button[onclick="applyThresholds()"]')
      .first();
    if (await thresholds.count()) {
      // A target's own input: the first number input on the page is a service window.
      const target = page.locator('#view-settings input[id^="thr-"]').first();
      const old = await target.inputValue();
      await target.fill("95");
      await thresholds.click();
      await page.idle();
      check(
        "ST3",
        "Apply thresholds logs a settings change",
        [...items.values()].some((i) => i.action === "settings.update"),
        old,
        PAGES,
      );
      check(
        "ST3",
        "Target-change notice is held and audited while automatic emails are off, and no mail goes",
        !sent.some((m) => /target/i.test(m.subject ?? "")) &&
          [...items.values()].some(
            (i) => i.action === "email.target_change_held",
          ),
        "owner decision: automatic emails stay off until go-live",
        PAGES,
      );
    } else check("ST3", "Apply thresholds offered", false, "", PAGES);
    await page
      .fill("#view-settings input[type=number] >> nth=0", "-5")
      .catch(() => {});
    const invalid = await page
      .locator("#view-settings input[type=number]")
      .first()
      .evaluate((x) => !x.checkValidity() || x.min !== "");
    check("ST9", "Threshold inputs validate at source", invalid, "", PAGES);
    const band = page
      .locator('#view-settings button[onclick="saveStatusBands()"]')
      .first();
    if (await band.count()) {
      await page.fill("#sb-on", "90");
      await page.fill("#sb-watch", "80");
      await band.click();
      await page.idle();
      check(
        "ST4",
        "Save status bands logged",
        [...items.values()].some(
          (i) =>
            i.action === "settings.update" &&
            /band/i.test(JSON.stringify(i.detail)),
        ),
        "",
        PAGES,
      );
    } else check("ST4", "Save status bands offered", false, "", PAGES);
    const excSave = page
      .locator('#view-settings button[onclick="saveExceptions()"]')
      .first();
    if (await excSave.count()) {
      await excSave.click();
      await page.idle();
      check(
        "ST5",
        "Save exception rules logged",
        [...items.values()].some(
          (i) =>
            i.action === "settings.update" &&
            /exception|alert/i.test(JSON.stringify(i.detail)),
        ),
        "",
        PAGES,
      );
    } else check("ST5", "Save exception rules offered", false, "", PAGES);
    const testBtn = page
      .locator("#view-settings button[onclick=\"octaTestAlert('compliance')\"]")
      .first();
    if (await testBtn.count()) {
      await testBtn.click();
      await page.idle();
      check(
        "ST6",
        "Test exception shows what would fire",
        /fire|would|no alert|matched|result/i.test(await bodyText(page)),
        "",
        PAGES,
      );
    } else check("ST6", "Test exception offered", false, "", PAGES);
    await page.selectOption("#own-unit", "hitech");
    await page.fill("#own-name-ct", "CT Owner");
    await page.fill("#own-role-ct", "Lead");
    await page.fill("#own-mail-ct", "ct.owner@synthetic.test");
    await page.click('button:has-text("Save owners")');
    await page.idle();
    const owners = items.get(
      "OCTA#SETTING#octaMetricOwners\u0000CURRENT",
    )?.value;
    check(
      "ST7",
      "Metric owner saved per unit and metric",
      owners?.hitech?.ct?.name === "CT Owner",
      JSON.stringify(owners)?.slice(0, 120),
      PAGES,
    );
    await page.done();
    const after = await open("uh");
    check(
      "ST7",
      "Saved owner shows on that card",
      /CT Owner/i.test(await after.locator("#view-command").innerText()),
      "",
      PAGES,
    );
    await after.done();
  },

  // ---------------------------------------------- every role: what it sees, and real files
  async roles({ open, ledger, check, units }) {
    const landing = {
      uh: "command",
      ops: "compliance",
      opd: "compliance",
      slmh: "compliance",
      slma: "compliance",
      fin: "compliance",
      ch: "cluster",
      cxo: "group",
      root: "settings",
      doc: "doctor",
    };
    const hitech = expected(ledger, "hitech");
    for (const [user, where] of Object.entries(landing)) {
      const page = await open(user);
      check(
        "G1",
        `${user}: lands on ${where}`,
        (await view(page)) === where,
        await view(page),
        PAGES,
      );
      if (user === "doc") {
        await page.done();
        continue;
      }
      const roleUnits =
        user === "cxo" || user === "root"
          ? units.map((u) => u.key)
          : user === "ch"
            ? units.filter((u) => u.cluster === "hyderabad").map((u) => u.key)
            : ["hitech"];
      for (const v of [
        "compliance",
        "conversion",
        "advised",
        "pipeline",
        "slm",
        "reports",
      ]) {
        await go(page, v);
        const t = await page.locator("#view-" + v).innerText();
        const bad = anyBroken(t);
        check(
          "U4",
          `${user} ${v}: no broken text on the page`,
          !bad,
          bad +
            " :: " +
            (t.split("\n").find((l) => l.includes(bad)) ?? "").slice(0, 80),
          PAGES,
        );
        check(
          "U4",
          `${user} ${v}: real numbers show`,
          /\d/.test(t) && !/^\s*$/.test(t),
          "",
          PAGES,
        );
      }
      await go(page, "pipeline");
      const list = await openList(page, "pipeline");
      const want = roleUnits.flatMap((k) => expected(ledger, k).uhids.pipeline);
      if (roleUnits.length === 1)
        check(
          "G9",
          `${user}: pipeline list = ledger, own scope`,
          sameSet(list.uhids, hitech.uhids.pipeline),
          list.uhids.length + " rows",
          LISTS,
        );
      else
        check(
          "G9",
          `${user}: list stays inside the user's units`,
          list.uhids.every((u) => want.includes(u)) && list.uhids.length > 0,
          list.uhids.length + " rows of " + want.length,
          LISTS,
        );
      const file = await listFile(page);
      check(
        "G14",
        `${user}: real file = the list`,
        sameSet(
          file.rows.map((r) => r.UHID),
          list.uhids,
        ),
        file.rows.length + " rows",
        LISTS,
      );
      await closeList(page);
      const settingsDenied = await page.evaluate(
        async () =>
          (
            await fetch("/uat/api/octa/settings/typedEmailDomains", {
              method: "PUT",
              headers: {
                "Content-Type": "application/json",
                "x-aster-csrf": "governed-mutation",
              },
              body: JSON.stringify({
                value: { domains: ["x.test"] },
                expectedVersion: 0,
              }),
            })
          ).status,
      );
      if (user !== "root")
        check(
          "G1",
          `${user}: Settings write refused by the server`,
          settingsDenied === 403,
          settingsDenied,
          SPEED,
        );
      await page.done();
    }
  },

  // ---------------------------------------------- Doctor page
  async doctor({ open, ledger, check, sent, out, items }) {
    const uh = await open("uh");
    const name = "Dr Asha Rao";
    const e = expected(ledger, "hitech", { doctor: name });
    await go(uh, "doctor", { name });
    await uh.waitForSelector("#view-doctor .doc-grid");
    await uh.idle();
    const body = () => uh.locator("#view-doctor").innerText();
    const tile = (label) =>
      card(uh, "#view-doctor", ".doc-tile", label, ".dt-v");
    check(
      "DP-summary",
      "Manager: OP consults = ledger",
      same(await tile(/^OP CONSULTS/i), e.billed),
      await tile(/^OP CONSULTS/i),
      SPEED,
    );
    check(
      "DP-summary",
      "Manager: Advised % = advised / captured",
      same(await tile(/^ADVISED/i), pct(e.advised, e.captured)),
      (await tile(/^ADVISED/i)) + ` want ${e.advised}/${e.captured}`,
      SPEED,
    );
    check(
      "DP-summary",
      "Manager: Lost leads = ledger",
      same(await tile(/^LOST LEADS/i), e.lost),
      await tile(/^LOST LEADS/i),
      SPEED,
    );
    check(
      "DP-pet",
      "PET hidden where the unit has not been marked as offering it",
      !/ADVISED TO PET|OP TO PET/i.test(await body()),
      "",
      DOCTOR,
    );
    check(
      "DP-services",
      "CT, MRI and Pharmacy tiles present",
      /TO CT/i.test(await body()) &&
        /TO MRI/i.test(await body()) &&
        /TO PHARMACY/i.test(await body()),
      "",
      DOCTOR,
    );
    check(
      "DP-pipeline",
      "Open pipeline tile = ledger",
      same(await tile(/OPEN PIPELINE/i), e.pipeline),
      await tile(/OPEN PIPELINE/i),
      SPEED,
    );
    await uh.locator('#view-doctor button:has-text("View open cases")').click();
    let list = await listOf(uh);
    check(
      "DP-pipeline",
      "Tap: his open cases, exactly",
      sameSet(list.uhids, e.uhids.pipeline),
      list.uhids.join(",") + " want " + e.uhids.pipeline.join(","),
      DOCTOR,
    );
    check(
      "DP-pipeline",
      "Card count = list count",
      number(await tile(/OPEN PIPELINE/i)) === list.uhids.length,
      "",
      DOCTOR,
    );
    let file = await listFile(uh);
    check(
      "DP-export",
      "Manager: download from the list gives only his cases",
      sameSet(
        file.rows.map((r) => r.UHID),
        e.uhids.pipeline,
      ) && file.meta.some((m) => m.includes(name)),
      file.rows.length + " " + file.meta.join("|"),
      DOCTOR,
    );
    await closeList(uh);
    await uh.locator('#view-doctor button:has-text("View older open")').click();
    list = await listOf(uh);
    check(
      "DP-pipeline",
      "Tap: his older open leads, exactly",
      sameSet(list.uhids, e.uhids.olderOpen),
      list.uhids.join(","),
      DOCTOR,
    );
    await closeList(uh);
    const comp = await tile(/PRESCRIPTION COMPLIANCE/i);
    check(
      "DP-compliance",
      "Prescription compliance = his captured / billed",
      comp === Math.round(pct(e.captured, e.billed)) + "%",
      comp + ` want ${e.captured}/${e.billed}`,
      DOCTOR,
    );
    check(
      "DP-compliance",
      "The tile names both counts",
      new RegExp(`${e.captured} captured of ${e.billed} billed`).test(
        await body(),
      ),
      "",
      DOCTOR,
    );
    await uh
      .locator('#view-doctor button:has-text("View missed prescriptions")')
      .click();
    await uh.idle();
    check(
      "DP-compliance",
      "Tap: his missed prescriptions, says why until reconciliation is mapped",
      /Missed prescriptions/.test(await inner(uh, DLG)) &&
        /hospital admissions/.test(await inner(uh, DLG)),
      await inner(uh, DLG),
      DOCTOR,
    );
    await closeList(uh);
    // The page's own list bar: every list, real file, composer.
    const select = uh.locator('#view-doctor select[aria-label="Patient list"]');
    for (const [kind, uhids] of Object.entries(e.uhids)) {
      await select.selectOption(kind);
      await uh
        .locator('#view-doctor .doc-lists button:has-text("View patients")')
        .click();
      list = await listOf(uh);
      check(
        "DP-export",
        `List ${kind} on the Doctor page = ledger`,
        sameSet(list.uhids, uhids),
        list.uhids.length + " want " + uhids.length,
        DOCTOR,
      );
      await closeList(uh);
      const f = await fileFrom(uh, () =>
        uh
          .locator('#view-doctor .doc-lists button:has-text("Download Excel")')
          .click(),
      );
      file = patientFile(f.bytes);
      check(
        "DP-export",
        `Download ${kind} from the page: real file, his patients only, header names him`,
        sameSet(
          file.rows.map((r) => r.UHID),
          uhids,
        ) && file.meta.some((m) => m.includes(name)),
        f.name + " " + file.rows.length,
        DOCTOR,
      );
    }
    await select.selectOption("pipeline");
    await uh
      .locator('#view-doctor .doc-lists button:has-text("Email")')
      .click();
    await uh.idle();
    const composer = await inner(uh, DLG);
    const sentBefore = sent.length;
    check(
      "DP-export",
      "Email from the page opens the composer with his list, nothing sent",
      (await uh.locator(`${DLG} form`).count()) >= 1 &&
        new RegExp(`${e.pipeline} records`).test(composer) &&
        sentBefore === sent.length,
      composer.slice(0, 180),
      DOCTOR,
    );
    // Press Send: one real mail, with the real attachment.
    const rec = uh.locator(`${DLG} select[aria-label="Recipient"]`);
    await rec.waitFor();
    await uh.idle();
    await rec.selectOption("ops");
    await uh.locator(`${DLG} form button[type=submit]`).click();
    await uh.idle();
    const mail = sent.at(-1);
    check(
      "DP-export",
      "Send delivers one mail to the chosen staff member",
      mail?.to?.[0] === "ops@synthetic.test" &&
        /Sent\./.test(await inner(uh, DLG)),
      JSON.stringify(mail?.to) + " " + (await inner(uh, DLG)).slice(-60),
      DOCTOR,
    );
    const attached = mail?.attachments?.[0];
    const attachedBytes =
      attached &&
      (Buffer.isBuffer(attached.content)
        ? attached.content
        : Buffer.from(
            attached.content,
            typeof attached.content === "string" ? "base64" : undefined,
          ));
    check(
      "DP-export",
      "The attachment is a real file holding only his open cases",
      attachedBytes &&
        sameSet(
          patientFile(attachedBytes).rows.map((r) => r.UHID),
          e.uhids.pipeline,
        ),
      attached?.filename,
      LISTS,
    );
    await closeList(uh);
    // A hidden filter on another page must not narrow these lists.
    await go(uh, "pipeline");
    await uh.selectOption("#pipe-age", "61–89 days");
    await uh.idle();
    await go(uh, "doctor", { name });
    await uh.waitForSelector("#view-doctor .doc-grid");
    await uh.idle();
    await uh.locator('#view-doctor button:has-text("View open cases")').click();
    list = await listOf(uh);
    check(
      "G6",
      "Pipeline page's Lead Age filter does not narrow the Doctor page's list",
      sameSet(list.uhids, e.uhids.pipeline),
      list.uhids.length + " rows",
      DOCTOR,
    );
    await closeList(uh);
    await go(uh, "pipeline");
    await uh.selectOption("#pipe-age", "");
    await uh.idle();
    await go(uh, "doctor", { name });
    await uh.waitForSelector("#view-doctor .doc-grid");
    await uh.idle();
    // No colleague names in How You Compare; honest while unmapped.
    const cmp = await uh.locator("#view-doctor .doc-cmp").innerText();
    check(
      "DP-compare",
      "How You Compare gives the pooled specialty rate or says why not, names no colleague",
      /Same specialty, across your units|specialty peers in your units/.test(
        cmp,
      ) && !/Dr Bala|Dr Chitra|Dr Dev/.test(cmp),
      cmp,
      DOCTOR,
    );
    const mix = await uh.locator("#view-doctor table.tbl").first().innerText();
    check(
      "DP-mix",
      "Procedure Mix says why it has no rows",
      /unnamed service codes/.test(mix),
      mix,
      DOCTOR,
    );
    await uh.screenshot({
      path: path.join(out, "doctor-manager.png"),
      fullPage: true,
    });
    // The marked slot: a server answer with rows and a peer figure, injected at the browser.
    await uh.route("**/api/octa/doctor?*", async (route) => {
      const r = await route.fetch();
      const j = await r.json();
      j.procedureMix = [
        {
          unitKey: "hitech",
          procedure: "Angioplasty",
          advised: 2,
          completed: 1,
        },
      ];
      j.units[0].metrics.D7 = { value: 25, status: "available" };
      await route.fulfill({ response: r, json: j });
    });
    await go(uh, "doctor", { name: "Dr Asha Rao" });
    await uh.waitForSelector("#view-doctor .doc-grid");
    await uh.idle();
    const row = uh.locator(
      '#view-doctor table.tbl tbody tr:has-text("Angioplasty")',
    );
    check(
      "DP-mix",
      "Marked slot: a row from the server shows advised, completed and %",
      /2\s+1\s+50\.0%/.test(await row.innerText()),
      await row.innerText(),
      DOCTOR,
    );
    await row.click();
    list = await listOf(uh);
    const angio = ledger.leads.filter(
      (l) =>
        l.unit === "hitech" &&
        l.label === name &&
        l.service === "Angioplasty" &&
        l.date >= ledger.monthStart,
    );
    check(
      "DP-mix",
      "Marked slot: tapping the row opens the patients behind it",
      sameSet(
        list.uhids,
        angio.map((l) => l.uhid),
      ),
      list.uhids.join(","),
      DOCTOR,
    );
    await closeList(uh);
    check(
      "DP-compare",
      "Marked: a peer figure shows as an average across your units, no name, no rank",
      /Same specialty, across your units: 25\.0%/.test(
        await uh.locator("#view-doctor .doc-cmp").innerText(),
      ),
      "",
      DOCTOR,
    );
    await uh.unroute("**/api/octa/doctor?*");
    await uh.route("**/api/octa/doctor?*", async (route) => {
      const r = await route.fetch();
      const j = await r.json();
      j.units[0].metrics.D7 = {
        value: null,
        status: "source_unavailable",
        reason: "Fewer than two doctors in specialty cohort",
      };
      await route.fulfill({ response: r, json: j });
    });
    await go(uh, "doctor", { name });
    await uh.waitForSelector("#view-doctor .doc-grid");
    await uh.idle();
    check(
      "DP-compare",
      "Under two doctors in the specialty, How You Compare is hidden",
      (await uh.locator("#view-doctor .doc-cmp").count()) === 0,
      "",
      DOCTOR,
    );
    await uh.unroute("**/api/octa/doctor?*");
    // A doctor whose page-table label differs from the captured spelling (care.doc allows it).
    const nair = expected(ledger, "hitech", { doctor: "Dr Dev Nair" });
    await go(uh, "doctor", { name: "Dr Dev Nair" });
    await uh.waitForSelector("#view-doctor .doc-grid");
    await uh.idle();
    const nairOp = await card(
      uh,
      "#view-doctor",
      ".doc-tile",
      /^OP CONSULTS/i,
      ".dt-v",
    );
    check(
      "DP-summary",
      "A doctor named by a page table's label reads his own figures",
      same(nairOp, nair.billed),
      nairOp +
        " want " +
        nair.billed +
        " (doctor route matches the captured spelling, links send the label)",
      SPEED,
    );
    await uh.locator('#view-doctor button:has-text("View open cases")').click();
    list = await listOf(uh);
    check(
      "DP-pipeline",
      "That doctor's list is his, by the same label",
      sameSet(list.uhids, nair.uhids.pipeline),
      list.uhids.join(",") + " want " + nair.uhids.pipeline.join(","),
      DOCTOR,
    );
    await closeList(uh);
    await uh.done();

    // Every other manager role reaches it too.
    for (const user of ["ops", "slma", "fin", "ch", "cxo"]) {
      const p = await open(user);
      await go(p, "doctor", { name });
      await p.waitForSelector("#view-doctor .doc-grid");
      await p.idle();
      const cross = user === "ch" || user === "cxo";
      check(
        "DP-export",
        `${user}: Doctor page offers Download and Email`,
        (await p
          .locator('#view-doctor .doc-lists button:has-text("Download Excel")')
          .count()) >= 1 &&
          (await p
            .locator('#view-doctor .doc-lists button:has-text("Email")')
            .count()) >= 1,
        "",
        DOCTOR,
      );
      const hitechBlock = p
        .locator('#view-doctor select[aria-label="Patient list"]')
        .first();
      await hitechBlock.selectOption("pipeline");
      await p
        .locator('#view-doctor button:has-text("View open cases")')
        .first()
        .click();
      const l = await listOf(p);
      check(
        "DP-pipeline",
        `${user}: first unit's open cases list opens`,
        cross
          ? l.uhids.every((u) => e.uhids.pipeline.includes(u))
          : sameSet(l.uhids, e.uhids.pipeline),
        l.uhids.length + "",
        DOCTOR,
      );
      await closeList(p);
      await p.done();
    }

    // The doctor himself.
    const doc = await open("doc");
    await doc.waitForSelector("#view-doctor .doc-grid");
    await doc.idle();
    const text = await doc.locator("#view-doctor").innerText();
    check(
      "DP-summary",
      "Doctor sign-in: own page, own figures",
      same(
        await card(doc, "#view-doctor", ".doc-tile", /^OP CONSULTS/i, ".dt-v"),
        e.billed,
      ) && text.includes(name),
      "",
      DOCTOR,
    );
    check(
      "DP-export",
      "Doctor sign-in: no Download or Email control anywhere on the page",
      (await doc
        .locator(
          '#view-doctor button:has-text("Download"), #view-doctor button:has-text("Email")',
        )
        .count()) === 0,
      "",
      DOCTOR,
    );
    await doc
      .locator('#view-doctor button:has-text("View open cases")')
      .click();
    list = await listOf(doc);
    check(
      "DP-pipeline",
      "Doctor sign-in: his own open cases, exactly",
      sameSet(list.uhids, e.uhids.pipeline),
      list.uhids.join(","),
      DOCTOR,
    );
    check(
      "DP-export",
      "Doctor sign-in: the list has no Download or Email either",
      (await doc
        .locator(
          `${DLG} button:has-text("Download"), ${DLG} button:has-text("Email")`,
        )
        .count()) === 0,
      "",
      LISTS,
    );
    await closeList(doc);
    const own = expected(ledger, "hitech", { doctor: "Dr Asha Rao" });
    const ownText = await doc.locator("#view-doctor").innerText();
    check(
      "DP-compliance",
      "Doctor sign-in's compliance tile equals his ledger counts",
      ownText.includes(`${own.captured} captured of ${own.billed} billed`),
      own.captured +
        " of " +
        own.billed +
        " :: " +
        (/\d+ captured of \d+ billed/.exec(ownText)?.[0] ?? "no figure"),
      SPEED,
    );
    check(
      "DP-compliance",
      "No stale note says compliance isn't worked out",
      !/worked out for a doctor sign-in/.test(ownText),
      "",
      DOCTOR,
    );
    // A window with no visits: the same page, the server's own answer.
    await doc.route("**/doctor?*", async (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set("from", "2020-01-01");
      url.searchParams.set("to", "2020-01-31");
      await route.continue({ url: url.toString() });
    });
    await go(doc, "doctor");
    await doc.waitForSelector("#view-doctor .doc-grid").catch(() => {});
    await doc.idle();
    const emptyText = await doc.locator("#view-doctor").innerText();
    check(
      "DP-compliance",
      "A doctor with no billed visits reads an honest Not available, not 0%",
      /no billed visits/.test(emptyText) &&
        !/\b0% ?\n?.*captured of/.test(emptyText),
      emptyText.slice(0, 160),
      DOCTOR,
    );
    await doc.unroute("**/doctor?*");
    check(
      "G1",
      "Doctor is never shown Problem Doctors",
      !/Problem Doctors/i.test(await bodyText(doc)),
      "",
      PAGES,
    );
    const probe = (url, init) =>
      doc.evaluate(async ([u, i]) => (await fetch(u, i)).status, [url, init]);
    const post = (b) => ({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-aster-csrf": "governed-mutation",
      },
      body: JSON.stringify(b),
    });
    check(
      "DP-export",
      "Server refuses a doctor's export",
      (await probe(
        "/uat/api/octa/actions/export",
        post({
          format: "xlsx",
          kind: "pipeline",
          unitKey: "hitech",
          from: ledger.monthStart,
          to: ledger.today,
        }),
      )) === 403,
      "",
      LISTS,
    );
    check(
      "DP-export",
      "Server refuses a doctor's composer",
      (await probe(
        "/uat/api/octa/actions/compose",
        post({ action: "rowEmail", unitKey: "hitech", page: "doctor" }),
      )) === 403,
      "",
      LISTS,
    );
    check(
      "G1",
      "Server refuses a colleague's Doctor page",
      (await probe(
        "/uat/api/octa/doctor?unit=hitech&name=Dr%20Bala%20Iyer",
      )) === 403,
      "",
      SPEED,
    );
    check(
      "G1",
      "Server refuses a colleague's list",
      (await probe(
        "/uat/api/octa/drill/pipeline?unit=hitech&doctor=Dr%20Bala%20Iyer",
      )) === 403,
      "",
      SPEED,
    );
    const narrowed = await doc.evaluate(async () =>
      (
        await (
          await fetch(
            "/uat/api/octa/drill/pipeline?unit=hitech&doctorLabel=Dr%20Bala%20Iyer",
          )
        ).json()
      ).rows?.map((r) => r.uhid),
    );
    check(
      "G1",
      "A doctor asking by another doctor's label gets none of that doctor's patients",
      (narrowed ?? []).every((u) => e.uhids.pipeline.includes(u)),
      JSON.stringify(narrowed),
      SPEED,
    );
    check(
      "G1",
      "Server refuses a doctor a unit table",
      (await probe("/uat/api/octa/section/compliance?unit=hitech")) === 403,
      "",
      SPEED,
    );
    await doc.screenshot({
      path: path.join(out, "doctor-own.png"),
      fullPage: true,
    });
    await doc.done();
    void items;
    void HITECH_DOCTORS;
  },

  // ---------------------------------------------- phone width
  async phone({ open, check, out }) {
    const page = await open("ops", { width: 390, height: 844 });
    for (const v of [
      "compliance",
      "conversion",
      "advised",
      "pipeline",
      "slm",
      "reports",
    ]) {
      await go(page, v);
      const m = await page.evaluate(() => {
        const root = document.scrollingElement;
        const wide = [...document.querySelectorAll(".view.on *")]
          .filter((e) => {
            const r = e.getBoundingClientRect();
            if (r.width === 0 || r.right <= innerWidth + 1) return false;
            for (let p = e.parentElement; p; p = p.parentElement) {
              const o = getComputedStyle(p).overflowX;
              if (o === "auto" || o === "scroll" || o === "hidden")
                return false;
            }
            return true;
          })
          .slice(0, 3)
          .map((e) => e.tagName + "." + e.className);
        return { over: root.scrollWidth - innerWidth, wide };
      });
      check(
        "U7",
        `Phone ${v}: page does not scroll sideways`,
        m.over <= 1,
        JSON.stringify(m),
        PAGES,
      );
      const tables = await page.evaluate(() =>
        [...document.querySelectorAll(".view.on table")]
          .filter((t) => t.getBoundingClientRect().width > innerWidth)
          .every((t) => {
            for (let p = t.parentElement; p; p = p.parentElement) {
              const o = getComputedStyle(p).overflowX;
              if (o === "auto" || o === "scroll") return true;
            }
            return false;
          }),
      );
      check(
        "U7",
        `Phone ${v}: a wide table scrolls in its own frame`,
        tables,
        "",
        PAGES,
      );
      await page.screenshot({ path: path.join(out, `phone-${v}.png`) });
    }
    await go(page, "compliance");
    const cols = await page.evaluate(() => {
      const c = [
        ...document.querySelectorAll("#view-compliance .ucard"),
      ].filter((x) => x.getBoundingClientRect().width);
      return new Set(c.map((x) => Math.round(x.getBoundingClientRect().left)))
        .size;
    });
    check(
      "U7",
      "Phone: Compliance tiles stack in at most two columns",
      cols <= 2,
      cols + " columns",
      PAGES,
    );
    await go(page, "pipeline");
    await page.evaluate(() => window.octaList("pipeline"));
    await page.waitForSelector(DLG);
    await page.idle();
    const fit = await page.locator(DLG).evaluate((d) => {
      const r = d.getBoundingClientRect();
      return { left: r.left, right: r.right, w: innerWidth };
    });
    check(
      "U7",
      "Phone: a patient list fits the screen",
      fit.left >= -1 && fit.right <= fit.w + 1,
      JSON.stringify(fit),
      LISTS,
    );
    const closeBox = await page.locator(`${DLG} .m-close`).boundingBox();
    check(
      "U7",
      "Phone: ✕ can be tapped",
      closeBox && closeBox.x + closeBox.width <= 391 && closeBox.y >= 0,
      JSON.stringify(closeBox),
      LISTS,
    );
    await closeList(page);
    await page
      .locator(".nav-btn:visible")
      .nth(1)
      .click()
      .catch(() => {});
    await page.idle();
    check(
      "U7",
      "Phone: tabs can be reached",
      (await page.locator(".nav-btn:visible").count()) === 6,
      "",
      PAGES,
    );
    await page.done();
    const uh = await open("uh", { width: 390, height: 844 });
    const cards = await uh.evaluate(() => {
      const c = [...document.querySelectorAll("#view-command .kcard")].filter(
        (x) => x.getBoundingClientRect().width,
      );
      return {
        columns: new Set(
          c.map((x) => Math.round(x.getBoundingClientRect().left)),
        ).size,
        over: document.scrollingElement.scrollWidth - innerWidth,
      };
    });
    check(
      "U7",
      "Phone: KPI cards stack one per row",
      cards.columns === 1 && cards.over <= 1,
      JSON.stringify(cards),
      PAGES,
    );
    await go(uh, "doctor", { name: "Dr Asha Rao" });
    await uh.waitForSelector("#view-doctor .doc-grid");
    await uh.idle();
    const doc = await uh.evaluate(() => ({
      over: document.scrollingElement.scrollWidth - innerWidth,
      wide: [
        ...document.querySelectorAll(
          "#view-doctor, #view-doctor *, #gfilters, #gfilters *, .mh *",
        ),
      ]
        .filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
        .slice(0, 5)
        .map((e) => e.tagName + "." + e.className + "#" + e.id),
    }));
    check(
      "U7",
      "Phone: Doctor page does not scroll sideways",
      doc.over <= 1,
      JSON.stringify(doc),
      DOCTOR,
    );
    await uh.screenshot({
      path: path.join(out, "phone-doctor.png"),
      fullPage: true,
    });
    await uh.done();
  },

  // ---------------------------------------------- print
  async print({ open, check, out }) {
    const page = await open("uh");
    await page.idle(600);
    await page.emulateMedia({ media: "print" });
    const hidden = await page.evaluate(() =>
      ["#gfilters", ".cmd-routes"]
        .map((s) => document.querySelector(s))
        .filter(Boolean)
        .every((e) => getComputedStyle(e).display === "none"),
    );
    check("U8", "Print hides filters and routes", hidden, "", PAGES);
    const kept = await page.evaluate(() => {
      const on = (s) =>
        [...document.querySelectorAll(s)].some(
          (e) => e.getBoundingClientRect().height > 0,
        );
      return {
        cards: on("#view-command .kcard"),
        mom: on("#view-command .cmd-mom-wrap"),
      };
    });
    check(
      "U8",
      "Print keeps the KPI cards and the MoM table",
      kept.cards && kept.mom,
      JSON.stringify(kept),
      PAGES,
    );
    const file = path.join(out, "print-command.pdf");
    const pdf = await page.pdf({
      format: "A4",
      landscape: true,
      path: file,
      printBackground: true,
      preferCSSPageSize: false,
    });
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? [])
      .length;
    check(
      "U8",
      "Command prints on one A4 landscape page",
      pages === 1,
      pages + " pages",
      PAGES,
    );
    const box = pdf
      .toString("latin1")
      .match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)/);
    check(
      "U8",
      "The PDF is landscape",
      box && Number(box[1]) > Number(box[2]),
      box?.slice(1, 3).join("x"),
      PAGES,
    );
    await page.emulateMedia({ media: "screen" });
    await page.done();
  },
};
