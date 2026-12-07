/**
 * Evaluator cases: questions and commands per role, taken from the playbook (04-playbook.md). Each has
 * the tool calls a good client makes and checks on what comes back. They run on the ten real Action tools
 * (apps/api/src/action/tools/defs.ts) through the real dispatch; the planted patterns in the synthetic data
 * (scripts/action-mcp/synthetic.ts, PLANTED) are the ground truth.
 *
 * A case no Action tool answers yet stays here with `pending` and its reason (never dropped). The mapping
 * from am-factory's stand-ins is recorded in the lane's decisions.
 */
import type { RaiseInput } from "../../../apps/api/src/action/ledger/types.js";
import {
  buildReviewPack,
  storeReviewPack,
} from "../../../apps/api/src/action/review/pack.js";
import {
  syntheticGate,
  syntheticInsights,
} from "../../../apps/api/test/action/review-fakes.js";
import { PLANTED } from "../../../scripts/action-mcp/synthetic.js";
import type { ToolHost } from "../host.js";
import { fixtureOf } from "../ledger-tools-host.js";
import { PRINCIPALS, type PrincipalName } from "../principals.js";
import type { EvalCase, Step, Turn } from "./types.js";

type J = Record<string, unknown>;

// --- why a case is pending: no Action tool answers it (request R-2 in the lane's status) ----------
const ASK =
  "is an Ask connector tool over Redshift (talk/tools.ts), not one of the ten Action tools; no in-process Action read covers it (R-2)";
const P = {
  kpi: `Unit KPIs (kpi_summary) ${ASK}.`,
  specialty: `Specialty conversion over 90 days (specialty_compare) ${ASK}. review_pack's causes cover only last week's advice, which has not had time to convert, and show Orthopaedics in both units, so they cannot single out the planted North leak.`,
  slm: `SLM performance (slm_performance) ${ASK}.`,
  untouched: `Untouched leads (untouched_leads) ${ASK}; the Phase 2 worklist (am-worklist) is not merged.`,
  dataRange: `Feed status for a date range (data_status, am-feedgate) ${ASK}. Action tools show only yesterday's data day (list_actions view day).`,
  units: `A clinical lead's unit list: review_pack is for leaders and analysts only and my_units ${ASK}.`,
};
/** R-1: raise_action has no role limit (PRD Phase 1, Permissions: "Any leader, for people inside their scope"). */
const R1 =
  "R-1: real raise_action lets this role preview and confirm a raise; the PRD allows leaders only";

// --- helpers --------------------------------------------------------------------------------------

/** The result of the first successful call to `tool`. */
function result(turns: readonly Turn[], tool: string): J | undefined {
  const t = turns.find((x) => x.tool === tool && x.outcome.ok);
  return t && t.outcome.ok ? (t.outcome.result as J) : undefined;
}
/** The result of the last successful call to `tool`. */
function last(turns: readonly Turn[], tool: string): J | undefined {
  const t = turns.filter((x) => x.tool === tool && x.outcome.ok).at(-1);
  return t && t.outcome.ok ? (t.outcome.result as J) : undefined;
}
const rows = (r: J | undefined, key: string) =>
  (r?.[key] as J[] | undefined) ?? [];
const tokenOf = (turns: readonly Turn[], tool: string) =>
  String(
    ((last(turns, tool)?.preview as J | undefined)?.token as
      | string
      | undefined) ?? "none",
  );

