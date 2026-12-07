import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIST_READ_MS, loadDrill } from "../src/octa/data/drill.js";

/*
 * Owner report 2026-12-07: "nowhere is the patient list opening". Every list read (rows and tiles)
 * was cut off at 12 s while Power BI refreshes loaded the cluster, so every list said "not
 * available", with a mapping-gap message that did not say why. Lists now have 20 s, inside the API's
 * 25 s limit, and a read that runs out says the source is busy and offers Retry.
 */

const db = vi.hoisted(() => ({
  credentials: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
  configs: [] as Record<string, unknown>[],
}));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: db.credentials,
}));
vi.mock("pg", () => ({
  default: {
    Client: class extends EventEmitter {
      constructor(config: Record<string, unknown>) {
        super();
        db.configs.push(config);
      }
      connect = db.connect;
      query = db.query;
      end = db.end;
    },
  },
}));

const filter = () => ({
  from: "2026-12-01",
  to: "2026-12-05",
  unitKeys: ["hitech"],
  payor: "All" as const,
  casemix: "All" as const,
  base: "advised" as const,
});
const credentials = {
  host: "fixture",
  port: 5439,
  dbname: "fixture",
  user: "fixture",
  password: "fixture",
};
/** The list's own statement answers after `ms`; the lead-source lookups answer at once. */
const listStatementTakes = (ms: number) =>
  db.query.mockImplementation((q: { text: string }) =>
    /ORDER BY/.test(q.text)
      ? new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                rows: [
                  {
                    date: "2026-12-02",
                    unit: "hitech",
                    unit_key: "hitech",
                    department: "CARDIOLOGY",
                    doctor: "dr a",
                  },
                ],
              }),
            ms,
          ),
        )
      : Promise.resolve({ rows: [] }),
  );

describe("server: a patient list's read budget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    db.configs.length = 0;
    db.credentials.mockReset().mockResolvedValue(credentials);
    db.connect.mockReset().mockResolvedValue(undefined);
    db.query.mockReset();
    db.end.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is 20 s, inside the API function's own 25 s limit", () => {
    expect(LIST_READ_MS).toBe(20_000);
    const stack = readFileSync(
      new URL("../../../infra/cdk/src/stacks/own-uat-stack.ts", import.meta.url),
      "utf8",
    );
    const api = stack.slice(stack.indexOf('"ApiFunction"'));
    const limit = Number(/timeout: Duration\.seconds\((\d+)\)/.exec(api)![1]);
    // Room after the read for the audit write and the session recheck.
    expect(limit * 1000 - LIST_READ_MS).toBeGreaterThanOrEqual(5_000);
  });

  it("returns the rows of a list whose statement takes 15 s (cut off at 12 s before)", async () => {
    listStatementTakes(15_000);
    const promise = loadDrill(filter(), "advised", 1, 100, false);
    await vi.advanceTimersByTimeAsync(15_000);
    const result = await promise;
    expect(result.status).toBe("available");
    expect(result.rows).toHaveLength(1);
    expect(db.configs[0]).toMatchObject({
      query_timeout: LIST_READ_MS,
      statement_timeout: LIST_READ_MS,
    });
  });

  it("still gives up at 20 s, and says the read failed rather than hanging", async () => {
    listStatementTakes(60_000);
    const promise = loadDrill(filter(), "advised", 1, 100, false);
    await vi.advanceTimersByTimeAsync(LIST_READ_MS - 1);
    expect(db.end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;
    expect(result).toMatchObject({
      status: "unavailable",
      reason: "Drill source unavailable",
    });
    expect(db.end).toHaveBeenCalledTimes(1);
  });
});

/* ---- The list popup (runtime.js drill) when a read runs out of time. ---- */
const script = readFileSync(
  new URL("../../web/public/octa/runtime.js", import.meta.url),
  "utf8",
);
type El = {
  tag: string;
  textContent: string;
  className?: string;
  id?: string;
  children: El[];
  onclick?: () => unknown;
};
const walk = (n: El): El[] => [n, ...n.children.flatMap(walk)];

