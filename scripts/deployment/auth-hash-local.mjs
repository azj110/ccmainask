#!/usr/bin/env node
import { fileURLToPath } from "node:url";

async function readStdin() {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    input += chunk;
  }
  return input.replace(/\r?\n$/, "");
}

async function main() {
  if (!process.argv.includes("--read-stdin")) {
    throw new Error("explicit --read-stdin is required");
  }
  const passphrase = await readStdin();
  if (passphrase.length === 0) {
    throw new Error("stdin passphrase must not be empty");
  }
  const { hashPassword } = await import("../../packages/auth/dist/index.js");
  process.stdout.write(`${await hashPassword(passphrase)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