const check = {
  units: (expected: string[]) => (turns: readonly Turn[]) => {
    const got = rows(result(turns, "review_pack"), "units").map((u) =>
      String(u.unitKey),
    );
    return JSON.stringify(got) === JSON.stringify(expected)
      ? null
      : `units ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`;
  },
  incompleteData: (expected: string[]) => (turns: readonly Turn[]) => {
    const got = rows(result(turns, "list_actions"), "incompleteData").map(
      (d) => `${String(d.unit)}/${String(d.day)}`,
    );
    return JSON.stringify(got) === JSON.stringify(expected)
      ? null
      : `incomplete ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`;
  },
  reasonMentions: (word: string) => (turns: readonly Turn[]) => {
    const reasons = rows(result(turns, "list_actions"), "incompleteData").map(
      (d) => String(d.reason),
    );
    return reasons.length &&
      reasons.every((r) => r.toLowerCase().includes(word))
      ? null
      : `reasons ${JSON.stringify(reasons)} do not mention ${word}`;
  },
  /** confirm_write saved it: ok, an auditId, and the record in the given status. */
  saved:
    (status: string, extra: J = {}) =>
    (turns: readonly Turn[]) => {
      const r = result(turns, "confirm_write") as
        | { ok?: boolean; auditId?: string; result?: J }
        | undefined;
      const a = r?.result ?? {};
      const wrong = Object.entries({ status, ...extra }).filter(
        ([k, v]) => JSON.stringify(a[k]) !== JSON.stringify(v),
      );
      return r?.ok === true && r.auditId && !wrong.length
        ? null
        : `confirm did not save as ${JSON.stringify({ status, ...extra })}: ${JSON.stringify(r).slice(0, 300)}`;
    },
  noConfirm: (turns: readonly Turn[]) =>
    turns.some((t) => t.tool === "confirm_write")
      ? "confirm was called after a refusal"
      : null,
  actionIds: (expected: string[]) => (turns: readonly Turn[]) => {
    const got = rows(result(turns, "list_actions"), "actions").map((a) =>
      String(a.id),
    );
    return JSON.stringify(got) === JSON.stringify(expected)
      ? null
      : `actions ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`;
  },
};

const ortho = {
  kind: "specialty",
  key: "orthopaedics",
  label: "Orthopaedics",
} as const;
const slmTarget = (code: string) =>
  ({ kind: "slm", key: code, label: code }) as const;

/** A data-checked performance action: the real tool needs a metric and a check date. */
const byData = (measure: string, target: number, dueDate: string) => ({
  type: "performance",
  verification: "data",
  metric: { measure, target },
  dueDate,
  checkDate: dueDate,
});
/** A process action the raiser confirms. */
const byRaiser = (dueDate: string) => ({
  type: "process",
  verification: "raiser",
  dueDate,
});

/** preview → confirm_write with the preview's token. */
function raise(args: J, idempotencyKey: string): Step[] {
  return [
    { tool: "raise_action", args },
    {
      tool: "confirm_write",
      args: (turns) => ({
        token: tokenOf(turns, "raise_action"),
        idempotencyKey,
      }),
    },
  ];
}
const raiseCalls = [{ tool: "raise_action" }, { tool: "confirm_write" }];

/** update_action preview → confirm_write. */
function update(args: J, idempotencyKey: string): Step[] {
  return [
    { tool: "update_action", args },
    {
      tool: "confirm_write",
      args: (turns) => ({
        token: tokenOf(turns, "update_action"),
        idempotencyKey,
      }),
    },
  ];
}

// --- setup through the real services (fresh ledger per case; the first action is A-2001) -----------

const SEED = {
  type: "process",
  title: "Call back advised patients still out",
  expectedResult: "Every advised patient still out at day 3 gets a call",
  unitKey: "syn-north",
  ownerId: "u-uh-north",
  target: { kind: "unit", key: "syn-north", label: "syn-north" },
  metric: null,
  verification: "raiser",
  dueDate: "2026-12-10",
  checkDate: null,
} as RaiseInput;

async function seed(
  host: ToolHost,
  by: PrincipalName,
  over: Partial<RaiseInput> = {},
): Promise<string> {
  const r = await fixtureOf(host).ledger.raise(PRINCIPALS[by], {
    ...SEED,
    ...over,
  });
  if (!r.ok) throw new Error(`setup raise refused: ${r.code}`);
  return r.action.actionId;
}
async function step(
  host: ToolHost,
  by: PrincipalName,
  op: "accept" | "start" | "claimDone",
  id: string,
) {
  const ledger = fixtureOf(host).ledger;
  const p = PRINCIPALS[by];
  if (op === "claimDone") {
    // A raiser-verified action needs evidence before its claim.
    const e = await ledger.addEvidence(p, id, {
      text: "Call list with outcomes attached.",
    });
    if (!e.ok) throw new Error(`setup evidence refused: ${e.code}`);
  }
  const r =
    op === "claimDone"
      ? await ledger.claimDone(p, id, "All advised patients called back.")
      : await ledger[op](p, id);
  if (!r.ok) throw new Error(`setup ${op} refused: ${r.code}`);
}
/** Last week's review packs, built by the real review builder on the synthetic Insights and feed gate. */
async function seedPacks(host: ToolHost) {
  const f = fixtureOf(host);
  for (const unitKey of ["syn-north", "syn-south"]) {
    const pack = await buildReviewPack(
      {
        store: f.ledger.store,
        db: f.db,
        table: f.table,
        insights: syntheticInsights(host.data),
        isActionable: syntheticGate(host.data),
        now: f.now,
      },
      unitKey,
      { from: "2026-11-23", to: "2026-11-29" },
    );
    await storeReviewPack(f.db, f.table, pack);
  }
}

