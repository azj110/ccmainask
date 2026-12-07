import type { StackProps } from "aws-cdk-lib";
import type { Construct } from "constructs";
import {
  OwnUatStack,
  type ConnectorDbUsers,
  type OwnUatInputs,
} from "./own-uat-stack.js";

/**
 * The demo MCP (docs/action-mcp/05-demo-mcp.md): the same ccmainask code as the live connector, in
 * demo mode, as its own stack. It is the UAT runtime in connector mode with:
 * - its own names (suffix "demo"): its own user table (a separate demo user list), settings and
 *   memory store, and its own CloudFront address, so its connector address differs from the live one;
 * - one Redshift user, cc_demo_reader, that can read schema cc_demo and nothing else
 *   (data/cc_demo/03-access.sql), reached through IAM: no password, and no read of the shared
 *   Redshift login, so the server holds no credential for real data;
 * - no scheduled jobs: the snapshot is rebuilt on demand by the masking job, never by this stack;
 * - the demo-mode settings (CC_DEMO_*) on the API Lambda, read once at start-up.
 *
 * Never deployed by this lane. The owner deploys it only after the open decisions in the spec and a
 * passing leak test on the real-name list (scripts/deployment/demo-gates.mjs).
 */
export const DEMO_SUFFIX = "demo";
export const DEMO_STACK_NAME = "aster-ask-demo";
export const DEMO_DB_USER = "cc_demo_reader";
const DEMO_DB_USERS: ConnectorDbUsers = {
  reader: DEMO_DB_USER,
  readerMasked: DEMO_DB_USER,
  refresher: DEMO_DB_USER,
};

export type DemoUnitInput = { key: string; label: string; cluster: string };
export type DemoClusterInput = { key: string; label: string };

export type DemoInputs = Omit<OwnUatInputs, "suffix" | "connector"> & {
  redshiftClusterId: string;
  redshiftDatabase: string;
  /** The invented group name (open decision in the spec). */
  groupName: string;
  /** The demo unit catalogue: invented names only, the same keys as cc_demo.unit_map. */
  units: DemoUnitInput[];
  clusters: DemoClusterInput[];
  /** Whether journeys and actions are shown (open decision): off unless the owner says so. */
  showActions?: boolean;
};

const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LABEL = /^[A-Za-z][A-Za-z0-9 .'-]{0,59}$/;

export function validateDemoInputs(i: DemoInputs): void {
  if (!LABEL.test(i.groupName)) throw Error("Demo group name invalid");
  if (!i.clusters.length || !i.units.length)
    throw Error("Demo units and clusters required");
  const clusters = new Set(i.clusters.map((c) => c.key));
  for (const c of i.clusters)
    if (!KEY.test(c.key) || !LABEL.test(c.label))
      throw Error("Demo cluster invalid");
  const keys = new Set<string>();
  for (const u of i.units) {
    if (!KEY.test(u.key) || !LABEL.test(u.label) || !clusters.has(u.cluster))
      throw Error("Demo unit invalid");
    if (keys.has(u.key)) throw Error("Demo unit keys must be unique");
    keys.add(u.key);
  }
}

export class DemoStack extends OwnUatStack {
  constructor(scope: Construct, id: string, i: DemoInputs, props: StackProps) {
    validateDemoInputs(i);
    super(
      scope,
      id,
      {
        suffix: DEMO_SUFFIX,
        artifactBucket: i.artifactBucket,
        artifactKey: i.artifactKey,
        artifactSha256: i.artifactSha256,
        admissionVersion: i.admissionVersion,
        connector: {
          redshiftClusterId: i.redshiftClusterId,
          redshiftDatabase: i.redshiftDatabase,
          dbUsers: DEMO_DB_USERS,
          demo: true,
        },
      },
      props,
    );
    const env: Record<string, string> = {
      CC_DEMO_MODE: "1",
      CC_DEMO_GROUP_NAME: i.groupName,
      CC_DEMO_UNITS: JSON.stringify(i.units),
      CC_DEMO_CLUSTERS: JSON.stringify(i.clusters),
      CC_DEMO_SHOW_ACTIONS: i.showActions ? "1" : "0",
    };
    for (const [k, v] of Object.entries(env)) {
      this.apiFunction.addEnvironment(k, v);
      this.warmFunction.addEnvironment(k, v);
    }
  }
}
