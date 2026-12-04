import { BILL_PAYOR } from "../src/octa/data/cohort.js";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { createDefaultAuthDependencies, hashPassword } from "@aster/auth";
import type { Principal, SessionRecord } from "@aster/contracts";
import {
  NONCLINICAL_SCOPE,
  type NonclinicalRuntimeDependencies,
} from "@aster/runtime";
import request, { type Response } from "supertest";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createNonclinicalApp,
  validateNonclinicalApiEnv,
} from "../src/nonclinical-app.js";
import { deps, type Item } from "../src/octa/platform/store.js";

// Real merged app, authentication, profile, audit, SQL builders and both UI scripts.
// Only persistence/source rows are synthetic; no AWS, live data, mail or browser.
const source = vi.hoisted(() => ({
  aggregate: vi.fn(),
  drill: vi.fn(),
  credentials: vi.fn(),
  connect: vi.fn(),
  end: vi.fn(),
  /** Set by a test whose Flash, MoM and Conversion files must find no section source. */
  noReports: false,
}));
// Keep the default loadExport -> drillSource wiring intact. Only the pg I/O
// boundary is synthetic; no real client or credential provider can be reached.
vi.mock("pg", () => ({
  default: {
    Client: class extends EventEmitter {
      connect = source.connect;
      end = source.end;
      async query({ text, values }: { text: string; values: unknown[] }) {
        // The list's catalog check: no summary here, so it reads the live view with one statement.
        if (/pg_class|pg_attribute|^WITH d AS/.test(text)) return { rows: [] };
        return { rows: await source.drill(text, values) };
      }
    },
  },
}));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: source.credentials,
  createRedshiftSummarySource: () => {
    throw new Error("live source forbidden");
  },
}));
vi.mock("../src/octa/data/engine.js", async (original) => {
  const actual = await original<typeof import("../src/octa/data/engine.js")>();
  return {
    ...actual,
    loadMetrics: actual.createMetricsLoader(source.aggregate),
  };
});
vi.mock("../src/octa/data/sections.js", async (original) => {
  const actual =
    await original<typeof import("../src/octa/data/sections.js")>();
  return {
    ...actual,
    loadSection: (...a: Parameters<typeof actual.loadSection>) =>
      source.noReports && (a[0] === "reports" || a[0] === "conversion")
        ? Promise.reject(new Error("no section source in this test"))
        : actual.loadSection(...a),
  };
});
vi.mock("../src/octa/data/drill.js", async (original) => {
  const actual = await original<typeof import("../src/octa/data/drill.js")>();
  return { ...actual, loadDrill: actual.createDrillLoader(source.drill) };
});
import * as drillModule from "../src/octa/data/drill.js";
const assets = new URL("../../web/public/octa/", import.meta.url);
// Each boot makes real HTTP requests in sequence. With every test file running at once, these take
// seconds of wall clock, so a short deadline here failed on load, not on behaviour. The bounds below
// only stop a hang: every assertion still has to come true.
vi.setConfig({ testTimeout: 120_000 });
const SETTLE = { timeout: 60_000, interval: 10 };
const SCRIPT_GUARD_MS = 30_000;
const script = (name: string) => readFileSync(new URL(name, assets), "utf8");
const originalDeps = { ...deps };
const records = new Map<string, Item>();
const password = randomUUID();
let passwordHash: string;
beforeAll(async () => {
  passwordHash = await hashPassword(password);
});
beforeEach(() => {
  records.clear();
  source.credentials.mockReset().mockResolvedValue({
    host: "synthetic.invalid",
    port: 5439,
    dbname: "synthetic",
    user: "synthetic",
    password: randomUUID(),
  });
  source.noReports = false;
  source.connect.mockReset().mockResolvedValue(undefined);
  source.end.mockReset().mockResolvedValue(undefined);
  source.aggregate.mockReset().mockResolvedValue([
    {
      billed: 10,
      conversion_billed: 10,
      // Billed rows with a capture on the recon key (owner decision 2026-12-01).
      matched: 7,
      conversion_matched: 7,
      captured: 8,
      advised: 4,
      admitted: 2,
      pipeline: 3,
      lost: 1,
      his_adm: 2,
    },
  ]);
  source.drill
    .mockReset()
    .mockImplementation(async (sql: string, params: unknown[]) => {
      // An aggregate always answers with one row. No row reads as a failed read, whose page-level
      // notice raced the first check in boot().
      if (sql.includes(" surgical,")) return [{ surgical: 2, medical: 1 }];
      const paged = / OFFSET \$\d+$/.test(sql);
      const limit = Number(params.at(paged ? -2 : -1)),
        offset = paged ? Number(params.at(-1)) : 0;
      return Array.from({ length: 101 }, (_, index) => ({
        date: "2026-03-01",
        unit: "hitech",
        department: `Synthetic ${index}`,
      })).slice(offset, offset + limit);
    });
  deps.tables = { config: "test-only-config", auth: "test-only-auth" };
  deps.db = {
    get: async (_table, pk, sk) => records.get(`${pk}|${sk}`),
    query: async (_table, pk) => ({
      items: [...records.values()].filter((r) => r.pk === pk),
    }),
    transact: async (puts) => {
      for (const { item } of puts) records.set(`${item.pk}|${item.sk}`, item);
      return true;
    },
    delete: async () => {
      throw new Error("unexpected delete");
    },
    bump: async () => {
      throw new Error("unexpected mutation");
    },
  };
  deps.sendMail = async () => {
    throw new Error("mail forbidden");
  };
});
afterEach(() => Object.assign(deps, originalDeps));

async function server(role: string, pages?: string[], unitKeys = ["hitech"]) {
  const admin = role === "admin";
  const principal: Principal = {
    userId: "ui-test",
    displayName: "Synthetic User",
    roleId: admin ? "nonclinical-admin" : "nonclinical-viewer",
    permissions: admin ? ["dashboard.read", "admin.write"] : ["dashboard.read"],
    scope: {
      authorizedUnits: [NONCLINICAL_SCOPE],
      admin,
      patientDetail: false,
      phiExport: false,
      reportIds: [],
      exportIds: [],
      actionIds: [],
    },
  };
  records.set("OCTA#USERS|USER#ui-test", {
    pk: "OCTA#USERS",
    sk: "USER#ui-test",
    version: 1,
    user: {
      role,
      displayName: "Synthetic User",
      unitKeys,
      ...(pages ? { pages } : {}),
      ...(role === "cluster-head" ? { clusterKey: "hyderabad" } : {}),
      ...(role === "doctor" ? { doctorName: "SYNTHETIC DOCTOR" } : {}),
    },
  });
  const sessions = new Map<string, SessionRecord>();
  const auth = createDefaultAuthDependencies({
    env: "production",
    sessionSecret: "synthetic-session-secret-".repeat(3),
    roleIds: ["nonclinical-admin", "nonclinical-viewer"],
    session: { absoluteTtlSeconds: 3600, idleTtlSeconds: 1800 },
    users: {
      findByUsername: async () => ({
        username: "ui-test",
        passwordHash,
        principal,
      }),
      findPrincipalByUserId: async () => principal,
      findLoginFailures: async () => null,
      recordLoginFailure: async () => {
        throw new Error("unexpected login failure");
      },
      clearLoginFailures: async () => {},
    },
    sessions: {
      create: async (record) => {
        sessions.set(record.tokenHash, record);
      },
      findByTokenHash: async (hash) => sessions.get(hash) ?? null,
      updateIdleExpiry: async (id, date) => {
        for (const record of sessions.values())
          if (record.sessionId === id)
            record.idleExpiresAt = date.toISOString();
      },
      revoke: async (id, date) => {
        for (const record of sessions.values())
          if (record.sessionId === id) record.revokedAt = date.toISOString();
      },
    },
  });
  const dependencies: NonclinicalRuntimeDependencies = {
    profile: "nonclinical",
    scope: NONCLINICAL_SCOPE,
    auth,
    activateFirstUser: async () => false,
    limitActivation: async () => true,
    limitLogin: async () => true,
    serviceWindowRepository: {
      findServiceWindowConfig: async () => ({
        days: 7,
        version: 0,
        source: "default",
      }),
      listServiceWindowAudit: async () => ({
        entries: [],
        nextBeforeVersion: null,
      }),
      saveServiceWindowConfig: async () => {
        throw new Error("unexpected mutation");
      },
    },
    governanceRateLimiter: { consume: async () => true },
    readinessChecks: [{ name: "nonclinical-dynamodb", check: async () => {} }],
  };
  const app = createNonclinicalApp(
    validateNonclinicalApiEnv({
      ASTER_RUNTIME_PROFILE: "nonclinical",
      NODE_ENV: "production",
      AWS_REGION: "ap-south-1",
      AWS_ACCOUNT_ID: "417675911859",
      ASTER_AUTH_TABLE_NAME: "aster-stage1-nonclinical-auth",
      ASTER_GOVERNANCE_TABLE_NAME: "aster-stage1-nonclinical-governance",
      ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "aster-stage1-nonclinical-config",
      APP_RELEASE_ID: "ui-contract-test",
      ALLOWED_ORIGIN: "https://example.test",
      API_GATEWAY_HOST: "abc123.execute-api.ap-south-1.amazonaws.com",
    }),
    dependencies,
    async () => {
      throw new Error("live summary forbidden");
    },
  );
  const login = await request(app)
    .post("/auth/login")
    .set({ Host: "example.test", Origin: "https://example.test" })
    .send({ username: "ui-test", password })
    .expect(200);
  return {
    app,
    cookie: login.headers["set-cookie"][0].split(";")[0] as string,
  };
}

