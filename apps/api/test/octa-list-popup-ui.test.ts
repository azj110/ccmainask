import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

const script = readFileSync(
  new URL("../../web/public/octa/runtime.js", import.meta.url),
  "utf8",
);

type El = {
  tag: string;
  textContent: string;
  value: string;
  checked?: boolean;
  disabled: boolean;
  hidden?: boolean;
  id?: string;
  className?: string;
  children: El[];
  onclick?: () => unknown;
  onchange?: () => unknown;
  options: El[];
  append(...c: El[]): void;
  replaceChildren(...c: El[]): void;
  setAttribute(k: string, v: string): void;
  attrs: Record<string, string>;
};
const walk = (n: El): El[] => [n, ...n.children.flatMap(walk)];

function harness(globalUnit = "Hitech City") {
  const make = (tag: string): El => {
    const n = {
      tag,
      textContent: "",
      value: "",
      disabled: false,
      children: [] as El[],
      style: {},
      dataset: {},
      attrs: {} as Record<string, string>,
      get options() {
        return this.children;
      },
      append(...c: El[]) {
        this.children.push(...c);
      },
      prepend(...c: El[]) {
        this.children.unshift(...c);
      },
      replaceChildren(...c: El[]) {
        this.children = c;
      },
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
      },
      addEventListener() {},
      removeEventListener() {},
      showModal() {
        const self = this as unknown as El;
        if (self.id !== "octa-confirm") return;
        const press = (node: El): boolean =>
          node.textContent === "Download"
            ? (node.onclick?.(), true)
            : node.children.some(press);
        press(self);
      },
      close() {},
      remove() {},
      click() {},
      querySelectorAll: () => [],
    };
    return n as unknown as El;
  };
  const page = make("main");
  const body = make("body");
  const dialog = () =>
    body.children.findLast(
      (c) => c.tag === "dialog" && c.id === "octa-dialog",
    ) as El | undefined;
  const context = createContext({
    console,
    URLSearchParams,
    AbortController,
    DOMException,
    CustomEvent: class {},
    setTimeout,
    queueMicrotask,
    addEventListener() {},
    location: { reload() {} },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    document: {
      body,
      createElement: make,
      querySelector: () => page,
      querySelectorAll: () => [],
      getElementById: (id: string) => (id === "octa-dialog" ? dialog() : null),
      addEventListener() {},
    },
  }) as Record<string, unknown>;
  context.window = context;
  const gets: URL[] = [];
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const reply = {
    rows: [
      {
        uhid: "A1",
        department: "Cardiology",
        doctor: "Dr A",
        unitKey: "nampally",
      },
      {
        uhid: "A2",
        department: "Neurology",
        doctor: "Dr B",
        unitKey: "nampally",
      },
    ] as Record<string, unknown>[],
    hasMore: true,
    summary: {
      total: 250,
      valueL: 12.5,
      unpriced: 2,
      aged14: 90,
      advised: 1000,
      ofAdvisedPct: 25,
      byStatus: {},
    },
    options: {
      unit: ["hitech", "nampally"],
      department: ["Cardiology", "Neurology"],
      doctor: ["Dr A", "Dr B"],
      payor: ["CGHS"],
      admissionType: ["Medical"],
      reason: ["Aged out"],
    } as Record<string, string[]>,
  };
  const files: { status?: number; body?: unknown } = {};
  context.fetch = async (
    path: string,
    options: { method?: string; body?: string } = {},
  ) => {
    if (options.method === "POST") {
      posts.push({ path, body: JSON.parse(options.body ?? "{}") });
      const status = path.includes("/actions/export")
        ? (files.status ?? 200)
        : 200;
      return {
        ok: status < 400,
        status,
        json: async () =>
          path.includes("/actions/export")
            ? (files.body ?? {})
            : {
                draft: { subject: "s", body: "b" },
                from: "x via Command Center",
                messages: [],
              },
        blob: async () => "bytes",
        headers: new Headers({
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "X-Export-Source-Status": "available",
          "X-Export-Pagination": "complete",
          "X-Export-Consistency": "unverified",
        }),
      };
    }
    const url = new URL(path, "http://x");
    gets.push(url);
    const summary = url.searchParams.get("view") === "summary";
    return {
      ok: true,
      status: 200,
      json: async () =>
        summary
          ? {
              status: "available",
              rows: [],
              summary: reply.summary,
              options: reply.options,
            }
          : {
              status: "available",
              columns: [
                { key: "uhid", label: "UHID" },
                { key: "doctor", label: "Doctor" },
              ],
              rows: reply.rows,
              page: Number(url.searchParams.get("page")),
              pageSize: 100,
              hasMore: reply.hasMore,
            },
    };
  };
  context.OCTA_RENDER = {
    filters: () => ({
      unit: globalUnit,
      basis: "adv",
      dateFrom: "2026-10-01",
      dateTo: "2026-10-31",
      payor: "All",
      casemix: "All",
    }),
    currentView: () => "pipeline",
    actionFilters: () => ({}),
  };
  runInContext(
    script.replace(
      "  boot();\n})();",
      `  me = { pages: ['pipeline','conversion','reports','command-center'], units: [{key:'hitech',label:'Hitech City'},{key:'nampally',label:'Nampally'}], profile: { patientDetail: true, exportAndEmail: true, role: 'unit-head' } };
  window.OCTA = window.OCTA || {};
  Object.assign(window.OCTA, { drill, composeAction, exportView });
  window.testInstall = () => { };
})();`,
    ),
    context,
  );
  const octa = context.OCTA as {
    drill: (k: string, s?: object) => Promise<void>;
  };
  const nodes = () => walk(dialog()!);
  const button = (text: string) =>
    nodes().find((n) => n.tag === "button" && n.textContent.startsWith(text))!;
  const select = (label: string) =>
    nodes().find((n) => n.tag === "select" && n.attrs["aria-label"] === label)!;
  const tile = (label: string) => {
    const shell = nodes().find(
      (n) =>
        n.className?.startsWith("mk") && n.children[1]?.textContent === label,
    );
    return shell?.children[0]?.textContent;
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return {
    octa,
    gets,
    posts,
    reply,
    files,
    nodes,
    button,
    select,
    tile,
    settle,
    dialog,
  };
}

