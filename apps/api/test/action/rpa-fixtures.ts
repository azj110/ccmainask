/**
 * Fixtures for lane am-rpa: fake OCTA screens (static HTML under rpa-screens/, filled in and served on
 * 127.0.0.1 by a tiny local server), one shared Chromium for the file, and the robot wired to them.
 * Synthetic lead ids (LD-nnnnn, 9000001), SLM codes and invented logins only: no patient name, phone or
 * UHID, so no screenshot can hold one. Nothing here reaches the network beyond localhost.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "@playwright/test";
import type { LockedRecordEntry } from "../../src/action/contracts.js";
import {
  playwrightScreenPage,
  type OpenScreenPage,
} from "../../src/action/crm/rpa/driver.js";
import {
  createOctaRobot,
  memoryEvidence,
  type RobotDeps,
} from "../../src/action/crm/rpa/robot.js";

const SCREEN_FILES = [
  "sign-in",
  "lead-search",
  "lead-detail",
  "lead-detail-changed",
  "reassign",
  "follow-up",
  "note",
  "call-task",
] as const;
type ScreenFile = (typeof SCREEN_FILES)[number];
const TEMPLATES = Object.fromEntries(
  SCREEN_FILES.map((f) => [
    f,
    readFileSync(new URL(`./rpa-screens/${f}.html`, import.meta.url), "utf8"),
  ]),
) as Record<ScreenFile, string>;

/** The invented service login the fake screens accept (not a secret: it opens nothing real). */
export const FAKE_LOGIN = { user: "robot-test", password: "fake-screens-only" };

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

interface FakeLead {
  slm: string;
  followUpOn: string | null;
  activity: { ref: string; what: string }[];
  notes: { ref: string; text: string }[];
  tasks: { ref: string; slm: string; due: string }[];
}

/** OCTA's screens, faked: leads, a session cookie, refs kept per change, and switchable faults. */
export class FakeOctaScreens {
  readonly leads = new Map<string, FakeLead>();
  /** Times each ref changed a lead. */
  readonly applied = new Map<string, number>();
  /** Every request path, in order. */
  readonly hits: string[] = [];
  /** Serve the lead detail in its new layout (US-4.16). */
  changedDetail = false;
  /** Paths answered this many ms late. */
  readonly slow = new Map<string, number>();
  /** Saves are accepted but change nothing. */
  dropSaves = false;
  private server: Server | null = null;
  url = "";

  lead(id: string, slm: string, followUpOn: string | null = null) {
    this.leads.set(id, {
      slm,
      followUpOn,
      activity: [],
      notes: [],
      tasks: [],
    });
    return this;
  }

  timesApplied(ref: string) {
    return this.applied.get(ref) ?? 0;
  }