// ponytail: DOM models script loading, events and text, not CSS/layout or HTML parsing.
// The actual renderer still runs; browser visual/accessibility coverage belongs in e2e.
class Element {
  id = "";
  className = "";
  text = "";
  html = "";
  value = "";
  options: Element[] = [];
  hidden = false;
  disabled = false;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: Element[] = [];
  parentNode?: Element;
  onclick?: () => Promise<unknown>;
  onload?: () => void;
  src?: string;
  classList = { add() {}, remove() {}, toggle() {} };
  constructor(
    readonly tagName: string,
    readonly document: MiniDocument,
  ) {}
  set textContent(value: string) {
    this.text = String(value);
    this.children = [];
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join(" ");
  }
  set innerHTML(value: string) {
    this.html = value;
    this.children = [];
    this.text = "";
    // Materialize only IDs required by legacy follow-up render calls.
    for (const match of value.matchAll(/\bid=["']([^"']+)["']/g)) {
      const child = new Element("DIV", this.document);
      child.id = match[1]!;
      if (match[1]!.startsWith("tbl-"))
        child.append(new Element("TBODY", this.document));
      this.append(child);
    }
  }
  get innerHTML() {
    return this.html;
  }
  append(...children: Element[]) {
    for (const child of children) {
      child.parentNode = this;
      this.children.push(child);
      if (child.tagName === "SCRIPT") this.document.loadScript?.(child);
    }
  }
  appendChild(child: Element) {
    this.append(child);
    return child;
  }
  prepend(child: Element) {
    child.parentNode = this;
    this.children.unshift(child);
  }
  replaceChildren(...children: Element[]) {
    this.text = "";
    this.html = "";
    this.children = [];
    this.append(...children);
  }
  remove() {
    if (this.parentNode)
      this.parentNode.children = this.parentNode.children.filter(
        (c) => c !== this,
      );
  }
  getContext() {
    return {};
  }
  setAttribute(key: string, value: string) {
    this.attributes[key] = value;
  }
  getAttribute(key: string) {
    return this.attributes[key] ?? null;
  }
  addEventListener() {}
  removeEventListener() {}
  showModal() {
    if (this.id !== "octa-confirm") return;
    const yes = this.document.answerConfirm?.(this.textContent);
    this.querySelectorAll("button").find(
      (b) => b.textContent === (yes ? "Download" : "Cancel"),
    )!.onclick!();
  }
  click() {
    this.document.downloads.push(this);
  }
  close() {
    this.remove();
  }
  querySelectorAll(selector: string): Element[] {
    if (selector.includes(" ")) {
      const [parent, child] = selector.split(" ");
      return this.querySelectorAll(parent!).flatMap((e) =>
        e.querySelectorAll(child!),
      );
    }
    const all = this.children.flatMap((c) => [c, ...c.querySelectorAll("*")]);
    return all.filter(
      (e) =>
        selector === "*" ||
        selector
          .split(",")
          .some((s) =>
            s.startsWith("#")
              ? e.id === s.slice(1)
              : s.startsWith(".")
                ? e.className.split(" ").includes(s.slice(1))
                : e.tagName === s.toUpperCase(),
          ),
    );
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
class MiniDocument {
  downloads: Element[] = [];
  body = new Element("BODY", this);
  head = this.body;
  documentElement = this.body;
  loadScript?: (element: Element) => void;
  answerConfirm?: (text: string) => boolean;
  listeners = new Map<string, (() => void)[]>();
  createElement(tag: string) {
    return new Element(tag.toUpperCase(), this);
  }
  getElementById(id: string) {
    return this.body.querySelector(`#${id}`);
  }
  querySelector(selector: string) {
    return this.body.querySelector(selector);
  }
  querySelectorAll(selector: string) {
    return this.body.querySelectorAll(selector);
  }
  addEventListener(name: string, callback: () => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), callback]);
  }
  dispatchEvent(event: { type: string }) {
    this.listeners.get(event.type)?.forEach((f) => f());
  }
}
async function boot(role = "unit-user", pages?: string[], unitKeys?: string[]) {
  let inflight = 0;
  const { app, cookie } = await server(role, pages, unitKeys);
  const document = new MiniDocument();
  const page = document.createElement("main");
  page.className = "page";
  document.body.append(page);
  for (const id of script("body.html").matchAll(/\bid=["']([^"']+)["']/g)) {
    const node = document.createElement("div");
    node.id = id[1]!;
    if (node.id.startsWith("view-")) node.className = "view";
    page.append(node);
  }
  const title = document.createElement("div");
  title.className = "mh-title-row";
  page.append(title);
  const nav = document.createElement("button");
  nav.className = "nav-btn";
  nav.dataset.v = nav.dataset.view = "settings";
  page.append(nav);
  const calls: { url: URL; status: number; body: Response["body"] }[] = [];
  const errors: unknown[] = [];
  const blobs: Blob[] = [];
  const confirmations: string[] = [];
  const context = createContext({
    document,
    Chart: class {
      static defaults = { font: {} };
      destroy() {}
    },
    console,
    URL: class extends URL {
      static createObjectURL(blob: Blob) {
        blobs.push(blob);
        return "blob:synthetic";
      }
      static revokeObjectURL() {}
    },
    confirm: (text: string) => {
      confirmations.push(text);
      return true;
    },
    URLSearchParams,
    AbortController,
    DOMException,
    CustomEvent: class {
      constructor(readonly type: string) {}
    },
    setTimeout,
    clearTimeout,
    scrollTo() {},
    addEventListener() {},
    location: {
      reload() {
        throw new Error("unexpected reload");
      },
    },
    fetch: async (
      path: string,
      options: {
        method?: string;
        body?: string;
        signal?: AbortSignal;
        headers?: Record<string, string>;
        credentials?: string;
      } = {},
    ) => {
      inflight++;
      const url = new URL(path, "https://example.test");
      expect(url.pathname.startsWith("/uat/")).toBe(true);
      const pathName = url.pathname.slice(4) + url.search;
      const mutation = options.method === "POST";
      if (mutation) {
        expect(options.credentials).toBe("include");
        expect(options.headers?.["x-aster-csrf"]).toBe("governed-mutation");
      }
      const req = mutation
        ? request(app).post(pathName)
        : request(app).get(pathName);
      req.set({
        Host: "example.test",
        Cookie: cookie,
        Origin: "https://example.test",
        ...options.headers,
      });
      const response = await (mutation ? req.send(options.body) : req);
      // The tiles' own read runs beside the rows; these tests follow the rows.
      if (url.searchParams.get("view") !== "summary")
        calls.push({ url, status: response.status, body: response.body });
      inflight--;
      return {
        ok: response.status < 400,
        status: response.status,
        json: async () => response.body,
        headers: new Headers(response.headers as Record<string, string>),
        blob: async () =>
          new Blob([response.text], { type: response.headers["content-type"] }),
      };
    },
  });
  context.window = context;
  document.answerConfirm = (text) => context.confirm(text);
  // runtime.js loads exactly these, in this order: the app, then the WhatsApp settings files.
  const expectedScripts = [
    "octa-app.js",
    "wa-admin.js",
    "wa-connection.js",
    "wa-templates.js",
    "wa-recipients.js",
    "wa-triggers.js",
    "wa-alerts.js",
  ];
  let loaded = 0;
  document.loadScript = (node) => {
    try {
      const name = expectedScripts[loaded++];
      expect(node.src).toBe("/uat/octa/" + name);
      runInContext(script(name!), context, {
        filename: name,
        timeout: SCRIPT_GUARD_MS,
      });
      node.onload?.();
    } catch (error) {
      errors.push(error);
      throw error;
    }
  };
  runInContext(script("octa-rules.js"), context, {
    filename: "octa-rules.js",
    timeout: SCRIPT_GUARD_MS,
  });
  runInContext(script("runtime.js"), context, {
    filename: "runtime.js",
    timeout: SCRIPT_GUARD_MS,
  });
  // Boot deliberately catches errors; inspect its actual status node, not just payload creation.
  await vi.waitFor(() => {
    expect(errors).toEqual([]);
    expect(
      page.children[0]?.textContent,
      JSON.stringify(calls.map((c) => [c.url.pathname, c.status])),
    ).toBe("");
    expect(page.children[0]?.hidden).toBe(true);
    expect(typeof context.OCTA_RENDER).toBe("function");
    expect(
      document.body
        .querySelectorAll("button")
        .some((b) => b.textContent === "Log out"),
    ).toBe(true);
  }, SETTLE);
  // Trend history and page tables load after first paint; let them finish.
  await vi.waitFor(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(inflight).toBe(0);
  }, SETTLE);
  // Asked again now every read has landed: a late failure can't slip past the check above.
  expect(
    page.children[0]?.textContent,
    JSON.stringify(calls.map((c) => [c.url.pathname, c.status])),
  ).toBe("");
  return { context, document, calls, nav, page, blobs, confirmations };
}

