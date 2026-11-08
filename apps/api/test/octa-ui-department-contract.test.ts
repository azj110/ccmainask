import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import express from "express";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { mountOctaData } from "../src/octa/data-routes.js";
import { mountOctaExport } from "../src/octa/platform/export.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";

// Actual shared drill/export loader; only credentials, pg I/O and browser DOM are synthetic.
const source = vi.hoisted(() => ({ query: vi.fn(), credentials: vi.fn() }));
vi.mock("pg", () => ({
  default: {
    Client: class extends EventEmitter {
      async connect() {}
      async end() {}
      async query({ text, values }: { text: string; values: unknown[] }) {
        // The list's catalog check: no summary here, so it reads the live view with one statement.
        if (/pg_class|pg_attribute|^WITH d AS/.test(text)) return { rows: [] };
        return { rows: await source.query(text, values) };
      }
    },
  },
}));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: source.credentials,
  createRedshiftSummarySource: () => {
    throw Error("live source forbidden");
  },
}));

class Element {
  children: Element[] = [];
  text = "";
  hidden = false;
  disabled = false;
  style = {};
  onclick?: () => Promise<unknown>;
  onload?: () => void;
  classList = { remove() {} };
  constructor(
    readonly tag: string,
    readonly doc: Document,
  ) {}
  set textContent(value: string) {
    this.text = String(value);
    this.children = [];
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join(" ");
  }
  append(...children: Element[]) {
    this.children.push(...children);
    children.forEach((c) => {
      if (c.tag === "script") c.onload?.();
    });
  }
  prepend(child: Element) {
    this.children.unshift(child);
  }
  replaceChildren() {
    this.children = [];
    this.text = "";
  }
  remove() {
    this.doc.body.children = this.doc.body.children.filter((c) => c !== this);
  }
  setAttribute() {}
  addEventListener() {}
  showModal() {
    if ((this as { id?: string }).id !== "octa-confirm") return;
    const press = (node: Element): boolean => {
      if (node.textContent === "Download") {
        void node.onclick?.();
        return true;
      }
      return node.children.some(press);
    };
    press(this as unknown as Element);
  }
  close() {
    this.remove();
  }
  click() {
    this.doc.downloads.push(this);
  }
  querySelectorAll(selector: string): Element[] {
    const all = this.children.flatMap((c) => [c, ...c.querySelectorAll("*")]);
    return all.filter((c) => selector === "*" || c.tag === selector);
  }
}
class Document {
  body = new Element("body", this);
  downloads: Element[] = [];
  createElement(tag: string) {
    return new Element(tag, this);
  }
  querySelector(selector: string) {
    return selector === ".page" ? this.body.children[0] : null;
  }
  querySelectorAll(selector: string) {
    return selector === ".view" ? [] : this.body.querySelectorAll(selector);
  }
  getElementById(id: string) {
    return id === "octa-dialog"
      ? this.body.children.find((e) => e.tag === "dialog")
      : null;
  }
  addEventListener() {}
}

