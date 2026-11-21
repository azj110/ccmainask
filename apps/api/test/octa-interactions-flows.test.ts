import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { approve, bootApp, type Payload } from "./octa-interactions-harness.js";

const ADVISED_DETAIL_ROWS = [
  ["Cardiology", "Dr A", 100, 50, 50, 20, null, 10],
  ["Cardiology", "Dr B", 100, 50, 50, 20, null, 10],
  ["Neurology", "Dr C", 100, 10, 10, 90, null, 9],
  ["Orthopaedics", "Dr D", 100, 40, 40, 25, null, 10],
];
const withDoctors = (p: Payload) => {
  p.advised.detail = { opip: { deptDoc: ADVISED_DETAIL_ROWS } };
};

describe("U13 Top 5 Problem Doctors (owner decision 2026-11-06)", () => {
  const row = (over: Record<string, unknown>) => ({
    department: "Cardiology",
    doctor: "Dr A",
    advised: 50,
    converted: 10,
    rate: 20,
    target: 80,
    shortfall: 30,
    status: "neutral",
    rank: 1,
    ...over,
  });
  const served = (rows: unknown[]) => (p: Payload) => {
    p.units[p.scope.homeUnit].problemDoctors = {
      status: "available",
      reason: null,
      target: 80,
      rows,
    };
  };
  it("renders the served rows with shared ranks and every column", () => {
    const { run } = bootApp(
      served([
        row({}),
        row({ doctor: "Dr B" }),
        row({ doctor: "Dr D", rank: 3 }),
      ]),
    );
    const html = run("problemDoctorsSection()");
    for (const heading of [
      "Advised",
      "Converted",
      "Rate",
      "Target",
      "Shortfall",
    ])
      expect(html).toContain(heading);
    expect(html.match(/<tr><td>1<\/td>/g)).toHaveLength(2);
    expect(html).toContain("<tr><td>3</td>");
    expect(html).toContain("openDoctor(");
  });
  it("shows the server's reason and no rows when unavailable", () => {
    const { run } = bootApp((p) => {
      p.units[p.scope.homeUnit].problemDoctors = {
        status: "source_unavailable",
        reason: "No approved Advised to IP target",
        target: null,
        rows: [],
      };
    });
    expect(run("problemDoctorsSection()")).toMatch(
      /Not available.*No approved Advised to IP target/,
    );
  });
  it("says Not available for a doctor with a missing input", () => {
    const { run } = bootApp(
      served([row({ advised: null, rate: null, shortfall: null, rank: null })]),
    );
    expect(run("problemDoctorsSection()")).toContain("Not available");
  });
  it.each([
    ["neutral", "neutral"],
    ["on", "green"],
    ["watch", "amber"],
    ["off", "red"],
  ])("colours status %s as %s, only from the server band", (status, cls) => {
    const { run } = bootApp(served([row({ status })]));
    expect(run("problemDoctorsSection()")).toContain("pill " + cls);
  });
});