it.each(["admin", "unit-user", "cluster-head", "cxo", "doctor"])(
  "boots %s with actual role-aware settings hydration",
  async (role) => {
    const ui = await boot(role);
    expect(ui.calls.every((c) => c.status === 200)).toBe(true);
    const settingKeys = ui.calls
      .filter((c) => c.url.pathname.includes("/settings/"))
      .map((c) => c.url.pathname.split("/").at(-1));
    if (role === "admin") expect(settingKeys).toContain("octaExceptions");
    else {
      expect(settingKeys.filter((key) => key !== "octaConvViews")).toEqual([]);
      expect(ui.nav.hidden).toBe(true);
    }
    const me = ui.calls.find((c) => c.url.pathname.endsWith("/me"))!.body;
    expect(me.profile.role).toBe(role);
    expect(
      ui.context.OCTA_PAYLOAD.scope.units.map(
        (u: { unitId: string }) => u.unitId,
      ),
    ).toEqual(
      // Combined units (owner decision 2026-12-03): COPC is Banjara's row and Vizag is one row,
      // for a user who holds the whole pair (me.unitGroups).
      me.units
        .map((u: { key: string }) => u.key)
        .flatMap((key: string) => {
          const group = (
            me.unitGroups as {
              key: string;
              split?: true;
              members: { key: string }[];
            }[]
          ).find((g) => g.members.some((m) => m.key === key));
          if (!group) return [key];
          if (group.split) return key === group.members[0]!.key ? [key] : [];
          return key === group.members[0]!.key ? [group.key] : [];
        }),
    );
  },
);

it.each([
  ["Hitech City", "adv", "hitech", "advised"],
  ["hitech", "adv", "hitech", "advised"],
  ["hitech", "op", "hitech", "op"],
  ["All units", "adv", null, "advised"],
] as const)(
  "maps unit %s / basis %s to the server query",
  async (unit, basis, expectedUnit, expectedBase) => {
    const { context, calls } = await boot("admin");
    const payload = await context.OCTA.refetch({
      unit,
      basis,
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
    });
    const call = calls.at(-1)!;
    expect(call.status).toBe(200);
    expect(call.url.searchParams.get("unit")).toBe(expectedUnit);
    expect(call.url.searchParams.get("base")).toBe(expectedBase);
    expect(call.url.searchParams.has("basis")).toBe(false);
    // Compliance = matched ÷ billed = 7 / 10, whichever units pool (each answers the same row).
    expect(payload.db.compliance.rate).toBe(70);
    expect(payload.meta.metrics).toEqual({});
  },
);

it.each(["adv", "op"])(
  "renderer refetch carries its %s basis into transport",
  async (basis) => {
    const { context, calls } = await boot("admin");
    runInContext(
      "ACTIVE_UNIT = 'hitech'; BASIS = " + JSON.stringify(basis),
      context,
    );
    await context.OCTA_RENDER.refetch();
    const call = calls
      .filter((c) => c.url.pathname.endsWith("/payload"))
      .at(-1)!;
    expect(call.status).toBe(200);
    expect(call.url.searchParams.get("base")).toBe(
      basis === "adv" ? "advised" : "op",
    );
  },
);

it("renders the actual doctor status and per-unit metric envelope for an explicit selected name", async () => {
  const { context, document, calls } = await boot("admin");
  runInContext("ACTIVE_UNIT = 'hitech'", context);
  await context.go("doctor", { name: "SYNTHETIC SELECTED DOCTOR" });
  const call = calls.at(-1)!;
  expect(call.url.pathname).toBe("/uat/api/octa/doctor");
  expect(call.url.searchParams.get("name")).toBe("SYNTHETIC SELECTED DOCTOR");
  expect(call.status).toBe(200);
  expect(call.body.status).toBe("partial");
  expect(call.body.units[0].metrics.D1.value).not.toBeNull();
  const view = document.getElementById("view-doctor")!;
  expect(view.textContent).toContain("SYNTHETIC SELECTED DOCTOR");
  expect(view.textContent).toContain(call.body.units[0].name);
  expect(view.textContent).toContain(
    String(call.body.units[0].metrics.D1.value),
  );
  source.aggregate.mockResolvedValue([]);
  await context.go("doctor", { name: "SYNTHETIC SELECTED DOCTOR" });
  expect(calls.at(-1)!.body.status).toBe("source_unavailable");
  expect(view.textContent).toMatch(/unavailable|not available/i);
  expect(view.textContent).not.toContain("No rows for this selection");
});

it("distinguishes unavailable drills from an empty successful result", async () => {
  const { context, document, calls } = await boot("admin");
  runInContext(
    "ACTIVE_UNIT = 'hitech'; OCTA_RENDER.selectedUnit = 'hitech'",
    context,
  );
  await context.OCTA.drill("billed");
  const unavailable = calls.at(-1)!;
  expect(unavailable.status).toBe(200);
  expect(unavailable.body.status).toBe("source_unavailable");
  expect(document.getElementById("octa-dialog")!.textContent).toContain(
    unavailable.body.reason,
  );
  expect(document.getElementById("octa-dialog")!.textContent).not.toContain(
    "No rows for this selection",
  );
});

it("uses drill page/pageSize/hasMore rather than cursor pagination", async () => {
  const { context, document, calls } = await boot("admin");
  runInContext(
    "ACTIVE_UNIT = 'hitech'; OCTA_RENDER.selectedUnit = 'hitech'",
    context,
  );
  await context.OCTA.drill("lost");
  const first = calls.at(-1)!;
  expect(first.status).toBe(200);
  expect(first.url.searchParams.get("page")).toBe("1");
  expect(first.url.searchParams.get("pageSize")).toBe("100");
  expect(first.url.searchParams.has("cursor")).toBe(false);
  expect(first.body).toMatchObject({ page: 1, pageSize: 100, hasMore: true });
  const next = document
    .getElementById("octa-dialog")!
    .querySelectorAll("button")
    .find((b) => b.textContent === "Load more")!;
  expect(next.hidden).toBe(false);
  await next.onclick!();
  const second = calls.at(-1)!;
  expect(second.status).toBe(200);
  expect(second.url.searchParams.get("page")).toBe("2");
  expect(second.url.searchParams.get("pageSize")).toBe("100");
  expect(second.url.searchParams.has("cursor")).toBe(false);
  expect(second.body).toMatchObject({ page: 2, pageSize: 100, hasMore: false });
  expect(second.body.rows).toHaveLength(1);
  expect(next.hidden).toBe(true);
});

