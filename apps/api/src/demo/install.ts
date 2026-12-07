import {
  CLUSTERS,
  LEGACY_UNIT_CLUSTER,
  UNITS,
  UNIT_BY_KEY,
  UNIT_GROUPS,
  UNIT_GROUP_BY_KEY,
  type ClusterKey,
  type UnitDef,
} from "../octa/units.js";
import { demoConfig, type DemoConfig } from "./config.js";

/**
 * The demo-mode switch at start-up. Imported first by the Lambda entry, so it runs before any other
 * module reads the unit catalogue: with CC_DEMO_MODE=1 it replaces the catalogue (units, clusters,
 * combined units) in place with the invented demo one, so every unit check, scope and label in the
 * process uses demo keys, the same keys the masking job wrote into cc_demo. With demo mode off it
 * does nothing at all.
 *
 * Before the swap it keeps the terms the code's own catalogue holds (realTermsFromCode), so the
 * rulebook pass can strip them without any real name being written in this module.
 */
const GENERIC = new Set(
  "hospital hospitals city hills health centre center road medical institute sciences general central outside unit units north south east west".split(
    " ",
  ),
);

function catalogueTerms(): string[] {
  const raw: string[] = [];
  for (const u of UNITS)
    raw.push(
      u.key,
      u.label,
      u.opvisit,
      u.admission,
      u.captured,
      u.doc,
      u.arpd,
      ...[u.master, u.slmop, u.er].filter((x): x is string => !!x),
    );
  for (const c of CLUSTERS) raw.push(c.key, c.label);
  for (const g of UNIT_GROUPS)
    raw.push(g.key, g.label, ...g.members.flatMap((m) => [m.key, m.label]));
  for (const [k, v] of Object.entries(LEGACY_UNIT_CLUSTER)) raw.push(k, v);
  const out = new Set<string>();
  for (const r of raw) {
    const s = r.trim();
    if (s.length >= 3) out.add(s.toLowerCase());
    // A word written only in capitals in the source (an acronym) keeps its case, so it is matched
    // in capitals only and an ordinary English word spelt the same is left alone.
    for (const w of s.split(/[^A-Za-z0-9]+/))
      if (w.length >= 4 && !GENERIC.has(w.toLowerCase()))
        out.add(/^[A-Z0-9]+$/.test(w) ? w : w.toLowerCase());
  }
  // A single word the catalogue also writes in capitals is that acronym in a lower-case data value
  // (a schema or source name): it stays in its capital form only.
  const acronyms = new Set([...out].filter((t) => /^[A-Z0-9]+$/.test(t)));
  return [...out]
    .filter((t) => !/^[a-z0-9]+$/.test(t) || !acronyms.has(t.toUpperCase()))
    .sort();
}

let codeTerms: string[] | null = null;
let installed: DemoConfig | null = null;

/** Real unit, cluster and brand terms from the code's catalogue, as it was before any swap. */
export function realTermsFromCode(): string[] {
  return codeTerms ?? catalogueTerms();
}

/** The demo config in force, or null (live). */
export const installedDemo = (): DemoConfig | null => installed;

/** Swaps the catalogue once when demo mode is on; a no-op (returns null) when it is off. */
export function installDemoCatalogue(
  env: NodeJS.ProcessEnv = process.env,
): DemoConfig | null {
  if (installed) return installed;
  const cfg = demoConfig(env);
  if (!cfg) return null;
  codeTerms = catalogueTerms();
  const units: UnitDef[] = cfg.units.map((u) => ({
    key: u.key,
    label: u.label,
    cluster: u.cluster as ClusterKey,
    opvisit: u.label,
    admission: u.label,
    captured: u.key,
    master: u.label,
    doc: u.key,
    arpd: u.key,
    slmop: u.label,
    er: u.label,
    goLive: "2000-01-01",
  }));
  UNITS.splice(0, UNITS.length, ...units);
  CLUSTERS.splice(
    0,
    CLUSTERS.length,
    ...cfg.clusters.map((c) => ({ key: c.key as ClusterKey, label: c.label })),
  );
  UNIT_BY_KEY.clear();
  for (const u of units) UNIT_BY_KEY.set(u.key, u);
  // No combined units in the demo: they are a unit quirk of the client.
  UNIT_GROUPS.splice(0, UNIT_GROUPS.length);
  UNIT_GROUP_BY_KEY.clear();
  for (const k of Object.keys(LEGACY_UNIT_CLUSTER))
    delete LEGACY_UNIT_CLUSTER[k];
  installed = cfg;
  return cfg;
}

installDemoCatalogue();
