import { describe, expect, it } from "vitest";
import {
  checkScope,
  escalationTarget,
  resolvePrincipal,
  scopePolicyFrom,
  toActionRole,
  withCombinedUnits,
} from "../src/action/scope.js";
import { ACTION_ROLES, type Principal } from "../src/action/contracts.js";
import {
  ROLES,
  OctaUserSchema,
  type OctaUser,
} from "../src/octa/platform/users.js";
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
    for (const p of puts) items.set(`${p.item.pk}|${p.item.sk}`, p.item);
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
const HYD = UNITS.filter((u) => u.cluster === "hyderabad").map((u) => u.key);

/** One valid record per Command Center role. */
export function userFor(role: (typeof ROLES)[number]): OctaUser {
  const base = { role, displayName: `Test ${role}` } as OctaUser;
  if (role === "admin" || role === "cxo") return base;
  if (role === "cluster-head") return { ...base, clusterKey: "hyderabad" };
  if (role === "doctor")
    return { ...base, unitKeys: ["banjara"], doctorName: "Dr Test" };
  return { ...base, unitKeys: ["banjara"] };
}

describe("US-0.9 roles and reporting lines", () => {
  it("keeps every existing role and adds the four new ones", () => {
    for (const r of [
      "admin",
      "cxo",
      "cluster-head",
      "unit-head",
      "ops-head",
      "opd-manager",
      "slm-head",
      "finance",
      "slm",
      "coordinator",
      "unit-user",
      "doctor",
      "review-owner",
      "marketing",
      "medical-director",
      "clinical-lead",
    ])
      expect(ROLES).toContain(r);
  });

  it("an existing record without the new fields still validates", () => {
    for (const role of ROLES)
      expect(OctaUserSchema.safeParse(userFor(role)).success, role).toBe(true);
  });

  it("an admin can set the role, the units and who the user reports to", () => {
    const u = OctaUserSchema.parse({
      role: "medical-director",
      displayName: "MD Banjara",
      unitKeys: ["banjara", "copc"],
      reportsTo: "cluster.hyd",
      channel: "both",
    });
    expect(u.reportsTo).toBe("cluster.hyd");
    expect(u.channel).toBe("both");
    expect(
      OctaUserSchema.safeParse({ ...u, reportsTo: "Not A User Id!" }).success,
    ).toBe(false);
    expect(OctaUserSchema.safeParse({ ...u, channel: "sms" }).success).toBe(
      false,
    );
    // New roles need units like every role but Admin, CXO and Cluster Head (fails closed).
    expect(
      OctaUserSchema.safeParse({ role: "marketing", displayName: "M" }).success,
    ).toBe(false);
  });

  it("maps every Command Center role to an Action MCP role", () => {
    for (const role of ROLES)
      expect(ACTION_ROLES).toContain(toActionRole(role));
    expect(toActionRole("admin")).toBe("prodigy-admin");
    expect(toActionRole("cxo")).toBe("group-ceo");
    expect(toActionRole("cluster-head")).toBe("cluster-head");
    expect(toActionRole("unit-head")).toBe("unit-head");
    expect(toActionRole("review-owner")).toBe("review-owner");
  });

  it("a unit outside Hyderabad with no cluster head reports to the Group CEO", () => {
    const users = [
      { userId: "ceo", ...userFor("cxo") },
      { userId: "hydhead", ...userFor("cluster-head") },
      {
        userId: "uh.indore",
        role: "unit-head" as const,
        displayName: "UH Indore",
        unitKeys: ["indore"],
      },
      {
        userId: "uh.banjara",
        role: "unit-head" as const,
        displayName: "UH Banjara",
        unitKeys: ["banjara"],
      },
      {
        userId: "md.banjara",
        role: "medical-director" as const,
        displayName: "MD",
        unitKeys: ["banjara"],
        reportsTo: "uh.banjara",
      },
    ];
    const clusters = Object.fromEntries(
      UNITS.map((u) => [u.key, u.cluster as string]),
    );
    expect(escalationTarget(users[2]!, users, clusters)).toBe("ceo");
    expect(escalationTarget(users[3]!, users, clusters)).toBe("hydhead");
    expect(escalationTarget(users[4]!, users, clusters)).toBe("uh.banjara");
    expect(escalationTarget(users[1]!, users, clusters)).toBe("ceo");
    // A reporting line to a disabled or missing user, or to oneself, falls back.
    expect(
      escalationTarget({ ...users[4]!, reportsTo: "gone" }, users, clusters),
    ).toBe("hydhead");
    expect(
      escalationTarget(
        { ...users[4]!, reportsTo: "md.banjara" },
        users,
        clusters,
      ),
    ).toBe("hydhead");
  });
});

