/**
 * Dev-only server for the Actions workspace (lane am-ledger-tools): the real REST routes
 * (apps/api/src/action/routes.ts) on memoryDb, seeded from apps/api/test/action/ws-fixture.json
 * (invented people and aggregates only, no patient data). Never deployed.
 *
 * The viewer comes from header x-ws-viewer (default u-uh-ban); the clock starts at the fixture's
 * day (2026-12-07T05:00Z) and runs on. Dev endpoints:
 *   POST /__dev/reset                      reseed
 *   POST /__dev/comment {actionId, by, text, channel}   someone else writes in a thread
 * Usage: npx tsx scripts/action-mcp/ws-dev-server.ts [port]
 */
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Action,
  ActionEvent,
  Principal,
  UnitDayStatus,
} from "../../apps/api/src/action/contracts.js";
import { Ledger } from "../../apps/api/src/action/ledger/service.js";
import { memoryDb } from "../../apps/api/src/action/ledger/memory-db.js";
import { ActionStore } from "../../apps/api/src/action/ledger/store.js";
import { SettingsService } from "../../apps/api/src/action/settings/service.js";
import { checkScope } from "../../apps/api/src/action/scope.js";
import {
  PACK_SCHEMA,
  storeReviewPack,
  type ReviewPack,
} from "../../apps/api/src/action/review/pack.js";
import { mountActionRoutes } from "../../apps/api/src/action/routes.js";
import {
  peopleBook,
  type PersonRecord,
  type ToolsDeps,
} from "../../apps/api/src/action/tools/deps.js";
// --- am-actions-ux ---
import { dbFileStore } from "../../apps/api/src/action/files.js";
// --- end am-actions-ux ---
// --- am-journey-ui --- seeded journeys on the real journey engine (dev only)
import { seedJourneys } from "./ws-journey-seed.js";
// --- end am-journey-ui ---
// --- am-worklist-ui --- seeded worklists, a recording staff messenger and the CRM adapter on a fake OCTA
import { seedWorklists } from "./ws-worklist-seed.js";
import type { StaffMessage } from "../../apps/api/src/action/contracts.js";
// --- end am-worklist-ui ---

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(
  here,
  "../../apps/api/test/action/ws-fixture.json",
);

type Fixture = {
  now: string;
  people: (Omit<PersonRecord, "channel"> & { channel?: string })[];
  actions: { action: Action; thread: ActionEvent[] }[];
  targets: ToolsDeps extends { targets: (p: Principal) => Promise<infer T> }
    ? T
    : never;
  dataDays: UnitDayStatus[];
  packSample: {
    unitKey: string;
    label: string;
    available: boolean;
    reason?: string;
    bottleneck?: { label: string; value: number; target: number };
  }[];
};

export const DEV_NOW = "2026-12-07T05:00:00.000Z";

