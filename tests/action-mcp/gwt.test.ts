/**
 * Sample acceptance tests written with the GIVEN/WHEN/THEN helper, straight from PRD lines
 * (02-prd-phase-0.md), on the real Action tools (am-eval-port).
 */
import { existsSync, readFileSync } from "node:fs";
import { expect } from "vitest";
import { PLANTED } from "../../scripts/action-mcp/synthetic.js";
import { feature, story, storyTestName } from "./gwt.js";
import type { CallOutcome } from "./host.js";
import { newLedgerHost } from "./ledger-tools-host.js";
import { PRINCIPALS } from "./principals.js";

const newHost = () => newLedgerHost();
const resultOf = (o: CallOutcome) => {
  if (!o.ok) throw new Error(`refused: ${o.error.reason}`);
  return o.result as Record<string, unknown>;
};

feature("Phase 0 samples (real Action tools)", () => {
  story("US-0.13", "Factory setup")
    .given("a new Claude Code session", () => process.cwd())
    .when("it opens the repo", (root) => ({
      claude: readFileSync(`${root}/CLAUDE.md`, "utf8"),
      prd: existsSync(`${root}/docs/action-mcp/02-prd-phase-0.md`),
      pkg: JSON.parse(readFileSync(`${root}/package.json`, "utf8")) as {
        scripts: Record<string, string>;
      },
    }))
    .then("CLAUDE.md states the standing rules", ({ claude }) => {
      expect(claude).toMatch(/Hard rules/);
    })
    .then("the specs hold this PRD", ({ prd }) => {
      expect(prd).toBe(true);
    })
    .then("one command runs every test on synthetic data", ({ pkg }) => {
      expect(pkg.scripts["test:action-mcp"]).toContain(
        "tests/action-mcp/vitest.config.ts",
      );
    });

  story("US-0.4", "Feed completeness")
    .given("the morning after a unit's admission feed was missing", () =>
      newLedgerHost({ now: "2026-11-13T04:30:00.000Z" }),
    )
    .when("the Prodigy admin opens their day", (host) =>
      host.callTool(PRINCIPALS.prodigyAdmin, "list_actions", { view: "day" }),
    )
    .then(
      "the real feed gate marks that unit and day incomplete, with the reason",
      (outcome) => {
        const r = resultOf(outcome);
        expect(r.incompleteData).toEqual([
          {
            unit: PLANTED.missingFeedDay.unitKey,
            day: PLANTED.missingFeedDay.day,
            reason: "admission feed has no rows",
          },
        ]);
      },
    );

  story("US-0.1", "Unit scope on every tool")
    .given("a Unit Head of one unit", newHost)
    .when("they ask for another unit's actions", (host) =>
      host.callTool(PRINCIPALS.unitHeadNorth, "list_actions", {
        view: "unit",
        unit: "syn-south",
      }),
    )
    .then("the call is refused as out of scope", (outcome) => {
      expect(outcome).toMatchObject({
        ok: false,
        error: { reason: "out_of_scope" },
      });
    })
    .then("the refusal is in the tool-call record", (_outcome, host) => {
      expect(host.records.at(-1)).toMatchObject({
        outcome: "refused",
        reason: "out_of_scope",
      });
    });

  story("US-0.10", "Tool-call record").todo(
    "am-scope builds the real record store",
  );
});

feature("GIVEN/WHEN/THEN helper", () => {
  story("F-1", "Names carry the story")
    .given("a story line", () =>
      storyTestName(
        "US-1.5",
        "Proposal",
        "a complete day",
        "detection runs",
        "a proposal is raised",
      ),
    )
    .when("it is named", (name) => name)
    .then("the name holds the ID and all three clauses", (name) => {
      expect(name).toBe(
        "US-1.5 Proposal › GIVEN a complete day WHEN detection runs THEN a proposal is raised",
      );
    });

  story("F-2", "Bad story IDs are refused")
    .given("a malformed ID", () => "story 5")
    .when("a story is declared", (id) => {
      try {
        story(id, "x");
        return null;
      } catch (error) {
        return error as Error;
      }
    })
    .then("it throws", (error) => {
      expect(error?.message).toMatch(/Story id/);
    });
});