it("does not evaluate default target rules or rank unavailable metrics", async () => {
  const { context } = await boot("admin");
  runInContext(
    "OCTARules.evaluateGroup = () => { throw new Error('unapproved rules'); }; GROUP_CACHE=null;",
    context,
  );
  expect(() => runInContext("getGroup()", context)).not.toThrow();
  runInContext(
    "Object.values(P.units).forEach(u => Object.values(u.matrix).forEach(m => { m.adv=null; m.op=null; }));",
    context,
  );
  const html = runInContext(
    "buildKpiMatrix(getGroup().units, 'Group') + leagueBody(getGroup().units, 'Group')",
    context,
  );
  expect(html).not.toContain("(0.0%)");
  expect(html).not.toContain("▲ best");
  expect(html).toContain("Not available");
});

it.each([
  ["cxo", "view-group", "Main KPIs"],
  ["admin", "view-group", "Main KPIs"],
  ["cluster-head", "view-cluster", "Main KPIs"],
])(
  "%s lands on its own Command Center in the real renderer",
  async (role, view, heading) => {
    const { document, context } = await boot(role);
    expect(document.getElementById(view)!.innerHTML).toContain(heading);
    expect(runInContext("state.view", context)).toBe(view.slice(5));
  },
);

it.each([
  ["slm", "Output Metrics"],
  ["reports", "Flash Report"],
  // Owner decision 2026-12-02: Advised is a placeholder until Phase 2.
  ["advised", "Advised — coming in Phase 2"],
  ["compliance", "Coordinator Compliance Report"],
  ["pipeline", "Who holds them"],
])("opens %s in the real renderer with its page tables", async (page, text) => {
  const { document, context, calls } = await boot("admin");
  context.go(page);
  await vi.waitFor(
    () =>
      expect(
        calls.some((c) => c.url.pathname.endsWith("/section/" + page)),
      ).toBe(true),
    SETTLE,
  );
  await vi.waitFor(
    () =>
      expect(document.getElementById("view-" + page)!.innerHTML).toContain(
        text,
      ),
    SETTLE,
  );
});

it("basis toggle actually fetches the newly selected server basis", async () => {
  const { context, calls } = await boot("admin");
  await context.setBasis("op");
  const payloads = calls.filter(
    (c) =>
      c.url.pathname.endsWith("/payload") &&
      c.url.searchParams.get("detail") === "core",
  );
  expect(payloads).toHaveLength(2);
  expect(payloads[0]!.url.searchParams.get("base")).toBe("advised");
  expect(payloads[1]!.url.searchParams.get("base")).toBe("op");
});

it("renders the authorized pipeline-only HTTP payload without disclosing other domains", async () => {
  const { context, document, calls, page, nav } = await boot("unit-user", [
    "pipeline",
  ]);
  expect(calls.every((c) => c.status === 200)).toBe(true);
  const me = calls.find((c) => c.url.pathname.endsWith("/me"))!.body;
  expect(me.pages).toEqual(["pipeline"]);
  expect(me.landing).toBe("pipeline");
  const p = calls.find((c) => c.url.pathname.endsWith("/payload"))!.body;
  expect(context.OCTA_PAYLOAD.scope).toEqual(p.scope);
  expect(context.OCTA_PAYLOAD.db.pipeline.vol).toBe(3);
  expect(p.db.pipeline.vol).toBe(3);
  expect(p.meta.metrics).toEqual({});
  expect(p.units).toEqual({
    "Hitech City": { metrics: {}, matrix: {}, staleLeads: [] },
  });
  expect(p.db.compliance).toMatchObject({
    billed: null,
    captured: null,
    rate: null,
  });
  expect(Object.values(p.db.conversion.cards).every((v) => v === null)).toBe(
    true,
  );
  expect(Object.values(p.db.slm.cards).every((v) => v === null)).toBe(true);
  expect(p.db.conversion.leadLost.vol).toBeNull();
  expect(p.db.conversion.leadLost.reasons).toEqual([]);
  expect(p.advised.detail.opip.funnel).toEqual({
    captured: null,
    advised: null,
    fulfilled: null,
  });
  expect(p.focus).toEqual({});
  expect(p.diag).toEqual({});
  expect(p.reports).toEqual({ momHeaders: [], momData: [], flash: [] });
  expect(p.db.pipeline.fullDetail).toEqual([]);
  expect(p.db.pipeline.staleHot).toEqual([]);
  expect(runInContext("state.view", context)).toBe("pipeline");
  const html = document.getElementById("view-pipeline")!.innerHTML;
  expect(html).toContain("Pipeline Volume");
  expect(html).toContain('<div class="u-val">3</div>');
  expect(nav.hidden).toBe(true);
  const requestCount = calls.length;
  for (const view of [
    "compliance",
    "conversion",
    "advised",
    "slm",
    "reports",
    "doctor",
    "settings",
    "command",
  ]) {
    await context.go(view);
    expect(page.children[0]!.textContent).toMatch(/not authorized/i);
    expect(runInContext("state.view", context)).toBe("pipeline");
    expect(document.getElementById(`view-${view}`)?.innerHTML ?? "").toBe("");
  }
  expect(calls).toHaveLength(requestCount);
});

it("keeps missing conversion and unavailable datasets visible rather than zero", async () => {
  const { context, document } = await boot("admin");
  runInContext("renderConversion()", context);
  const html = document.getElementById("view-conversion")!.innerHTML;
  expect(html).not.toContain("null%");
  expect(html).not.toContain(">0% of advised");
  expect(html).toContain("Not available");
  runInContext(
    "P.meta.sourceStatus='source_unavailable'; rendered.conversion=false; go('conversion')",
    context,
  );
  expect(document.getElementById("view-conversion")!.textContent).toMatch(
    /Not available/,
  );
});

it("preserves all-unit group scope when switching basis", async () => {
  const { context, calls } = await boot("cxo", undefined, [
    "hitech",
    "banjara",
  ]);
  await context.setBasis("op");
  const payloads = calls.filter(
    (c) =>
      c.url.pathname.endsWith("/payload") &&
      c.url.searchParams.get("detail") === "core",
  );
  expect(payloads).toHaveLength(2);
  expect(payloads[1]!.url.searchParams.has("unit")).toBe(false);
  expect(payloads[0]!.body.scope.units.length).toBeGreaterThan(1);
  expect(context.OCTA_PAYLOAD.scope.units).toEqual(
    payloads[0]!.body.scope.units,
  );
});

it("uses the five approved age bands consistently in pipeline, lost, never-called and stale filters", async () => {
  const { context, document } = await boot("admin");
  const labels = [
    "0–7 days",
    "8–14 days",
    "15–30 days",
    "31–60 days",
    "61+ days",
  ];
  for (const [age, label] of [
    [0, labels[0]],
    [7, labels[0]],
    [8, labels[1]],
    [14, labels[1]],
    [15, labels[2]],
    [30, labels[2]],
    [31, labels[3]],
    [60, labels[3]],
    [61, labels[4]],
    [89, labels[4]],
  ] as const) {
    expect(runInContext(`ageBucketOf(${age})`, context)).toBe(label);
    expect(context.ncAgeBucket(age)).toBe(label);
  }
  for (const age of [null, -1, 90, 91]) {
    expect(runInContext(`ageBucketOf(${JSON.stringify(age)})`, context)).toBe(
      "Not available",
    );
  }
  const pipelineOptions = runInContext(
    "selHTML('pf-age','Lead Age',PIPE_AGE_BUCKETS)",
    context,
  );
  for (const label of labels)
    expect(pipelineOptions).toContain(`<option>${label}</option>`);
  runInContext("renderLostModal()", context);
  for (const label of labels)
    expect(document.getElementById("m-body")!.innerHTML).toContain(label);
  runInContext("renderStaleModal()", context);
  for (const label of labels)
    expect(document.getElementById("m-body")!.innerHTML).toContain(label);
  expect(runInContext("NC_AGE_BUCKETS", context)).toEqual(labels);
  // The Pipeline page's own Lead Age filter gave way to its days-in-pipeline bands (2026-12-02).
  expect(runInContext("PAGE_FILTERS.pipeline", context)).toBe("");
});