export async function createWsDevApp(fixturePath = FIXTURE) {
  const fx = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Fixture;
  const people: PersonRecord[] = fx.people.map((p) => ({
    userId: p.userId,
    name: p.name,
    role: p.role,
    unitKeys: p.unitKeys,
    reportsTo: p.reportsTo ?? null,
    channel: (p.channel ?? "email") as PersonRecord["channel"],
  }));
  const book = peopleBook(people, "u-ceo");
  let started = Date.now();
  const now = () => new Date(Date.parse(DEV_NOW) + (Date.now() - started));
  let deps: ToolsDeps;
  let worklistSent: StaffMessage[] = []; // am-worklist-ui
  const profileVersions = new Map<string, number>(); // am-actions-ux

  async function seed() {
    started = Date.now();
    // --- am-actions-ux ---
    profileVersions.clear();
    for (const x of people)
      x.channel = (fx.people.find((q) => q.userId === x.userId)?.channel ??
        "email") as PersonRecord["channel"];
    // --- end am-actions-ux ---
    const db = memoryDb();
    const table = "config";
    const notify = async () => ({ delivered: [], failed: [] });
    let n = 2000;
    deps = {
      ledger: new Ledger({
        db,
        table,
        scopeCheck: checkScope,
        notify,
        directory: book,
        now,
        newId: () => `A-${++n}`,
      }),
      settings: new SettingsService({
        db,
        table,
        scopeCheck: checkScope,
        notify,
        processAdmins: async () => ["u-ro", "u-admin"],
        now,
      }),
      people: book,
      db,
      table,
      now,
      dayStatus: async (units, day) =>
        fx.dataDays.filter((s) => s.day === day && units.includes(s.unitKey)),
      warehouse: null,
      unitLabel: (k) => fx.packSample.find((u) => u.unitKey === k)?.label ?? k,
      targets: async () => fx.targets,
      // --- am-actions-ux --- own channel over the fixture's people (SLMs have no mobile on record),
      // and evidence files in the memory table
      profiles: {
        get: async (userId) => {
          const x = people.find((q) => q.userId === userId);
          return x
            ? {
                channel: x.channel ?? "email",
                hasPhone: x.role !== "slm",
                version: profileVersions.get(userId) ?? 1,
              }
            : null;
        },
        setChannel: async (userId, channel, expectedVersion) => {
          const x = people.find((q) => q.userId === userId);
          if (!x || (profileVersions.get(userId) ?? 1) !== expectedVersion)
            return false;
          x.channel = channel;
          profileVersions.set(userId, expectedVersion + 1);
          return true;
        },
      },
      files: dbFileStore(db, table),
      // --- end am-actions-ux ---
    };
    const store = new ActionStore(db, table);
    for (const { action, thread } of fx.actions) {
      // Event seq equals the action version, as the ledger writes it.
      const events = thread.map((e, i) => ({
        ...e,
        seq: i + 1,
        ...(e.kind === "escalated" && !e.mentions?.length
          ? { mentions: ["u-uh-ban"] }
          : {}),
      }));
      await store.commit([
        { before: null, after: { ...action, version: events.length }, events },
      ]);
    }
    const weekFrom = "2026-11-30";
    for (const u of fx.packSample) {
      const pack = {
        schema: PACK_SCHEMA,
        unitKey: u.unitKey,
        unitLabel: u.label,
        week: { from: weekFrom, to: "2026-12-06" },
        builtAt: "2026-12-07T02:30:00.000Z",
        dataNote: u.available ? null : (u.reason ?? null),
        actions: [],
        bottleneck: u.bottleneck
          ? {
              stage: "admission",
              label: u.bottleneck.label,
              now: u.bottleneck.value,
              target: u.bottleneck.target,
              targetKind: "benchmark",
            }
          : null,
        bottleneckReason: u.available ? null : (u.reason ?? null),
        stages: [],
        cause: null,
        causeReason: null,
        proposals: [],
      } as ReviewPack;
      await storeReviewPack(db, table, pack);
    }
    // --- am-journey-ui --- the journey pages read the real engine on these deps
    await seedJourneys(deps);
    // --- end am-journey-ui ---
    // --- am-worklist-ui ---
    worklistSent = (await seedWorklists(deps)).sent;
    // --- end am-worklist-ui ---
  }
  await seed();

  const principalOf = (userId: string): Principal | null => {
    const p = people.find((x) => x.userId === userId);
    return p
      ? {
          userId: p.userId,
          role: p.role,
          unitKeys: p.unitKeys,
          seesRealPatientIds: false,
          channel: p.channel,
          ...(p.reportsTo ? { reportsTo: p.reportsTo } : {}),
        }
      : null;
  };

  const app = express();
  app.post("/__dev/reset", async (_req, res) => {
    await seed();
    res.json({ ok: true });
  });
  // --- am-worklist-ui --- what the worklist pages would have sent (template, ref; no text)
  app.get("/__dev/worklist/sent", (_req, res) => {
    res.json(
      worklistSent.map((m) => ({
        toUserId: m.toUserId,
        template: m.template ?? null,
        params: m.params ?? [],
        ref: m.ref,
      })),
    );
  });
  // --- end am-worklist-ui ---
  app.post("/__dev/comment", express.json(), async (req, res) => {
    const b = req.body as {
      actionId: string;
      by: string;
      text: string;
      channel?: "whatsapp" | "website";
    };
    const p = principalOf(b.by);
    if (!p) return void res.status(400).json({ error: "unknown person" });
    res.json(
      await deps.ledger.comment(p, b.actionId, b.text, {
        channel: b.channel ?? "website",
      }),
    );
  });
  mountActionRoutes(app, {
    guarded: (h) => async (req, res, next) => {
      try {
        await h(req, res, next);
      } catch (e) {
        console.error(e);
        if (!res.headersSent) res.status(503).json({ error: "unavailable" });
      }
    },
    protectedMutation: () => true,
    principal: async (req, res) => {
      const p = principalOf(String(req.header("x-ws-viewer") ?? "u-uh-ban"));
      if (!p) res.status(403).json({ error: "forbidden" });
      return p;
    },
    deps: async () => deps,
  });
  // --- am-actions-ux --- a bare page that runs the real workspace scripts against these routes, for UI
  // tests and a look in a browser: /__ws?as=<userId>#ws/day (dev only; the viewer is the query's person).
  const pub = path.resolve(here, "../../apps/web/public");
  app.get("/__ws", (req, res) => {
    const as = String(req.query.as ?? "u-uh-ban").replace(/[^a-z0-9-]/g, "");
    res.type("html")
      .send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Actions (dev)</title>
<link rel="stylesheet" href="/octa/ws.css"></head><body>
<h1 id="page-title">Actions</h1><p id="crumb"></p><nav class="tabs"></nav><main class="main"></main>
<script>
window.OCTA = { apiBase: "/uat", async request(p, o = {}) {
  const r = await fetch("/uat" + p, { ...o, headers: { "Content-Type": "application/json", "x-ws-viewer": ${JSON.stringify(as)} } });
  if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { status: r.status });
  return r.json();
} };
</script>
<script type="module">
for (const n of ["ws-api.js","ws-ui.js","ws-app.js","ws-ops.js","ws-day.js","ws-board.js","ws-action.js","ws-raise.js","ws-review.js","ws-settings.js","ws-prefs.js","ws-gallery.js"])
  await import("/octa/" + n);
await window.OCTA_WS.mount();
if (!location.hash) location.hash = "#ws/day";
window.__wsReady = true;
</script></body></html>`);
  });
  app.use("/octa", express.static(path.join(pub, "octa")));
  // --- end am-actions-ux ---
  // The routes answer under /api/octa/ws; the page asks under /uat/api/octa/ws.
  const outer = express();
  outer.use("/uat", app);
  outer.use(app);
  return outer;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  const port = Number(process.argv[2] ?? 4317);
  void createWsDevApp().then((app) => {
    const server = app.listen(port, "127.0.0.1", () => {
      const a = server.address();
      const real = a && typeof a === "object" ? a.port : port;
      console.log(`ws dev server on http://127.0.0.1:${real}`);
    });
  });
}