describe("Illustrative targets (D-31)", () => {
  it.each([
    // KPI sheet: every percentage at 2 dp, the benchmark included.
    ["compliance", "adv", "95.00%"],
    ["advrate", "adv", "9.00%"],
    ["opip", "adv", "80.00%"],
  ])("shows %s illustrative %s %s with a grey badge", (key, basis, text) => {
    const { run } = bootApp();
    const html = run(`BASIS='${basis}';
      kpiCard({label:'x',unit:'%',key:'${key}',series:[],currentValue:50,previousValue:40,goodDir:'up',targetApproved:false,target:null,illustrative:illustrativeTarget('${key}')})`);
    expect(html).toContain("Benchmark");
    expect(html).toContain(text);
    expect(html).toMatch(/neutral/);
    expect(html).not.toMatch(/k-status[^"]*(red|amber|green)/);
  });

  it("uses the approved value and drops the illustrative label once an Admin saves", () => {
    const { run } = bootApp((p) => {
      approve(p, { ADVISED_TARGET: 0.09 });
      p.config.statusBands = { on: 1, watch: 0.8 };
    });
    const card = run(
      "activeKpis().find((k) => k.key === 'advrate') || {key:'advrate'}",
    );
    if (card.currentValue !== undefined) {
      expect(card.targetApproved).toBe(true);
      expect(card.target).toBeCloseTo(9);
    }
    expect(run("cardTargetFromSettings('advrate')")).toBeCloseTo(9);
  });
});

describe("drill chain", () => {
  it("expands any department, not only Cardiology, to linked doctors", () => {
    const { run } = bootApp((p) => {
      withDoctors(p);
      p.db.conversion.depts = [
        ["Neurology", 10, 1, 1, 1, 5, 50, 2, 40, 1, 50, 0, 0, 1, 1, 1],
      ];
    });
    run("toggleConvDept('Neurology')");
    const html = run("conversionDoctorRows('Neurology')");
    expect(html).toContain("Dr C");
    expect(html).toContain("openDoctor(");
    expect(html).toContain("toggleConvDoctor(");
  });

  it("walks Doctor to Payor to a patient list with exact server filters", async () => {
    const drill = vi.fn(async () => {});
    const { run } = bootApp(withDoctors, { drill });
    run("toggleConvDept('Neurology');toggleConvDoctor('Neurology','Dr C')");
    const html = run("conversionDoctorRows('Neurology')");
    expect(html).toContain("CTI");
    expect(html).toContain("Non-CTI");
    run("convPatients('Neurology','Dr C','CTI')");
    // The table's own labels, over everyone advised, not only the open leads.
    expect(drill).toHaveBeenCalledWith("advised", {
      deptLabel: "Neurology",
      doctorLabel: "Dr C",
      payor: "CTI",
      title: "Dr C · CTI",
    });
  });

  it("routes a doctor name to the doctor page", () => {
    const { run } = bootApp();
    run("var goCalls=[];go=(v,o)=>goCalls.push([v,o]);openDoctor('Dr C')");
    expect(run("goCalls")[0][0]).toBe("doctor");
    expect(run("goCalls")[0][1].name).toBe("Dr C");
  });

  it("escapes a hostile doctor name in the link", () => {
    const { run } = bootApp();
    const html = run(`octaDoctorLink("<img src=x onerror=alert(1)>")`);
    expect(html).not.toContain("<img");
  });
});

describe("OPP as procedures", () => {
  const opp = {
    fulfilledLabel: "Converted",
    funnel: {
      captured: 200,
      advised: 14,
      fulfilled: 6,
      fulfilledBase: 14,
      agedOver7: 5,
    },
    deptDoc: [["Cardiology", "Dr A", 200, 14, 7, 42.86, null, 6, 14]],
    unitNotes: [],
    procedures: [
      ["Angiogram", 10, 5],
      ["Biopsy", 4, 1],
    ],
    status: "available",
  };
  it("is a procedure view, converted on the unit's mark, with its two leakage tiles", () => {
    const { run, node } = bootApp((p) => {
      p.advised.detail.opp = opp;
    });
    run("renderOpp()");
    const html = node("svc-opp").innerHTML as string;
    expect(html).not.toMatch(/Rx Issued|Pharmacy|Filled Outside|scripts/i);
    expect(html).toContain("Top 5 Opportunities");
    expect(html).toContain("marks the procedure converted");
    expect(html).toContain("openModal('oppleak')");
    expect(html).toContain("openOppAged()");
    // 14 advised, 6 converted: 8 not converted, 5 of them a week past advice.
    expect(html).toContain(">8<");
    expect(html).toContain(">5<");
    expect(html).not.toContain("NaN");
  });

  it("waits for its read, and never shows a figure before it lands", () => {
    const { run, node } = bootApp();
    run("renderOpp()");
    const html = node("svc-opp").innerHTML as string;
    expect(html).toMatch(/Loading this service/);
    expect(html).not.toMatch(/\d+\.\d{2}%/);
  });

  it("fills Top 5 at procedure grain with advised, converted, conversion", () => {
    const { run, node } = bootApp((p) => {
      p.advised.detail.opp = opp;
    });
    run("renderOpp()");
    const body = node("opp-top5-body").innerHTML as string;
    expect(body).toContain("Angiogram");
    expect(body).toContain("50.00%");
    expect(body).toContain("openOppProcedure(");
  });

  it("says per unit where there is no LINAC, and what converted means", () => {
    const { run, node } = bootApp((p) => {
      p.advised.detail.linac = {
        ...opp,
        fulfilledLabel: "Billed",
        procedures: undefined,
        unitNotes: ["Unit has no LINAC: Malakpet."],
      };
    });
    run("renderLinac()");
    const html = node("svc-linac").innerHTML as string;
    expect(html).toContain("Unit has no LINAC: Malakpet.");
    expect(html).toMatch(/Radiation Oncology/);
    expect(html).toContain("Consultation bills don");
  });
});

describe("Work now, follow-up, Send leads, Select All", () => {
  const stale = (p: Payload) => {
    p.db.pipeline.staleHot = [
      ["Asha", "Dr A", "Cardiology", 5, 10, 20],
      ["Asha", "Dr B", "Neurology", 2, 4, 16],
      ["Ravi", "Dr C", "Orthopaedics", 3, 6, 15],
    ];
  };
  it("groups stale leads by SLM", () => {
    const { run, node } = bootApp(stale);
    run("octaWorkNow()");
    const html = node("m-body").innerHTML as string;
    expect(html).toContain("Asha");
    expect(html).toContain("Ravi");
    expect(
      run("workNowGroups().map((g) => g.slm + ':' + g.count).join()"),
    ).toBe("Asha:7,Ravi:3");
  });

  it("says so when there is nothing stale", () => {
    const { run, node } = bootApp();
    run("octaWorkNow()");
    expect(node("m-body").innerHTML).toContain("No stale leads");
  });

  it("Select All ticks only rows showing, and selecting sends nothing", () => {
    const req = vi.fn(async () => ({}));
    const { run } = bootApp(stale, { request: req });
    run("octaWorkNow(); workNowFilter('rav'); workNowSelectAll()");
    expect(run("[...WORK_NOW.selected].join()")).toBe("Ravi");
    expect(req).not.toHaveBeenCalled();
  });

  it("asks the composer action for the ticked SLMs themselves, one email each", async () => {
    const composeAction = vi.fn(async () => {});
    const req = vi.fn();
    const { run } = bootApp(stale, { composeAction, request: req });
    await run(
      "octaWorkNow(); workNowFilter(''); workNowSelectAll(); workNowPrepare()",
    );
    expect(composeAction).toHaveBeenCalledTimes(1);
    const [action, options] = composeAction.mock.calls[0] as unknown as [
      string,
      { kind: string; scope: unknown; slms: string[]; departments?: unknown },
    ];
    expect(action).toBe("workNow");
    expect(options.kind).toBe("pipeline");
    expect(options.scope).toEqual({ ageSubset: "stale" });
    // SLMs, not their departments: another SLM's leads in a shared department stay out.
    expect([...options.slms].sort()).toEqual(
      [...new Set(run("workNowGroups().map((g) => g.slm)") as string[])].sort(),
    );
    expect(options.departments).toBeUndefined();
    expect(req).not.toHaveBeenCalled();
  });

  it("sends only the one SLM ticked", async () => {
    const composeAction = vi.fn(async () => {});
    const { run } = bootApp(stale, { composeAction });
    await run(
      "octaWorkNow(); workNowFilter('rav'); workNowSelectAll(); workNowPrepare()",
    );
    const options = (composeAction.mock.calls[0] as unknown as unknown[])[1];
    expect(options).toMatchObject({
      scope: { ageSubset: "stale" },
      slms: ["Ravi"],
    });
  });

  it("sends nothing and opens nothing with nobody ticked", async () => {
    const composeAction = vi.fn(async () => {});
    const { run } = bootApp(stale, { composeAction });
    await run("octaWorkNow(); workNowPrepare()");
    expect(composeAction).not.toHaveBeenCalled();
  });

  it("Send leads uses the composer action when the runtime provides it", () => {
    const sendLeads = vi.fn();
    const { run } = bootApp(undefined, { sendLeads });
    run("sendLeads('surgical')");
    expect(sendLeads).toHaveBeenCalledWith("surgical");
  });

  it("Send leads pre-fills the composer for the Operations Head", () => {
    const compose = vi.fn();
    const { run } = bootApp(
      (p) => {
        p.scope.units[0].opsHead = "ops@test.example";
      },
      { compose },
    );
    run("sendLeads('surgical')");
    expect(compose).toHaveBeenCalledTimes(1);
    const args = compose.mock.calls[0]!;
    expect(args[0]).toBe("ops@test.example");
    expect(args[1]).toMatch(/Surgical/i);
    expect(args[2]).toMatch(/Contract test unit/);
  });

  it("Send leads names the missing Operations Head and opens no composer", () => {
    const compose = vi.fn();
    const { run, node } = bootApp(undefined, { compose });
    run("sendLeads('medical')");
    expect(compose).not.toHaveBeenCalled();
    expect(node("m-body").innerHTML).toMatch(/Operations Head.*nothing sent/is);
  });

  it("Ask for follow-up is routed by department, never by a name", async () => {
    const composeAction = vi.fn(async () => {});
    const { run, payload } = bootApp(undefined, { composeAction });
    expect(payload).toBeDefined();
    await run("askFollowUp('Cardiology','Dr A')");
    expect(composeAction).toHaveBeenCalledWith("followup", {
      kind: "pipeline",
      scope: { department: "Cardiology", doctor: "Dr A" },
    });
  });
});

describe("Conversion tabs and charts", () => {
  it("has the nine PRD service tabs, opening on Admission", () => {
    const { run, node } = bootApp();
    run("renderConversion()");
    const html = node("view-conversion").innerHTML as string;
    for (const tab of [
      "Admission",
      "PET-CT",
      "CT",
      "MRI",
      "USG",
      "LAB",
      "Pharmacy",
      "LINAC",
      "OPP",
    ])
      expect(html).toContain(`svcTab(this,'${tab}')`);
    expect(html).not.toContain("svcTab(this,'Service')");
    expect(html).toMatch(/class="on"[^>]*svcTab\(this,'Admission'\)/);
  });

  it("shows a service tab from advised data, and unavailable without it", () => {
    const { run, node } = bootApp((p) => {
      p.advised.detail = {
        ct: {
          funnel: { captured: 100, advised: 20, fulfilled: 5 },
          fulfilledLabel: "Billed",
          deptDoc: [],
        },
      };
    });
    run("renderSvcOther('CT')");
    expect(node("svc-other").innerHTML).toContain("25.00%");
    run("renderSvcOther('USG')");
    expect(node("svc-other").innerHTML).toMatch(/Loading this service/);
  });

  it("makes bar and doughnut charts drillable, and trend points read in place", () => {
    const openPipeDetail = vi.fn();
    const { run, charts, context } = bootApp();
    context.openPipeDetail = openPipeDetail;
    run(
      `makeChart('ch-age',{type:'bar',data:{labels:['15–30 days'],datasets:[{data:[3]}]},options:{}})`,
    );
    const options = charts[0]!.options as {
      onClick: (e: unknown, els: { index: number }[]) => void;
    };
    options.onClick({}, [{ index: 0 }]);
    expect(openPipeDetail).toHaveBeenCalledWith(
      expect.objectContaining({ age: "15–30 days" }),
    );
    run(
      `makeChart('ct-cv-conv',{type:'line',data:{labels:['Jan'],datasets:[{data:[7]}]},options:{}})`,
    );
    expect(() =>
      (charts[1]!.options as typeof options).onClick({}, [{ index: 0 }]),
    ).not.toThrow();
  });

  it("does not hard-code four KPI columns, so phones can stack", () => {
    const { run, node } = bootApp();
    run("renderCommand()");
    expect(node("view-command").innerHTML).not.toContain(
      "grid-template-columns:repeat(4,1fr)",
    );
    const css = readFileSync(
      new URL("../../web/public/octa/octa.css", import.meta.url),
      "utf8",
    );
    expect(css).toMatch(/@media print/);
    expect(css).toMatch(/@page\s*\{[^}]*landscape/);
    expect(css).toMatch(/\.kgrid-4/);
  });
});

describe("Screens stream requests", () => {
  it("renders no null% on SLM or advised templates", () => {
    const { run, node } = bootApp((p) => {
      const nullify = (v: unknown): unknown =>
        Array.isArray(v)
          ? v.map(nullify)
          : v && typeof v === "object"
            ? Object.fromEntries(
                Object.entries(v).map(([k, x]) => [k, nullify(x)]),
              )
            : typeof v === "number"
              ? null
              : v;
      p.db.slm.cards = nullify(p.db.slm.cards);
      p.db.slm.reportTotal = nullify(p.db.slm.reportTotal);
      p.db.slm.callCoverage = nullify(p.db.slm.callCoverage);
      p.db.slm.converted = nullify(p.db.slm.converted);
    });
    run("renderSlm()");
    const html = node("view-slm").innerHTML as string;
    expect(html).not.toMatch(/null%|undefined%|NaN%|Not available%/);
  });

  it("keeps PET on All units when any unit in scope runs PET", () => {
    const { run } = bootApp((p) => {
      p.scope.units[0].services = ["PET-CT"];
      p.units["All units"] = p.units[p.scope.units[0].name];
    });
    run("ACTIVE_UNIT='All units'");
    expect(run("activeKpis().map((k) => k.key).join()")).toContain("pet");
  });

  it("shows the LINAC card as unavailable unless capability is explicitly off", () => {
    const { run } = bootApp();
    expect(run("activeKpis().map((k) => k.key).join()")).toContain("linac");
  });

  it("shows a department's EMR share in the EMR cell when the row has it", () => {
    const { run } = bootApp();
    expect(run("splitOnlyCell(80, 'X', 20)")).toContain("20");
    expect(run("splitOnlyCell(80, 'X')")).toContain("Not available");
  });
});

describe("Settings", () => {
  const settings = () => {
    const stored: Record<string, unknown> = {};
    const store = {
      getItem: vi.fn(async (k: string) => stored[k] ?? null),
      setItem: vi.fn(async (k: string, v: unknown) => {
        stored[k] = typeof v === "string" ? JSON.parse(v) : v;
      }),
    };
    return { stored, store };
  };
  it("offers every Settings section the PRD names", () => {
    const { store } = settings();
    const { run, node } = bootApp(undefined, {
      store,
      canAccessSettings: () => true,
    });
    run("renderSettings()");
    const html = node("view-settings").innerHTML as string;
    for (const title of [
      "Clusters",
      "PET and OPP capability",
      "ARPD",
      "SLM routing",
      "Recipient groups",
      "Email templates",
      "Change log",
      "Add user",
    ])
      expect(html).toContain(title);
    expect(html).not.toContain("Adding staff is unavailable");
    for (const key of ["CONVM_RED", "STALE_WARN", "ADVISED_TO_IP_TARGET"])
      expect(
        run("settingsThresholdRows({}).map((t) => t[0]).join()"),
      ).toContain(key);
  });

  it("saves SLM routing per unit and refuses a bad line", async () => {
    const { store, stored } = settings();
    const { run } = bootApp(undefined, {
      store,
      canAccessSettings: () => true,
    });
    await run(
      "saveSlmRoutingLines('test-unit','CARDIOLOGY = slm@test.example')",
    );
    expect(stored.slmRouting).toEqual({
      "test-unit": { CARDIOLOGY: "slm@test.example" },
    });
    await expect(
      run("saveSlmRoutingLines('test-unit','CARDIOLOGY = nobody')"),
    ).rejects.toThrow(/Department = email/);
  });

  it("names unmapped departments", () => {
    const { run } = bootApp((p) => {
      p.db.conversion.depts = [["CARDIOLOGY"], ["NEURO"]];
      p.db.compliance.depts = [["NEURO", 1, 1]];
    });
    expect(
      run("unmappedDepartments({CARDIOLOGY:'a@test.example'}).join()"),
    ).toBe("NEURO");
  });

  it("refuses to overwrite clusters or capability it has not loaded", async () => {
    const { store } = settings();
    const { run } = bootApp(undefined, {
      store,
      canAccessSettings: () => true,
    });
    await expect(run("writeClusters()")).rejects.toThrow(/not loaded/);
    await expect(run("writeCapabilities()")).rejects.toThrow(/not loaded/);
    // The Save buttons report it on their own status line instead of throwing to the page.
    await expect(run("saveClusters()")).resolves.toBeUndefined();
    expect(store.setItem).not.toHaveBeenCalled();
  });

  it("marks an unconfigured email template as the draft default", async () => {
    const { store } = settings();
    const { run, node } = bootApp(undefined, {
      store,
      canAccessSettings: () => true,
    });
    node("tpl-action").value = "followup";
    await run("showEmailTemplate()");
    expect(node("templates-status").textContent).toMatch(/draft/i);
  });

  it("saves ARPD as numbers per unit", async () => {
    const { store, stored } = settings();
    const { run } = bootApp(undefined, {
      store,
      canAccessSettings: () => true,
    });
    await run(
      `saveArpdLines('test-unit','Cardiology = 120000\\nNeurology=80000')`,
    );
    expect(stored.arpd).toEqual({
      "test-unit": { Cardiology: 120000, Neurology: 80000 },
    });
    await expect(
      run(`saveArpdLines('test-unit','Cardiology = lots')`),
    ).rejects.toThrow(/ARPD/);
  });

  it("saves recipient groups and rejects a bad address", async () => {
    const { store, stored } = settings();
    const { run } = bootApp(undefined, {
      store,
      canAccessSettings: () => true,
    });
    await run(`saveRecipientLines('Ops: a@test.example, b@test.example')`);
    expect(stored.recipientGroups).toEqual({
      Ops: ["a@test.example", "b@test.example"],
    });
    await expect(run(`saveRecipientLines('Ops: nope')`)).rejects.toThrow(
      /address/i,
    );
  });

  it("alert test reports the movement rule per unit, caps the range at 100%, and sends nothing", async () => {
    const compose = vi.fn();
    const request = vi.fn(async () => ({
      units: [
        {
          label: "Hitech City",
          outcome: "unusual",
          line: "Advised to IP rose 6 points: 99% at Hitech City (range 92% to 104.5%).",
        },
        {
          label: "Raipur",
          outcome: "not-compared",
          line: "not compared: insufficient history for trend, 5 of 12 complete weeks usable.",
        },
      ],
    }));
    const { run, node } = bootApp(undefined, { compose, request });
    node("exc-test-advip");
    await run("octaTestAlert('advip')");
    const html = node("exc-test-advip").innerHTML as string;
    expect(html).toContain("Would fire");
    expect(html).toContain("range 92% to 100%");
    expect(html).toContain(
      "insufficient history for trend, 5 of 12 complete weeks usable",
    );
    expect(request).toHaveBeenCalledWith("/api/octa/alerts/preview?rule=advip");
    expect(compose).not.toHaveBeenCalled();
  });

  it("alert test says so plainly when the server read is not there", async () => {
    const { run, node } = bootApp(undefined, {
      request: async () => {
        throw new Error("404");
      },
    });
    node("exc-test-compliance");
    await run("octaTestAlert('compliance')");
    expect(node("exc-test-compliance").innerHTML).toMatch(
      /Test not available yet/,
    );
  });

  it("Add user posts role, unit and page ticks with a long password", async () => {
    const req = vi.fn(async () => ({}));
    const { run } = bootApp(undefined, {
      request: req,
      canAccessSettings: () => true,
    });
    await run(
      `submitAddUser({userId:'new.user',password:'correct-horse-battery',displayName:'New',email:'n@test.example',role:'unit-user',unitKey:'test-unit',pages:['pipeline']})`,
    );
    const [path, init] = req.mock.calls[0] as unknown as [
      string,
      { body: string },
    ];
    expect(path).toBe("/api/octa/users");
    const body = JSON.parse(init.body);
    expect(body.userId).toBe("new.user");
    expect(body.user.role).toBe("unit-user");
    expect(body.user.unitKeys).toEqual(["test-unit"]);
    expect(body.user.pages).toEqual(["pipeline"]);
    await expect(
      run(`submitAddUser({userId:'x',password:'short',role:'unit-user'})`),
    ).rejects.toThrow(/12/);
  });

  it("Add user explains a User ID the API would refuse, before sending it", async () => {
    const req = vi.fn(async () => ({}));
    const { run } = bootApp(undefined, {
      request: req,
      canAccessSettings: () => true,
    });
    for (const id of ["Purnika", "two words", "-dash", ""])
      await expect(
        run(
          `submitAddUser({userId:${JSON.stringify(id)},password:'correct-horse-battery',displayName:'P',role:'cxo'})`,
        ),
      ).rejects.toThrow(/lowercase/);
    expect(req).not.toHaveBeenCalled();
  });
});

describe("Date labels (item 7)", () => {
  it("ships no fixed July dates in the shell", () => {
    for (const path of [
      "../../web/public/octa/body.html",
      "../../web/public/assets/v21.html",
    ]) {
      const html = readFileSync(new URL(path, import.meta.url), "utf8");
      expect(html).not.toMatch(/Jul 2026|2026-07-0/);
    }
  });
});
