#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { configFromContext } from "./config.js";
import { AsterFoundationStack } from "./stacks/aster-foundation-stack.js";

const app = new App();
const config = configFromContext(app);

new AsterFoundationStack(app, `aster-command-center-${config.stage}`, config, {
  env: {
    account: config.account,
    region: config.region,
  },
  terminationProtection: config.terminationProtection,
});
