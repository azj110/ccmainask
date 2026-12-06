/**
 * Synthetic principals, one or more per Action MCP role, scoped to the synthetic units
 * (`scripts/action-mcp/synthetic.ts`). User IDs are invented; SLM principals use the SLM code as
 * their userId so a tool can match "my leads".
 */
import type {
  ActionRole,
  Principal,
} from "../../apps/api/src/action/contracts.js";

const BOTH = ["syn-north", "syn-south"] as const;

function principal(
  userId: string,
  role: ActionRole,
  unitKeys: readonly string[],
  extra: Partial<Principal> = {},
): Principal {
  return {
    userId,
    role,
    unitKeys,
    seesRealPatientIds: role === "analyst" || role === "prodigy-admin",
    channel: "email",
    ...extra,
  };
}

export const PRINCIPALS = {
  groupCeo: principal("u-ceo", "group-ceo", BOTH),
  clusterHead: principal("u-cluster", "cluster-head", BOTH, {
    reportsTo: "u-ceo",
  }),
  reviewOwner: principal("u-review", "review-owner", BOTH, {
    reportsTo: "u-ceo",
  }),
  unitHeadNorth: principal("u-uh-north", "unit-head", ["syn-north"], {
    reportsTo: "u-cluster",
  }),
  unitHeadSouth: principal("u-uh-south", "unit-head", ["syn-south"], {
    reportsTo: "u-cluster",
  }),
  marketingSouth: principal("u-mkt-south", "marketing", ["syn-south"]),
  medicalDirectorNorth: principal("u-md-north", "medical-director", [
    "syn-north",
  ]),
  clinicalLead: principal("u-clinical", "clinical-lead", BOTH),
  slmB: principal("SLM-B", "slm", ["syn-north"], { reportsTo: "u-uh-north" }),
  slmE: principal("SLM-E", "slm", ["syn-south"], { reportsTo: "u-uh-south" }),
  analyst: principal("u-analyst", "analyst", BOTH),
  prodigyAdmin: principal("u-admin", "prodigy-admin", BOTH),
  /** A user with no units: every read and write must fail closed. */
  noUnits: principal("u-nobody", "unit-head", []),
} satisfies Record<string, Principal>;

export type PrincipalName = keyof typeof PRINCIPALS;
