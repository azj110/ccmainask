import type { DemoConfig } from "./config.js";
import { DEMO_SCHEMA } from "./config.js";

/**
 * The alias pass for every text the demo server shows that the code wrote: the rulebook topics,
 * tool descriptions and the instructions. Names are swapped in the data by the masking job, never in
 * answer text; this pass only keeps the code's own text free of the client:
 * - a sentence that names a real term (the code's unit catalogue before the swap, plus any deny
 *   list given at run time) is dropped, never rewritten;
 * - a sentence that states a unit quirk (one site counted inside another, a feed that starts on a
 *   known date) is dropped, since it identifies the client as surely as a name;
 * - product and schema names are made neutral.
 */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** An acronym (capitals and digits only): matched in capitals only, so a plain word spelt the same is not a hit. */
const ACRONYM = /^(?=.*[A-Z])[A-Z0-9]+$/;

function wordRegex(terms: string[], flags: string): RegExp | null {
  if (!terms.length) return null;
  const alts = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((t) => esc(t).replace(/[\s_-]+/g, "[\\s_-]+"))
    .join("|");
  return new RegExp(`(?<![A-Za-z0-9])(${alts})(?![A-Za-z0-9])`, flags);
}

/**
 * Finds whole-word hits of any term (spaces, hyphens and underscores match each other). Terms match
 * case-insensitively, except acronyms, which match in capitals only.
 */
export function termMatcher(terms: readonly string[]) {
  const clean = [...new Set(terms.map((t) => t.trim()).filter(Boolean))];
  const res = [
    wordRegex(
      [
        ...new Set(
          clean.filter((t) => !ACRONYM.test(t)).map((t) => t.toLowerCase()),
        ),
      ],
      "gi",
    ),
    wordRegex(
      clean.filter((t) => ACRONYM.test(t)),
      "g",
    ),
  ].filter((r): r is RegExp => r !== null);
  return (text: string): string[] => [
    ...new Set(
      res.flatMap((re) =>
        [...text.matchAll(re)].map((m) => m[1]!.toLowerCase()),
      ),
    ),
  ];
}

/** Unit quirks, written without any name: cross-unit counting and unit-specific feed dates. */
export const QUIRK =
  /conversion[_ ]unit|conversionInto|folds? into|counted inside|is inside|inside another|no billing feed|billing (starts|from)|nephro day care|go-live date/i;
/** Statements that are untrue of the demo data (it holds no real IDs and no billing lines). */
const UNTRUE = /real UHID|hashed|line-level billing|billing lines/i;
/** A source table named by schema (schema.table, not cc_ai or cc_demo, not a file name): it names the client's warehouse. */
const SOURCE_REF =
  /\b(?!cc_ai_m\.|cc_ai\.|cc_demo\.)[a-z][a-z0-9_]*\.(?!(?:ts|js|mjs|sql|md|json)\b)[a-z][a-z0-9_]+\b/;

const PRODUCT: [RegExp, string][] = [
  [/\bCommand Center\b/g, "%NAME%"],
  [/\bccmain(ask)?\b/g, "the product"],
  [/\bOCTA\b/g, "CRM"],
  [/\bPower BI\b/g, "the reports"],
  [/\bcc_ai_m\b/g, DEMO_SCHEMA],
  [/\bcc_ai\b/g, DEMO_SCHEMA],
];

export function neutral(text: string, name: string): string {
  let out = text;
  for (const [re, to] of PRODUCT) out = out.replace(re, to);
  return out.replace(/%NAME%/g, name);
}

const SENTENCE = /(?<=[.!?;)])\s+(?=[A-Z(-])/;

/** Drops sentences naming a real term or a quirk, then neutralises what is left. */
export function scrub(
  text: string,
  hits: (text: string) => string[],
  name: string,
): string {
  const src = text.split("\n");
  const lines = src.map((line) =>
    line
      .split(SENTENCE)
      .filter(
        (s) =>
          !hits(s).length &&
          !QUIRK.test(s) &&
          !UNTRUE.test(s) &&
          !SOURCE_REF.test(s),
      )
      .join(" "),
  );
  // A line emptied by the pass goes; a blank line of the original stays.
  return neutral(
    lines.filter((l, i) => l.trim() || !src[i]!.trim()).join("\n"),
    name,
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Tables the masking job builds in cc_demo (data/cc_demo/02-build.sql). */
export const DEMO_TABLES = [
  "unit_map",
  "opd_visit",
  "admission",
  "advice",
  "octa_ticket",
  "octa_activity",
  "octa_call",
  "lead_followup",
  "lead_notes",
  "doctor_month",
  "specialty_month",
  "slm_month",
  "refresh_log",
  "data_status",
] as const;
/** Topics about data the demo leaves out (clinical text, prescriptions, comments). */
const LEFT_OUT_TOPICS = new Set(["clinical", "followup"]);

export function demoTopics(
  topics: Record<string, string>,
  cfg: DemoConfig,
  terms: readonly string[],
): Record<string, string> {
  const hits = termMatcher(terms);
  const name = cfg.connectorName;
  const out: Record<string, string> = {};
  for (const [key, text] of Object.entries(topics)) {
    if (LEFT_OUT_TOPICS.has(key) || key === "units") continue;
    let body = text;
    if (key === "data")
      body = body
        .split("\n")
        .filter((l) => {
          const table = /^- ([a-z_]+)\(/.exec(l)?.[1];
          return !table || (DEMO_TABLES as readonly string[]).includes(table);
        })
        .join("\n");
    out[key] = scrub(body, hits, name);
  }
  out.start = `${cfg.groupName}: ${name} demo connector. OPD, OP to IP, advice and leads for the demo hospitals. The data is anonymised and altered: hospital, doctor and SLM names are invented and every figure is changed, so no figure is any real hospital's result.
${out.start ?? ""}`;
  out.units = `Units (unit_key: label (cluster)), invented for the demo:
${cfg.units.map((u) => `- ${u.key}: ${u.label} (${cfg.clusters.find((c) => c.key === u.cluster)?.label ?? u.cluster})`).join("\n")}
Each unit is counted on its own.`;
  out.data = `${out.data ?? ""}
The demo holds no billing lines, clinical text or SLM comments; notes in lead_notes are generated from the call outcome.`;
  return out;
}

type ToolDef = { name: string; description?: string; inputSchema?: unknown };

function scrubDeep(
  v: unknown,
  hits: (t: string) => string[],
  name: string,
): unknown {
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, hits, name));
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>))
    out[k] =
      k === "description" && typeof x === "string"
        ? scrub(x, hits, name)
        : scrubDeep(x, hits, name);
  return out;
}

/** Tool definitions with every description through the pass (names and schemas unchanged). */
export function demoToolDefs<T extends ToolDef>(
  tools: readonly T[],
  cfg: DemoConfig,
  terms: readonly string[],
): T[] {
  const hits = termMatcher(terms);
  return tools.map((t) => scrubDeep(t, hits, cfg.connectorName) as T);
}
