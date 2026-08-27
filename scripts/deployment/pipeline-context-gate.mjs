#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const oidcProviderArnPattern =
  /^arn:aws:iam::417675911859:oidc-provider\/token\.actions\.githubusercontent\.com$/;
const ownerRepoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const branchPattern = /^refs\/heads\/[A-Za-z0-9._/-]+$/;

export function validatePipelineContext(input) {
  if (!input || input.enabled !== true) {
    return {
      enabled: false,
      ready: false,
      validationState: "missing_context",
      reason:
        "owner/repo/branch and an existing GitHub OIDC provider ARN must be supplied by the deployment owner",
    };
  }
  const ownerRepo = required(input.ownerRepo, "ownerRepo");
  const branchRef = required(input.branchRef, "branchRef");
  const oidcProviderArn = required(input.oidcProviderArn, "oidcProviderArn");
  if (!ownerRepoPattern.test(ownerRepo) || ownerRepo.includes("*")) {
    throw new Error("ownerRepo must be an exact owner/repo value");
  }
  if (!branchPattern.test(branchRef) || branchRef.includes("*")) {
    throw new Error("branchRef must be an exact refs/heads/... value");
  }
  if (!oidcProviderArnPattern.test(oidcProviderArn)) {
    throw new Error(
      "oidcProviderArn must be an existing GitHub OIDC provider in the authoritative account",
    );
  }
  if (
    input.useAdministratorAccess === true ||
    input.useBootstrapRole === true
  ) {
    throw new Error(
      "broad administrator or bootstrap deploy roles are forbidden",
    );
  }
  return {
    enabled: false,
    ready: false,
    identityValidated: true,
    ownerRepo,
    branchRef,
    oidcProviderArn,
    subject: `repo:${ownerRepo}:ref:${branchRef}`,
    validationState: "identity_validated_resources_unverified",
    deployRoleStatus:
      "not-ready; exact role, workflow, and resource permissions were not verified against AWS or GitHub",
  };
}

function required(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} is required`);
  }
  return value.trim();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const input = args.input
    ? JSON.parse(await readFile(args.input, "utf8"))
    : {};
  process.stdout.write(
    `${JSON.stringify(validatePipelineContext(input), null, 2)}\n`,
  );
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      throw new Error(`unexpected argument ${token}`);
    }
    args[token.slice(2)] = argv[index + 1];
    index += 1;
  }
  return args;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
