/* The app's own routes and SQL over synthetic data on loopback. The only stand-ins: the Redshift
   connection (SQLite here), the session (a cookie names the user), the store (in memory), and mail
   (captured). Export, drill, section, payload and doctor routes are the tree's real code. */
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { buildLedger, istToday } from "./ledger.mjs";

process.env.AWS_ENDPOINT_URL = "http://127.0.0.1:9";
process.env.AWS_ACCESS_KEY_ID = "synthetic";
process.env.AWS_SECRET_ACCESS_KEY = "synthetic";
process.env.AWS_REGION = "ap-south-1";

const FAKE = pathToFileURL(
  fileURLToPath(new URL("./fake-redshift.mjs", import.meta.url)),
).href;
registerHooks({
  resolve(specifier, context, next) {
    if (
      /redshift-source\.js$/.test(specifier) &&
      /\/dist\//.test(context.parentURL ?? "")
    )
      return { url: FAKE, shortCircuit: true };
    return next(specifier, context);
  },
});

export const USERS = {
  uh: {
    role: "unit-head",
    displayName: "Synthetic Unit Head",
    unitKeys: ["hitech"],
    email: "uh@synthetic.test",
  },
  ops: {
    role: "ops-head",
    displayName: "Synthetic Ops",
    unitKeys: ["hitech"],
    email: "ops@synthetic.test",
  },
  opd: {
    role: "opd-manager",
    displayName: "Synthetic OPD",
    unitKeys: ["hitech"],
    email: "opd@synthetic.test",
  },
  slmh: {
    role: "slm-head",
    displayName: "Synthetic SLM Head",
    unitKeys: ["hitech"],
    email: "slmh@synthetic.test",
  },
  slma: {
    role: "slm",
    displayName: "Synthetic SLM",
    unitKeys: ["hitech"],
    email: "slm@synthetic.test",
  },
  fin: {
    role: "finance",
    displayName: "Synthetic Finance",
    unitKeys: ["hitech"],
    email: "fin@synthetic.test",
  },
  ch: {
    role: "cluster-head",
    displayName: "Synthetic Cluster Head",
    clusterKey: "hyderabad",
    email: "ch@synthetic.test",
  },
  cxo: {
    role: "cxo",
    displayName: "Synthetic CEO",
    email: "ceo@synthetic.test",
  },
  root: {
    role: "admin",
    displayName: "Synthetic Admin",
    email: "root@synthetic.test",
  },
  doc: {
    role: "doctor",
    displayName: "Dr Asha Rao",
    doctorName: "Dr Asha Rao",
    unitKeys: ["hitech"],
  },
};

