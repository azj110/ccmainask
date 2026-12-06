#!/usr/bin/env node
/**
 * Production hosting for the ccmainask deployment (Action MCP, US-0.12).
 *
 *   cdk synth --app "tsx src/ask-prod-app.ts" \
 *     -c account=<12 digits> -c artifactBucket=<bucket> -c artifactKey=<key>.zip \
 *     -c artifactSha256=<64 hex> -c admissionVersion=<n> \
 *     -c connectorCluster=<redshift cluster id> -c connectorDatabase=<db> [-c alertEmail=<address>]
 *
 * Then `aws cloudformation deploy` with the synthesized template (no CDK bootstrap needed).
 * The release workflow does both; see docs/action-mcp/RELEASE.md. Never `cdk deploy` by hand.
 */
import { App } from "aws-cdk-lib";
import { ASK_PROD_STACK_NAME, AskProdStack } from "./stacks/ask-prod-stack.js";

const app = new App();
const required = (key: string): string => {
  const value: unknown = app.node.tryGetContext(key);
  if (typeof value !== "string" || !value.trim())
    throw Error(`Production context ${key} required`);
  return value.trim();
};
const alertEmail: unknown = app.node.tryGetContext("alertEmail");

new AskProdStack(
  app,
  ASK_PROD_STACK_NAME,
  {
    artifactBucket: required("artifactBucket"),
    artifactKey: required("artifactKey"),
    artifactSha256: required("artifactSha256"),
    admissionVersion: Number(required("admissionVersion")),
    redshiftClusterId: required("connectorCluster"),
    redshiftDatabase: required("connectorDatabase"),
    ...(typeof alertEmail === "string" && alertEmail.trim()
      ? { alertEmail: alertEmail.trim() }
      : {}),
  },
  { env: { account: required("account"), region: "ap-south-1" } },
);
