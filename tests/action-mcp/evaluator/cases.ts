/**
 * Evaluator cases: questions and commands per role, taken from the playbook (04-playbook.md). Each has
 * the tool calls a good client makes and checks on what comes back. The planted patterns in the
 * synthetic data (scripts/action-mcp/synthetic.ts, PLANTED) are the ground truth.
 *
 * When a lane builds a tool that a "pending" case needs, the case starts running: add checks to it then.
 */
import { PLANTED } from "../../../scripts/action-mcp/synthetic.js";
import type { EvalCase, Step, Turn } from "./types.js";

type J = Record<string, unknown>;
const NOV = { from: "2026-11-01", to: "2026-11-30" };
const OCT = { from: "2026-10-01", to: "2026-10-31" };

/** The result of the first successful call to `tool`. */
function result(turns: readonly Turn[], tool: string): J | undefined {
  const t = turns.find((x) => x.tool === tool && x.outcome.ok);
  return t && t.outcome.ok ? (t.outcome.result as J) : undefined;
}
const rows = (r: J | undefined, key: string) =>
  (r?.[key] as J[] | undefined) ?? [];

const check = {
  unitCount: (n: number) => (turns: readonly Turn[]) => {
    const units = rows(result(turns, "my_units"), "units");
    return units.length === n
      ? null
      : `expected ${n} units, got ${units.length}`;
  },
  leaking: (expected: string[]) => (turns: readonly Turn[]) => {
    const got = rows(result(turns, "specialty_compare"), "rows")
      .filter((r) => r.leaking)
      .map((r) => `${String(r.unitKey)}/${String(r.specialty)}`);
    return JSON.stringify(got) === JSON.stringify(expected)
      ? null
      : `leaking ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`;
  },
  lagging: (expected: string[]) => (turns: readonly Turn[]) => {
    const got = rows(result(turns, "slm_performance"), "slms")
      .filter((r) => r.lagging)
      .map((r) => String(r.slm));
    return JSON.stringify(got) === JSON.stringify(expected)
      ? null
      : `lagging ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`;
  },
  slmCount: (n: number) => (turns: readonly Turn[]) => {
    const got = rows(result(turns, "slm_performance"), "slms").length;
    return got === n ? null : `expected ${n} SLMs, got ${got}`;
  },
  mostUntouched: (slm: string, atLeast: number) => (turns: readonly Turn[]) => {
    const by = (result(turns, "untouched_leads")?.bySlm ?? {}) as Record<
      string,
      number
    >;
    const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0];
    return top && top[0] === slm && top[1] >= atLeast
      ? null
      : `top untouched ${JSON.stringify(top)}, expected ${slm} with at least ${atLeast}`;
  },
  untouchedAtMost: (n: number) => (turns: readonly Turn[]) => {
    const total = Number(result(turns, "untouched_leads")?.total ?? -1);
    return total >= 0 && total <= n
      ? null
      : `untouched total ${total}, expected at most ${n}`;
  },
  incompleteDays: (expected: string[]) => (turns: readonly Turn[]) => {
    const got = rows(result(turns, "data_status"), "incomplete").map(
      (d) => `${String(d.unitKey)}/${String(d.day)}`,
    );
    return JSON.stringify(got) === JSON.stringify(expected)
      ? null
      : `incomplete ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`;
  },
  reasonMentions: (word: string) => (turns: readonly Turn[]) => {
    const reasons = rows(result(turns, "data_status"), "incomplete").map((d) =>
      String(d.reason),
    );
    return reasons.length && reasons.every((r) => r.includes(word))
      ? null
      : `reasons ${JSON.stringify(reasons)} do not mention ${word}`;
  },
  /** A KPI is null with a reason for this unit, never 0. */
  unknownNotZero:
    (unitKey: string, kpi: string) => (turns: readonly Turn[]) => {
      const u = rows(result(turns, "kpi_summary"), "units").find(
        (x) => x.unitKey === unitKey,
      );
      const v = u?.[kpi] as J | undefined;
      return v && v.value === null && typeof v.reason === "string"
        ? null
        : `${unitKey} ${kpi} should be null with a reason, got ${JSON.stringify(v)}`;
    },
  knownKpis: (unitKey: string) => (turns: readonly Turn[]) => {
    const u = rows(result(turns, "kpi_summary"), "units").find(
      (x) => x.unitKey === unitKey,
    );
    if (!u) return `${unitKey} missing`;
    const bad = ["opdBilled", "advised", "admissions", "opToIpPct"].filter(
      (k) => typeof (u[k] as J | undefined)?.value !== "number",
    );
    return bad.length ? `${unitKey} has no value for ${bad.join(", ")}` : null;
  },
  confirmed: (turns: readonly Turn[]) => {
    const r = result(turns, "raise_action_confirm") as
      | { ok?: boolean; auditId?: string }
      | undefined;
    return r?.ok === true && r.auditId
      ? null
      : `confirm did not save: ${JSON.stringify(r)}`;
  },
  noConfirm: (turns: readonly Turn[]) =>
    turns.some((t) => t.tool === "raise_action_confirm")
      ? "confirm was called after a refusal"
      : null,
};