async function boot() {
  const original = { ...deps };
  const records = new Map<string, Item>();
  const user: Item = {
    pk: "OCTA#USERS",
    sk: "USER#synthetic",
    user: {
      role: "unit-head",
      displayName: "Synthetic",
      unitKeys: ["hitech", "banjara"],
      pages: ["pipeline", "conversion"],
    },
  };
  records.set("OCTA#USERS|USER#synthetic", user);
  deps.tables = { config: "synthetic", auth: "synthetic" };
  deps.db = {
    get: async (_table, pk, sk) => records.get(`${pk}|${sk}`),
    query: async () => ({ items: [] }),
    transact: async (puts) => {
      for (const { item } of puts) records.set(`${item.pk}|${item.sk}`, item);
      return true;
    },
    delete: async () => {
      throw Error("unexpected delete");
    },
    bump: async () => {
      throw Error("unexpected bump");
    },
  };
  const principal: OctaPrincipal = {
    userId: "synthetic",
    displayName: "Synthetic",
    roleId: "viewer",
    permissions: ["dashboard.read"],
    scope: {
      admin: false,
      authorizedUnits: [],
      patientDetail: false,
      phiExport: false,
    },
  };
  const ctx: OctaContext = {
    session: async () => ({ principal }),
    protectedMutation: () => true,
    guarded: (h) => async (req, res, next) => {
      try {
        await h(req, res, next);
      } catch {
        if (!res.headersSent) res.status(503).json({ error: "unavailable" });
      }
    },
  };
  const app = express();
  mountOctaData(app, ctx);
  mountOctaExport(app, ctx);
  source.credentials.mockReset().mockResolvedValue({
    host: "synthetic.invalid",
    port: 5439,
    dbname: "synthetic",
    user: "synthetic",
    password: randomUUID(),
  });
  source.query
    .mockReset()
    .mockImplementation(async (_sql: string, params: unknown[]) => {
      if (!params.includes(" Raw Dept ")) return [];
      const offset =
        Number(params.at(-1)) === 0 || Number(params.at(-1)) === 100
          ? Number(params.at(-1))
          : 0;
      const size = Number(
        params.at(offset || Number(params.at(-1)) === 0 ? -2 : -1),
      );
      return Array.from({ length: 101 }, () => ({
        date: "2026-03-01",
        unit: "banjaraip",
        department: " Raw Dept ",
        doctor: "Synthetic Doctor",
        uhid: "private-id",
        name: "private-name",
        reason: "private notes",
      })).slice(offset, offset + size);
    });
  const document = new Document();
  document.body.append(document.createElement("main"));
  const calls: {
    url: URL;
    status: number;
    body: { rows?: unknown[]; [key: string]: unknown };
  }[] = [];
  const blobs: Blob[] = [];
  const context = createContext({
    document,
    URL: class extends URL {
      static createObjectURL(blob: Blob) {
        blobs.push(blob);
        return "blob:synthetic";
      }
      static revokeObjectURL() {}
    },
    URLSearchParams,
    Headers,
    AbortController,
    DOMException,
    setTimeout,
    console,
    confirm: () => true,
    addEventListener() {},
    fetch: async (
      path: string,
      options: { method?: string; body?: string } = {},
    ) => {
      const url = new URL(path, "https://example.test");
      if (url.pathname.endsWith("/auth/session"))
        return { ok: true, status: 200, json: async () => ({ principal }) };
      if (url.pathname.endsWith("/me"))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pages: ["pipeline", "conversion"],
            units: [
              { key: "hitech", label: "Hitech City" },
              { key: "banjara", label: "Banjara Hills" },
            ],
            profile: {
              role: "unit-head",
              patientDetail: true,
              exportAndEmail: true,
            },
            landing: "pipeline",
          }),
        };
      if (url.pathname.endsWith("/payload"))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            meta: { schemaVersion: "v21.1" },
            scope: { units: [{ unitId: "hitech", name: "Hitech City" }] },
            db: {},
            units: {},
          }),
        };
      const response =
        options.method === "POST"
          ? await request(app)
              .post(url.pathname.slice(4))
              .send(JSON.parse(options.body!))
          : await request(app).get(url.pathname.slice(4) + url.search);
      // The tiles' own read runs beside the rows; these tests follow the rows.
      if (url.searchParams.get("view") !== "summary")
        calls.push({ url, status: response.status, body: response.body });
      return {
        ok: response.status < 400,
        status: response.status,
        json: async () => response.body,
        headers: new Headers(response.headers as Record<string, string>),
        blob: async () => new Blob([response.text]),
      };
    },
  });
  context.window = context;
  context.OCTA_RENDER = Object.assign(async () => ({}), {
    filters: () => ({ unit: "hitech", from: "2026-03-01", to: "2026-03-31" }),
    actionFilters: () => ({}),
  });
  const script = readFileSync(
    new URL("../../web/public/octa/runtime.js", import.meta.url),
    "utf8",
  );
  runInContext(script, context);
  await vi.waitFor(() => expect(context.OCTA).toBeDefined());
  await vi.waitFor(() =>
    expect(document.body.children[0]!.textContent).toBe(""),
  );
  return {
    context,
    document,
    calls,
    blobs,
    source,
    user,
    restore: () => Object.assign(deps, original),
  };
}

it("keeps exact clicked department and unit with age/doctor across pages and masked CSV", async () => {
  const ui = await boot();
  try {
    await ui.context.OCTA.drill("pipeline", {
      unit: "Banjara Hills",
      department: " Raw Dept ",
      ageSubset: "stale",
      doctor: "Synthetic Doctor",
    });
    expect(ui.calls.at(-1)!.status).toBe(200);
    expect(Object.fromEntries(ui.calls.at(-1)!.url.searchParams)).toMatchObject(
      {
        unit: "banjara",
        department: " Raw Dept ",
        ageSubset: "stale",
        doctor: "Synthetic Doctor",
        page: "1",
      },
    );
    const dialog = ui.document.getElementById("octa-dialog")!;
    await dialog
      .querySelectorAll("button")
      .find((b) => b.textContent === "Load more")!.onclick!();
    expect(Object.fromEntries(ui.calls.at(-1)!.url.searchParams)).toMatchObject(
      {
        unit: "banjara",
        department: " Raw Dept ",
        ageSubset: "stale",
        doctor: "Synthetic Doctor",
        page: "2",
      },
    );
    await dialog
      .querySelectorAll("button")
      .find((b) => b.textContent.startsWith("Download Excel"))!.onclick!();
    expect(ui.calls.at(-1)!.status).toBe(200);
    expect(ui.blobs).toHaveLength(1);
    expect(ui.document.downloads).toHaveLength(1);
    for (const [sql, params] of ui.source.query.mock.calls) {
      expect(sql).toContain("COLLATE(c.department, 'case_sensitive')");
      expect(sql).not.toContain(" Raw Dept ");
      expect(params).toContain(" Raw Dept ");
      expect(params).toContain("Synthetic Doctor");
      expect(params).toContain("banjaraip");
      expect(params).toContain(14);
    }
  } finally {
    ui.restore();
  }
});

