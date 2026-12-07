#!/usr/bin/env node
/**
 * The demo MCP stack (docs/action-mcp/05-demo-mcp.md). Synth only after a passing leak test:
 *
 *   cdk synth --app "tsx src/demo-app.ts" \
 *     -c account=<12 digits> -c artifactBucket=<bucket> -c artifactKey=<key>.zip \
 *     -c artifactSha256=<64 hex> -c admissionVersion=<n> \
 *     -c connectorCluster=<redshift cluster id> -c connectorDatabase=<db> \
 *     -c demoCatalogue=<json file: groupName, units, clusters> \
 *     -c leakReport=<json file written by scripts/demo/leak-test.ts>
 *
 * The leak report must say ok with zero findings, or synth stops: that is the release gate that
 * blocks a demo deploy. Never `cdk deploy` by hand; the owner deploys after the spec's decisions.
 */
import { readFileSync } from "node:fs";
import { App } from "aws-cdk-lib";
import { DEMO_STACK_NAME, DemoStack } from "./stacks/demo-stack.js";
import { assertLeakReport } from "./demo-gate.js";

const app = new App();
const required = (key: string): string => {
  const value: unknown = app.node.tryGetContext(key);
  if (typeof value !== "string" || !value.trim())
    throw Error(`Demo context ${key} required`);
  return value.trim();
};
assertLeakReport(readFileSync(required("leakReport"), "utf8"));
const catalogue = JSON.parse(readFileSync(required("demoCatalogue"), "utf8"));

new DemoStack(
  app,
  DEMO_STACK_NAME,
  {
    artifactBucket: required("artifactBucket"),
    artifactKey: required("artifactKey"),
    artifactSha256: required("artifactSha256"),
    admissionVersion: Number(required("admissionVersion")),
    redshiftClusterId: required("connectorCluster"),
    redshiftDatabase: required("connectorDatabase"),
    groupName: catalogue.groupName,
    units: catalogue.units,
    clusters: catalogue.clusters,
    showActions: catalogue.showActions === true,
  },
  { env: { account: required("account"), region: "ap-south-1" } },
);
