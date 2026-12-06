import { describe, expect, it } from "vitest";
import type { Principal } from "../src/action/contracts.js";
import { resolvePrincipal } from "../src/action/scope.js";
import {
  recorded,
  cleanRecord,
  listToolCalls,
  recordToolCall,
  toolRecordPk,
  type StoredToolCallRecord,
} from "../src/action/tool-record.js";
import { callDataTool } from "../src/talk/connector-data.js";
import type { MemoryStore } from "../src/talk/memory.js";
import {
  ScopeRefused,
  classifyToolError,
  scopeToolCall,
} from "../src/talk/scope-guard.js";
import { callTool } from "../src/talk/tools.js";
import { ROLES, type OctaUser } from "../src/octa/platform/users.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import { UNITS } from "../src/octa/units.js";

const items = new Map<string, Item>();
deps.tables.config = "test-config";
deps.db = {
  async get(_t, pk, sk) {
    return items.get(`${pk}|${sk}`);
  },
  async query(_t, pk, opts) {
    return {
      items: [...items.values()].filter(
        (i) => i.pk === pk && i.sk.startsWith(opts?.prefix ?? ""),
      ),
    };
  },
  async transact(puts) {
    for (const p of puts) {
      const k = `${p.item.pk}|${p.item.sk}`;
      if (p.ifNew && items.has(k)) return false;
      items.set(k, p.item);
    }
    return true;
  },
  async delete(_t, pk, sk) {
    items.delete(`${pk}|${sk}`);
  },
  async bump() {
    return true;
  },
};

const ALL = UNITS.map((u) => u.key);
function userFor(role: (typeof ROLES)[number]): OctaUser {
  const base = { role, displayName: `Test ${role}` } as OctaUser;
  if (role === "admin" || role === "cxo") return base;
  if (role === "cluster-head") return { ...base, clusterKey: "hyderabad" };
  if (role === "doctor")
    return { ...base, unitKeys: ["banjara"], doctorName: "Dr Test" };
  return { ...base, unitKeys: ["banjara"] };
}

const memory: MemoryStore = {
  async list() {
    return [];
  },
  async add(e) {
    return { ...e, id: "n1", at: "2026-12-07" } as never;
  },
  async remove() {
    return "missing";
  },
  async pending() {
    return [];
  },
  async review() {
    return null;
  },
  async getProfile() {
    return null;
  },
  async setProfile(_u, p) {
    return p;
  },
} as unknown as MemoryStore;

/** Strips the scope wrappers; whatever cc_ai table is left was read unfiltered. */
function unwrappedTables(sql: string, units: readonly string[]): string[] {
  const list = units.map((u) => `'${u}'`).join(",");
  const stripped = sql
    .replace(
      new RegExp(
        `\\(SELECT \\* FROM cc_ai\\.(octa_activity|octa_call) WHERE ticket_id IN \\(SELECT ticket_id FROM cc_ai\\.octa_ticket WHERE unit_key IN \\(${list}\\)\\)\\)`,
        "g",
      ),
      "",
    )
    .replace(
      new RegExp(
        `\\(SELECT \\* FROM cc_ai\\.\\w+ WHERE unit_key IN \\(${list}\\)\\)`,
        "g",
      ),
      "",
    );
  return [...stripped.matchAll(/cc_ai\.(\w+)/g)].map((m) => m[1]!);
}

const M = { from_month: "2026-10", to_month: "2026-11" };
const FIXED: { name: string; args: Record<string, unknown> }[] = [
  { name: "kpi_summary", args: { from: "2026-11-01", to: "2026-11-30" } },
  { name: "op_to_ip", args: M },
  { name: "volume_trend", args: { ...M, measure: "admissions" } },
  { name: "pipeline", args: M },
  { name: "specialty_compare", args: M },
  { name: "slm_performance", args: M },
  {
    name: "doctor_impact",
    args: {
      base_from: "2026-09",
      base_to: "2026-09",
      compare_from: "2026-10",
      compare_to: "2026-10",
    },
  },
  { name: "doctor_trend", args: { ...M, doctor: "rao" } },
  { name: "lead_detail", args: { uhid: "TEST123" } },
  {
    name: "query_data",
    args: { sql: "SELECT unit_key, COUNT(*) FROM advice GROUP BY 1" },
  },
];

async function principalFor(role: (typeof ROLES)[number]): Promise<Principal> {
  return resolvePrincipal(
    { userId: `u.${role}`, ...userFor(role) },
    { sessionAdmin: role === "admin", analyst: true },
  );
}

async function runData(
  name: string,
  rawArgs: Record<string, unknown>,
  principal: Principal | null,
) {
  const ran: string[] = [];
  const { args } = scopeToolCall(name, rawArgs, principal);
  await callDataTool(name, args, {
    userId: principal?.userId ?? "nobody",
    memory,
    run: async (sql) => {
      ran.push(sql);
      return { columns: ["n"], rows: [[1]] };
    },
    schema: "cc_ai",
    principal,
  });
  return ran;
}

