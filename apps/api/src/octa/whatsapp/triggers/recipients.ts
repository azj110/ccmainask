import { z } from "zod";
import { UNITS, UNIT_BY_KEY } from "../../units.js";
import { loadSlmRouting } from "../../platform/mail-config.js";
import { deps } from "../../platform/store.js";
import {
  clusterAssignments,
  listUsers,
  userUnits,
  type OctaUser,
} from "../../platform/users.js";
import { TRG_KEYS } from "./keys.js";
import type { Level, Recipients, ScopeRef, TriggerVersion } from "./schema.js";
import { ROLE_REFS } from "./schema.js";

/**
 * Who receives a fired scope (PRD T4.5, T5.4). Resolved at fire time from the user list, so a new
 * unit head is picked up without editing the trigger. Only active users; only users who can see
 * every unit of the scope; never the doctor of a doctor scope unless named.
 */

export type StaffUser = OctaUser & { userId: string };
export type RoleRef = (typeof ROLE_REFS)[number];

/** Settings → WhatsApp groups: lists of users (gap 9), so consent and number come from the user. */
const groupId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
export const GroupsSetting = z
  .object({
    groups: z
      .array(
        z
          .object({
            id: groupId,
            name: z.string().trim().min(1).max(80),
            users: z.array(groupId).max(100),
          })
          .strict(),
      )
      .max(50)
      .refine((g) => new Set(g.map((x) => x.id)).size === g.length, {
        message: "Group ids must be unique",
      }),
  })
  .strict();
export type GroupsSetting = z.infer<typeof GroupsSetting>;

export async function loadGroups(): Promise<{
  value: GroupsSetting;
  version: number;
}> {
  const item = await deps.db.get(
    deps.tables.config,
    TRG_KEYS.groups,
    "CURRENT",
  );
  const parsed = GroupsSetting.safeParse(item?.value);
  return {
    value: parsed.success ? parsed.data : { groups: [] },
    version: Number(item?.version ?? 0),
  };
}

/** Default receiver per level when a trigger names nobody (T4.5). */
export const DEFAULT_ROLES: Record<Level, RoleRef[]> = {
  group: ["cxo"],
  cluster: ["cluster_head"],
  unit: ["unit_head"],
  department: ["dept_slm"],
  doctor: ["unit_head"],
};

/** Everything a run needs to resolve recipients, read once per run. */
export type Directory = {
  users: StaffUser[];
  units: Map<string, string[]>;
  clusters: Record<string, string>;
  groups: GroupsSetting;
};

export async function loadDirectory(): Promise<Directory> {
  const users = (await listUsers()) as StaffUser[];
  const units = new Map<string, string[]>();
  for (const u of users) units.set(u.userId, await userUnits(u));
  return {
    users,
    units,
    clusters: await clusterAssignments(),
    groups: (await loadGroups()).value,
  };
}

/** The units a scope covers. A scope spanning hospitals covers the trigger's chosen units. */
export function scopeUnits(
  scope: ScopeRef,
  trigger: Pick<TriggerVersion, "scope">,
  clusters: Record<string, string>,
): string[] {
  if (scope.unitKey) {
    // COPC's figures roll into Banjara; the unit itself is what a user must see.
    return [scope.unitKey];
  }
  const chosen =
    trigger.scope.units === "all"
      ? UNITS.map((u) => u.key)
      : trigger.scope.units.filter((u) => UNIT_BY_KEY.has(u));
  if (scope.level === "cluster" && scope.clusterKey)
    return chosen.filter((u) => clusters[u] === scope.clusterKey);
  return chosen;
}

export type Resolved = {
  user: StaffUser;
  /** How the user was chosen: user, role:<ref>, group:<id>. */
  via: string[];
};
export type Dropped = { userId: string; reason: string };

/** Recipients for one scope: who receives it, and who was named but left out (and why). */
/** The Settings switch that lets SLMs see unit totals (same record as platform-routes.ts). */
async function slmUnitTotals(): Promise<boolean> {
  const item = await deps.db.get(
    deps.tables.config,
    "OCTA#SETTING#slmAccess",
    "CURRENT",
  );
  return (
    (item?.value as { unitTotals?: unknown } | undefined)?.unitTotals === true
  );
}