it("shows v21's Lost tiles from the server, not the loaded rows", async () => {
  const ui = harness();
  await ui.octa.drill("lost");
  await ui.settle();
  expect(ui.tile("Lost")).toBe("250");
  expect(ui.tile("Of advised")).toBe("25%");
  expect(ui.tile("Value")).toBe("₹12.50 L");
  expect(ui.tile("Selected")).toBe("0");
  expect(
    ui
      .nodes()
      .map((n) => n.textContent)
      .join(" "),
  ).toContain("2 leads have no ARPD price");
});

it("shows the pipeline's Value and 14-day count for the whole list", async () => {
  const ui = harness();
  await ui.octa.drill("pipeline");
  await ui.settle();
  expect(ui.tile("Leads in view")).toBe("250");
  expect(ui.tile("Value")).toBe("₹12.50 L");
  expect(ui.tile("Aged 14 d or more")).toBe("90");
});

it("says a tile is not available when the tile read fails, and still lists rows", async () => {
  const ui = harness();
  ui.reply.summary = null as never;
  await ui.octa.drill("lost");
  await ui.settle();
  expect(ui.tile("Of advised")).not.toMatch(/\d/);
  expect(ui.nodes().some((n) => n.tag === "table")).toBe(true);
});

it("labels its selects above the controls and fills them from the server", async () => {
  const ui = harness();
  await ui.octa.drill("lost");
  await ui.settle();
  const labels = ui
    .nodes()
    .filter((n) => n.className === "sf")
    .map((n) => n.textContent);
  expect(labels).toEqual([
    "Lead Age",
    "Lost Reason",
    "Dept",
    "Doctor",
    "Payor",
    "Admission Type",
  ]);
  expect(ui.select("Dept").options.map((o) => o.textContent)).toEqual([
    "All",
    "Cardiology",
    "Neurology",
  ]);
  // Not rows' values: the second page's doctors are here before it loads.
  ui.reply.rows = [];
  expect(ui.select("Payor").options.map((o) => o.textContent)).toEqual([
    "All",
    "CTI",
    "Non-CTI",
    "CGHS",
  ]);
  expect(ui.button("✉ Send selected to SPOC")).toBeDefined();
  expect(ui.button("Download Excel")).toBeDefined();
});