describe("US-0.1 / US-0.3 every fixed tool x every role", () => {
  for (const role of ROLES)
    it(`${role}: no unit = own units only; another unit is refused`, async () => {
      const p = await principalFor(role);
      const own = [...p.unitKeys];
      const every = own.length === ALL.length;
      const outside = ALL.find((k) => !own.includes(k));
      for (const tool of FIXED) {
        // One-unit tools need a unit when the caller holds several.
        const oneUnit = ["doctor_impact", "doctor_trend", "lead_detail"];
        const args =
          oneUnit.includes(tool.name) && own.length > 1
            ? { ...tool.args, unit: own[0] }
            : tool.args;
        const ran = await runData(tool.name, args, p);
        expect(ran.length, `${role} ${tool.name}`).toBeGreaterThan(0);
        for (const sql of ran) {
          if (every) continue; // all units: the SQL runs as written
          expect(unwrappedTables(sql, own), `${role} ${tool.name}`).toEqual([]);
          for (const k of ALL.filter((x) => !own.includes(x)))
            expect(sql.includes(`unit_key IN ('${k}')`), sql).toBe(false);
        }
        if (outside && tool.name !== "query_data") {
          const key = oneUnit.includes(tool.name) ? "unit" : "units";
          const bad = {
            ...tool.args,
            [key]: key === "unit" ? outside : [outside],
          };
          let err: unknown;
          try {
            await runData(tool.name, bad, p);
          } catch (e) {
            err = e;
          }
          expect(err, `${role} ${tool.name}`).toBeInstanceOf(ScopeRefused);
          expect((err as ScopeRefused).code).toBe("out_of_scope");
          for (const k of own)
            expect((err as Error).message).toContain(`(${k})`);
        }
      }
      // Open SQL naming another unit returns nothing from it: the filter is on the table.
      if (!every) {
        const ran = await runData(
          "query_data",
          { sql: `SELECT * FROM cc_ai.advice WHERE unit_key='${outside}'` },
          p,
        );
        expect(ran[0]).toContain(
          `(SELECT * FROM cc_ai.advice WHERE unit_key IN (${own.map((k) => `'${k}'`).join(",")}))`,
        );
      }
    });

  it("a user with no units, or no record, reads nothing from any data tool", async () => {
    for (const p of [
      null,
      { ...(await principalFor("unit-head")), unitKeys: [] as string[] },
    ])
      for (const tool of FIXED) {
        let err: unknown;
        try {
          await runData(tool.name, tool.args, p);
        } catch (e) {
          err = e;
        }
        expect(err, tool.name).toBeInstanceOf(ScopeRefused);
        expect((err as ScopeRefused).code).toBe("no_units");
      }
  });

  it("a Regional CEO comparing units gets all of Hyderabad and no others", async () => {
    const p = await principalFor("cluster-head");
    const ran = await runData("kpi_summary", FIXED[0]!.args, p);
    const hyd = UNITS.filter((u) => u.cluster === "hyderabad").map(
      (u) => u.key,
    );
    expect(ran[0]).toContain(
      `unit_key IN (${hyd.map((k) => `'${k}'`).join(",")})`,
    );
    expect(() =>
      scopeToolCall("kpi_summary", { units: ["outside-hyderabad"] }, p),
    ).toThrow(ScopeRefused);
    expect(scopeToolCall("kpi_summary", { units: ["all"] }, p).scope).toEqual(
      hyd,
    );
  });

  it("dashboard tools: get_kpis refuses another unit; compare_units reads only the caller's", async () => {
    const p = await principalFor("unit-head");
    const paths: string[] = [];
    const read = async (path: string) => {
      paths.push(path);
      if (path.includes("detail=shell"))
        return {
          status: 200,
          body: {
            scope: {
              role: "unit-head",
              units: [{ unitId: "banjara", name: "Banjara Hills" }],
            },
          },
        };
      return { status: 200, body: { cmdKpis: [], meta: {}, scope: {} } };
    };
    expect(() => scopeToolCall("get_kpis", { unit: "hitech" }, p)).toThrow(
      ScopeRefused,
    );
    const mine = scopeToolCall("get_kpis", {}, p);
    expect(mine.scope).toEqual(["banjara", "copc"]);
    await callTool("get_kpis", mine.args, read);
    expect(paths.at(-1)).not.toContain("unit=");
    const cmp = scopeToolCall("compare_units", { kpi: "opip" }, p);
    expect(cmp.scope).toEqual(["banjara", "copc"]);
    await callTool("compare_units", cmp.args, read);
    expect(
      paths
        .filter((x) => x.includes("unit="))
        .every((x) => x.includes("unit=banjara")),
    ).toBe(true);
    expect(() => scopeToolCall("compare_units", {}, null)).toThrow(
      ScopeRefused,
    );
  });

  it("tools that read no unit data are not limited", () => {
    for (const name of ["get_context", "recall", "remember", "define"])
      expect(scopeToolCall(name, { topic: "start" }, null).scope).toEqual([]);
  });
});

