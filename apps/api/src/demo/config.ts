/**
 * Demo mode (docs/action-mcp/05-demo-mcp.md): one setting read at start-up. The demo stack
 * (infra/cdk/src/stacks/demo-stack.ts) sets CC_DEMO_MODE=1 and the invented catalogue; every other
 * deployment leaves it unset and runs exactly as before.
 */
export type DemoUnit = { key: string; label: string; cluster: string };
export type DemoCluster = { key: string; label: string };
export type DemoConfig = {
  /** The invented group name (open decision in the spec). */
  groupName: string;
  /** The neutral connector name shown in Claude, on the sign-in page and in every text. */
  connectorName: string;
  units: DemoUnit[];
  clusters: DemoCluster[];
  /** Journeys and actions: an open decision, so off unless the owner switches it on. */
  showActions: boolean;
};

export const DEMO_SCHEMA = "cc_demo";
export const DEMO_CONNECTOR_NAME = "Hospital Insights";
export const DEMO_SERVER_NAME = "hospital-insights-demo";

const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LABEL = /^[A-Za-z][A-Za-z0-9 .'-]{0,59}$/;

export class DemoConfigError extends Error {}

function list<T>(raw: string | undefined, name: string): T[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v)) return v as T[];
  } catch {
    /* falls through */
  }
  throw new DemoConfigError(`${name} must be a JSON list`);
}

/** Null when demo mode is off (the live connector). Throws on a malformed demo catalogue. */
export function demoConfig(
  env: NodeJS.ProcessEnv = process.env,
): DemoConfig | null {
  if (env.CC_DEMO_MODE !== "1") return null;
  const clusters = list<DemoCluster>(env.CC_DEMO_CLUSTERS, "CC_DEMO_CLUSTERS");
  const units = list<DemoUnit>(env.CC_DEMO_UNITS, "CC_DEMO_UNITS");
  const groupName = (env.CC_DEMO_GROUP_NAME ?? "").trim() || "Demo Health";
  if (!LABEL.test(groupName))
    throw new DemoConfigError("CC_DEMO_GROUP_NAME invalid");
  const clusterKeys = new Set<string>();
  for (const c of clusters) {
    if (!KEY.test(String(c?.key)) || !LABEL.test(String(c?.label)))
      throw new DemoConfigError("Demo cluster invalid");
    clusterKeys.add(c.key);
  }
  const keys = new Set<string>();
  for (const u of units) {
    if (
      !KEY.test(String(u?.key)) ||
      !LABEL.test(String(u?.label)) ||
      !clusterKeys.has(u.cluster) ||
      keys.has(u.key)
    )
      throw new DemoConfigError("Demo unit invalid");
    keys.add(u.key);
  }
  return {
    groupName,
    connectorName: DEMO_CONNECTOR_NAME,
    units: units.map(({ key, label, cluster }) => ({ key, label, cluster })),
    clusters: clusters.map(({ key, label }) => ({ key, label })),
    showActions: env.CC_DEMO_SHOW_ACTIONS === "1",
  };
}