it.each([
  ["Lost Reason", "reasonGroup", "Aged out"],
  ["Lead Age", "leadAge", "8-14"],
  ["Dept", "listDepartment", "Cardiology"],
  ["Doctor", "doctor", "Dr A"],
  ["Payor", "payorName", "CGHS"],
  ["Admission Type", "admissionType", "Medical"],
])(
  "%s narrows rows and tiles, and clears the ticks",
  async (label, key, value) => {
    const ui = harness();
    await ui.octa.drill("lost");
    await ui.settle();
    const boxes = ui
      .nodes()
      .filter((n) => n.attrs["aria-label"]?.startsWith("Select A"));
    boxes[0]!.checked = true;
    boxes[0]!.onchange!();
    expect(ui.tile("Selected")).toBe("1");
    const before = ui.gets.length;
    const select = ui.select(label);
    select.value = value;
    select.onchange!();
    await ui.settle();
    const reads = ui.gets.slice(before);
    expect(reads).toHaveLength(2);
    for (const read of reads) expect(read.searchParams.get(key)).toBe(value);
    expect(ui.tile("Selected")).toBe("0");
  },
);

it("sends a Payor group as the CTI rule, not as a name", async () => {
  const ui = harness();
  await ui.octa.drill("lost");
  await ui.settle();
  const select = ui.select("Payor");
  select.value = "group:CTI";
  select.onchange!();
  await ui.settle();
  const read = ui.gets.at(-1)!;
  expect(read.searchParams.get("payor")).toBe("CTI");
  expect(read.searchParams.has("payorName")).toBe(false);
});

it("offers Dept on Captured, Advised and Converted through a route that accepts it", async () => {
  for (const kind of ["captured", "advised", "admitted"]) {
    const ui = harness();
    await ui.octa.drill(kind);
    await ui.settle();
    const select = ui.select("Dept");
    select.value = "Cardiology";
    select.onchange!();
    await ui.settle();
    const read = ui.gets.at(-1)!;
    expect(read.pathname).toContain("/list/" + kind);
    expect(read.searchParams.get("listDepartment")).toBe("Cardiology");
    expect(read.searchParams.has("department")).toBe(false);
  }
});

it("Selected follows ticks, and Select All covers the whole filtered list", async () => {
  const ui = harness();
  await ui.octa.drill("lost");
  await ui.settle();
  const all = ui.nodes().find((n) => n.attrs["aria-label"] === "Select all")!;
  all.checked = true;
  all.onchange!();
  expect(ui.tile("Selected")).toBe("250");
  const box = ui.nodes().find((n) => n.attrs["aria-label"] === "Select A1")!;
  expect(box.checked).toBe(true);
  box.checked = false;
  box.onchange!();
  expect(ui.tile("Selected")).toBe("249");
});

it("narrows Download Excel by the ticks, as Email", async () => {
  const ui = harness();
  await ui.octa.drill("lost");
  await ui.settle();
  const box = ui.nodes().find((n) => n.attrs["aria-label"] === "Select A1")!;
  box.checked = true;
  box.onchange!();
  await ui.button("Download Excel").onclick!();
  expect(ui.posts.at(-1)!.body.uhids).toEqual(["A1"]);
  const all = ui.nodes().find((n) => n.attrs["aria-label"] === "Select all")!;
  all.checked = true;
  all.onchange!();
  await ui.button("Download Excel").onclick!();
  expect(ui.posts.at(-1)!.body).not.toHaveProperty("uhids");
  expect(ui.posts.at(-1)!.body).not.toHaveProperty("exceptUhids");
  box.checked = false;
  box.onchange!();
  await ui.button("Download Excel").onclick!();
  expect(ui.posts.at(-1)!.body.exceptUhids).toEqual(["A1"]);
});

it("says a refused download in plain words, with no codes", async () => {
  for (const [code, words] of [
    ["export_limit_exceeded", "too long for one file"],
    ["export_timeout", "took too long"],
    ["source_unavailable", "couldn't be read"],
    ["export_scope_denied", "don't have access"],
    ["invalid_request", "can't be prepared"],
  ] as const) {
    const ui = harness();
    await ui.octa.drill("pipeline");
    await ui.settle();
    ui.files.status = 503;
    ui.files.body = { error: code, reason: "SLM Lead Status2 mapping" };
    await ui.button("Download Excel").onclick!();
    const text = ui
      .nodes()
      .map((n) => n.textContent)
      .join(" ");
    expect(text).toContain(words);
    expect(text).not.toContain(code);
    expect(text).not.toContain("Download failed");
    expect(text).not.toContain("SLM Lead Status2");
  }
});

it("never says backend support or broader rows anywhere in the runtime", () => {
  expect(script).not.toContain("pending backend support");
  expect(script).not.toContain("No broader rows requested");
  expect(script).not.toContain("Download failed");
});