it("renders stale from explicit home counts including day 14 without unapproved age colors", async () => {
  const { context, document } = await boot("admin");
  runInContext(
    `DB.pipeline.vol=100; DB.pipeline.stale={count:40,pct:40,over1mo:20};
    DB.pipeline.ageBuckets=[['0–14 days',70],['15–30 days',10],['31–60 days',10],['61+ days',10]];
    renderPipeline();`,
    context,
  );
  let html = document.getElementById("view-pipeline")!.innerHTML;
  expect(html).toContain("Stale share (≥14 d)");
  expect(html).toContain("40 leads");
  expect(html).toContain("ageSubset:'stale'");
  const card = html.slice(
    html.indexOf("label:'Stale leads"),
    html.indexOf("label:'Estimate coverage"),
  );
  expect(card).not.toContain("delta-bad");
  runInContext(
    "DB.pipeline.stale={count:null,pct:null,over1mo:null}; renderPipeline()",
    context,
  );
  html = document.getElementById("view-pipeline")!.innerHTML;
  expect(html).toContain("ageSubset:'stale',total:null");
  expect(html).toContain("Not available leads");
  expect(html).not.toContain("conversion odds decay");
});

it("counts day 14 in legacy detail and preserves explicit unavailable stale totals", async () => {
  const { context, document } = await boot("admin");
  for (const id of ["pf-count", "pf-k3", "pf-table"]) {
    const node = document.createElement("div");
    node.id = id;
    document.body.append(node);
  }
  runInContext(
    `DB.pipeline.vol=100; PIPE_PRESET={total:null};
    DB.pipeline.fullDetail=[13,14,15].map(age=>['date','id','name','slm','dept','doctor','payor',age,'No','challenge']);
    fillPipeFull();`,
    context,
  );
  expect(document.getElementById("pf-k3")!.textContent).toBe("2");
  expect(document.getElementById("pf-count")!.textContent).toContain(
    "total Not available",
  );
  runInContext("PIPE_PRESET.total=0; fillPipeFull()", context);
  expect(document.getElementById("pf-count")!.textContent).toContain("total 0");
});

it("keeps the missing EMR/OCTA split unavailable without NaN widths", async () => {
  const { context, document } = await boot("admin");
  runInContext("renderCompliance()", context);
  const html = document.getElementById("view-compliance")!.innerHTML;
  expect(html).not.toContain("NaN");
  expect(html).not.toContain("width:Not available%");
  expect(html).toContain("Not available");
});

// Real authenticated Express export -> actual runtime -> Blob; only URL/browser click is modeled.
async function exportUI() {
  const ui = await boot("unit-head");
  // Landing loads its own page tables; these tests count the export's reads only.
  for (const mock of [
    source.drill,
    source.credentials,
    source.connect,
    source.end,
  ])
    mock.mockClear();
  runInContext(
    "ACTIVE_UNIT='hitech';gstate.dateFrom='2026-03-01';gstate.dateTo='2026-03-31';BASIS='op'",
    ui.context,
  );
  source.drill.mockResolvedValue([
    {
      date: "2026-03-01",
      unit: "hitech",
      department: "Synthetic CSV",
      name: "DOM must not appear",
      uhid: "private-id",
    },
  ]);
  return ui;
}
it.each([
  ["downloadPipeUhid", "pipeline"],
  ["downloadOlderOpen", "olderOpen"],
  ["downloadLostList", "lost"],
])(
  "downloads %s using the default single-read loader and audited source endpoint",
  async (fn, kind) => {
    const actual = await vi.importActual<
      typeof import("../src/octa/data/drill.js")
    >("../src/octa/data/drill.js");
    expect(drillModule.loadExport).toBe(actual.loadExport);
    const ui = await exportUI();
    await ui.context[fn]();
    expect(ui.calls.at(-1)!.url.pathname).toBe("/uat/api/octa/actions/export");
    expect(ui.calls.at(-1)!.status).toBe(200);
    expect(ui.blobs).toHaveLength(1);
    expect(ui.blobs[0]!.type).toContain("spreadsheetml");
    // V13: the confirmation is plain words; the audit keeps the exact label.
    const asked = ui.confirmations[0]!;
    expect(asked).toContain("Records may change while the file is prepared");
    expect(asked).toContain("recorded in the audit log");
    expect(asked).not.toContain("single-query-source-snapshot-unverified");
    expect(asked).not.toContain("Source-offset pagination");
    expect(source.drill).toHaveBeenCalledTimes(1);
    const [sql, params] = source.drill.mock.calls[0];
    expect(sql).toMatch(/^SELECT /);
    // One read: the page filter's two derived tables and the reported-rules narrowing (specialty.ts) nest inside it.
    expect(sql.match(/\bSELECT\b/g)!.length).toBeLessThanOrEqual(5);
    expect(sql).not.toMatch(/\bOFFSET\b/);
    expect(sql).toMatch(/LIMIT \$\d+$/);
    expect(params.at(-1)).toBe(10001);
    expect(source.credentials).toHaveBeenCalledTimes(1);
    expect(source.connect).toHaveBeenCalledTimes(1);
    expect(source.end).toHaveBeenCalledTimes(1);
    expect(
      (ui.document.downloads[0] as unknown as { download: string }).download,
    ).toBe(
      // EXP-2: as-on-today lists are named by today (IST), not by the date filter they ignore.
      "octa-" +
        kind +
        "-hitech-" +
        (kind === "lost"
          ? "2026-03-01-2026-03-31"
          : "as-on-" +
            new Date().toLocaleDateString("en-CA", {
              timeZone: "Asia/Kolkata",
            })) +
        ".xlsx",
    );
    expect(
      [...records.values()].some((r) => r.action === "octa.export.release"),
    ).toBe(true);
  },
);
it("exports the full bounded result rather than just the displayed drill page", async () => {
  const ui = await boot("unit-head");
  source.drill.mockClear();
  runInContext("ACTIVE_UNIT='hitech'", ui.context);
  await ui.context.OCTA.drill("pipeline");
  expect(ui.calls.at(-1)!.body.rows).toHaveLength(100);
  expect(ui.calls.at(-1)!.body.hasMore).toBe(true);
  const dialog = ui.document.getElementById("octa-dialog")!;
  await dialog
    .querySelectorAll("button")
    .find((b) => b.textContent.startsWith("Download Excel"))!.onclick!();
  expect(ui.calls.at(-1)!.status).toBe(200);
  expect(ui.blobs).toHaveLength(1);
  expect(
    [...records.values()].find((r) => r.action === "octa.export.release")!
      .detail,
  ).toMatchObject({ rowCount: 101 });
  // The list's summary (aggregates only, read through the figure cache), the page of rows (read
  // again through the list route once it opens), then the export.
  const calls = source.drill.mock.calls as unknown as [string, unknown[]][];
  const pages = calls.filter(([sql]) => /\bOFFSET\b/.test(sql));
  expect(pages).toHaveLength(1);
  const [drillSql, drillParams] = pages[0]!;
  const [exportSql, exportParams] = calls.find(([, v]) => v.at(-1) === 10001)!;
  expect(calls.filter(([, v]) => v.at(-1) === 10001)).toHaveLength(1);
  expect(drillSql).toMatch(/OFFSET \$\d+$/);
  expect(drillParams.slice(-2)).toEqual([101, 0]);
  expect(exportSql).not.toMatch(/\bOFFSET\b/);
  expect(exportParams.at(-1)).toBe(10001);
});

it.each([0, 10000, 10001])(
  "releases all %i rows or rejects the entire oversized export before Blob creation",
  async (count) => {
    const ui = await exportUI();
    source.drill.mockResolvedValue(
      Array.from({ length: count }, () => ({
        unit: "hitech",
        department: "Synthetic duplicate",
      })),
    );
    await ui.context.downloadPipeUhid();
    expect(source.drill).toHaveBeenCalledTimes(1);
    expect(source.drill.mock.calls[0][1].at(-1)).toBe(10001);
    expect(source.end).toHaveBeenCalledTimes(1);
    if (count <= 10000) {
      expect(ui.calls.at(-1)!.status).toBe(200);
      expect(ui.blobs).toHaveLength(1);
      const release = [...records.values()].find(
        (r) => r.action === "octa.export.release",
      )!;
      expect(release.detail).toMatchObject({
        rowCount: count,
        consistency: "single-query-source-snapshot-unverified",
      });
    } else {
      expect(ui.calls.at(-1)!.status).toBe(413);
      expect(ui.page.textContent).toContain("too long for one file");
      // J9: the user is asked first; nothing is prepared or released before Download.
      expect(ui.confirmations).toHaveLength(1);
      expect(ui.blobs).toHaveLength(0);
      expect(ui.document.downloads).toHaveLength(0);
      expect(
        [...records.values()].some((r) => r.action === "octa.export.release"),
      ).toBe(false);
    }
  },
);

