/**
 * Who a job suggests as owner, and the ledger's Directory, from Command Center's own user list
 * (octa/platform/users.ts), mapped to Action MCP roles by am-scope's `toActionRole`.
 */
import type { ActionRole } from "../contracts.js";
import type { Directory, Person } from "../ledger/types.js";
import { toActionRole } from "../scope.js";
import { listUsers, userUnits } from "../../octa/platform/users.js";

export interface People extends Directory {
  /** The first active person (by userId) holding `unitKey` with one of `roles`, tried in order. */
  ownerFor(
    unitKey: string,
    roles: readonly ActionRole[],
  ): Promise<string | null>;
}

/** People from a fixed list (tests, and the production list once loaded). */
export function peopleFrom(
  list: readonly Person[],
  ceo: string | null,
): People {
  const sorted = [...list].sort((a, b) => a.userId.localeCompare(b.userId));
  return {
    person: async (id) => sorted.find((p) => p.userId === id) ?? null,
    groupCeo: async () => ceo,
    async ownerFor(unitKey, roles) {
      for (const role of roles) {
        const p = sorted.find(
          (x) => x.role === role && x.unitKeys.includes(unitKey),
        );
        if (p) return p.userId;
      }
      return null;
    },
  };
}

/** The live user list, read once per job run. Disabled users are left out. */
export async function loadPeople(): Promise<People> {
  const users = (await listUsers()).filter((u) => !u.disabled);
  const list: Person[] = [];
  for (const u of users)
    list.push({
      userId: u.userId,
      role: toActionRole(u.role),
      unitKeys: await userUnits(u),
      ...(u.reportsTo && u.reportsTo !== u.userId
        ? { reportsTo: u.reportsTo }
        : {}),
    });
  const ceo =
    users
      .filter((u) => u.role === "cxo")
      .map((u) => u.userId)
      .sort()[0] ?? null;
  return peopleFrom(list, ceo);
}