  private page(file: ScreenFile, values: Record<string, string> = {}) {
    return TEMPLATES[file].replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
      k in values ? values[k]! : "",
    );
  }

  private detail(id: string, l: FakeLead) {
    const li = (items: string[]) =>
      items.map((t) => `<li>${esc(t)}</li>`).join("");
    return this.page(
      this.changedDetail ? "lead-detail-changed" : "lead-detail",
      {
        leadId: esc(id),
        slm: esc(l.slm),
        followUp: esc(l.followUpOn ?? "-"),
        activity: li(l.activity.map((a) => `${a.ref} ${a.what}`)),
        notes: li(l.notes.map((n) => `${n.ref} ${n.text}`)),
        tasks: li(l.tasks.map((t) => `${t.ref} ${t.slm} ${t.due}`)),
      },
    );
  }

  private save(id: string, kind: string, f: URLSearchParams) {
    const l = this.leads.get(id);
    const ref = f.get("ref") ?? "";
    if (!l || !ref || this.dropSaves) return;
    // OCTA keeps the reference: the same ref twice changes nothing.
    if (l.activity.some((a) => a.ref === ref)) return;
    this.applied.set(ref, (this.applied.get(ref) ?? 0) + 1);
    if (kind === "reassign") l.slm = f.get("slm") ?? l.slm;
    if (kind === "follow-up") l.followUpOn = f.get("date") ?? l.followUpOn;
    if (kind === "note") l.notes.push({ ref, text: f.get("note") ?? "" });
    if (kind === "call-task")
      l.tasks.push({ ref, slm: f.get("slm") ?? "", due: f.get("due") ?? "" });
    l.activity.push({ ref, what: kind });
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      this.hits.push(u.pathname);
      const send = (body: string, status = 200) => {
        res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
        res.end(body);
      };
      const go = (to: string, cookie?: string) => {
        res.writeHead(303, {
          location: to,
          ...(cookie ? { "set-cookie": cookie } : {}),
        });
        res.end();
      };
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString("utf8")));
      req.on("end", () => {
        const handle = () => {
          const form = new URLSearchParams(body);
          if (u.pathname === "/octa/login") {
            if (req.method === "POST")
              return form.get("user") === FAKE_LOGIN.user &&
                form.get("password") === FAKE_LOGIN.password
                ? go("/octa/leads", "octa=fake-session; Path=/")
                : send(
                    this.page("sign-in", {
                      notice: '<p role="status">Sign in failed</p>',
                    }),
                  );
            return send(this.page("sign-in"));
          }
          if (!(req.headers.cookie ?? "").includes("octa=fake-session"))
            return go("/octa/login");
          if (u.pathname === "/octa/leads") {
            const id = u.searchParams.get("id");
            if (id === null) return send(this.page("lead-search"));
            if (this.leads.has(id))
              return go(`/octa/leads/${encodeURIComponent(id)}`);
            return send(
              this.page("lead-search", {
                notice: '<p role="status">No lead found</p>',
              }),
            );
          }
          const m = /^\/octa\/leads\/([^/]+)(?:\/([a-z-]+))?$/.exec(u.pathname);
          const id = m ? decodeURIComponent(m[1]!) : "";
          const l = this.leads.get(id);
          if (!m || !l) return send("<h1>Not found</h1>", 404);
          const kind = m[2];
          if (!kind) return send(this.detail(id, l));
          if (!["reassign", "follow-up", "note", "call-task"].includes(kind))
            return send("<h1>Not found</h1>", 404);
          if (req.method === "POST") {
            this.save(id, kind, form);
            return go(`/octa/leads/${encodeURIComponent(id)}`);
          }
          return send(this.page(kind as ScreenFile, { leadId: esc(id) }));
        };
        const delay = this.slow.get(u.pathname);
        if (delay) setTimeout(handle, delay);
        else handle();
      });
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop() {
    const s = this.server;
    this.server = null;
    if (s) {
      s.closeAllConnections();
      await new Promise<void>((r) => s.close(() => r()));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// One Chromium per test file
// ---------------------------------------------------------------------------------------------

let browser: Promise<Browser> | null = null;

export function sharedBrowser(): Promise<Browser> {
  browser ??= chromium.launch();
  return browser;
}

export async function closeBrowser() {
  const b = browser;
  browser = null;
  if (b) await (await b).close();
}

/** A fresh browser context and page per change, as production would use. */
export const chromiumPages = (): OpenScreenPage => async () => {
  const context = await (await sharedBrowser()).newContext();
  const page = await context.newPage();
  return playwrightScreenPage(page, () => context.close());
};

/** Fake servers started by a test, stopped after it. */
const started: FakeOctaScreens[] = [];
export async function stopScreens() {
  await Promise.all(started.splice(0).map((s) => s.stop()));
}
export async function fakeScreens(): Promise<FakeOctaScreens> {
  const s = await new FakeOctaScreens().start();
  started.push(s);
  return s;
}

/** The robot on the fake screens; settings, locked record and evidence come from the caller or memory. */
export function robotOn(
  screens: FakeOctaScreens,
  settings: RobotDeps["settings"],
  extra: Partial<RobotDeps> = {},
) {
  const locked: LockedRecordEntry[] = [];
  const evidence = memoryEvidence();
  const logs: Record<string, unknown>[] = [];
  const robot = createOctaRobot({
    baseUrl: screens.url,
    openPage: chromiumPages(),
    login: async () => FAKE_LOGIN,
    settings,
    evidence: evidence.store,
    locked: async (e) => {
      locked.push(e);
    },
    log: (e) => logs.push(e),
    ...extra,
  });
  return { robot, locked, evidence, logs };
}
