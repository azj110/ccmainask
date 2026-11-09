#!/usr/bin/env node
/**
 * A separate OCTA UAT in your own AWS account.
 *
 *   cdk synth|deploy --app "tsx src/own-uat-app.ts" \
 *     -c account=<12 digits> -c artifactZip=<path to aster-rest-uat.zip> \
 *     -c artifactSha256=<64 hex> -c admissionVersion=<n> \
 *     [-c redshiftCluster=arete1 -c redshiftOwnerAccount=<12 digits>]
 *
 * Leave the two Redshift values out until the data account has authorised yours.
 */
import { App } from "aws-cdk-lib";
import { OwnUatStack } from "./stacks/own-uat-stack.js";

const app = new App();
const context = (key: string): string | undefined => {
  const value: unknown = app.node.tryGetContext(key);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};
const required = (key: string): string => {
  const value = context(key);
  if (!value) throw Error(`Own UAT context ${key} required`);
  return value;
};
const cluster = context("redshiftCluster");
const owner = context("redshiftOwnerAccount");
if (Boolean(cluster) !== Boolean(owner))
  throw Error("Give both redshiftCluster and redshiftOwnerAccount, or neither");

new OwnUatStack(
  app,
  "aster-own-uat",
  {
    artifactZip: required("artifactZip"),
    artifactSha256: required("artifactSha256"),
    admissionVersion: Number(required("admissionVersion")),
    ...(cluster && owner
      ? { redshift: { clusterIdentifier: cluster, ownerAccount: owner } }
      : {}),
  },
  { env: { account: required("account"), region: "ap-south-1" } },
);
