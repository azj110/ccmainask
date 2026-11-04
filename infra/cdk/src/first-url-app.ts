#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import {
  FirstUrlEdgeStack,
  FirstUrlStack,
  type FirstUrlInputs,
} from "./stacks/first-url-stack.js";

const app = new App();
const required = (key: string): string => {
  const value: unknown = app.node.tryGetContext(key);
  if (typeof value !== "string" || !value || value !== value.trim())
    throw new Error(`first URL context ${key} is required`);
  return value;
};
const env = { account: "417675911859", region: "ap-south-1" };
if (required("phase") === "edge") {
  new FirstUrlEdgeStack(app, "aster-first-url-edge", {
    env: { ...env, region: "us-east-1" },
  });
} else if (app.node.tryGetContext("phase") === "site") {
  const keys = [
    "hostname",
    "viewerCertificateArn",
    "albCertificateArn",
    "runtimeRoleArn",
    "artifactBucket",
    "artifactKey",
    "artifactVersion",
    "artifactSha256",
    "webBucketName",
    "webAclArn",
  ] as const;
  const inputs = Object.fromEntries(
    keys.map((key) => [key, required(key)]),
  ) as unknown as FirstUrlInputs;
  const managedOriginSecurityGroupId = app.node.tryGetContext(
    "managedOriginSecurityGroupId",
  );
  if (managedOriginSecurityGroupId !== undefined) {
    inputs.managedOriginSecurityGroupId = required(
      "managedOriginSecurityGroupId",
    );
  }
  if (app.node.tryGetContext("registerTarget") !== undefined) {
    if (required("registerTarget") !== "true")
      throw new Error("registerTarget must be true when supplied");
    inputs.registerTarget = true;
  }
  new FirstUrlStack(app, "aster-first-url-site", inputs, { env });
} else {
  throw new Error("first URL phase must be edge or site");
}