// Open risk from the audit: the popup's unit against the page's unit.
it("emails the unit the popup shows, never the page's unit", async () => {
  const ui = harness("Hitech City");
  await ui.octa.drill("pipeline", { unit: "nampally" });
  await ui.settle();
  await ui.button("Email").onclick!();
  await ui.settle();
  const post = ui.posts.find((p) => p.path.includes("/actions/compose"))!;
  expect(post.body.unitKey).toBe("nampally");
});

it("emails ticked rows under All units for the unit they belong to", async () => {
  const ui = harness("All units");
  await ui.octa.drill("pipeline");
  await ui.settle();
  const box = ui.nodes().find((n) => n.attrs["aria-label"] === "Select A1")!;
  box.checked = true;
  box.onchange!();
  await ui.button("Email selected").onclick!();
  await ui.settle();
  const post = ui.posts.find((p) => p.path.includes("/actions/compose"))!;
  expect(post.body.unitKey).toBe("nampally");
  expect((post.body.selection as { filters: object }).filters).toMatchObject({
    uhids: ["A1"],
  });
});

it("asks which unit, rather than refusing, for a whole list across units", async () => {
  const ui = harness("All units");
  await ui.octa.drill("pipeline");
  await ui.settle();
  await ui.button("Email").onclick!();
  expect(ui.posts).toHaveLength(0);
  expect(
    ui
      .nodes()
      .map((n) => n.textContent)
      .join(" "),
  ).toContain("An email goes to one unit");
  const unit = ui.select("Unit");
  unit.value = "nampally";
  unit.onchange!();
  await ui.settle();
  expect(ui.gets.at(-1)!.searchParams.get("unit")).toBe("nampally");
  await ui.button("Email").onclick!();
  await ui.settle();
  expect(
    ui.posts.find((p) => p.path.includes("/actions/compose"))!.body.unitKey,
  ).toBe("nampally");
});

it("needs a tick before Send selected to SPOC, as on v21", async () => {
  const ui = harness();
  await ui.octa.drill("lost");
  await ui.settle();
  await ui.button("✉ Send selected to SPOC").onclick!();
  expect(ui.posts).toHaveLength(0);
  expect(
    ui
      .nodes()
      .map((n) => n.textContent)
      .join(" "),
  ).toContain("Select at least one lead to send.");
});

it("keeps Email hidden on an SLM-narrowed list", async () => {
  const ui = harness();
  await ui.octa.drill("pipeline", { slm: "S1" });
  await ui.settle();
  expect(ui.button("Email").hidden).toBe(true);
});

it("sorts on the server for a user with ticks, and keeps the ticks", async () => {
  const ui = harness();
  await ui.octa.drill("lost");
  await ui.settle();
  const box = ui.nodes().find((n) => n.attrs["aria-label"] === "Select A1")!;
  box.checked = true;
  box.onchange!();
  const head = ui
    .nodes()
    .find((n) => n.tag === "th" && n.textContent === "Doctor")!;
  expect(head.attrs.onclick).toBeDefined(); // Tells the page-wide sort to leave this table alone.
  head.onclick!();
  await ui.settle();
  let read = ui.gets.at(-1)!;
  expect(read.pathname).toContain("/list/lost");
  expect(read.searchParams.get("sortBy")).toBe("doctor");
  expect(read.searchParams.get("sortDir")).toBe("desc");
  expect(ui.tile("Selected")).toBe("1");
  ui.nodes().find((n) => n.tag === "th" && n.textContent === "Doctor")!
    .onclick!();
  await ui.settle();
  read = ui.gets.at(-1)!;
  expect(read.searchParams.get("sortDir")).toBe("asc");
});

it("the email unit picker leaves the open list's filters alone", async () => {
  const ui = harness("All units");
  await ui.octa.drill("pipeline");
  await ui.settle();
  const listUnit = ui.select("Unit");
  await ui.button("Email").onclick!();
  const pick = ui
    .nodes()
    .find((n) => n.attrs["aria-label"] === "Unit for this email")!;
  pick.value = "nampally";
  const form = ui.nodes().find((n) => n.tag === "form")!;
  await (form as unknown as { onsubmit: (e: unknown) => unknown }).onsubmit({
    preventDefault() {},
  });
  await ui.settle();
  expect(
    ui.posts.find((p) => p.path.includes("/actions/compose"))!.body.unitKey,
  ).toBe("nampally");
  expect(listUnit.value).toBe("");
});