describe("US-0.10 tool-call record", () => {
  const p: Principal = {
    userId: "uh.banjara",
    role: "unit-head",
    unitKeys: ["banjara"],
    seesRealPatientIds: false,
    channel: "email",
  };
  const PATIENT = ["TEST-UHID-778899", "Ramesh Testname", "9876543210"];

  it("writes one append-only entry per call, completed or refused, with no patient content", async () => {
    items.clear();
    const call = (name: string, args: Record<string, unknown>) =>
      recorded(
        { userId: p.userId, role: p.role, tool: name },
        async (setScope) => {
          const s = scopeToolCall(name, args, p);
          setScope(s.scope);
          return callDataTool(name, s.args, {
            userId: p.userId,
            memory,
            run: async () => ({
              columns: ["uhid", "name"],
              rows: [[PATIENT[0], PATIENT[1]]],
            }),
            schema: "cc_ai",
            principal: p,
          });
        },
        classifyToolError,
      );
    const ok = await call("lead_detail", {
      unit: "banjara",
      uhid: PATIENT[0],
    });
    expect(ok).toContain(PATIENT[0]); // the answer has it; the record must not
    await expect(
      call("op_to_ip", { units: ["hitech"], ...M }),
    ).rejects.toBeInstanceOf(ScopeRefused);
    await expect(
      call("query_data", {
        sql: `SELECT * FROM capture_keys WHERE uhid='${PATIENT[0]}' AND name='${PATIENT[1]}' AND phone='${PATIENT[2]}'`,
      }),
    ).rejects.toBeInstanceOf(ScopeRefused);
    await expect(
      call("op_to_ip", { units: ["banjara"], from_month: "March" }),
    ).rejects.toThrow();

    const day = new Date().toISOString().slice(0, 10);
    const ist = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const rows = await listToolCalls(ist);
    void day;
    expect(rows.map((r) => [r.tool, r.outcome, r.reason ?? null])).toEqual([
      ["lead_detail", "ok", null],
      ["op_to_ip", "refused", "out_of_scope"],
      ["query_data", "refused", "sql_refused"],
      ["op_to_ip", "error", "invalid_input"],
    ]);
    for (const r of rows) {
      expect(r.userId).toBe("uh.banjara");
      expect(r.role).toBe("unit-head");
      expect(typeof r.ms).toBe("number");
      expect(Date.parse(r.at)).not.toBeNaN();
      expect(Object.keys(r).sort()).toEqual(
        ["at", "ms", "outcome", "role", "scope", "tool", "userId", "version"]
          .filter((k) => k !== "version")
          .concat(r.reason ? ["reason"] : [])
          .sort(),
      );
    }
    expect(rows[0]!.scope).toEqual(["banjara"]);
    expect(rows[1]!.scope).toEqual([]); // refused before any scope was granted
    const stored = JSON.stringify([...items.values()]);
    for (const secret of PATIENT) expect(stored).not.toContain(secret);
    expect(stored).not.toContain("capture_keys");
    expect([...items.values()].every((i) => i.pk === toolRecordPk(ist))).toBe(
      true,
    );
  });

  it("keeps only known fields and codes, and is append-only", async () => {
    const dirty = cleanRecord({
      at: "2026-12-07T01:00:00.000Z",
      userId: "Ramesh Testname 9876543210",
      role: "none",
      tool: "SELECT * FROM advice",
      scope: ["banjara", "TEST-UHID-778899"],
      outcome: "refused",
      reason: "uhid TEST-UHID-778899" as never,
      ms: 12.4,
      ...({ args: { uhid: "TEST-UHID-778899" } } as object),
    } as StoredToolCallRecord);
    expect(dirty).toEqual({
      at: "2026-12-07T01:00:00.000Z",
      userId: "unknown",
      role: "none",
      tool: "unknown",
      scope: ["banjara"],
      outcome: "refused",
      ms: 12,
    });
    // A record that cannot be written fails the call closed.
    const failing = async () => {
      throw new Error("table unavailable");
    };
    await expect(
      recorded(
        { userId: "u", role: "none", tool: "define" },
        async () => "answer",
        classifyToolError,
        failing,
      ),
    ).rejects.toThrow("table unavailable");
    // The same key is never overwritten.
    items.clear();
    await recordToolCall(dirty);
    const [key, item] = [...items.entries()][0]!;
    const again = await deps.db.transact([
      { table: "test-config", item: { ...item, outcome: "ok" }, ifNew: true },
    ]);
    expect(again).toBe(false);
    expect(items.get(key)!.outcome).toBe("refused");
  });
});