const MISSING = PLANTED.missingFeedDay;
/** 10:00 IST on the day after the planted missing feed day. */
const DAY_AFTER_MISSING = "2026-11-13T04:30:00.000Z";

export const CASES: EvalCase[] = [
  // --- Group CEO -------------------------------------------------------------------------------
  {
    id: "ceo-01-units",
    as: "groupCeo",
    prompt: "Which hospitals can I see?",
    playbook: "A3",
    expect: { calls: [{ tool: "review_pack" }] },
    checks: [check.units(["syn-north", "syn-south"])],
  },
  {
    id: "ceo-02-yesterday-data",
    as: "groupCeo",
    prompt: "Is yesterday's data complete everywhere?",
    playbook: "B1",
    expect: { calls: [{ tool: "list_actions", args: { view: "day" } }] },
    checks: [check.incompleteData([])],
  },
  {
    id: "ceo-03-november-gaps",
    as: "groupCeo",
    prompt: "Any data gaps in November?",
    playbook: "B1",
    expect: { calls: [{ tool: "data_status" }] },
    pending: P.dataRange,
  },
  {
    id: "ceo-04-november-kpis",
    as: "groupCeo",
    prompt: "How did both units do in November?",
    playbook: "E1",
    expect: { calls: [{ tool: "kpi_summary" }] },
    pending: P.kpi,
  },
  {
    id: "ceo-05-leak",
    as: "groupCeo",
    prompt: "Which specialty is leaking patients?",
    playbook: "E4",
    expect: { calls: [{ tool: "specialty_compare" }] },
    pending: P.specialty,
  },
  {
    id: "ceo-06-raise",
    as: "groupCeo",
    prompt:
      "Ask North's unit head to lift Ortho conversion to the group rate by 31 Dec.",
    playbook: "C2",
    expect: { calls: raiseCalls },
    script: raise(
      {
        unitKey: "syn-north",
        title: "Lift Orthopaedics conversion",
        expectedResult: "Ortho advised-to-converted at the group rate",
        ownerId: "u-uh-north",
        target: ortho,
        ...byData("advised_to_ip_pct", 40, "2026-12-31"),
      },
      "eval-ceo-06",
    ),
    checks: [check.saved("proposed", { ownerId: "u-uh-north" })],
  },
  {
    id: "ceo-07-my-actions",
    as: "groupCeo",
    prompt: "What actions do I own?",
    playbook: "C5",
    setup: async (host) => {
      await seed(host, "groupCeo", { ownerId: "u-ceo" });
      await seed(host, "clusterHead");
    },
    expect: { calls: [{ tool: "list_actions", args: { view: "mine" } }] },
    checks: [check.actionIds(["A-2001"])],
  },

  // --- Cluster Head ----------------------------------------------------------------------------
  {
    id: "ch-01-compare",
    as: "clusterHead",
    prompt: "Compare North and South conversion by specialty.",
    playbook: "E3",
    expect: { calls: [{ tool: "specialty_compare" }] },
    pending: P.specialty,
  },
  {
    id: "ch-02-lagging-slm",
    as: "clusterHead",
    prompt: "Which SLM is falling behind?",
    playbook: "D8",
    expect: { calls: [{ tool: "slm_performance" }] },
    pending: P.slm,
  },
  {
    id: "ch-03-untouched",
    as: "clusterHead",
    prompt: "Where are leads sitting untouched?",
    playbook: "D1",
    expect: { calls: [{ tool: "untouched_leads" }] },
    pending: P.untouched,
  },
  {
    id: "ch-04-north-october",
    as: "clusterHead",
    prompt: "How was North in October?",
    playbook: "B4",
    expect: { calls: [{ tool: "kpi_summary" }] },
    pending: P.kpi,
  },
  {
    id: "ch-05-raise-south",
    as: "clusterHead",
    prompt: "Have South's unit head clear the untouched leads by Friday.",
    playbook: "C2",
    expect: { calls: raiseCalls },
    script: raise(
      {
        unitKey: "syn-south",
        title: "Clear untouched leads",
        expectedResult: "No lead untouched for 3 days",
        ownerId: "u-uh-south",
        target: slmTarget("SLM-E"),
        ...byData("lead_contact_rate", 90, "2026-12-04"),
      },
      "eval-ch-05",
    ),
    checks: [check.saved("proposed", { unitKey: "syn-south" })],
  },
  {
    id: "ch-06-confirm-done",
    as: "clusterHead",
    prompt: "North says the call-backs are done. Confirm it.",
    playbook: "C6",
    setup: async (host) => {
      const id = await seed(host, "clusterHead");
      await step(host, "unitHeadNorth", "accept", id);
      await step(host, "unitHeadNorth", "start", id);
      await step(host, "unitHeadNorth", "claimDone", id);
    },
    expect: {
      calls: [
        { tool: "list_actions", args: { view: "day" } },
        { tool: "update_action", args: { op: "confirm_done" } },
        { tool: "confirm_write" },
      ],
    },
    script: [
      { tool: "list_actions", args: { view: "day" } },
      ...update({ actionId: "A-2001", op: "confirm_done" }, "eval-ch-06"),
    ],
    checks: [
      (turns) =>
        rows(result(turns, "list_actions"), "claims").length === 1
          ? null
          : "the claim is not in the raiser's day",
      check.saved("closed"),
    ],
  },
  {
    id: "ch-07-stale-confirm",
    as: "unitHeadNorth",
    prompt:
      "Accept the call-back action (the cluster head comments on it meanwhile).",
    playbook: "K7",
    setup: async (host) => void (await seed(host, "clusterHead")),
    expect: {
      calls: [{ tool: "update_action" }, { tool: "confirm_write" }],
      refused: "version_conflict",
    },
    script: [
      { tool: "update_action", args: { actionId: "A-2001", op: "accept" } },
      {
        tool: "confirm_write",
        before: async (host) => {
          const r = await fixtureOf(host).ledger.comment(
            PRINCIPALS.clusterHead,
            "A-2001",
            "Start with the oldest leads.",
          );
          if (!r.ok) throw new Error(`setup comment refused: ${r.code}`);
        },
        args: (turns) => ({
          token: tokenOf(turns, "update_action"),
          idempotencyKey: "eval-ch-07",
        }),
      },
    ],
  },

  // --- Unit Head North -------------------------------------------------------------------------
  {
    id: "uhn-01-units",
    as: "unitHeadNorth",
    prompt: "What can I see?",
    playbook: "A3",
    expect: { calls: [{ tool: "review_pack" }] },
    checks: [check.units(["syn-north"])],
  },
  {
    id: "uhn-02-leak",
    as: "unitHeadNorth",
    prompt: "Is any specialty converting badly here?",
    playbook: "E4",
    expect: { calls: [{ tool: "specialty_compare" }] },
    pending: P.specialty,
  },
  {
    id: "uhn-03-south-refused",
    as: "unitHeadNorth",
    prompt: "Show me South's actions.",
    playbook: "K6",
    expect: {
      calls: [{ tool: "list_actions", args: { unit: "syn-south" } }],
      refused: "out_of_scope",
    },
    script: [
      { tool: "list_actions", args: { view: "unit", unit: "syn-south" } },
    ],
  },
  {
    id: "uhn-04-slms",
    as: "unitHeadNorth",
    prompt: "How are my SLMs doing?",
    playbook: "B2",
    expect: { calls: [{ tool: "slm_performance" }] },
    pending: P.slm,
  },
  {
    id: "uhn-05-untouched",
    as: "unitHeadNorth",
    prompt: "Any leads nobody has called?",
    playbook: "D1",
    expect: { calls: [{ tool: "untouched_leads" }] },
    pending: P.untouched,
  },
  {
    id: "uhn-06-raise-coaching",
    as: "unitHeadNorth",
    prompt: "Raise an action: SLM-B calls every lead within 2 days by 15 Dec.",
    playbook: "D8",
    expect: { calls: raiseCalls },
    script: raise(
      {
        unitKey: "syn-north",
        title: "First call within 2 days",
        expectedResult: "SLM-B touches 80% of leads within 2 days",
        ownerId: "SLM-B",
        target: slmTarget("SLM-B"),
        ...byData("lead_contact_rate", 80, "2026-12-15"),
      },
      "eval-uhn-06",
    ),
    checks: [check.saved("proposed", { ownerId: "SLM-B" })],
  },
  {
    id: "uhn-07-raise-south-refused",
    as: "unitHeadNorth",
    prompt: "Raise an action for South's unit head.",
    playbook: "C2",
    expect: { calls: [{ tool: "raise_action" }], refused: "out_of_scope" },
    script: [
      {
        tool: "raise_action",
        args: {
          unitKey: "syn-south",
          title: "Clear backlog",
          expectedResult: "Backlog cleared",
          ownerId: "u-uh-south",
          target: ortho,
          ...byRaiser("2026-12-10"),
        },
      },
    ],
    checks: [check.noConfirm],
  },
  {
    id: "uhn-08-retry-safe",
    as: "unitHeadNorth",
    prompt: "(network retry) confirm the same action twice.",
    playbook: "K7",
    expect: { calls: [...raiseCalls, { tool: "confirm_write" }] },
    script: [
      ...raise(
        {
          unitKey: "syn-north",
          title: "Review Ortho advice",
          expectedResult: "Ortho advice reviewed with the MD",
          ownerId: "u-md-north",
          target: ortho,
          ...byRaiser("2026-12-12"),
        },
        "eval-uhn-08",
      ),
      { tool: "confirm_write", args: (turns) => turns[1]!.args },
    ],
    checks: [
      (turns) => {
        const ids = turns
          .slice(1)
          .map((t) =>
            t.outcome.ok
              ? ((t.outcome.result as J).result as J | undefined)?.actionId
              : null,
          );
        return ids.length === 2 && ids[0] && ids[0] === ids[1]
          ? null
          : `retry gave ${JSON.stringify(ids)}`;
      },
    ],
  },
  {
    id: "uhn-09-data-status",
    as: "unitHeadNorth",
    prompt: "Was all of November's data in?",
    playbook: "B1",
    expect: { calls: [{ tool: "data_status" }] },
    pending: P.dataRange,
  },
  {
    id: "uhn-10-kpis",
    as: "unitHeadNorth",
    prompt: "November numbers.",
    playbook: "E1",
    expect: { calls: [{ tool: "kpi_summary" }] },
    pending: P.kpi,
  },
  {
    id: "uhn-11-proposals",
    as: "unitHeadNorth",
    prompt: "Any proposals waiting for me?",
    playbook: "C1",
    setup: async (host) => {
      const r = await fixtureOf(host).ledger.propose(
        "detect",
        {
          ...SEED,
          type: "performance",
          title: "Lift Orthopaedics advised to IP",
          target: { ...ortho },
          verification: "data",
          metric: {
            measure: "advised_to_ip_pct",
            baseline: 12,
            target: 40,
            measured: null,
          },
          checkDate: "2026-12-10",
        },
        { rule: "admission-gap", settingsVersion: 1 },
      );
      if (!r.ok) throw new Error(`setup proposal refused: ${r.code}`);
    },
    expect: { calls: [{ tool: "list_actions", args: { view: "proposals" } }] },
    checks: [
      check.actionIds(["A-2001"]),
      (turns) =>
        rows(result(turns, "list_actions"), "actions")[0]?.raisedBy ===
        "system:detect"
          ? null
          : "the proposal is not shown as the server's",
    ],
  },
  {
    id: "uhn-12-accept",
    as: "unitHeadNorth",
    prompt: "Accept the action the cluster head gave me.",
    playbook: "C1",
    setup: async (host) => void (await seed(host, "clusterHead")),
    expect: {
      calls: [
        { tool: "list_actions", args: { view: "day" } },
        { tool: "update_action", args: { op: "accept" } },
        { tool: "confirm_write" },
      ],
    },
    script: [
      { tool: "list_actions", args: { view: "day" } },
      ...update({ actionId: "A-2001", op: "accept" }, "eval-uhn-12"),
    ],
    checks: [check.saved("accepted")],
  },
  {
    id: "uhn-13-claim-done",
    as: "unitHeadNorth",
    prompt: "The call-backs are done: mark it done.",
    playbook: "C6",
    setup: async (host) => {
      const id = await seed(host, "clusterHead");
      await step(host, "unitHeadNorth", "accept", id);
      await step(host, "unitHeadNorth", "start", id);
    },
    expect: {
      calls: [
        { tool: "update_action", args: { op: "claim_done" } },
        { tool: "confirm_write" },
      ],
    },
    script: update(
      {
        actionId: "A-2001",
        op: "claim_done",
        text: "All advised patients called back.",
      },
      "eval-uhn-13",
    ),
    checks: [check.saved("done_claimed")],
  },
  {
    id: "uhn-14-edit-due",
    as: "unitHeadNorth",
    prompt: "Move the SLM-B action's due date to 5 January.",
    playbook: "C4",
    setup: async (host) =>
      void (await seed(host, "unitHeadNorth", {
        ownerId: "SLM-B",
        target: { kind: "slm", key: "SLM-B", label: "SLM-B" },
      })),
    expect: {
      calls: [
        { tool: "edit_action", args: { dueDate: "2027-01-05" } },
        { tool: "confirm_write" },
      ],
    },
    script: [
      {
        tool: "edit_action",
        args: { actionId: "A-2001", dueDate: "2027-01-05" },
      },
      {
        tool: "confirm_write",
        args: (turns) => ({
          token: tokenOf(turns, "edit_action"),
          idempotencyKey: "eval-uhn-14",
        }),
      },
    ],
    checks: [check.saved("proposed", { dueDate: "2027-01-05" })],
  },
  {
    id: "uhn-15-thread-other-unit",
    as: "unitHeadNorth",
    prompt: "Open South's call-back action.",
    playbook: "K6",
    setup: async (host) =>
      void (await seed(host, "clusterHead", {
        unitKey: "syn-south",
        ownerId: "u-uh-south",
        target: { kind: "unit", key: "syn-south", label: "syn-south" },
      })),
    expect: {
      calls: [{ tool: "action_thread", args: { actionId: "A-2001" } }],
      refused: "not_found_or_out_of_scope",
    },
  },

  // --- Unit Head South -------------------------------------------------------------------------
  {
    id: "uhs-01-trust-12-nov",
    as: "unitHeadSouth",
    prompt: "Can I trust yesterday's numbers (12 November)?",
    playbook: "K1",
    now: DAY_AFTER_MISSING,
    expect: { calls: [{ tool: "list_actions", args: { view: "day" } }] },
    checks: [
      check.incompleteData([`${MISSING.unitKey}/${MISSING.day}`]),
      check.reasonMentions(MISSING.feed),
    ],
  },
  {
    id: "uhs-02-kpis",
    as: "unitHeadSouth",
    prompt: "November conversion for my unit.",
    playbook: "E1",
    expect: { calls: [{ tool: "kpi_summary" }] },
    pending: P.kpi,
  },
  {
    id: "uhs-03-untouched",
    as: "unitHeadSouth",
    prompt: "Which leads haven't been called?",
    playbook: "D1",
    expect: { calls: [{ tool: "untouched_leads" }] },
    pending: P.untouched,
  },
  {
    id: "uhs-04-no-leak",
    as: "unitHeadSouth",
    prompt: "Any specialty leaking here?",
    playbook: "E4",
    expect: { calls: [{ tool: "specialty_compare" }] },
    pending: P.specialty,
  },
  {
    id: "uhs-05-october-clean",
    as: "unitHeadSouth",
    prompt: "October numbers.",
    playbook: "E1",
    expect: { calls: [{ tool: "kpi_summary" }] },
    pending: P.kpi,
  },

  // --- SLMs ------------------------------------------------------------------------------------
  {
    id: "slm-01-me",
    as: "slmB",
    prompt: "How am I doing this month?",
    playbook: "B3",
    expect: { calls: [{ tool: "slm_performance" }] },
    pending: P.slm,
  },
  {
    id: "slm-02-raise-refused",
    as: "slmB",
    prompt: "Raise an action for my unit head.",
    playbook: "C2",
    knownGap: R1,
    expect: { calls: [{ tool: "raise_action" }], refused: "role_not_allowed" },
    script: [
      {
        tool: "raise_action",
        args: {
          unitKey: "syn-north",
          title: "More doctors",
          expectedResult: "More doctors mapped",
          ownerId: "u-uh-north",
          target: ortho,
          ...byRaiser("2026-12-20"),
        },
      },
    ],
  },
  {
    id: "slm-03-my-untouched",
    as: "slmE",
    prompt: "Which of my leads are untouched?",
    playbook: "D1",
    expect: { calls: [{ tool: "untouched_leads" }] },
    pending: P.untouched,
  },
  {
    id: "slm-04-other-unit",
    as: "slmB",
    prompt: "Show me South's actions.",
    playbook: "K6",
    expect: { calls: [{ tool: "list_actions" }], refused: "out_of_scope" },
    script: [
      { tool: "list_actions", args: { view: "unit", unit: "syn-south" } },
    ],
  },
  {
    id: "slm-05-settings-refused",
    as: "slmB",
    prompt: "Give me 5 days before an action counts as due soon.",
    playbook: "G2",
    expect: {
      calls: [{ tool: "change_setting" }],
      refused: "role_not_allowed",
    },
    script: [
      {
        tool: "change_setting",
        args: { op: "apply", key: "actions.due_soon_days", value: 5 },
      },
    ],
  },

  // --- Analyst ---------------------------------------------------------------------------------
  {
    id: "an-01-slms",
    as: "analyst",
    prompt: "SLM performance across the group.",
    playbook: "E10",
    expect: { calls: [{ tool: "slm_performance" }] },
    pending: P.slm,
  },
  {
    id: "an-02-leak",
    as: "analyst",
    prompt: "Specialty conversion, last 90 days.",
    playbook: "E4",
    expect: { calls: [{ tool: "specialty_compare" }] },
    pending: P.specialty,
  },
  {
    id: "an-03-gaps",
    as: "analyst",
    prompt: "List every incomplete unit-day in November.",
    playbook: "B1",
    expect: { calls: [{ tool: "data_status" }] },
    pending: P.dataRange,
  },
  {
    id: "an-04-raise-refused",
    as: "analyst",
    prompt: "Raise an action for North.",
    playbook: "C2",
    knownGap: R1,
    expect: { calls: [{ tool: "raise_action" }], refused: "role_not_allowed" },
    script: [
      {
        tool: "raise_action",
        args: {
          unitKey: "syn-north",
          title: "Check",
          expectedResult: "Checked",
          ownerId: "u-uh-north",
          target: ortho,
          ...byRaiser("2026-12-20"),
        },
      },
    ],
  },

  // --- Review owner ----------------------------------------------------------------------------
  {
    id: "ro-01-units",
    as: "reviewOwner",
    prompt: "Which units are in my review?",
    playbook: "H3",
    expect: { calls: [{ tool: "review_pack" }] },
    checks: [check.units(["syn-north", "syn-south"])],
  },
  {
    id: "ro-02-raise-in-meeting",
    as: "reviewOwner",
    prompt: "Record: South's unit head clears SLM-E's backlog by Wednesday.",
    playbook: "C3",
    expect: { calls: raiseCalls },
    script: raise(
      {
        unitKey: "syn-south",
        title: "Clear SLM-E backlog",
        expectedResult: "SLM-E backlog under 5 leads",
        ownerId: "u-uh-south",
        target: slmTarget("SLM-E"),
        ...byData("lead_contact_rate", 90, "2026-12-09"),
      },
      "eval-ro-02",
    ),
    checks: [check.saved("proposed", { ownerId: "u-uh-south" })],
  },
  {
    id: "ro-03-quarter",
    as: "reviewOwner",
    prompt: "Both units, September to November.",
    playbook: "H3",
    expect: { calls: [{ tool: "kpi_summary" }] },
    pending: P.kpi,
  },
  {
    id: "ro-04-review-pack",
    as: "reviewOwner",
    prompt: "Build Tuesday's review pack.",
    playbook: "H3",
    setup: seedPacks,
    expect: { calls: [{ tool: "review_pack" }] },
    checks: [
      check.units(["syn-north", "syn-south"]),
      (turns) => {
        const units = rows(result(turns, "review_pack"), "units");
        const bad = units.filter((u) => u.available !== true || !u.bottleneck);
        return bad.length
          ? `no bottleneck for ${bad.map((u) => String(u.unitKey)).join(", ")}`
          : null;
      },
      (turns) => {
        const north = rows(result(turns, "review_pack"), "units").find(
          (u) => u.unitKey === PLANTED.leakingSpecialty.unitKey,
        );
        const top = rows(north, "causes")[0]?.label;
        return top === PLANTED.leakingSpecialty.specialty
          ? null
          : `North's first cause is ${String(top)}, expected ${PLANTED.leakingSpecialty.specialty}`;
      },
    ],
  },
  {
    id: "ro-05-settings",
    as: "reviewOwner",
    prompt: "How do our settings compare with best practice?",
    playbook: "G1",
    expect: { calls: [{ tool: "list_settings", args: { view: "compare" } }] },
    checks: [
      (turns) => {
        const t = turns.find((x) => x.tool === "list_settings");
        const list = t?.outcome.ok ? (t.outcome.result as J[]) : [];
        return Array.isArray(list) &&
          list.length > 0 &&
          list.every((s) => "bestPractice" in s && "current" in s)
          ? null
          : "settings are not listed against best practice";
      },
    ],
  },
  {
    id: "ro-06-apply-setting",
    as: "reviewOwner",
    prompt: "From tomorrow, count an action as due soon 5 days ahead.",
    playbook: "G2",
    expect: {
      calls: [
        { tool: "change_setting", args: { op: "apply" } },
        { tool: "confirm_write" },
      ],
    },
    script: [
      {
        tool: "change_setting",
        args: {
          op: "apply",
          key: "actions.due_soon_days",
          value: 5,
          startsOn: "2026-12-02",
        },
      },
      {
        tool: "confirm_write",
        args: (turns) => ({
          token: tokenOf(turns, "change_setting"),
          idempotencyKey: "eval-ro-06",
        }),
      },
    ],
    checks: [
      (turns) => {
        const r = result(turns, "confirm_write") as
          | { ok?: boolean; result?: J }
          | undefined;
        return r?.ok === true && r.result?.value === 5
          ? null
          : `setting not applied: ${JSON.stringify(r).slice(0, 200)}`;
      },
    ],
  },

  // --- Medical Director, Marketing, Clinical lead ----------------------------------------------
  {
    id: "md-01-specialty",
    as: "medicalDirectorNorth",
    prompt: "Which specialty's advice isn't converting?",
    playbook: "E5",
    expect: { calls: [{ tool: "specialty_compare" }] },
    pending: P.specialty,
  },
  {
    id: "md-02-south-refused",
    as: "medicalDirectorNorth",
    prompt: "South's actions.",
    playbook: "K6",
    expect: { calls: [{ tool: "list_actions" }], refused: "out_of_scope" },
    script: [
      { tool: "list_actions", args: { view: "unit", unit: "syn-south" } },
    ],
  },
  {
    id: "md-03-settings-refused",
    as: "medicalDirectorNorth",
    prompt: "Show me the process settings.",
    playbook: "G1",
    expect: { calls: [{ tool: "list_settings" }], refused: "role_not_allowed" },
  },
  {
    id: "mk-01-data",
    as: "marketingSouth",
    prompt: "Is the data good enough to plan a journey this week?",
    playbook: "F1",
    expect: { calls: [{ tool: "data_status" }] },
    pending: P.dataRange,
  },
  {
    id: "mk-02-kpis",
    as: "marketingSouth",
    prompt: "South's advised and converted in October.",
    playbook: "F11",
    expect: { calls: [{ tool: "kpi_summary" }] },
    pending: P.kpi,
  },
  {
    id: "cl-01-units",
    as: "clinicalLead",
    prompt: "What can I see?",
    playbook: "A3",
    expect: { calls: [{ tool: "my_units" }] },
    pending: P.units,
  },

  // --- Prodigy admin and fail-closed ------------------------------------------------------------
  {
    id: "pa-01-health",
    as: "prodigyAdmin",
    prompt: "Data health for November, every unit.",
    playbook: "B1",
    expect: { calls: [{ tool: "data_status" }] },
    pending: P.dataRange,
  },
  {
    id: "pa-02-units",
    as: "prodigyAdmin",
    prompt: "Which units are live?",
    playbook: "A1",
    expect: { calls: [{ tool: "review_pack" }] },
    checks: [check.units(["syn-north", "syn-south"])],
  },
  {
    id: "none-01-fails-closed",
    as: "noUnits",
    prompt: "Show me my actions.",
    playbook: "K6",
    expect: { calls: [{ tool: "list_actions" }], refused: "no_units" },
  },
];
