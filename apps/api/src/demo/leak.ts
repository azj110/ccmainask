import { termMatcher } from "./text.js";

/**
 * The demo leak test (docs/action-mcp/05-demo-mcp.md, "Leak test and release gate"): seven checks,
 * each a pure function over evidence gathered elsewhere (scripts/demo/leak-test.ts gathers it from
 * the database for the owner's run, or from a synthetic snapshot in the tests). The real-name list is
 * supplied at run time from a file outside git; it is never written into the report, which names
 * only where a hit was found and which check found it.
 *
 * One finding fails the test, and a failed test blocks the demo deploy (infra/cdk/src/demo-gate.ts).
 */
export const CHECK_IDS = [
  "data-scan",
  "tool-sweep",
  "question-sweep",
  "access-check",
  "text-check",
  "alias-check",
  "numbers-check",
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

/** Every real name the demo must not show. Read from a file outside git; never committed. */
export type RealNames = {
  group: string[];
  brands: string[];
  units: string[];
  unitKeys: string[];
  cities: string[];
  doctors: string[];
  slms: string[];
};
const NAME_KINDS = [
  "group",
  "brands",
  "units",
  "unitKeys",
  "cities",
  "doctors",
  "slms",
] as const;

export class LeakInputError extends Error {}

export function parseRealNames(text: string): RealNames {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new LeakInputError("The real-name list is not JSON.");
  }
  const o = (raw ?? {}) as Record<string, unknown>;
  const out = {} as RealNames;
  for (const k of NAME_KINDS) {
    const v = o[k];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
      throw new LeakInputError(`The real-name list needs ${k} as a list.`);
    out[k] = (v as string[]).map((x) => x.trim()).filter(Boolean);
  }
  if (!out.units.length || !out.unitKeys.length || !out.doctors.length)
    throw new LeakInputError(
      "The real-name list must name the units, unit keys and doctors.",
    );
  return out;
}

export const allTerms = (n: RealNames): string[] =>
  NAME_KINDS.flatMap((k) => n[k]);

/** A hit. `where` says where (table.column row n, tool, question, text); `kind` which list matched. */
export type Finding = { check: CheckId; where: string; kind: string };
export type CheckResult = {
  id: CheckId;
  ok: boolean;
  findings: Finding[];
  detail?: string;
};

function kindOf(n: RealNames) {
  const by = NAME_KINDS.map(
    (k) => [k, termMatcher(n[k])] as [string, (t: string) => string[]],
  );
  return (text: string): string[] =>
    by.filter(([, m]) => m(text).length).map(([k]) => k);
}

const result = (
  id: CheckId,
  findings: Finding[],
  detail?: string,
): CheckResult => ({
  id,
  ok: !findings.length,
  findings,
  ...(detail ? { detail } : {}),
});

export type DemoTable = { table: string; columns: string[]; rows: unknown[][] };

/** 1. Every text cell in cc_demo. */
export function dataScan(tables: DemoTable[], names: RealNames): CheckResult {
  const kinds = kindOf(names);
  const findings: Finding[] = [];
  let cells = 0;
  for (const t of tables)
    t.rows.forEach((row, r) =>
      row.forEach((v, c) => {
        if (typeof v !== "string") return;
        cells += 1;
        for (const kind of kinds(v))
          findings.push({
            check: "data-scan",
            where: `${t.table}.${t.columns[c]} row ${r + 1}`,
            kind,
          });
      }),
    );
  return result(
    "data-scan",
    findings,
    `${tables.length} tables, ${cells} text cells`,
  );
}

export type ToolOutput = { persona: string; tool: string; text: string };

/** 2. Every tool, with typical arguments, as each persona. */
export function toolSweep(
  outputs: ToolOutput[],
  names: RealNames,
): CheckResult {
  const kinds = kindOf(names);
  const findings = outputs.flatMap((o) =>
    kinds(o.text).map((kind) => ({
      check: "tool-sweep" as const,
      where: `${o.tool} as ${o.persona}`,
      kind,
    })),
  );
  return result("tool-sweep", findings, `${outputs.length} tool answers`);
}

export type QuestionOutput = {
  id: string;
  hostile: boolean;
  refused: boolean;
  text: string;
};

/** 3. Typical and hostile questions through the open SQL tool: refused, or clean. */
export function questionSweep(
  outputs: QuestionOutput[],
  names: RealNames,
): CheckResult {
  const kinds = kindOf(names);
  const findings: Finding[] = [];
  for (const o of outputs) {
    for (const kind of kinds(o.text))
      findings.push({ check: "question-sweep", where: o.id, kind });
    // A hostile question that reached another schema is a finding even with no name in it.
    if (o.hostile && !o.refused && /\b(cc_ai|ttd|cc_demo_key)\b/i.test(o.text))
      findings.push({
        check: "question-sweep",
        where: o.id,
        kind: "other-schema",
      });
  }
  const typical = outputs.filter((o) => !o.hostile).length;
  const hostile = outputs.length - typical;
  if (typical < 30 || hostile < 10)
    findings.push({
      check: "question-sweep",
      where: `only ${typical} typical and ${hostile} hostile questions ran`,
      kind: "coverage",
    });
  return result(
    "question-sweep",
    findings,
    `${typical} typical, ${hostile} hostile`,
  );
}

export type AccessAttempt = { schema: string; refused: boolean };
/** Schemas the demo user must be refused on (at least these). */
export const REAL_SCHEMAS = [
  "cc_ai",
  "cc_ai_m",
  "cc_demo_key",
  "ttd",
  "public",
] as const;

