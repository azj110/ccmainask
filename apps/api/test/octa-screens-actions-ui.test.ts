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
    "unavailable",
  );
});
it.each([
  ["exportReportXLS", "flash"],
  ["exportMomXLS", "mom"],
  ["downloadConvReport", "conversion"],
  ["downloadOppReport", "opportunity"],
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
  await drill("lost", { reasonGroup: "LAMA" });
  const email = ui.dialogNodes().find((n) => n.textContent === "Email")!;
  // Nothing goes out here: this only opens the draft for the sender to approve.
  await (email as unknown as { onclick: () => Promise<void> }).onclick();
  expect(ui.posts).toHaveLength(1);
  expect(ui.posts[0]!.body).toMatchObject({
    action: "lostList",
    selection: { kind: "lost", filters: { reasonGroup: "LAMA" } },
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
  expect(ask).toHaveBeenCalledWith("Dept", "Doc");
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
  expect(ui.texts()).toContain("Synthetic SLM: no_email");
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
  expect(ui.texts()).toContain("Sent.");
  // A second press after a send does nothing.
  await ui.submit(first);
  expect(
    ui.posts.filter((p) => p.path.includes("/actions/email")),
  ).toHaveLength(2);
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