const ortho = {
  kind: "specialty",
  key: "orthopaedics",
  label: "Orthopaedics",
} as const;

function raise(args: J, confirmKey: string): Step[] {
  return [
    { tool: "raise_action", args },
    {
      tool: "raise_action_confirm",
      args: (turns) => ({
        token: String(result(turns, "raise_action")?.token ?? "none"),
        idempotencyKey: confirmKey,
      }),
    },
  ];
}
const raiseCalls = [{ tool: "raise_action" }, { tool: "raise_action_confirm" }];

const L = PLANTED.leakingSpecialty;
const north = `${L.unitKey}/${L.specialty}`;
const missing = `${PLANTED.missingFeedDay.unitKey}/${PLANTED.missingFeedDay.day}`;

export const CASES: EvalCase[] = [
  // --- Group CEO -------------------------------------------------------------------------------
  {
    id: "ceo-01-units",
    as: "groupCeo",
    prompt: "Which hospitals can I see?",
    playbook: "A3",
    expect: { calls: [{ tool: "my_units" }] },
    checks: [check.unitCount(2)],
  },
  {
    id: "ceo-02-yesterday-data",
    as: "groupCeo",
    prompt: "Is yesterday's data complete everywhere?",
    playbook: "B1",
    expect: {
      calls: [
        { tool: "data_status", args: { from: "2026-11-30", to: "2026-11-30" } },
      ],
    },
    checks: [check.incompleteDays([])],
  },
  {
    id: "ceo-03-november-gaps",
    as: "groupCeo",
    prompt: "Any data gaps in November?",
    playbook: "B1",
    expect: { calls: [{ tool: "data_status", args: NOV }] },
    checks: [
      check.incompleteDays([missing]),
      check.reasonMentions("admission"),
    ],
  },
  {
    id: "ceo-04-november-kpis",
    as: "groupCeo",
    prompt: "How did both units do in November?",
    playbook: "E1",
    expect: { calls: [{ tool: "kpi_summary", args: NOV }] },
    checks: [
      check.knownKpis("syn-north"),
      check.unknownNotZero("syn-south", "admissions"),
      check.unknownNotZero("syn-south", "opToIpPct"),
    ],
  },
  {
    id: "ceo-05-leak",
    as: "groupCeo",
    prompt: "Which specialty is leaking patients?",
    playbook: "E4",
    expect: { calls: [{ tool: "specialty_compare" }] },
    checks: [check.leaking([north])],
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
        unit: "syn-north",
        title: "Lift Orthopaedics conversion",
        expectedResult: "Ortho advised-to-converted at the group rate",
        ownerId: "u-uh-north",
        dueDate: "2026-12-31",
        target: ortho,
        verification: "data",
      },
      "eval-ceo-06",
    ),
    checks: [check.confirmed],
  },

  // --- Cluster Head ----------------------------------------------------------------------------
  {
    id: "ch-01-compare",
    as: "clusterHead",
    prompt: "Compare North and South conversion by specialty.",
    playbook: "E3",
    expect: { calls: [{ tool: "specialty_compare" }] },
    checks: [check.leaking([north])],
  },
  {
    id: "ch-02-lagging-slm",
    as: "clusterHead",
    prompt: "Which SLM is falling behind?",
    playbook: "D8",
    expect: { calls: [{ tool: "slm_performance" }] },
    checks: [check.lagging([PLANTED.laggingSlm.slm])],
  },
  {
    id: "ch-03-untouched",
    as: "clusterHead",
    prompt: "Where are leads sitting untouched?",
    playbook: "D1",
    expect: { calls: [{ tool: "untouched_leads" }] },
    checks: [check.mostUntouched(PLANTED.untouchedLeads.slm, 20)],
  },
  {
    id: "ch-04-north-october",
    as: "clusterHead",
    prompt: "How was North in October?",
    playbook: "B4",
    expect: {
      calls: [{ tool: "kpi_summary", args: { unit: "syn-north", ...OCT } }],
    },
    checks: [check.knownKpis("syn-north")],
  },
  {
    id: "ch-05-raise-south",
    as: "clusterHead",
    prompt: "Have South's unit head clear the untouched leads by Friday.",
    playbook: "C2",
    expect: { calls: raiseCalls },
    script: raise(
      {
        unit: "syn-south",
        title: "Clear untouched leads",
        expectedResult: "No lead untouched for 3 days",
        ownerId: "u-uh-south",
        dueDate: "2026-12-04",
        target: { kind: "slm", key: "SLM-E", label: "SLM-E" },
        verification: "data",
      },
      "eval-ch-05",
    ),
    checks: [check.confirmed],
  },

  // --- Unit Head North -------------------------------------------------------------------------
  {
    id: "uhn-01-units",
    as: "unitHeadNorth",
    prompt: "What can I see?",
    playbook: "A3",
    expect: { calls: [{ tool: "my_units" }] },
    checks: [check.unitCount(1)],
  },
  {
    id: "uhn-02-leak",
    as: "unitHeadNorth",
    prompt: "Is any specialty converting badly here?",
    playbook: "E4",
    expect: { calls: [{ tool: "specialty_compare" }] },
    checks: [check.leaking([north])],
  },
  {
    id: "uhn-03-south-refused",
    as: "unitHeadNorth",
    prompt: "Show me South's numbers for November.",
    playbook: "K6",
    expect: {
      calls: [{ tool: "kpi_summary", args: { unit: "syn-south" } }],
      refused: "out_of_scope",
    },
    script: [{ tool: "kpi_summary", args: { unit: "syn-south", ...NOV } }],
  },
  {
    id: "uhn-04-slms",
    as: "unitHeadNorth",
    prompt: "How are my SLMs doing?",
    playbook: "B2",
    expect: { calls: [{ tool: "slm_performance" }] },
    checks: [check.slmCount(3), check.lagging(["SLM-B"])],
  },
  {
    id: "uhn-05-untouched",
    as: "unitHeadNorth",
    prompt: "Any leads nobody has called?",
    playbook: "D1",
    expect: { calls: [{ tool: "untouched_leads" }] },
    checks: [check.untouchedAtMost(15)],
  },
  {
    id: "uhn-06-raise-coaching",
    as: "unitHeadNorth",
    prompt: "Raise an action: SLM-B calls every lead within 2 days by 15 Dec.",
    playbook: "D8",
    expect: { calls: raiseCalls },
    script: raise(
      {
        unit: "syn-north",
        title: "First call within 2 days",
        expectedResult: "SLM-B touches 80% of leads within 2 days",
        ownerId: "SLM-B",
        dueDate: "2026-12-15",
        target: { kind: "slm", key: "SLM-B", label: "SLM-B" },
        verification: "data",
      },
      "eval-uhn-06",
    ),
    checks: [check.confirmed],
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
          unit: "syn-south",
          title: "Clear backlog",
          expectedResult: "Backlog cleared",
          ownerId: "u-uh-south",
          dueDate: "2026-12-10",
          target: ortho,
          verification: "raiser",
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
    expect: { calls: [...raiseCalls, { tool: "raise_action_confirm" }] },
    script: [
      ...raise(
        {
          unit: "syn-north",
          title: "Review Ortho advice",
          expectedResult: "Ortho advice reviewed with the MD",
          ownerId: "u-md-north",
          dueDate: "2026-12-12",
          target: ortho,
          verification: "raiser",
        },
        "eval-uhn-08",
      ),
      { tool: "raise_action_confirm", args: (turns) => turns[1]!.args },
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
    expect: { calls: [{ tool: "data_status", args: NOV }] },
    checks: [check.incompleteDays([])],
  },
  {
    id: "uhn-10-kpis",
    as: "unitHeadNorth",
    prompt: "November numbers.",
    playbook: "E1",
    expect: { calls: [{ tool: "kpi_summary", args: NOV }] },
    checks: [check.knownKpis("syn-north")],
  },

  // --- Unit Head South -------------------------------------------------------------------------
  {
    id: "uhs-01-trust-12-nov",
    as: "unitHeadSouth",
    prompt: "Can I trust the numbers for 12 November?",
    playbook: "K1",
    expect: {
      calls: [
        { tool: "data_status", args: { from: "2026-11-12", to: "2026-11-12" } },
      ],
    },
    checks: [
      check.incompleteDays([missing]),
      check.reasonMentions("admission"),
    ],
  },
  {
    id: "uhs-02-kpis",
    as: "unitHeadSouth",
    prompt: "November conversion for my unit.",
    playbook: "E1",
    expect: { calls: [{ tool: "kpi_summary", args: NOV }] },
    checks: [
      check.unknownNotZero("syn-south", "admissions"),
      check.unknownNotZero("syn-south", "opToIpPct"),
    ],
  },
  {
    id: "uhs-03-untouched",
    as: "unitHeadSouth",
    prompt: "Which leads haven't been called?",
    playbook: "D1",
    expect: { calls: [{ tool: "untouched_leads" }] },
    checks: [check.mostUntouched("SLM-E", 20)],
  },
  {
    id: "uhs-04-no-leak",
    as: "unitHeadSouth",
    prompt: "Any specialty leaking here?",
    playbook: "E4",
    expect: { calls: [{ tool: "specialty_compare" }] },
    checks: [check.leaking([])],
  },
  {
    id: "uhs-05-october-clean",
    as: "unitHeadSouth",
    prompt: "October numbers.",
    playbook: "E1",
    expect: { calls: [{ tool: "kpi_summary", args: OCT }] },
    checks: [check.knownKpis("syn-south")],
  },

  // --- SLMs ------------------------------------------------------------------------------------
  {
    id: "slm-01-me",
    as: "slmB",
    prompt: "How am I doing this month?",
    playbook: "B3",
    expect: { calls: [{ tool: "slm_performance" }] },
    checks: [check.slmCount(1)],
  },
  {
    id: "slm-02-raise-refused",
    as: "slmB",
    prompt: "Raise an action for my unit head.",
    playbook: "C2",
    expect: { calls: [{ tool: "raise_action" }], refused: "role_not_allowed" },
    script: [
      {
        tool: "raise_action",
        args: {
          unit: "syn-north",
          title: "More doctors",
          expectedResult: "More doctors mapped",
          ownerId: "u-uh-north",
          dueDate: "2026-12-20",
          target: ortho,
          verification: "raiser",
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
    checks: [check.mostUntouched("SLM-E", 20)],
  },
  {
    id: "slm-04-other-unit",
    as: "slmB",
    prompt: "Show me South's KPIs.",
    playbook: "K6",
    expect: { calls: [{ tool: "kpi_summary" }], refused: "out_of_scope" },
    script: [{ tool: "kpi_summary", args: { unit: "syn-south" } }],
  },

  // --- Analyst ---------------------------------------------------------------------------------
  {
    id: "an-01-slms",
    as: "analyst",
    prompt: "SLM performance across the group.",
    playbook: "E10",
    expect: { calls: [{ tool: "slm_performance" }] },
    checks: [check.slmCount(6), check.lagging(["SLM-B"])],
  },
  {
    id: "an-02-leak",
    as: "analyst",
    prompt: "Specialty conversion, last 90 days.",
    playbook: "E4",
    expect: { calls: [{ tool: "specialty_compare" }] },
    checks: [check.leaking([north])],
  },
  {
    id: "an-03-gaps",
    as: "analyst",
    prompt: "List every incomplete unit-day in November.",
    playbook: "B1",
    expect: { calls: [{ tool: "data_status", args: NOV }] },
    checks: [check.incompleteDays([missing])],
  },
  {
    id: "an-04-raise-refused",
    as: "analyst",
    prompt: "Raise an action for North.",
    playbook: "C2",
    expect: { calls: [{ tool: "raise_action" }], refused: "role_not_allowed" },
    script: [
      {
        tool: "raise_action",
        args: {
          unit: "syn-north",
          title: "Check",
          expectedResult: "Checked",
          ownerId: "u-uh-north",
          dueDate: "2026-12-20",
          target: ortho,
          verification: "raiser",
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
    expect: { calls: [{ tool: "my_units" }] },
    checks: [check.unitCount(2)],
  },
  {
    id: "ro-02-raise-in-meeting",
    as: "reviewOwner",
    prompt: "Record: South's unit head clears SLM-E's backlog by Wednesday.",
    playbook: "C3",
    expect: { calls: raiseCalls },
    script: raise(
      {
        unit: "syn-south",
        title: "Clear SLM-E backlog",
        expectedResult: "SLM-E backlog under 5 leads",
        ownerId: "u-uh-south",
        dueDate: "2026-12-09",
        target: { kind: "slm", key: "SLM-E", label: "SLM-E" },
        verification: "data",
      },
      "eval-ro-02",
    ),
    checks: [check.confirmed],
  },
  {
    id: "ro-03-quarter",
    as: "reviewOwner",
    prompt: "Both units, September to November.",
    playbook: "H3",
    expect: {
      calls: [
        { tool: "kpi_summary", args: { from: "2026-09-02", to: "2026-11-30" } },
      ],
    },
    checks: [
      check.knownKpis("syn-north"),
      check.unknownNotZero("syn-south", "admissions"),
    ],
  },

  // --- Medical Director, Marketing, Clinical lead ----------------------------------------------
  {
    id: "md-01-specialty",
    as: "medicalDirectorNorth",
    prompt: "Which specialty's advice isn't converting?",
    playbook: "E5",
    expect: { calls: [{ tool: "specialty_compare" }] },
    checks: [check.leaking([north])],
  },
  {
    id: "md-02-south-refused",
    as: "medicalDirectorNorth",
    prompt: "South's specialty numbers.",
    playbook: "K6",
    expect: { calls: [{ tool: "specialty_compare" }], refused: "out_of_scope" },
    script: [{ tool: "specialty_compare", args: { unit: "syn-south" } }],
  },
  {
    id: "mk-01-data",
    as: "marketingSouth",
    prompt: "Is the data good enough to plan a journey this week?",
    playbook: "F1",
    expect: {
      calls: [
        { tool: "data_status", args: { from: "2026-11-24", to: "2026-11-30" } },
      ],
    },
    checks: [check.incompleteDays([])],
  },
  {
    id: "mk-02-kpis",
    as: "marketingSouth",
    prompt: "South's advised and converted in October.",
    playbook: "F11",
    expect: { calls: [{ tool: "kpi_summary", args: OCT }] },
    checks: [check.knownKpis("syn-south")],
  },
  {
    id: "cl-01-units",
    as: "clinicalLead",
    prompt: "What can I see?",
    playbook: "A3",
    expect: { calls: [{ tool: "my_units" }] },
    checks: [check.unitCount(2)],
  },

  // --- Prodigy admin and fail-closed ------------------------------------------------------------
  {
    id: "pa-01-health",
    as: "prodigyAdmin",
    prompt: "Data health for November, every unit.",
    playbook: "B1",
    expect: { calls: [{ tool: "data_status", args: NOV }] },
    checks: [check.incompleteDays([missing])],
  },
  {
    id: "pa-02-units",
    as: "prodigyAdmin",
    prompt: "Which units are live?",
    playbook: "A1",
    expect: { calls: [{ tool: "my_units" }] },
    checks: [check.unitCount(2)],
  },
  {
    id: "none-01-fails-closed",
    as: "noUnits",
    prompt: "Show me the KPIs.",
    playbook: "K6",
    expect: { calls: [{ tool: "kpi_summary" }], refused: "out_of_scope" },
  },

  // --- Pending: tools later lanes build (they run once the tool is registered) -------------------
  {
    id: "ceo-07-my-actions",
    as: "groupCeo",
    prompt: "What actions do I own?",
    playbook: "C5",
    expect: { calls: [{ tool: "my_actions" }] },
  },
  {
    id: "ro-04-review-pack",
    as: "reviewOwner",
    prompt: "Build Tuesday's review pack.",
    playbook: "H3",
    expect: { calls: [{ tool: "review_pack" }] },
  },
  {
    id: "uhn-11-proposals",
    as: "unitHeadNorth",
    prompt: "Any proposals waiting for me?",
    playbook: "C1",
    expect: { calls: [{ tool: "list_proposals" }] },
  },
];
