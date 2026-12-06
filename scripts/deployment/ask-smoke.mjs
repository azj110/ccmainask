#!/usr/bin/env node
/**
 * Smoke test after a ccmainask deploy (Action MCP, US-0.7). Read-only GETs, no sign-in, no data:
 *   1. <site>/health answers {"status":"ok"}
 *   2. <site>/version carries the release just deployed (APP_RELEASE_ID = the ZIP's sha256)
 *   3. the connector's OAuth discovery answers, so Claude can still reach the MCP
 * Each check is retried for a few minutes while CloudFront and the new Lambda version settle.
 *
 *   node scripts/deployment/ask-smoke.mjs --site <https://…/uat/> --release <64 hex> [--attempts 10] [--wait-ms 15000]
 */
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * @param {{ site: string, release: string, fetch?: typeof fetch, attempts?: number, waitMs?: number, sleep?: (ms:number)=>Promise<void> }} input
 */
export async function smokeTest(input) {
  const doFetch = input.fetch ?? fetch;
  const attempts = input.attempts ?? 10;
  const waitMs = input.waitMs ?? 15000;
  const sleep =
    input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let site;
  try {
    site = new URL(input.site);
  } catch {
    return fail("the site address is not a URL");
  }
  if (site.protocol !== "https:") return fail("the site address is not https");
  if (!site.pathname.endsWith("/")) site.pathname += "/";
  if (!/^[a-f0-9]{64}$/.test(input.release ?? ""))
    return fail("the expected release id is not a 64-character sha256");

  const checks = [
    {
      name: "health",
      url: new URL("health", site),
      ok: (status, body) => status === 200 && body?.status === "ok",
      why: "the site did not answer /health with status ok",
    },
    {
      name: "release",
      url: new URL("version", site),
      ok: (status, body) => status === 200 && body?.releaseId === input.release,
      why: "the site is not running the release that was just deployed",
    },
    {
      name: "connector",
      url: new URL(
        `/.well-known/oauth-protected-resource${site.pathname}mcp`,
        site,
      ),
      ok: (status, body) =>
        status === 200 && typeof body?.resource === "string",
      why: "the Claude connector's sign-in discovery did not answer",
    },
  ];
  const passed = [];
  for (const check of checks) {
    let good = false;
    for (let n = 1; n <= attempts && !good; n += 1) {
      try {
        const res = await doFetch(check.url, {
          redirect: "error",
          headers: { accept: "application/json" },
        });
        let body = null;
        try {
          body = await res.json();
        } catch {
          body = null;
        }
        good = check.ok(res.status, body);
      } catch {
        good = false;
      }
      if (!good && n < attempts) await sleep(waitMs);
    }
    if (!good) return fail(check.why, passed);
    passed.push(check.name);
  }
  return {
    ok: true,
    line: `Smoke test: passed. The site is up, runs release ${input.release.slice(0, 12)}, and the Claude connector answers.`,
  };

  function fail(why, done = []) {
    return {
      ok: false,
      line: `Smoke test: failed. ${why}${done.length ? ` (passed first: ${done.join(", ")})` : ""}. Roll back with the ask-rollback workflow if production is affected.`,
    };
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const result = await smokeTest({
    site: get("--site") ?? "",
    release: get("--release") ?? "",
    ...(get("--attempts") ? { attempts: Number(get("--attempts")) } : {}),
    ...(get("--wait-ms") ? { waitMs: Number(get("--wait-ms")) } : {}),
  });
  process.stdout.write(`${result.line}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${result.line}\n`);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