describe("principal and scope check (US-0.1, US-0.3)", () => {
  it("every role resolves to its units; no units sees nothing", async () => {
    for (const role of ROLES) {
      const p = await resolvePrincipal(
        { userId: `u.${role}`, ...userFor(role) },
        { sessionAdmin: role === "admin", analyst: false },
      );
      const want =
        role === "admin" || role === "cxo"
          ? ALL
          : role === "cluster-head"
            ? HYD
            : ["banjara", "copc"]; // Banjara reads COPC too (owner 2026-12-07, setting default)
      expect([...p.unitKeys].sort(), role).toEqual([...want].sort());
      expect(p.channel).toBe("email");
      expect(p.seesRealPatientIds).toBe(false);
    }
    const disabled = await resolvePrincipal(
      { userId: "x", ...userFor("unit-head"), disabled: true },
      { sessionAdmin: false, analyst: true },
    );
    expect(disabled.unitKeys).toEqual([]);
    // An admin record on a non-admin session gets nothing, as the dashboard does.
    const notAdmin = await resolvePrincipal(
      { userId: "a", ...userFor("admin") },
      { sessionAdmin: false, analyst: false },
    );
    expect(notAdmin.unitKeys).toEqual([]);
  });

  it("GIVEN the default setting WHEN a Banjara user is resolved THEN they read COPC too (owner 2026-12-07)", async () => {
    const p = await resolvePrincipal(
      { userId: "uh", ...userFor("unit-head") },
      { sessionAdmin: false, analyst: false },
    );
    expect([...p.unitKeys].sort()).toEqual(["banjara", "copc"]);
    expect(checkScope(p, ["copc"]).ok).toBe(true);
    expect(checkScope(p, ["hitech"]).ok).toBe(false);
  });

  it("GIVEN the setting is 'separate' WHEN a Banjara user is resolved THEN COPC is not added", async () => {
    const policy = await scopePolicyFrom(async (key) =>
      key === "scope.combined_access.banjara-hills"
        ? { value: "separate" }
        : null,
    );
    const p = await resolvePrincipal(
      { userId: "uh", ...userFor("unit-head") },
      { sessionAdmin: false, analyst: false },
      policy,
    );
    expect(p.unitKeys).toEqual(["banjara"]);
    expect(checkScope(p, ["copc"]).ok).toBe(false);
  });

  it("GIVEN Vizag is 'together' WHEN a Ramnagar user is resolved THEN Health City is added, and nothing else", async () => {
    const policy = await scopePolicyFrom(async (key) =>
      key.endsWith("vizag") ? { value: "together" } : null,
    );
    expect([...withCombinedUnits(["vizag-ramnagar"], policy)].sort()).toEqual([
      "vizag-healthcity",
      "vizag-ramnagar",
    ]);
    expect(withCombinedUnits(["hitech"], policy)).toEqual(["hitech"]);
    expect(withCombinedUnits([], policy)).toEqual([]);
  });

  const unitHead: Principal = {
    userId: "uh",
    role: "unit-head",
    unitKeys: ["banjara"],
    seesRealPatientIds: false,
    channel: "email",
  };
  it("a Unit Head: no unit gives theirs, another unit is refused with the allowed list", () => {
    expect(checkScope(unitHead, "all")).toEqual({
      ok: true,
      unitKeys: ["banjara"],
    });
    expect(checkScope(unitHead, [])).toEqual({
      ok: true,
      unitKeys: ["banjara"],
    });
    expect(checkScope(unitHead, ["hitech"])).toEqual({
      ok: false,
      reason: "out_of_scope",
      allowed: ["banjara"],
    });
    expect(checkScope(unitHead, ["banjara", "hitech"]).ok).toBe(false);
    expect(checkScope(unitHead, ["banjara"])).toEqual({
      ok: true,
      unitKeys: ["banjara"],
    });
  });

  it("a Regional CEO over Hyderabad gets all of those units and no others", () => {
    const rceo: Principal = {
      ...unitHead,
      role: "cluster-head",
      unitKeys: HYD,
    };
    const r = checkScope(rceo, "all");
    expect(r.ok && [...r.unitKeys].sort()).toEqual([...HYD].sort());
    expect(checkScope(rceo, ["indore"]).ok).toBe(false);
  });

  it("fails closed with no units", () => {
    const none: Principal = { ...unitHead, unitKeys: [] };
    expect(checkScope(none, "all")).toEqual({
      ok: false,
      reason: "no_units", // contract change C4
      allowed: [],
    });
    expect(checkScope(none, []).ok).toBe(false);
  });
});