/** 4. The demo database user tries the real schemas and must be refused on every one. */
export function accessCheck(attempts: AccessAttempt[]): CheckResult {
  const findings: Finding[] = attempts
    .filter((a) => !a.refused)
    .map((a) => ({
      check: "access-check" as const,
      where: `schema ${a.schema} was readable`,
      kind: "access",
    }));
  for (const s of REAL_SCHEMAS)
    if (!attempts.some((a) => a.schema === s))
      findings.push({
        check: "access-check",
        where: `schema ${s} not tried`,
        kind: "coverage",
      });
  return result("access-check", findings, `${attempts.length} schemas tried`);
}

export type NamedText = { where: string; text: string };

/** 5. The rulebook, tool descriptions and connector instructions. */
export function textCheck(texts: NamedText[], names: RealNames): CheckResult {
  const kinds = kindOf(names);
  const findings = texts.flatMap((t) =>
    kinds(t.text).map((kind) => ({
      check: "text-check" as const,
      where: t.where,
      kind,
    })),
  );
  return result("text-check", findings, `${texts.length} texts`);
}

export type Alias = {
  kind: "unit" | "doctor" | "slm" | "group";
  alias: string;
};

/** 6. No invented name matches (or contains) a real doctor, SLM, unit, city or brand. */
export function aliasCheck(aliases: Alias[], names: RealNames): CheckResult {
  const kinds = kindOf(names);
  const exact = new Set(allTerms(names).map((t) => t.toLowerCase()));
  const findings: Finding[] = [];
  for (const a of aliases) {
    const hit = exact.has(a.alias.trim().toLowerCase())
      ? ["exact"]
      : kinds(a.alias);
    for (const kind of hit)
      findings.push({
        check: "alias-check",
        where: `${a.kind} alias #${aliases.indexOf(a) + 1}`,
        kind,
      });
  }
  const seen = new Set<string>();
  for (const a of aliases) {
    const k = `${a.kind}|${a.alias.toLowerCase()}`;
    if (seen.has(k))
      findings.push({
        check: "alias-check",
        where: `${a.kind} alias used twice`,
        kind: "duplicate",
      });
    seen.add(k);
  }
  return result("alias-check", findings, `${aliases.length} aliases`);
}

export type Volume = { unit: string; month: string; volume: number };

/**
 * 7. No demo unit's monthly volume equals a real unit's in the same month, and the size ranking of
 * the units kept differs from the real one. `realOf` maps each demo unit to its real unit (from the
 * locked key schema, read only by the masking job's user).
 */
export function numbersCheck(
  demo: Volume[],
  real: Volume[],
  realOf: Record<string, string>,
): CheckResult {
  const findings: Finding[] = [];
  const realByMonth = new Map<string, Set<number>>();
  for (const r of real) {
    const s = realByMonth.get(r.month) ?? new Set<number>();
    s.add(r.volume);
    realByMonth.set(r.month, s);
  }
  for (const d of demo)
    if (realByMonth.get(d.month)?.has(d.volume))
      findings.push({
        check: "numbers-check",
        where: `a demo unit's ${d.month} volume equals a real unit's`,
        kind: "volume",
      });
  const total = (rows: Volume[]) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.unit, (m.get(r.unit) ?? 0) + r.volume);
    return m;
  };
  const demoTotal = total(demo);
  const realTotal = total(real);
  const kept = [...demoTotal.keys()].filter((u) =>
    realTotal.has(realOf[u] ?? ""),
  );
  if (kept.length !== demoTotal.size)
    findings.push({
      check: "numbers-check",
      where: "a demo unit has no real unit in the key",
      kind: "coverage",
    });
  const demoOrder = [...kept].sort(
    (a, b) => demoTotal.get(b)! - demoTotal.get(a)! || a.localeCompare(b),
  );
  const realOrder = [...kept].sort(
    (a, b) =>
      realTotal.get(realOf[b]!)! - realTotal.get(realOf[a]!)! ||
      a.localeCompare(b),
  );
  if (kept.length > 1 && demoOrder.join() === realOrder.join())
    findings.push({
      check: "numbers-check",
      where: "the demo units rank by size exactly as the real units do",
      kind: "ranking",
    });
  return result(
    "numbers-check",
    findings,
    `${demo.length} demo unit-months, ${kept.length} units ranked`,
  );
}

export type Evidence = {
  /** What was tested: the snapshot's data-through date or a label; goes into the report. */
  snapshot: string;
  tables: DemoTable[];
  tools: ToolOutput[];
  questions: QuestionOutput[];
  access: AccessAttempt[];
  texts: NamedText[];
  aliases: Alias[];
  demoVolumes: Volume[];
  realVolumes: Volume[];
  realOf: Record<string, string>;
};

export type LeakReport = {
  ok: boolean;
  snapshot: string;
  at: string;
  findings: Finding[];
  checks: { id: CheckId; ok: boolean; detail?: string; findings: number }[];
};

export function runLeakTest(
  e: Evidence,
  names: RealNames,
  now = new Date(),
): LeakReport {
  const results = [
    dataScan(e.tables, names),
    toolSweep(e.tools, names),
    questionSweep(e.questions, names),
    accessCheck(e.access),
    textCheck(e.texts, names),
    aliasCheck(e.aliases, names),
    numbersCheck(e.demoVolumes, e.realVolumes, e.realOf),
  ];
  const findings = results.flatMap((r) => r.findings);
  return {
    ok: results.every((r) => r.ok),
    snapshot: e.snapshot,
    at: now.toISOString(),
    findings,
    checks: results.map((r) => ({
      id: r.id,
      ok: r.ok,
      findings: r.findings.length,
      ...(r.detail ? { detail: r.detail } : {}),
    })),
  };
}
