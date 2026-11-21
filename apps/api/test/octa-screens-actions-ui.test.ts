import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";

const script = readFileSync(
  new URL("../../web/public/octa/runtime.js", import.meta.url),
  "utf8",
);
type El = {
  tag: string;
  textContent: string;
  value: string;
  disabled: boolean;
  children: El[];
  style: object;
  dataset: object;
  onsubmit?: (e: { preventDefault(): void }) => Promise<void>;
  onclick?: () => unknown;
  append(...c: El[]): void;
  prepend(...c: El[]): void;
  replaceChildren(...c: El[]): void;
  setAttribute(): void;
  addEventListener(): void;
  removeEventListener(): void;
  showModal(): void;
  close(): void;
  remove(): void;
  click(): void;
  querySelectorAll(): El[];
};
const walk = (n: El): El[] => [n, ...n.children.flatMap(walk)];
function harness(role = "unit-head", exportAndEmail = true) {
  const nodes: El[] = [];
  const make = (tag: string): El => {
    const n: El = {
      tag,
      textContent: "",
      value: "",
      disabled: false,
      children: [],
      style: {},
      dataset: {},
      append(...c) {
        this.children.push(...c);
      },
      prepend(...c) {
        this.children.unshift(...c);
      },
      replaceChildren(...c) {
        this.children = c;
      },
      setAttribute() {},
      addEventListener() {},
      removeEventListener() {},
      showModal() {
        if (this.id !== "octa-confirm") return;
        const press = (node: El): boolean =>
          node.textContent === "Download"
            ? (node.onclick?.(), true)
            : node.children.some(press);
        press(this);
      },
      close() {},
      remove() {},
      click() {},
      querySelectorAll: () => [],
    };
    nodes.push(n);
    return n;
  };
  const page = make("main");
  const body = make("body");
  const dialog = () => body.children.findLast((c) => c.tag === "dialog")!;
  const context = createContext({
    console,
    URLSearchParams,
    AbortController,
    DOMException,
    CustomEvent: class {},
    setTimeout,
    addEventListener() {},
    location: { reload() {} },
    confirm: () => true,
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
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const replies = new Map<string, { status?: number; body: unknown }>();
  context.fetch = vi.fn(
    async (path: string, options: { method?: string; body?: string } = {}) => {
      if (options.method === "POST")
        posts.push({ path, body: JSON.parse(options.body ?? "{}") });
      const hit = [...replies].find(([k]) => path.includes(k))?.[1];
      const status = hit?.status ?? 200;
      return {
        ok: status < 400,
        status,
        json: async () => hit?.body ?? {},
        blob: async () => "bytes",
        headers: new Headers({
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "X-Export-Source-Status": "available",
          "X-Export-Pagination": "complete",
          "X-Export-Consistency": "single-query-source-snapshot-unverified",
        }),
      };
    },
  );
  context.OCTA_RENDER = {
    filters: () => ({
      unit: "Hitech City",
      basis: "adv",
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      payor: "All",
      casemix: "All",
    }),
    currentView: () => "pipeline",
    actionFilters: () => ({}),
  };
  runInContext(
    script.replace(
      "  boot();\n})();",
      `  me = { pages: ['pipeline','reports','command-center'], units: [{key:'hitech',label:'Hitech City'},{key:'nampally',label:'Nampally'}], profile: { role: '${role}', exportAndEmail: ${exportAndEmail}, patientDetail: true } }; hooks();\n})();`,
    ),
    Object.assign(context, {
      go() {},
      navTo() {},
      setPersona() {},
    }),
  );
  const octa = context.OCTA as {
    exportView: (k?: unknown, s?: object, f?: string) => Promise<void>;
    composeAction: (a: string, o?: object) => Promise<void>;
  };
  const texts = () =>
    walk(dialog())
      .map((n) => n.textContent)
      .join(" ");
  const forms = () => walk(dialog()).filter((n) => n.tag === "form");
  const form = (i = 0) => forms()[i]!;
  const submit = (f: El) => f.onsubmit!({ preventDefault() {} });
  const dialogNodes = () => walk(dialog());
  return {
    context,
    octa,
    posts,
    replies,
    texts,
    forms,
    form,
    submit,
    walk,
    dialogNodes,
  };
}
const message = (name: string, extra = {}) => ({
  recipient: { userId: name.toLowerCase(), displayName: name, email: "x@test" },
  rowCount: 2,
  endpoint: "/api/octa/actions/email",
  send: {
    unitKey: "hitech",
    page: "pipeline",
    toUserId: name.toLowerCase(),
    subject: "Subject for " + name,
    body: "Body for " + name,
    ...extra,
  },
});
const draft = (over = {}) => ({
  from: "Synthetic via Command Center",
  blocked: false,
  missing: [],
  messages: [],
  draft: { unitKey: "hitech", page: "pipeline", subject: "List", body: "Rows" },
  summary: null,
  ...over,
});

it("exports native Excel with no masking flag, naming one unit", async () => {
  const ui = harness();
  await ui.octa.exportView("flash");
  expect(ui.posts[0]!.path).toContain("/actions/export");
  expect(ui.posts[0]!.body).toMatchObject({
    format: "xlsx",
    kind: "flash",
    unitKey: "hitech",
    from: "2026-03-01",
  });
  expect(ui.posts[0]!.body).not.toHaveProperty("patientDetail");
});
it("sends the scope's unit list for All units and refuses PDF except custom", async () => {
  const ui = harness();
  (ui.context.OCTA_RENDER as { filters: () => object }).filters = () => ({
    unit: "All units",
    basis: "adv",
    dateFrom: "2026-03-01",
    dateTo: "2026-03-31",
  });
  await ui.octa.exportView("mom");
  expect(ui.posts[0]!.body.unitKeys).toEqual(["hitech", "nampally"]);
  expect(ui.posts[0]!.body).not.toHaveProperty("unitKey");
  await expect(ui.octa.exportView("flash", {}, "pdf")).rejects.toThrow(
    "can't be prepared",
  );
});
it.each([
  ["exportReportXLS", "flash"],
  ["exportMomXLS", "mom"],
  ["downloadConvReport", "conversion"],
  // OPP's report is its patient list: advised, procedure and the unit's conversion mark.
  ["downloadOppReport", "opp"],
  ["downloadCustomReport", "custom"],
])("%s requests the %s export", async (fn, kind) => {
  const ui = harness();
  await (ui.context[fn] as () => Promise<void>)();
  expect(ui.posts[0]!.body).toMatchObject({ format: "xlsx", kind });
});
it("forwards ticked departments to the composer", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", { body: draft() });
  await ui.octa.composeAction("workNow", {
    kind: "pipeline",
    scope: { ageSubset: "stale" },
    departments: ["Cardiology", "Urology"],
  });
  expect(ui.posts[0]!.body.departments).toEqual(["Cardiology", "Urology"]);
});
it("exposes page permission as a strict boolean", () => {
  const permitted = (ui: ReturnType<typeof harness>, view: string) =>
    (ui.context.OCTA as { permitted: (v: string) => boolean }).permitted(view);
  const ui = harness();
  expect(permitted(ui, "reports")).toBe(true);
  expect(permitted(ui, "settings")).toBe(false);
});
it.each([
  ["challenge", "pipeline"],
  ["challenge", "olderOpen"],
  ["reasonGroup", "lost"],
  ["procedure", "opp"],
])("sends the %s narrowing a %s download", async (key, kind) => {
  const ui = harness();
  await ui.octa.exportView(kind, { [key]: "Synthetic" });
  expect(ui.posts[0]!.body).toMatchObject({ kind, [key]: "Synthetic" });
});
it.each([
  ["challenge", "pipeline"],
  ["reasonGroup", "lost"],
  ["procedure", "opp"],
])("forwards the %s narrowing a %s email", async (key, kind) => {
  const ui = harness();
  ui.replies.set("/actions/compose", { body: draft() });
  await ui.octa.composeAction("rowEmail", {
    kind,
    scope: { [key]: "Synthetic" },
  });
  expect(ui.posts[0]!.body.selection).toMatchObject({
    kind,
    filters: { [key]: "Synthetic" },
  });
});
it("emails the open list with its own narrowing", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", { body: draft() });
  ui.replies.set("/drill/", {
    body: {
      status: "available",
      columns: [],
      rows: [],
      page: 1,
      pageSize: 100,
      hasMore: false,
    },
  });
  const drill = (
    ui.context.OCTA as { drill: (k: string, s: object) => Promise<void> }
  ).drill;
  await drill("pipeline", { challenge: "LAMA", unit: "Hitech City" });
  const email = ui.dialogNodes().find((n) => n.textContent === "Email")!;
  // Nothing goes out here: this only opens the draft for the sender to approve.
  await (email as unknown as { onclick: () => Promise<void> }).onclick();
  expect(ui.posts).toHaveLength(1);
  expect(ui.posts[0]!.body).toMatchObject({
    action: "rowEmail",
    selection: { kind: "pipeline", filters: { challenge: "LAMA" } },
  });
});
it("offers Ask for follow-up on open patient rows only", async () => {
  const ui = harness();
  const ask = vi.fn(async () => {});
  ui.context.askFollowUp = ask;
  ui.replies.set("/drill/", {
    body: {
      status: "available",
      columns: [{ key: "uhid", label: "UHID" }],
      rows: [{ uhid: "SYNTHETIC-1", department: "Dept", doctor: "Doc" }],
      page: 1,
      pageSize: 100,
      hasMore: false,
    },
  });
  const drill = (ui.context.OCTA as { drill: (k: string) => Promise<void> })
    .drill;
  const buttons = () =>
    ui.dialogNodes().filter((n) => n.textContent === "Ask for follow-up");
  await drill("pipeline");
  expect(buttons()).toHaveLength(1);
  await buttons()[0]!.onclick!();
  // This patient only: the row's UHID goes with it.
  expect(ask).toHaveBeenCalledWith("Dept", "Doc", undefined, "SYNTHETIC-1");
  await drill("lost");
  expect(buttons()).toHaveLength(0);
});
it("requests the custom report as PDF", async () => {
  const ui = harness();
  await (ui.context.downloadCustomPDF as () => Promise<void>)();
  expect(ui.posts[0]!.body).toMatchObject({ format: "pdf", kind: "custom" });
});
it("refuses export and compose to a role without them", async () => {
  const ui = harness("doctor", false);
  await expect(ui.octa.exportView("flash")).rejects.toThrow("not authorized");
  await expect(ui.octa.composeAction("lostList")).rejects.toThrow(
    "not authorized",
  );
  expect(ui.posts).toEqual([]);
});
it("shows the sender and missing names and offers no send while blocked", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", {
    body: draft({
      blocked: true,
      missing: [{ name: "Synthetic SLM", reason: "no_email" }],
      messages: [message("Other")],
    }),
  });
  await ui.octa.composeAction("workNow", { kind: "pipeline" });
  expect(ui.posts[0]!.body).toMatchObject({
    action: "workNow",
    unitKey: "hitech",
    page: "pipeline",
    selection: { kind: "pipeline" },
  });
  expect(ui.texts()).toContain("Synthetic via Command Center");
  expect(ui.texts()).toContain("Synthetic SLM: no email on file");
  expect(ui.forms()).toHaveLength(0);
  expect(ui.texts()).toContain("Nothing can be sent");
});
it("sends each recipient its own edited message, one request each", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", {
    body: draft({ messages: [message("Asha"), message("Ravi")] }),
  });
  ui.replies.set("/actions/email", {
    body: { results: [{ status: "sent" }] },
  });
  await ui.octa.composeAction("lostList", { kind: "lost" });
  const first = ui.form(0);
  const inputs = ui.walk(first).filter((n) => n.tag === "input");
  inputs[0]!.value = "Edited subject";
  await ui.submit(first);
  await ui.submit(ui.form(1));
  const sends = ui.posts.filter((p) => p.path.includes("/actions/email"));
  expect(sends).toHaveLength(2);
  expect(sends[0]!.body).toMatchObject({
    toUserId: "asha",
    subject: "Edited subject",
    body: "Body for Asha",
  });
  expect(sends[1]!.body).toMatchObject({ toUserId: "ravi" });
  // MAIL-1: a sent form gives way to "Sent to <name>." and a Done button.
  expect(ui.texts()).toContain("Sent to Asha.");
  expect(ui.texts()).toContain("Sent to Ravi.");
  // A second press after a send does nothing.
  await ui.submit(first);
  expect(
    ui.posts.filter((p) => p.path.includes("/actions/email")),
  ).toHaveLength(2);
});
it("#7 #17 a typed recipient, with CC and BCC, goes out only on Send, flagged as typed", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", {
    body: draft({
      missing: [{ name: "SLM for Cardiology", reason: "slm_not_mapped" }],
      typed: [
        {
          label: "SLM for Cardiology",
          send: {
            unitKey: "hitech",
            page: "pipeline",
            subject: "Compliance action",
            body: "Row figures",
          },
        },
      ],
    }),
  });
  ui.replies.set("/actions/email", { body: { results: [{ status: "sent" }] } });
  await ui.octa.composeAction("alertDepartment", {
    items: [{ department: "Cardiology", line: "Row figures" }],
  });
  expect(ui.posts[0]!.body).toMatchObject({
    action: "alertDepartment",
    items: [{ department: "Cardiology", line: "Row figures" }],
  });
  expect(ui.texts()).toContain("SLM for Cardiology: no contact configured yet");
  expect(ui.texts()).toContain("To: SLM for Cardiology");
  // Nothing has gone: only the draft request so far.
  expect(
    ui.posts.filter((p) => p.path.includes("/actions/email")),
  ).toHaveLength(0);
  const form = ui.form(0);
  await ui.submit(form);
  expect(
    ui.posts.filter((p) => p.path.includes("/actions/email")),
  ).toHaveLength(0);
  expect(ui.texts()).toContain("Choose a recipient.");
  const inputs = ui.walk(form).filter((n) => n.tag === "input");
  // To, Subject, CC, BCC, in the order the sender reads them.
  inputs[0]!.value = "Typed@Else.test";
  inputs[2]!.value = "cc@else.test; cc2@else.test";
  inputs[3]!.value = "bcc@else.test";
  await ui.submit(form);
  const sends = ui.posts.filter((p) => p.path.includes("/actions/email"));
  expect(sends).toHaveLength(1);
  expect(sends[0]!.body).toMatchObject({
    to: ["typed@else.test"],
    typedRecipient: true,
    cc: ["cc@else.test", "cc2@else.test"],
    bcc: ["bcc@else.test"],
    subject: "Compliance action",
    body: "Row figures",
  });
  expect(ui.texts()).toContain("Sent to SLM for Cardiology.");
});
it("sends a chosen recipient under the field the strict compose schema reads", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", { body: draft({}) });
  await ui.octa.composeAction("rowEmail", { recipients: ["asha"] });
  expect(ui.posts[0]!.body.recipientUserIds).toEqual(["asha"]);
  expect(ui.posts[0]!.body).not.toHaveProperty("recipients");
});
it("#7 a Cluster or Group page composes as Command Center, the page the server knows", async () => {
  const ui = harness("cxo");
  ui.replies.set("/actions/compose", { body: draft({}) });
  (ui.context.OCTA_RENDER as Record<string, unknown>).currentView = () =>
    "cluster";
  await ui.octa.composeAction("hco", {});
  expect(ui.posts[0]!.body.page).toBe("command-center");
});
it("#7 no longer shows the raw not_configured reason", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", {
    body: draft({
      blocked: true,
      missing: [{ name: "Operations Head", reason: "not_configured" }],
    }),
  });
  await ui.octa.composeAction("sendLeads", { kind: "pipeline" });
  expect(ui.texts()).toContain("Operations Head: no contact configured yet");
  expect(ui.texts()).not.toContain("not_configured");
});
it("#17 explains a refused address instead of a bare failure", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", {
    body: draft({
      messages: [message("Asha")],
    }),
  });
  ui.replies.set("/actions/email", {
    status: 403,
    body: { error: "forbidden" },
  });
  await ui.octa.composeAction("alertDepartment", {});
  await ui.submit(ui.form(0));
  expect(ui.texts()).toContain("that address is not allowed for this unit");
});
it("#7 opens several units' drafts in one window, each on its own unit", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", {
    body: draft({ messages: [message("Hco")] }),
  });
  await (
    ui.context as { emailAllHco: (u: string[]) => Promise<void> }
  ).emailAllHco(["hitech", "Hitech City"]);
  expect(
    ui.posts
      .filter((p) => p.path.includes("/actions/compose"))
      .map((p) => p.body.action),
  ).toEqual(["hco", "hco"]);
  expect(ui.forms().length).toBe(2);
});
it("#8 saves a schedule with the dataset the server needs, month to date", async () => {
  const ui = harness();
  ui.replies.set("/reports", {
    body: {
      report: { id: "r1" },
      reports: [{ id: "r1", name: "N", unitKey: "hitech", shared: false }],
    },
  });
  ui.replies.set("/recipients", { body: { recipients: [] } });
  await (ui.octa as unknown as { reports: () => Promise<void> }).reports();
  const nodes = ui.dialogNodes();
  const form = nodes.find((n) => n.tag === "form")!;
  const inputs = ui.walk(form).filter((n) => n.tag === "input");
  const selects = ui.walk(form).filter((n) => n.tag === "select");
  inputs[0]!.value = "Weekly";
  selects[0]!.value = "conversion";
  selects[1]!.value = "weekly";
  const recipients = inputs.at(-1)!;
  recipients.value = "uh@synthetic.test";
  await ui.submit(form);
  const save = ui.posts.find((p) => p.path.endsWith("/reports"))!;
  expect(save.body).toMatchObject({
    name: "Weekly",
    definition: {
      dataset: "conversion",
      filters: { payor: "All", casemix: "All", base: "advised" },
    },
    schedule: { cadence: "weekly", recipients: ["uh@synthetic.test"] },
  });
  const filters = (save.body.definition as { filters: object }).filters;
  expect(filters).not.toHaveProperty("from");
  expect(filters).not.toHaveProperty("unit");
  // Verified against the list, named, and the form is empty for the next one.
  expect(ui.texts()).toContain('Saved "Weekly" ✓');
  expect(inputs[0]!.value).toBe("");
  expect(selects[1]!.value).toBe("None");
});
it("#8 saves a monthly schedule with its day of the month", async () => {
  const ui = harness();
  ui.replies.set("/reports", {
    body: {
      report: { id: "r1" },
      reports: [{ id: "r1", name: "N", unitKey: "hitech", shared: false }],
    },
  });
  ui.replies.set("/recipients", { body: { recipients: [] } });
  await (ui.octa as unknown as { reports: () => Promise<void> }).reports();
  const form = ui.dialogNodes().find((n) => n.tag === "form")!;
  const inputs = ui.walk(form).filter((n) => n.tag === "input");
  const selects = ui.walk(form).filter((n) => n.tag === "select");
  inputs[0]!.value = "Monthly";
  selects[1]!.value = "monthly";
  // Dataset, Schedule, Weekday, Day of month.
  selects[3]!.value = "12";
  inputs.at(-1)!.value = "uh@synthetic.test";
  await ui.submit(form);
  const save = ui.posts.find((p) => p.path.endsWith("/reports"))!;
  expect(save.body).toMatchObject({
    schedule: { cadence: "monthly", dayOfMonth: 12 },
  });
  expect(save.body.schedule).not.toHaveProperty("weekday");
});
it("#12 sends the builder's columns with a custom download", async () => {
  const ui = harness();
  (ui.context.OCTA_RENDER as Record<string, unknown>).customColumns = () => [
    "Department",
    "Doctor",
    "Lost Leads",
  ];
  await ui.octa.exportView("custom");
  expect(ui.posts[0]!.body).toMatchObject({
    kind: "custom",
    customSource: "mom",
    columns: ["Department", "Doctor", "Lost Leads"],
  });
});
it("#10 opens a list under its own title, and an overlap with nothing in it needs no read", async () => {
  const ui = harness();
  ui.replies.set("/drill/", {
    body: {
      rows: [],
      columns: [],
      page: 1,
      pageSize: 100,
      hasMore: false,
      status: "available",
    },
  });
  const drill = (
    ui.octa as unknown as { drill: (k: string, s?: object) => Promise<void> }
  ).drill;
  const fetches = () =>
    (ui.context.fetch as { mock: { calls: unknown[][] } }).mock.calls;
  await drill("admitted", {
    title: "Converted",
    deptLabel: "D",
    doctorLabel: "Dr",
    service: undefined,
  });
  expect(ui.texts()).toContain("Converted");
  const url = String(fetches().at(-1)![0]);
  expect(url).toContain("/drill/admitted?");
  expect(url).toContain("deptLabel=D");
  expect(url).toContain("doctorLabel=Dr");
  // Page filter 61–89 days with a tile for 0-7 days: nothing can be in both.
  (ui.context.OCTA_RENDER as Record<string, unknown>).actionFilters = () => ({
    age: "61–89 days",
  });
  const before = fetches().length;
  await drill("pipeline", { ageSubset: "0-7" });
  expect(fetches()).toHaveLength(before);
  expect(ui.texts()).toContain("No records for this selection");
  // Page filter 61–89 days with the stale tile: days 61-89, that band.
  await drill("pipeline", { ageSubset: "stale" });
  const read = fetches()
    .slice(before)
    .map(([url]) => String(url))
    .filter((url) => url.includes("/drill/pipeline?"));
  expect(read).toHaveLength(1);
  expect(read[0]).toContain("ageSubset=61-89");
});
it("#10 reads the stale leads inside the 8–14 days page filter (day 14), not an empty list", async () => {
  const ui = harness();
  ui.replies.set("/drill/", {
    body: {
      rows: [],
      columns: [],
      page: 1,
      pageSize: 100,
      hasMore: false,
      status: "available",
    },
  });
  const drill = (
    ui.octa as unknown as { drill: (k: string, s?: object) => Promise<void> }
  ).drill;
  const fetches = () =>
    (ui.context.fetch as { mock: { calls: unknown[][] } }).mock.calls;
  // Leads aged 14 days are in both the 8–14 days band and the stale tile (14 days or more).
  (ui.context.OCTA_RENDER as Record<string, unknown>).actionFilters = () => ({
    age: "8–14 days",
  });
  const before = fetches().length;
  await drill("pipeline", { ageSubset: "stale" });
  expect(ui.texts()).not.toContain("No records for this selection");
  expect(
    fetches()
      .slice(before)
      .map(([url]) => String(url))
      .filter((url) => url.includes("/drill/pipeline?")),
  ).toHaveLength(1);
});
it("posts a follow-up with its stable requestId and refuses to resend when uncertain", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", {
    body: draft({
      messages: [
        {
          ...message("Asha", { requestId: "synthetic-request-id" }),
          endpoint: "/api/octa/actions/followup",
        },
      ],
    }),
  });
  ui.replies.set("/actions/followup", { status: 502, body: {} });
  await ui.octa.composeAction("followup", { kind: "pipeline" });
  await ui.submit(ui.form());
  const sent = ui.posts.filter((p) => p.path.includes("/actions/followup"));
  expect(sent[0]!.body.requestId).toBe("synthetic-request-id");
  expect(ui.texts()).toContain("Do not resend");
  await ui.submit(ui.form());
  expect(
    ui.posts.filter((p) => p.path.includes("/actions/followup")),
  ).toHaveLength(1);
});
it("makes a list action pick To from the staff list before sending", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", { body: draft() });
  ui.replies.set("/recipients", {
    body: {
      recipients: [
        { userId: "asha", displayName: "Asha", email: "a@test" },
        { userId: "nomail", displayName: "No Mail", email: null },
      ],
    },
  });
  ui.replies.set("/actions/email", { body: { results: [{ status: "sent" }] } });
  await ui.octa.composeAction("lostList", { kind: "lost" });
  await vi.waitFor(() =>
    expect(ui.texts()).toContain("No Mail (no email on file)"),
  );
  await ui.submit(ui.form());
  expect(ui.texts()).toContain("Choose a recipient.");
  expect(ui.posts.some((p) => p.path.includes("/actions/email"))).toBe(false);
  const select = ui.walk(ui.form()).find((n) => n.tag === "select")!;
  select.value = "asha";
  await ui.submit(ui.form());
  expect(
    ui.posts.find((p) => p.path.includes("/actions/email"))!.body,
  ).toMatchObject({ toUserId: "asha", subject: "List", body: "Rows" });
});
it("routes the page actions to their composer actions", async () => {
  const ui = harness();
  ui.replies.set("/actions/compose", { body: draft() });
  const action = async (fn: string, ...args: unknown[]) => {
    await (ui.context[fn] as (...a: unknown[]) => Promise<void>)(...args);
    return ui.posts.at(-1)!.body;
  };
  expect(await action("emailOwner", "capture")).toMatchObject({
    action: "metricOwner",
    metric: "capture",
  });
  expect(await action("workNowStale")).toMatchObject({
    action: "workNow",
    selection: { kind: "pipeline", filters: { ageSubset: "stale" } },
  });
  expect(await action("emailLostList")).toMatchObject({ action: "lostList" });
  expect(await action("emailAllHco")).toMatchObject({ action: "hco" });
  await (
    ui.context.OCTA as { sendLeads: (s: string) => Promise<void> }
  ).sendLeads("surgical");
  expect(ui.posts.at(-1)!.body).toMatchObject({
    action: "sendLeads",
    selection: { filters: { casemix: "Surgical" } },
  });
});
it("QA RJ-1/RJ-2: Edit keeps the report's own unit and filters, and a blank hour does not save", async () => {
  const ui = harness();
  const saved = {
    id: "r1",
    name: "Weekly CTI",
    unitKey: "nampally",
    shared: false,
    definition: {
      dataset: "mom",
      filters: { payor: "CTI", casemix: "Surgical", base: "op" },
    },
    schedule: {
      cadence: "weekly",
      hour: 9,
      weekday: 2,
      recipients: ["uh@synthetic.test"],
    },
  };
  ui.replies.set("/reports", {
    body: { report: { id: "r1" }, reports: [saved] },
  });
  ui.replies.set("/recipients", { body: { recipients: [] } });
  await (ui.octa as unknown as { reports: () => Promise<void> }).reports();
  const nodes = ui.dialogNodes();
  const edit = nodes.find(
    (n) => n.tag === "button" && n.textContent === "Edit",
  )!;
  const form = nodes.find((n) => n.tag === "form")!;
  // The text-only DOM has no select.options: the Report select's options are its children.
  const dataset = ui.walk(form).find((n) => n.tag === "select")!;
  (dataset as unknown as { options: El[] }).options = dataset.children;
  edit.onclick!();
  const inputs = ui.walk(form).filter((n) => n.tag === "input");
  const hour = inputs[2]!;
  expect(hour.value).toBe("9");
  // A cleared hour is refused in the form, not saved as midnight.
  hour.value = "";
  await ui.submit(form);
  expect(ui.posts.filter((p) => p.path.endsWith("/reports"))).toHaveLength(0);
  expect(ui.texts()).toContain("Hour must be 0–23");
  hour.value = "10";
  await ui.submit(form);
  const save = ui.posts.find((p) => p.path.endsWith("/reports"))!;
  expect(save.body).toMatchObject({
    id: "r1",
    unitKey: "nampally",
    definition: {
      dataset: "mom",
      filters: { payor: "CTI", casemix: "Surgical", base: "op" },
    },
    schedule: { cadence: "weekly", hour: 10, weekday: 2 },
  });
});
