#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import {
  RestBootstrapStack,
  RestRuntimeStack,
  type RestRuntimeInputs,
} from "./stacks/rest-url-stack.js";

const app = new App();
// A separate copy passes its own account: -c account=<12 digits>. Default is the original UAT account.
const contextAccount: unknown = app.node.tryGetContext("account");
const env = {
  account: typeof contextAccount === "string" ? contextAccount : "417675911859",
  region: "ap-south-1",
};
const required = (key: string): string => {
  const value: unknown = app.node.tryGetContext(key);
  if (typeof value !== "string" || !value || value !== value.trim())
    throw Error(`REST context ${key} required`);
  return value;
};
const phase = required("phase");
if (phase === "bootstrap")
  new RestBootstrapStack(app, "aster-rest-bootstrap", { env });
else if (phase === "runtime") {
  const keys = [
    "apiId",
    "rootResourceId",
    "roleArn",
    "cloudWatchRoleArn",
    "artifactBucket",
    "artifactKey",
    "artifactVersion",
    "artifactSha256",
  ] as const;
  const inputs = Object.fromEntries(
    keys.map((key) => [key, required(key)]),
  ) as unknown as RestRuntimeInputs;
  inputs.admissionVersion = Number(required("admissionVersion"));
  new RestRuntimeStack(app, "aster-rest-runtime", inputs, { env });
} else throw Error("REST phase must be bootstrap or runtime");
