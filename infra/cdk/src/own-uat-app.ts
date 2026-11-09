#!/usr/bin/env node
/**
 * A second OCTA UAT beside the original in the same account, with its own names.
 *
 *   cdk deploy --app "tsx src/own-uat-app.ts" \
 *     -c account=<12 digits> -c suffix=<lowercase, e.g. ayush> \
 *     -c artifactBucket=<bucket> -c artifactKey=<key>.zip \
 *     -c artifactSha256=<64 hex> -c admissionVersion=<n>
 */
import { App } from "aws-cdk-lib";
import { OwnUatStack } from "./stacks/own-uat-stack.js";

const app = new App();
const required = (key: string): string => {
  const value: unknown = app.node.tryGetContext(key);
  if (typeof value !== "string" || !value.trim())
    throw Error(`Own UAT context ${key} required`);
  return value.trim();
};
const suffix = required("suffix");

new OwnUatStack(
  app,
  `aster-own-uat-${suffix}`,
  {
    suffix,
    artifactBucket: required("artifactBucket"),
    artifactKey: required("artifactKey"),
    artifactSha256: required("artifactSha256"),
    admissionVersion: Number(required("admissionVersion")),
  },
  { env: { account: required("account"), region: "ap-south-1" } },
);