it("asks before any export request, so Cancel releases and audits nothing (J9)", async () => {
  const ui = await exportUI();
  const spy = vi.spyOn(drillModule, "loadExport");
  const before = ui.calls.length;
  const confirm = vi.fn(() => false);
  ui.context.confirm = confirm;
  try {
    await ui.context.downloadPipeUhid();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(
      ui.calls
        .slice(before)
        .some((c) => /actions\/export/.test(c.url.pathname)),
    ).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    expect(ui.blobs).toHaveLength(0);
    expect(ui.document.downloads).toHaveLength(0);
    expect(
      [...records.values()].some((r) => r.action === "octa.export.release"),
    ).toBe(false);
  } finally {
    spy.mockRestore();
  }
});
it.each(["doctor", "unit-user"])(
  "does not offer exports to %s with export denied",
  async (role) => {
    const ui = await boot(role);
    if (role === "unit-user") ui.context.OCTA_PROFILE.exportAndEmail = false;
    await ui.context.downloadPipeUhid();
    expect(ui.page.textContent).toContain("Export is not authorized");
    expect(ui.blobs).toHaveLength(0);
  },
);
it.each(["revoked", "wrong-unit", "source-unavailable", "size"])(
  "shows %s errors without a download",
  async (failure) => {
    const ui = await exportUI();
    if (failure === "revoked") {
      const r = records.get("OCTA#USERS|USER#ui-test")!;
      r.user = {
        ...(r.user as object),
        role: "doctor",
        doctorName: "Synthetic doctor",
      };
    } else if (failure === "wrong-unit")
      source.drill.mockResolvedValue([{ unit: "banjaraip" }]);
    else if (failure === "source-unavailable")
      source.drill.mockRejectedValue(Error("synthetic failure"));
    else
      source.drill.mockResolvedValue(
        Array.from({ length: 10001 }, () => ({ unit: "hitech" })),
      );
    await ui.context.downloadPipeUhid();
    expect(ui.page.textContent).toContain(
      {
        revoked: "You don't have access",
        "wrong-unit": "You don't have access",
        "source-unavailable": "couldn't be read",
        size: "too long for one file",
      }[failure]!,
    );
    expect(ui.blobs).toHaveLength(0);
    expect(ui.document.downloads).toHaveLength(0);
  },
);
it("shows a real server timeout with no file", async () => {
  const ui = await exportUI();
  source.drill.mockImplementation(() => new Promise(() => {}));
  await ui.context.downloadPipeUhid();
  // Two 10 s limits race here, the export timeout and the source budget. Either is a correct refusal.
  expect(ui.page.textContent).toMatch(/took too long|couldn't be read/);
  expect(ui.blobs).toHaveLength(0);
}, 35000);
it("reports a server refusal for reports without a source and exposes all three drill downloads", async () => {
  const ui = await exportUI();
  source.noReports = true;
  for (const fn of [
    "downloadConvReport",
    "downloadCustomReport",
    "downloadCustomPDF",
    "exportReportXLS",
    "exportMomXLS",
  ]) {
    await ui.context[fn]();
    expect(ui.page.textContent).toContain("couldn't be read");
    expect(ui.page.textContent).not.toContain("Download failed");
    expect(ui.page.textContent).not.toContain("source_unavailable");
    expect(ui.blobs).toHaveLength(0);
  }
  for (const kind of ["pipeline", "olderOpen", "lost"]) {
    await ui.context.OCTA.drill(kind);
    const button = ui.document
      .getElementById("octa-dialog")!
      .querySelectorAll("button")
      .find((b) => b.textContent.startsWith("Download Excel"));
    expect(button).toBeDefined();
    await button!.onclick!();
  }
  expect(ui.blobs).toHaveLength(3);
});

it.each([
  ["page", { pages: [] }, "You don't have access"],
  ["unit", { unitKeys: ["banjara"] }, "You don't have access"],
  [
    "role",
    { role: "doctor", doctorName: "Synthetic doctor" },
    "You don't have access",
  ],
] as const)(
  "rejects %s revocation during export and shows session expiry",
  async (_scope, revoked, error) => {
    const ui = await exportUI();
    source.drill.mockImplementationOnce(async () => {
      const r = records.get("OCTA#USERS|USER#ui-test")!;
      r.user = { ...(r.user as object), ...revoked };
      return [{ unit: "hitech" }];
    });
    await ui.context.downloadPipeUhid();
    expect(ui.calls.at(-1)!.status).toBe(403);
    expect(ui.page.textContent).toContain(error);
    expect(source.drill).toHaveBeenCalledTimes(1);
    expect(
      [...records.values()].some((r) => r.action === "octa.export.release"),
    ).toBe(false);
    expect(ui.blobs).toHaveLength(0);
    await ui.context.OCTA.request("/auth/logout", {
      method: "POST",
      body: "{}",
    });
    await ui.context.downloadPipeUhid();
    expect(ui.document.getElementById("octa-login")!.textContent).toContain(
      "Session expired",
    );
    expect(ui.blobs).toHaveLength(0);
  },
);
it("sends scoped filters only, reads unmasked for the role and applies the global payor", async () => {
  const ui = await exportUI();
  const load = vi.spyOn(drillModule, "loadExport");
  await expect(
    ui.context.OCTA.exportView("lost", {
      unit: "Hitech City",
      dateFrom: "2026-03-02",
      dateTo: "2026-03-03",
      casemix: "Surgical",
      base: "advised",
      doctor: "Synthetic doctor",
    }),
  ).rejects.toThrow("You don't have access");
  expect(load).toHaveBeenCalledWith(
    {
      from: "2026-03-02",
      to: "2026-03-03",
      unitKeys: ["hitech"],
      payor: "All",
      casemix: "Surgical",
      base: "advised",
      doctor: "Synthetic doctor",
    },
    "lost",
    true,
  );
  // Scope mismatch is deliberate: a source returning a different doctor cannot release a file.
  expect(ui.blobs).toHaveLength(0);
  load.mockRestore();
  await expect(
    ui.context.OCTA.exportView("pipeline", {
      unit: "All units",
      department: "Synthetic",
    }),
  ).rejects.toThrow("Choose one authorized unit");
  runInContext("gstate.payor='CTI'", ui.context);
  await ui.context.downloadPipeUhid();
  expect(source.drill.mock.calls.at(-1)![0]).toContain(
    `${BILL_PAYOR})),'') IN (`,
  );
  expect(ui.blobs).toHaveLength(1);
});

it("shows export failures inside the open drill dialog", async () => {
  const ui = await exportUI();
  await ui.context.OCTA.drill("pipeline");
  source.drill.mockRejectedValue(Error("synthetic source failure"));
  const d = ui.document.getElementById("octa-dialog")!;
  await d
    .querySelectorAll("button")
    .find((b) => b.textContent.startsWith("Download Excel"))!.onclick!();
  expect(d.textContent).toContain("couldn't be read");
  expect(ui.blobs).toHaveLength(0);
});
it("fails closed on absent consistency metadata and displays a supplied partial reason", async () => {
  const ui = await exportUI();
  const fetch = ui.context.fetch;
  ui.context.fetch = async (...args: unknown[]) => {
    const response = await fetch(...args);
    response.headers.delete("X-Export-Consistency");
    return response;
  };
  await ui.context.downloadPipeUhid();
  expect(ui.page.textContent).toContain("can't be prepared right now");
  expect(ui.blobs).toHaveLength(0);
  ui.context.fetch = async (...args: unknown[]) => {
    const response = await fetch(...args);
    response.headers.set("X-Export-Source-Status", "partial");
    response.headers.set(
      "X-Export-Reason",
      "Synthetic field mapping unavailable",
    );
    return response;
  };
  await ui.context.downloadPipeUhid();
  // Partial is known only after the file is prepared, so it is said after the download.
  expect(ui.page.textContent).toContain(
    "Some details are not available in this file.",
  );
  expect(ui.page.textContent).not.toContain(
    "Synthetic field mapping unavailable",
  );
  expect(ui.blobs).toHaveLength(1);
});

// Cluster stale drill groups the clicked unit's stale leads by SLM (spec v2 D.8).
it("requests only the clicked stale unit subset and groups it by SLM", async () => {
  const ui = await boot("cxo", undefined, ["hitech", "banjara"]);
  source.drill.mockResolvedValue([
    { unit: "banjaraip", slm: "Synthetic SLM A", doctor: "Dr One" },
    { unit: "banjaraip", slm: "Synthetic SLM A", doctor: "Dr Two" },
    { unit: "banjaraip", slm: "Synthetic SLM B", doctor: "Dr One" },
  ]);
  const before = ui.calls.length;
  await ui.context.openStaleDrill("Banjara Hills");
  expect(ui.calls).toHaveLength(before + 1);
  const call = ui.calls.at(-1)!;
  expect(call.url.pathname).toBe("/uat/api/octa/drill/pipeline");
  expect(call.url.searchParams.get("unit")).toBe("banjara");
  expect(call.url.searchParams.get("ageSubset")).toBe("stale");
  expect(call.url.searchParams.get("page")).toBe("1");
  expect(call.url.searchParams.get("pageSize")).toBe("500");
  expect(call.status).toBe(200);
  const d = ui.document.getElementById("octa-dialog")!;
  expect(d.textContent).toContain("Stale leads by SLM");
  const rows = d
    .querySelectorAll("tbody")
    .flatMap((b) => b.querySelectorAll("tr"))
    .map((tr) => tr.querySelectorAll("td").map((td) => td.textContent.trim()));
  expect(rows.map((r) => r.slice(1, 4))).toEqual([
    ["Synthetic SLM A", "2", "2"],
    ["Synthetic SLM B", "1", "1"],
  ]);
});

it("preserves clicked unit through list and its CSV instead of the global unit", async () => {
  const ui = await boot("cxo", undefined, ["hitech", "banjara"]);
  runInContext(
    "ACTIVE_UNIT='hitech';OCTA_RENDER.selectedUnit='hitech'",
    ui.context,
  );
  source.drill.mockResolvedValue([
    { unit: "banjaraip", department: "Clicked unit only" },
  ]);
  await ui.context.openPipeDetail({ unit: "Banjara Hills" });
  expect(ui.calls.at(-1)!.url.searchParams.get("unit")).toBe("banjara");
  const d = ui.document.getElementById("octa-dialog")!;
  expect(d.textContent).toContain("Clicked unit only");
  await d
    .querySelectorAll("button")
    .find((b) => b.textContent.startsWith("Download Excel"))!.onclick!();
  expect(ui.calls.at(-1)!.status).toBe(200);
  expect(
    (ui.document.downloads[0] as unknown as { download: string }).download,
  ).toContain("-banjara-");
});
it("queries the actual stale-age preset independently of zero or unavailable displayed counts", async () => {
  const ui = await exportUI();
  for (const count of [0, null]) {
    runInContext(
      `DB.pipeline.stale.count=${count};renderPipeline()`,
      ui.context,
    );
    const html = ui.document.getElementById("view-pipeline")!.innerHTML;
    const action = [...html.matchAll(/onclick="([^"]+)"/g)]
      .map((m) => m[1]!)
      .find((s) => s.includes("ageSubset:'stale'"))!;
    const before = ui.calls.length;
    await runInContext(action, ui.context);
    expect(ui.calls).toHaveLength(before + 1);
    expect(ui.calls.at(-1)!.url.searchParams.get("ageSubset")).toBe("stale");
    expect(ui.calls.at(-1)!.status).toBe(200);
    expect(ui.document.downloads).toHaveLength(0);
  }
});

it("narrows the list by the page's department, doctor and SLM labels", async () => {
  const ui = await exportUI();
  for (const [id, param] of [
    ["pipe-dept", "deptLabel"],
    ["pipe-doctor", "doctorLabel"],
    ["slm-slm", "slm"],
  ] as const) {
    const select = ui.document.createElement("select");
    select.id = id;
    select.value = "Selected label";
    ui.document.body.append(select);
    await ui.context.OCTA.drill("pipeline");
    expect(ui.calls.at(-1)!.url.searchParams.get(param)).toBe("Selected label");
    select.value = "";
  }
});
it.each(["pipe-age", "pf-age", "pf-est"])(
  "blocks selected %s in list and export",
  async (id) => {
    const ui = await exportUI();
    const select = ui.document.createElement("select");
    select.id = id;
    select.value = "Selected subset";
    ui.document.body.append(select);
    const before = ui.calls.length;
    await expect(ui.context.OCTA.drill("pipeline")).rejects.toThrow(
      "so nothing was opened",
    );
    await expect(ui.context.OCTA.exportView("pipeline")).rejects.toThrow(
      "so nothing was opened",
    );
    expect(ui.calls).toHaveLength(before);
  },
);
it.each(["pipe-chal", "pf-chal"])(
  "narrows the list and the export by %s",
  async (id) => {
    const ui = await exportUI();
    const select = ui.document.createElement("select");
    select.id = id;
    select.value = "Selected challenge";
    ui.document.body.append(select);
    await ui.context.OCTA.drill("pipeline");
    expect(ui.calls.at(-1)!.url.searchParams.get("challenge")).toBe(
      "Selected challenge",
    );
    source.drill.mockClear();
    await ui.context.OCTA.exportView("pipeline");
    expect(ui.calls.at(-1)!.url.pathname).toContain("/actions/export");
    expect(ui.calls.at(-1)!.status).toBe(200);
    expect(source.drill).toHaveBeenCalledTimes(1);
    expect(source.drill.mock.calls[0]![1]).toContain("Selected challenge");
  },
);
it("does not broaden named subset modals or lost selections", async () => {
  const ui = await exportUI();
  const before = ui.calls.length;
  // Each Recon card opens its own list, never another's broader one.
  for (const [key, kind] of [
    ["capnotbilled", "capNotBilled"],
    ["billednotcap", "billedNotCap"],
  ]) {
    await ui.context.openModal(key);
    const d = ui.document.getElementById("octa-dialog")!;
    expect(d.textContent).not.toContain("not validated");
    expect(ui.calls.at(-1)!.url.pathname).toContain("/drill/" + kind);
  }
  // No list exists for these: an explicit state, and no request at all.
  const requests = ui.calls.length;
  // Lead source (K25) is read from the page's own data now; OPP's leakage opens its own list.
  for (const key of ["unknown"]) {
    await ui.context.openModal(key);
    expect(ui.document.getElementById("octa-dialog")!.textContent).toContain(
      "Not available yet",
    );
  }
  expect(ui.calls).toHaveLength(requests);
  // A named lost subset requests only that subset, never the whole list.
  await ui.context.openModal("movehosp");
  expect(ui.calls.at(-1)!.url.searchParams.get("reasonGroup")).toBe(
    "Move to Another Hospital",
  );
  // Any chart segment drills, and the same segment reaches the file.
  source.drill.mockClear();
  await ui.context.openLostModal({ reasonGroup: "LAMA" });
  expect(ui.calls.at(-1)!.status).toBe(200);
  expect(ui.calls.at(-1)!.url.searchParams.get("reasonGroup")).toBe("LAMA");
  await ui.context.OCTA.exportView("lost", { reasonGroup: "LAMA" });
  expect(ui.calls.at(-1)!.status).toBe(200);
  expect(source.drill.mock.calls.at(-1)![1]).toContain("LAMA");
  const exported = ui.calls.length;
  runInContext("LOST_FILTERS.dept='Synthetic department'", ui.context);
  await expect(ui.context.OCTA.exportView("lost")).rejects.toThrow(
    "so nothing was opened",
  );
  runInContext(
    "LOST_FILTERS.dept='';LOST_SELECTED.add('synthetic-id')",
    ui.context,
  );
  await expect(ui.context.OCTA.exportView("lost")).rejects.toThrow(
    "so nothing was opened",
  );
  expect(ui.calls).toHaveLength(exported);
  expect(exported).toBeGreaterThan(before);
});
it("preserves doctor scope in lists and exports", async () => {
  const ui = await exportUI();
  source.drill.mockResolvedValue([
    { unit: "hitech", doctor: "Synthetic doctor" },
  ]);
  await ui.context.OCTA.drill("pipeline", { doctor: "Synthetic doctor" });
  expect(ui.calls.at(-1)!.url.searchParams.get("doctor")).toBe(
    "Synthetic doctor",
  );
  expect(ui.calls.at(-1)!.status).toBe(200);
  source.drill.mockClear();
  await ui.context.OCTA.exportView("pipeline", { doctor: "Synthetic doctor" });
  expect(ui.calls.at(-1)!.status).toBe(200);
  expect(ui.blobs).toHaveLength(1);
  expect(source.drill).toHaveBeenCalledTimes(1);
  expect(source.drill.mock.calls[0][1]).toEqual([
    "hitech",
    "Synthetic doctor",
    "All",
    10001,
  ]);
});

it.each(["Estimate coverage"])(
  "opens %s as every open lead, calmly, with no error banner",
  async (label) => {
    const ui = await exportUI();
    runInContext("DB.pipeline.vol=null;renderPipeline()", ui.context);
    const html = ui.document.getElementById("view-pipeline")!.innerHTML;
    const action = [...html.matchAll(/onclick="([^"]+)"/g)]
      .map((m) => m[1]!)
      .find((s) => s.includes("label:'" + label + "'"))!;
    const before = ui.calls.length;
    await runInContext(action, ui.context);
    // The tile's own denominator is every open lead, so this list is not a broader one.
    expect(ui.calls.length).toBe(before + 1);
    expect(ui.calls.at(-1)!.url.pathname).toContain("/drill/pipeline");
    expect(ui.page.textContent).not.toContain("pending backend support");
    expect(action).toContain("total:null");
  },
);
it("accepts server consistency labels without asserting snapshot proof", async () => {
  const ui = await exportUI();
  const fetch = ui.context.fetch;
  ui.context.fetch = async (...args: unknown[]) => {
    const response = await fetch(...args);
    response.headers.set("X-Export-Consistency", "source-single-result");
    response.headers.set("X-Export-Source-Status", "partial");
    response.headers.set("X-Export-Reason", "Synthetic unavailable fields");
    return response;
  };
  await ui.context.downloadPipeUhid();
  expect(ui.blobs).toHaveLength(1);
  expect(ui.confirmations[0]).not.toContain("source-single-result");
  expect(ui.confirmations[0]).not.toContain("Synthetic unavailable fields");
  expect(ui.page.textContent).toContain("Some details are not available");
  expect(ui.page.textContent).not.toContain("Synthetic unavailable fields");
  expect(ui.confirmations[0]).toContain("The date filter does not change it");
});

it("never clears the global payor with empty legacy lost filters", async () => {
  const ui = await exportUI();
  runInContext("gstate.payor='CTI'", ui.context);
  await ui.context.downloadLostList();
  expect(source.drill.mock.calls.at(-1)![0]).toContain(
    `${BILL_PAYOR})),'') IN (`,
  );
  expect(ui.blobs).toHaveLength(1);
  await ui.context.openLostModal();
  expect(ui.calls.at(-1)!.url.searchParams.get("payor")).toBe("CTI");
});
it.each(["downloadPipeUhid", "downloadOlderOpen", "downloadLostList"])(
  "preserves explicit export scope for %s",
  async (fn) => {
    const ui = await boot("cxo", undefined, ["hitech", "banjara"]);
    source.drill.mockResolvedValue([{ unit: "banjaraip" }]);
    await ui.context[fn]({ unit: "Banjara Hills" });
    expect(ui.blobs).toHaveLength(1);
    expect(
      (ui.document.downloads[0] as unknown as { download: string }).download,
    ).toContain("-banjara-");
  },
);

it("never prints an invented stale figure in the League row", async () => {
  const { context } = await boot("admin");
  runInContext(
    "Object.values(P.units).forEach(u => { u.staleLeads = []; if (u.ruleInput) u.ruleInput.staleN = null; });",
    context,
  );
  const html = String(
    runInContext("leagueBody(getGroup().units, 'Group')", context),
  );
  expect(html).not.toContain("₹Not availableL");
  expect(html).not.toMatch(/>0 · /);
  expect(html).toContain("Not available");
});

it("prints the unit's real stale count in the League row, with no made-up value", async () => {
  const { context } = await boot("admin");
  runInContext(
    "Object.values(P.units).forEach(u => { if (u.ruleInput) u.ruleInput.staleN = 7; });",
    context,
  );
  const html = String(
    runInContext("leagueBody(getGroup().units, 'Group')", context),
  );
  expect(html).toContain("7 →");
  expect(html).not.toContain("₹Not availableL");
});

// Owner confirmed 2026-11-07: Advised to IP is won ÷ advised, the same value as Won %.
it("shows Won % under Advised to IP in the SLM report, row and total", async () => {
  const { context } = await boot("admin");
  context.go("slm");
  await vi.waitFor(
    () =>
      expect(
        runInContext("!!document.querySelector('#tbl-slm-rep tbody')", context),
      ).toBe(true),
    SETTLE,
  );
  const html = String(
    runInContext(
      "DB.slm.report = [['Asha', 10, 8, 4, 50, null, null, 3, null, null]]; DB.slm.reportTotal = { captured: 10, advised: 8, won: 4, wonPct: 50, lost: 0, lostPct: 0, pipe: 3, pipePct: null, rxCap: null }; fillSlmReport(); document.querySelector('#tbl-slm-rep tbody').innerHTML",
      context,
    ),
  );
  const cells = (row: string) => row.match(/<td>[^<]*<\/td>/g) ?? [];
  const [body, total] = html.split('class="total-row"');
  expect(cells(body!).at(-1)).toBe("<td>50.00%</td>");
  expect(cells(total!).at(-1)).toBe(cells(total!)[4]);
  expect(html).not.toContain("<td></td>");
});

it("shows a department with zero billed as Not available, not 0%", async () => {
  const { context } = await boot("admin");
  context.go("compliance");
  await vi.waitFor(
    () =>
      expect(
        runInContext(
          "!!document.querySelector('#tbl-comp-dept tbody')",
          context,
        ),
      ).toBe(true),
    SETTLE,
  );
  const html = String(
    runInContext(
      "DB.compliance.depts = [['Cardiology', 0, 0, 0]]; DB.compliance.deptDoctors = {}; DB.compliance.coordinators = []; fillComplianceTables(); document.querySelector('#tbl-comp-dept tbody').innerHTML",
      context,
    ),
  );
  expect(html).not.toContain("<span>0%</span>");
  expect(html).toContain("<span>Not available</span>");
});

describe("Nampally's OP to IP warning on screen", () => {
  const WARNING = "comparable with other units";
  const seed = (context: object) =>
    runInContext(
      "BASIS='op'; Object.entries(P.units).forEach(([n,u]) => { u.matrix.opip = { op: 0.2, adv: null }; (u.cmdKpis || []).forEach(c => { if (c.key === 'opip') c.note = n === 'Nampally' ? \"Nampally: its ER count isn't comparable with other units\" : null; }); });",
      context,
    );
  const allUnits = ["hitech", "nampally"];
  it("sits on the unit's OP to IP card", async () => {
    const { context } = await boot("admin", undefined, allUnits);
    seed(context);
    const card = String(
      runInContext(
        "kpiCard({ label: 'OP to IP %', unit: '%', series: [], currentValue: 20, note: opipNoteOf('Nampally') })",
        context,
      ),
    );
    expect(card).toContain(WARNING);
    expect(card).toContain("octa-caveat");
  });
  it("sits on the unit's League row and not on another's", async () => {
    const { context } = await boot("admin", undefined, allUnits);
    seed(context);
    const html = String(
      runInContext("leagueBody(getGroup().units, 'Group')", context),
    );
    expect(html.split(WARNING)).toHaveLength(2);
    const rows = html.split("<tr").filter((row) => row.includes(WARNING));
    expect(rows[0]).toContain("Nampally");
  });
  it("sits on the unit's row in the group matrix", async () => {
    const { context } = await boot("admin", undefined, allUnits);
    seed(context);
    const html = String(
      runInContext("buildKpiMatrix(getGroup().units, 'Group')", context),
    );
    expect(html).toContain(WARNING);
  });
  it("sits on the card when the group view opens that unit", async () => {
    const { context } = await boot("admin", undefined, allUnits);
    seed(context);
    const html = String(
      runInContext(
        "ACTIVE_UNIT = 'Nampally'; scopedKpiCards('unit', 'Nampally', getGroup().units.filter(u => u.name === 'Nampally'))",
        context,
      ),
    );
    expect(html).toContain(WARNING);
  });
  it("is absent for a unit with no warning", async () => {
    const { context } = await boot("admin", undefined, allUnits);
    seed(context);
    const html = String(
      runInContext(
        "ACTIVE_UNIT = 'Hitech City'; scopedKpiCards('unit', 'Hitech City', getGroup().units.filter(u => u.name === 'Hitech City'))",
        context,
      ),
    );
    expect(html).not.toContain(WARNING);
  });
});