export async function startServer(treeArg) {
  const ROOT = path.resolve(treeArg) + path.sep;
  const dist = (p) =>
    import(pathToFileURL(path.join(ROOT, "apps/api/dist/octa", p)).href);
  if (!fs.existsSync(path.join(ROOT, "apps/api/dist/octa/data-routes.js")))
    throw new Error(
      "No API build in " + ROOT + ". Run: npx tsc -b packages/runtime apps/api",
    );
  const require = createRequire(path.join(ROOT, "apps/api/package.json"));
  const express = require("express");
  const { mountOctaPlatform } = await dist("platform-routes.js");
  const { mountOctaData } = await dist("data-routes.js");
  const { deps } = await dist("platform/store.js");
  const { UNITS } = await dist("units.js");
  const fixture = await import(
    pathToFileURL(path.join(ROOT, "apps/api/test/fixtures/metric-sqlite.ts"))
      .href
  );

  const today = istToday();
  const ledger = buildLedger(UNITS, today);
  const care = fixture.metricFixture(today);
  // Columns the fixture's schema leaves out, and the Redshift forms its adapter leaves in.
  for (const col of ["servicename", "price"])
    care.db.exec(`ALTER TABLE care.opd_captured_ultimate ADD COLUMN ${col}`);
  care.db.function("octet_length", (v) =>
    v == null ? null : Buffer.byteLength(String(v)),
  );
  const statements = { total: 0, errors: [] };
  const adapt = (sql) =>
    sql
      .replace(
        /COLLATE\(([^,()]+(?:::varchar\(\d+\))?),\s*'case_sensitive'\)/g,
        "$1",
      )
      .replace(/::varchar\(\d+\)/g, "")
      .replace(
        /current_date-((?:\w+\.)?)cons_date::date/g,
        (_, p) =>
          `CAST(julianday('${today}')-julianday(date(${p}cons_date)) AS INTEGER)`,
      );
  globalThis.__honestQuery = async (sql, values) => {
    statements.total++;
    try {
      return await care.source(adapt(sql), values);
    } catch (e) {
      statements.errors.push({
        error: e.message,
        sql: sql.replace(/\s+/g, " ").slice(0, 300),
      });
      throw e;
    }
  };
  const L = ledger;
  care.insert(
    "doc",
    L.docs.map((d) => [d.unit, d.op, d.octa, d.bi, d.label, d.dep, d.dep]),
  );
  care.insert(
    "arpd",
    UNITS.flatMap((u) =>
      ["Cardiology", "Neurology", "Orthopaedics"].map((d) => [
        u.arpd,
        d,
        200000,
      ]),
    ),
  );
  const cols = care.db
    .prepare(
      "SELECT name FROM pragma_table_info('opd_captured_ultimate','care')",
    )
    .all()
    .map((c) => c.name);
  const put = care.db.prepare(
    `INSERT INTO care.opd_captured_ultimate (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
  );
  for (const r of L.leads) {
    const row = {
      location: r.location,
      rank_in_concat: 1,
      "captured by": r.coordinator,
      doctor: r.doctor,
      admissiontype: r.casemix,
      cons_date: r.date,
      uhid: r.uhid,
      admission: r.advised,
      "admission converted": r.converted,
      "admission lost": r.lost,
      lead_lost_reason: r.reason,
      admission_rev: r.converted ? 100000 : 0,
      assigned: r.slm,
      department: r.dept,
      petct: r.pet,
      ctscan: r.ct,
      mri: r.mri,
      pharmacy: r.pharmacy,
      lab: r.lab,
      admission_payor: r.payor,
      name: r.name,
      challenge: r.challenge,
      estimate: r.estimate,
      estimate_payors: r.estimate ? "Cash" : null,
      last_activity_date: r.date,
      note: null,
      followupdate: null,
      servicename: r.service,
      price: null,
    };
    put.run(...cols.map((c) => row[c] ?? null));
  }
  care.insert(
    "opvisit",
    L.visits.map((v) => [v.unitname, v.date, v.uhid, v.doctor, v.payor]),
  );
  care.insert(
    "admission_report",
    L.admissions.map((a) => [
      a.facility,
      a.date,
      "OPD",
      a.uhid,
      a.doctor,
      a.dept,
      "Acme",
    ]),
  );
  care.insert(
    "master",
    L.bills.map((b) => [
      b.facility,
      b.date,
      b.doctor,
      b.uhid,
      b.sub,
      b.dept,
      "Acme",
      CTI_TYPE,
    ]),
  );

  const items = new Map();
  const key = (pk, sk) => pk + "\u0000" + sk;
  const sent = [];
  const seen = [];
  deps.db = {
    async get(_t, pk, sk) {
      const v = items.get(key(pk, sk));
      return v ? structuredClone(v) : undefined;
    },
    async query(_t, pk, o = {}) {
      return {
        items: structuredClone(
          [...items.values()]
            .filter(
              (i) => i.pk === pk && (!o.prefix || i.sk.startsWith(o.prefix)),
            )
            .sort((a, b) => (a.sk < b.sk ? -1 : 1)),
        ),
      };
    },
    async transact(puts) {
      for (const p of puts) {
        const current = items.get(key(p.item.pk, p.item.sk));
        if ((p.ifNew || p.ifVersion === 0) && current) return false;
        if (p.ifVersion && Number(current?.version) !== p.ifVersion)
          return false;
      }
      for (const p of puts)
        items.set(key(p.item.pk, p.item.sk), structuredClone(p.item));
      return true;
    },
    async delete(_t, pk, sk) {
      items.delete(key(pk, sk));
    },
    async bump() {
      return true;
    },
  };
  deps.tables.config = "config";
  deps.tables.auth = "auth";
  deps.appUrl = "http://127.0.0.1/uat/";
  deps.sendMail = async (m) => void sent.push(m);
  for (const [id, user] of Object.entries(USERS))
    items.set(key("OCTA#USERS", "USER#" + id), {
      pk: "OCTA#USERS",
      sk: "USER#" + id,
      user,
      version: 1,
    });

  // An Admin has approved the domain, so a contact without a mapping can be typed (owner decision).
  items.set(key("OCTA#SETTING#typedEmailDomains", "CURRENT"), {
    pk: "OCTA#SETTING#typedEmailDomains",
    sk: "CURRENT",
    version: 1,
    value: { domains: ["synthetic.test"] },
  });
  // Settings' SLM routing, so a composer has a staff member to address.
  items.set(key("OCTA#SETTING#slmRouting", "CURRENT"), {
    pk: "OCTA#SETTING#slmRouting",
    sk: "CURRENT",
    version: 1,
    value: {
      hitech: {
        Cardiology: "slm@synthetic.test",
        Neurology: "slm@synthetic.test",
        Orthopaedics: "slmh@synthetic.test",
      },
    },
  });
  const userOf = (req) =>
    /(?:^|;\s*)harness_user=(\w+)/.exec(req.headers.cookie ?? "")?.[1];
  const principalOf = (id) => ({
    userId: id,
    displayName: USERS[id]?.displayName ?? id,
    roleId: id === "root" ? "nonclinical-admin" : "nonclinical-viewer",
    permissions: ["dashboard.read"],
    scope: {
      admin: id === "root",
      authorizedUnits: [],
      patientDetail: false,
      phiExport: false,
    },
  });
  const ctx = {
    session: async (req, res) => {
      const id = userOf(req);
      if (!id) {
        res.status(401).json({ error: "unauthenticated" });
        return null;
      }
      return { principal: principalOf(id) };
    },
    protectedMutation: (req) =>
      req.headers["x-aster-csrf"] === "governed-mutation",
    guarded: (h) => async (req, res, next) => {
      try {
        await h(req, res, next);
      } catch (e) {
        console.error("route failed", req.path, e);
        if (!res.headersSent)
          res.status(503).json({ error: "service_unavailable" });
      }
    },
  };
  const app = express();
  const statics = path.join(ROOT, "apps/web/public");
  app.use((req, _res, next) => {
    if (req.url.includes("/api/octa/")) seen.push(req.method + " " + req.url);
    next();
  });
  app.get("/uat/assets/v21.html", (_q, r) =>
    r.type("html").send(fs.readFileSync(path.join(statics, "assets/v21.html"))),
  );
  app.get("/uat/octa/:name", (q, r) => {
    const file = path.join(statics, "octa", path.basename(q.params.name));
    if (!fs.existsSync(file)) return r.sendStatus(404);
    r.type(file.endsWith(".js") ? "application/javascript" : "text/css").send(
      fs.readFileSync(file),
    );
  });
  app.get("/uat/assets/:name", (q, r) => {
    const file = path.join(statics, "assets", path.basename(q.params.name));
    if (!fs.existsSync(file)) return r.sendStatus(404);
    r.send(fs.readFileSync(file));
  });
  app.get("/uat/auth/session", async (q, r) => {
    const s = await ctx.session(q, r);
    if (s) r.json({ principal: s.principal });
  });
  const api = express();
  mountOctaData(api, ctx);
  mountOctaPlatform(api, ctx);
  app.use("/uat", api);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return {
    server,
    port: server.address().port,
    ledger,
    units: UNITS,
    sent,
    seen,
    items,
    statements,
    care,
    root: ROOT,
    close: () => new Promise((res) => server.close(res)),
  };
}
const CTI_TYPE = "Cash Patient";