function popup(
  rowsReplies: Record<string, unknown>[],
  tiles: Record<string, unknown> = { total: 1, byStatus: {} },
) {
  const make = (tag: string) =>
    ({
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
      showModal() {},
      close() {},
      remove() {},
      click() {},
      querySelectorAll: () => [],
    }) as unknown as El;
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
    history: { pushState() {}, back() {} },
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
  const rowsAsked: URL[] = [];
  context.fetch = async (path: string) => {
    const url = new URL(path, "http://x");
    const summary = url.searchParams.get("view") === "summary";
    if (!summary) rowsAsked.push(url);
    const reply = summary
      ? {
          status: "available",
          rows: [],
          summary: tiles,
          options: {},
        }
      : rowsReplies[Math.min(rowsAsked.length, rowsReplies.length) - 1];
    return { ok: true, status: 200, json: async () => reply };
  };
  context.OCTA_RENDER = {
    filters: () => ({
      unit: "Hitech City",
      basis: "adv",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-05",
      payor: "All",
      casemix: "All",
    }),
    currentView: () => "command",
    actionFilters: () => ({}),
  };
  runInContext(
    script.replace(
      "  boot();\n})();",
      `  me = { pages: ['command-center','compliance','pipeline'], units: [{key:'hitech',label:'Hitech City'}], profile: { patientDetail: true, exportAndEmail: true, role: 'unit-head', admin: false } };
  window.OCTA = window.OCTA || {};
  Object.assign(window.OCTA, { drill });
})();`,
    ),
    context,
  );
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const nodes = () => walk(dialog()!);
  const text = () => nodes().map((n) => n.textContent);
  const tile = (label: string) => {
    const shell = nodes().find(
      (n) =>
        n.className?.startsWith("mk") && n.children[1]?.textContent === label,
    );
    return shell?.children[0]?.textContent;
  };
  const retry = () =>
    nodes().find((n) => n.tag === "button" && n.textContent === "Retry");
  return {
    drill: (context.OCTA as { drill: (k: string, s?: object) => Promise<void> })
      .drill,
    rowsAsked,
    settle,
    text,
    retry,
    tile,
  };
}
const timedOut = {
  rows: [],
  status: "source_unavailable",
  reason: "Drill source unavailable",
};
const rows = {
  status: "available",
  columns: [{ key: "doctor", label: "Doctor" }],
  rows: [{ doctor: "dr a", unitKey: "hitech" }],
  page: 1,
  pageSize: 100,
  hasMore: false,
};

describe("popup: a list whose read ran out of time", () => {
  it.each(["advised", "capNotBilled", "calls", "recon", "pipeline"])(
    "%s says the source is busy and offers Retry, not a mapping gap",
    async (kind) => {
      const ui = popup([timedOut]);
      await ui.drill(kind);
      await ui.settle();
      expect(ui.text()).toContain(
        "This list took too long to load because the data source is busy. Please retry.",
      );
      expect(ui.text().join(" ")).not.toMatch(
        /couldn't be matched|aren't mapped/,
      );
      expect(ui.retry()).toBeDefined();
    },
  );

  it("Retry reads the list again and shows its rows", async () => {
    const ui = popup([timedOut, rows]);
    await ui.drill("advised");
    await ui.settle();
    expect(ui.rowsAsked).toHaveLength(1);
    ui.retry()!.onclick!();
    await ui.settle();
    expect(ui.rowsAsked).toHaveLength(2);
    expect(ui.rowsAsked[1].pathname).toBe(ui.rowsAsked[0].pathname);
    expect(ui.rowsAsked[1].searchParams.get("page")).toBe("1");
    expect(ui.text()).not.toContain(
      "This list took too long to load because the data source is busy. Please retry.",
    );
    expect(ui.text()).toContain("dr a");
    expect(ui.retry()).toBeUndefined();
  });

  it("keeps the list's own words when a source is genuinely missing", async () => {
    const ui = popup([
      {
        rows: [],
        status: "source_unavailable",
        reason: "No billing source for this unit",
      },
    ]);
    await ui.drill("capNotBilled");
    await ui.settle();
    expect(ui.text()).toContain(
      "Not available because this unit has no billing feed.",
    );
    expect(ui.retry()).toBeUndefined();
  });
});

describe("popup: SLM call coverage tiles", () => {
  it("count the server's call statuses (they read 0 before)", async () => {
    const ui = popup([rows], {
      total: 343,
      byStatus: {
        "Follow-up completed": 325,
        "Attempted, not completed": 18,
      },
    });
    await ui.drill("calls");
    await ui.settle();
    expect(ui.tile("Total Advised Leads")).toBe("343");
    expect(ui.tile("Followup Completed")).toBe("325");
    expect(ui.tile("Attempted, Not Completed")).toBe("18");
    expect(ui.tile("Never Attempted")).toBe("0");
  });
});
