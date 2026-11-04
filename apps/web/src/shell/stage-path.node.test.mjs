import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("stage paths import in plain Node without Vite env", () => {
  const path = execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      'import { stagePath } from "./apps/web/src/shell/stage-path.ts"; console.log(stagePath("/auth/session"))',
    ],
    { encoding: "utf8" },
  ).trim();
  assert.equal(path, "/auth/session");
});