export async function resolveRecipients(
  recipients: Recipients,
  scope: ScopeRef,
  trigger: Pick<TriggerVersion, "scope">,
  dir: Directory,
  opts: { testTo?: string } = {},
): Promise<{ to: Resolved[]; dropped: Dropped[] }> {
  const covered = scopeUnits(scope, trigger, dir.clusters);
  const picked = new Map<string, string[]>();
  const add = (userId: string, via: string) =>
    picked.set(userId, [...(picked.get(userId) ?? []), via]);
  const sees = (u: StaffUser, unit: string) =>
    (dir.units.get(u.userId) ?? []).includes(unit);
  const touches = (u: StaffUser) => covered.some((unit) => sees(u, unit));

  if (opts.testTo) add(opts.testTo, "test");
  else {
    const named =
      recipients.users.length +
      recipients.roles.length +
      recipients.groups.length;
    const roles = named ? recipients.roles : DEFAULT_ROLES[scope.level];
    for (const id of recipients.users) add(id, "user");
    for (const gid of recipients.groups) {
      const group = dir.groups.groups.find((g) => g.id === gid);
      for (const id of group?.users ?? []) add(id, `group:${gid}`);
    }
    for (const role of roles) {
      const via = `role:${role}`;
      for (const u of dir.users) {
        if (u.disabled) continue;
        const hit =
          (role === "unit_head" &&
            u.role === "unit-head" &&
            covered.some((unit) => (u.unitKeys ?? []).includes(unit))) ||
          (role === "cluster_head" &&
            u.role === "cluster-head" &&
            covered.some((unit) => dir.clusters[unit] === u.clusterKey)) ||
          (role === "ops_head" && u.role === "ops-head" && touches(u)) ||
          (role === "slm_head" && u.role === "slm-head" && touches(u)) ||
          (role === "cxo" && u.role === "cxo");
        if (hit) add(u.userId, via);
      }
      if (role === "dept_slm" && scope.department) {
        for (const unit of covered) {
          const email = (await loadSlmRouting(unit)).get(scope.department);
          const u = email
            ? dir.users.find((x) => x.email?.toLowerCase() === email)
            : undefined;
          if (u) add(u.userId, via);
        }
      }
    }
    // A specialty with no SLM mapped still reaches its unit head (T4.5 default).
    if (!named && scope.level === "department" && !picked.size)
      for (const u of dir.users)
        if (
          u.role === "unit-head" &&
          covered.some((unit) => (u.unitKeys ?? []).includes(unit))
        )
          add(u.userId, "role:unit_head");
  }

  const to: Resolved[] = [];
  const dropped: Dropped[] = [];
  for (const [userId, via] of picked) {
    const user = dir.users.find((u) => u.userId === userId);
    if (!user) dropped.push({ userId, reason: "no_user" });
    else if (user.disabled) dropped.push({ userId, reason: "inactive" });
    else if (!covered.length || !covered.every((unit) => sees(user, unit)))
      dropped.push({ userId, reason: "cannot_see_scope" });
    // A doctor sees only their own figures, an SLM without unit totals only department figures
    // (the same rule the app's pages and in-app alerts follow).
    else if (
      user.role === "doctor" &&
      !(
        scope.level === "doctor" &&
        !!scope.doctor &&
        user.doctorName?.trim().toLowerCase() ===
          scope.doctor.trim().toLowerCase()
      )
    )
      dropped.push({ userId, reason: "cannot_see_scope" });
    else if (
      user.role === "slm" &&
      scope.level !== "department" &&
      !(await slmUnitTotals())
    )
      dropped.push({ userId, reason: "cannot_see_scope" });
    else if (
      scope.level === "doctor" &&
      user.role === "doctor" &&
      !!scope.doctor &&
      user.doctorName?.trim().toLowerCase() ===
        scope.doctor.trim().toLowerCase() &&
      !via.includes("user") &&
      !via.includes("test")
    )
      dropped.push({ userId, reason: "doctor_self" });
    else to.push({ user, via });
  }
  return { to, dropped };
}
