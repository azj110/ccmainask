import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("plain Node import retains clinical fixture authority", () => {
  const groupId = execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      'import { ACTIVE_SHELL_AUTHORITY } from "./apps/web/src/shell/authority.ts"; console.log(ACTIVE_SHELL_AUTHORITY.group.id)',
    ],
    { encoding: "utf8" },
  ).trim();
  assert.equal(groupId, "aster-india");
});