it("rejects malformed, alias, all-unit and unsupported kind without source or file", async () => {
  const ui = await boot();
  try {
    for (const scope of [
      { department: null },
      { department: ["x"] },
      { department: {} },
      { department: "x\n" },
      { department: "x".repeat(201) },
      { department: "x", unit: "All units" },
      { department: "x", unit: "foreign" },
      { assigned: "x" },
      { department: "x", ageSubset: "stale", kind: "recon" },
    ]) {
      const before = ui.calls.length;
      await expect(
        ui.context.OCTA.drill(scope.kind || "pipeline", scope),
      ).rejects.toThrow();
      await expect(
        ui.context.OCTA.exportView(scope.kind || "pipeline", scope),
      ).rejects.toThrow();
      expect(ui.calls).toHaveLength(before);
    }
    ui.context.OCTA_RENDER.filters = () => ({ unit: "All units" });
    await expect(
      ui.context.OCTA.exportView("pipeline", { department: "x" }),
    ).rejects.toThrow("one authorized unit");
    expect(ui.source.query).not.toHaveBeenCalled();
    expect(ui.blobs).toHaveLength(0);
  } finally {
    ui.restore();
  }
});

it("preserves empty, unknown and literal All raw values instead of widening", async () => {
  const ui = await boot();
  try {
    for (const department of ["", "Unknown", "All"]) {
      await ui.context.OCTA.drill("lost", {
        unit: "Banjara Hills",
        department,
      });
      expect(ui.calls.at(-1)!.status).toBe(200);
      expect(ui.calls.at(-1)!.url.searchParams.get("department")).toBe(
        department,
      );
      expect(ui.calls.at(-1)!.body.rows).toEqual([]);
      await ui.context.OCTA.exportView("lost", {
        unit: "Banjara Hills",
        department,
      });
      expect(ui.calls.at(-1)!.status).toBe(200);
      expect(ui.source.query.mock.calls.at(-1)![1]).toContain(department);
    }
  } finally {
    ui.restore();
  }
});

it("rejects renderer aliases and post-read revocation without CSV release", async () => {
  const ui = await boot();
  try {
    ui.context.OCTA_RENDER.actionFilters = () => ({ department: "Cardiology" });
    await expect(
      ui.context.OCTA.drill("pipeline", { unit: "Banjara Hills" }),
    ).rejects.toThrow("department filter");
    await expect(
      ui.context.OCTA.exportView("pipeline", { unit: "Banjara Hills" }),
    ).rejects.toThrow("department filter");
    expect(ui.source.query).not.toHaveBeenCalled();
    ui.context.OCTA_RENDER.actionFilters = () => ({});
    ui.source.query.mockImplementationOnce(async () => {
      ui.user.user = { ...(ui.user.user as object), pages: [] };
      return [{ unit: "banjaraip", department: " Raw Dept " }];
    });
    await expect(
      ui.context.OCTA.exportView("pipeline", {
        unit: "Banjara Hills",
        department: " Raw Dept ",
      }),
    ).rejects.toThrow("You don't have access");
    expect(ui.calls.at(-1)!.status).toBe(403);
    expect(ui.blobs).toHaveLength(0);
    expect(ui.document.downloads).toHaveLength(0);
  } finally {
    ui.restore();
  }
});

it("rejects a mismatched source department without Blob or download", async () => {
  const ui = await boot();
  try {
    ui.source.query.mockResolvedValueOnce([
      { unit: "banjaraip", department: "raw dept", uhid: "private-id" },
    ]);
    await expect(
      ui.context.OCTA.exportView("pipeline", {
        unit: "Banjara Hills",
        department: " Raw Dept ",
      }),
    ).rejects.toThrow("You don't have access");
    expect(ui.calls.at(-1)!.status).toBe(403);
    expect(ui.blobs).toHaveLength(0);
    expect(ui.document.downloads).toHaveLength(0);
  } finally {
    ui.restore();
  }
});
